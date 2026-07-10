// カット表(EDL、cinematicPlanner.js)＋現在時刻からカメラのpose（位置・注視点）を
// 求める実行部。THREE.jsには依存しない（プレーンな{x,y,z}を返し、main.js側で
// THREE.Vector3へ詰め替える。カメラpose計算を数値検証だけで確認できるようにするため）。
//
// 設計方針:
// - カット表の「どのペア/どちら側が無効か」は cinematicPlanner.js がカット確定時に
//   一度だけ決めたもの(cut.oneSidedInvalid, cut.sideSign等)をそのまま信頼する
//   （毎フレーム再判定すると同一ショット内でpair/single framingがフリップしうるため）
// - 被写体の「現在位置」は毎フレームTimeline.sample()/activeEvents()の結果から取る
//   （動く被写体にframingを追従させるため）
// - カット切替の瞬間だけはスナップ（ストレートカット）、それ以外は指数スムージング

import {
    OFFMAP_SENTINEL_X,
    OFFMAP_SENTINEL_Y,
    CINEMATIC_ENGAGE_PITCH_DEG,
    CINEMATIC_ENGAGE_AXIS_OFFSET_DEG,
    CINEMATIC_ENGAGE_DISTANCE_FACTOR,
    CINEMATIC_ENGAGE_MIN_DISTANCE,
    CINEMATIC_ENGAGE_MAX_DISTANCE,
    CINEMATIC_SINGLE_SUBJECT_DISTANCE,
    CINEMATIC_LOOKAT_TARGET_BIAS,
    CINEMATIC_TORPEDO_SIDE_ANGLE_DEG,
    CINEMATIC_TORPEDO_PITCH_DEG,
    CINEMATIC_TORPEDO_DISTANCE_FACTOR,
    CINEMATIC_ESTABLISHING_PITCH_DEG,
    CINEMATIC_ESTABLISHING_MARGIN,
    CINEMATIC_CAMERA_SMOOTHING,
    CINEMATIC_FOV_FIT_FACTOR,
    CINEMATIC_FOV_FIT_GROWTH,
    CINEMATIC_OCCLUSION_CLEARANCE_METERS,
    CINEMATIC_OCCLUSION_SAMPLE_COUNT,
    CINEMATIC_OCCLUSION_HEIGHT_GROWTH,
    CINEMATIC_OCCLUSION_MAX_ITERATIONS,
    CINEMATIC_OCCLUSION_MAX_HEIGHT_MULT,
    CAMERA_FOV_DEG,
} from './constants.js';

const DEG2RAD = Math.PI / 180;

function deg2rad(d) { return d * DEG2RAD; }
function lerp(a, b, t) { return a + (b - a) * t; }
function clampNum(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

// シーン座標規約(terrain.js/ships.js/playback.jsと同じ): sceneX=worldX, sceneY=高さ, sceneZ=-worldY
function worldToScene(x, y, h) {
    return { x, y: h, z: -y };
}

function isSentinelPos(v) {
    return v.x === OFFMAP_SENTINEL_X && v.y === OFFMAP_SENTINEL_Y;
}

// ---- ベクトル演算（シーン座標のplainオブジェクト用） ----
function vSub(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
function vLen(a) { return Math.hypot(a.x, a.y, a.z); }
function angleBetweenDirs(camPos, pA, pB) {
    const dA = vSub(pA, camPos);
    const dB = vSub(pB, camPos);
    const lA = vLen(dA) || 1;
    const lB = vLen(dB) || 1;
    const dot = (dA.x * dB.x + dA.y * dB.y + dA.z * dB.z) / (lA * lB);
    return Math.acos(clampNum(dot, -1, 1));
}

// world(x,y)の方位角規約(0=+Y,90=+X)に合わせた atan2
function worldAngleOf(dx, dy) { return Math.atan2(dx, dy); }

// ---- 島による視界遮蔽の回避 ----
// heightSamplerは(worldX, worldY) => 地形の高さ(m)を返す関数(main.jsがTerrainHeightField
// から束縛して渡す)。省略時(未提供/テスト時)は遮蔽判定自体を行わない。
// カメラ→被写体の直線を地形の高さ(0=海面)と比較し、直線が地形の下に潜る地点が
// あれば「遮蔽されている」と判定する。両端(カメラ直下・被写体の足元)は誤検出しやすい
// ため除外してサンプリングする。
function isLineOccluded(camWorld, camHeight, subjectWorld, heightSampler) {
    if (!heightSampler) return false;
    const steps = CINEMATIC_OCCLUSION_SAMPLE_COUNT;
    const edgeMargin = 0.12;
    for (let i = 0; i < steps; i++) {
        const t = steps > 1 ? edgeMargin + (i / (steps - 1)) * (1 - 2 * edgeMargin) : 0.5;
        const wx = lerp(camWorld.x, subjectWorld.x, t);
        const wy = lerp(camWorld.y, subjectWorld.y, t);
        const lineHeight = lerp(camHeight, 0, t); // 被写体は常に海面高度(y=0)にいる前提
        const terrainHeight = heightSampler(wx, wy);
        if (terrainHeight + CINEMATIC_OCCLUSION_CLEARANCE_METERS > lineHeight) return true;
    }
    return false;
}

// 遮蔽が解消するまでカメラの高さ(水平位置はそのまま)を段階的に引き上げる。
// FOVフィットのループとは独立させ、干渉しないよう水平位置は一切変更しない。
function raiseUntilClear(camWorld, baseHeight, subjectWorlds, heightSampler) {
    if (!heightSampler) return baseHeight;
    let height = Math.max(baseHeight, 1);
    const maxHeight = height * CINEMATIC_OCCLUSION_MAX_HEIGHT_MULT;
    for (let iter = 0; iter < CINEMATIC_OCCLUSION_MAX_ITERATIONS; iter++) {
        const blocked = subjectWorlds.some((s) => isLineOccluded(camWorld, height, s, heightSampler));
        if (!blocked) break;
        if (height >= maxHeight - 0.001) break;
        height = Math.min(maxHeight, height * CINEMATIC_OCCLUSION_HEIGHT_GROWTH);
    }
    return height;
}

// ---- 被写体2者を収める構図(ENGAGEMENT/KILL共通) ----
// 交戦軸(A→T)の延長上、A側後方にsideSign方向へオフセットして置く。
// 両者がFOV×係数以内に収まるまで距離を広げる(MAX_DISTANCE頭打ち)。
function computePairPose(aWorld, tWorld, sideSign, opts, heightSampler) {
    const dx = tWorld.x - aWorld.x;
    const dy = tWorld.y - aWorld.y;
    const pairDist = Math.hypot(dx, dy) || 1;
    const axisAngle = worldAngleOf(dx, dy);
    const offsetRad = deg2rad(opts.axisOffsetDeg) * sideSign;
    const cameraDirAngle = axisAngle + Math.PI + offsetRad; // Aの後方 + 横オフセット
    const pitchRad = deg2rad(opts.pitchDeg);
    const lookAtWorld = {
        x: lerp(aWorld.x, tWorld.x, opts.lookAtBias),
        y: lerp(aWorld.y, tWorld.y, opts.lookAtBias),
    };

    let distance = clampNum(pairDist * opts.distanceFactor, opts.minDistance, opts.maxDistance);
    let camWorld = null;
    let camHeight = 0;
    for (let iter = 0; iter < 8; iter++) {
        camWorld = {
            x: aWorld.x + distance * Math.sin(cameraDirAngle),
            y: aWorld.y + distance * Math.cos(cameraDirAngle),
        };
        camHeight = distance * Math.tan(pitchRad);
        const camScene = worldToScene(camWorld.x, camWorld.y, camHeight);
        const aScene = worldToScene(aWorld.x, aWorld.y, 0);
        const tScene = worldToScene(tWorld.x, tWorld.y, 0);
        const spread = angleBetweenDirs(camScene, aScene, tScene);
        if (spread <= deg2rad(CAMERA_FOV_DEG) * CINEMATIC_FOV_FIT_FACTOR || distance >= opts.maxDistance - 0.001) break;
        distance = Math.min(opts.maxDistance, distance * CINEMATIC_FOV_FIT_GROWTH);
    }

    // FOVフィットで水平位置が決まった後、島に遮られていないか確認し、必要なら
    // 高さだけを引き上げる(水平位置はそのまま＝FOVフィットの結果を壊さない)
    camHeight = raiseUntilClear(camWorld, camHeight, [aWorld, tWorld], heightSampler);

    return {
        position: worldToScene(camWorld.x, camWorld.y, camHeight),
        target: worldToScene(lookAtWorld.x, lookAtWorld.y, 0),
    };
}

// ---- 単独被写体framing(共通部品) ----
// 被写体の「脅威方向」(subjectWorld→referenceWorld)を求め、その反対側の後方に置く。
// 着弾を受ける側なら砲弾は画面奥(referenceの方向)から手前(カメラ)へ飛来して見える。
function computeSinglePose(subjectWorld, referenceWorld, opts, heightSampler) {
    let dx = referenceWorld.x - subjectWorld.x;
    let dy = referenceWorld.y - subjectWorld.y;
    let d = Math.hypot(dx, dy);
    if (d < 0.01) { dx = 0; dy = 1; d = 1; }
    const dirX = dx / d;
    const dirY = dy / d;
    const camWorld = {
        x: subjectWorld.x - dirX * opts.distance,
        y: subjectWorld.y - dirY * opts.distance,
    };
    let camHeight = opts.distance * Math.tan(deg2rad(opts.pitchDeg));
    camHeight = raiseUntilClear(camWorld, camHeight, [subjectWorld], heightSampler);
    return {
        position: worldToScene(camWorld.x, camWorld.y, camHeight),
        target: worldToScene(subjectWorld.x, subjectWorld.y, 0),
    };
}

// ---- 魚雷群の重心(C)と被害艦(S)を収める構図 ----
// C→S(魚雷の進行方向)に対しSIDE_ANGLE_DEGだけ回り込んだ位置に置く(90度なら真横)。
function computeTorpedoPose(centroidWorld, victimWorld, sideSign, opts, heightSampler) {
    const dx = victimWorld.x - centroidWorld.x;
    const dy = victimWorld.y - centroidWorld.y;
    const approachDist = Math.hypot(dx, dy) || 1;
    const approachAngle = worldAngleOf(dx, dy);
    const cameraDirAngle = approachAngle + deg2rad(opts.sideAngleDeg) * sideSign;
    const distance = Math.max(50, approachDist * opts.distanceFactor);
    const midX = (centroidWorld.x + victimWorld.x) / 2;
    const midY = (centroidWorld.y + victimWorld.y) / 2;
    const camWorld = {
        x: midX + distance * Math.sin(cameraDirAngle),
        y: midY + distance * Math.cos(cameraDirAngle),
    };
    let camHeight = distance * Math.tan(deg2rad(opts.pitchDeg));
    camHeight = raiseUntilClear(camWorld, camHeight, [centroidWorld, victimWorld], heightSampler);
    return {
        position: worldToScene(camWorld.x, camWorld.y, camHeight),
        target: worldToScene(midX, midY, 0),
    };
}

// ---- 戦況俯瞰(ESTABLISHING) ----
// 生存かつ非番兵の全艦のバウンディングが余白付きでFOVに収まる距離に置く。
function computeEstablishingPose(vehicles) {
    const alive = vehicles.filter((v) => v.alive && !isSentinelPos(v));
    if (alive.length === 0) {
        return { position: worldToScene(0, 1600, 1600), target: worldToScene(0, 0, 0) };
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const v of alive) {
        if (v.x < minX) minX = v.x;
        if (v.x > maxX) maxX = v.x;
        if (v.y < minY) minY = v.y;
        if (v.y > maxY) maxY = v.y;
    }
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const radius = Math.max(200, Math.max(maxX - minX, maxY - minY) / 2 * CINEMATIC_ESTABLISHING_MARGIN);

    const fovRad = deg2rad(CAMERA_FOV_DEG);
    const slantDistance = Math.max(300, radius / Math.tan(fovRad / 2));
    const pitchRad = deg2rad(CINEMATIC_ESTABLISHING_PITCH_DEG);
    const horiz = slantDistance * Math.cos(pitchRad);
    const height = slantDistance * Math.sin(pitchRad);

    return {
        position: worldToScene(centerX, centerY + horiz, height),
        target: worldToScene(centerX, centerY, 0),
    };
}

function findAttackerFiringRef(cut, activeEvents) {
    const s = activeEvents.shots.find((s) => s.owner_id === cut.attackerId);
    return s ? { x: s.destination[0], y: s.destination[1] } : null;
}

function findIncomingFireRef(cut, activeEvents, targetWorld) {
    let best = null;
    let bestD = Infinity;
    for (const s of activeEvents.shots) {
        const d = Math.hypot(s.destination[0] - targetWorld.x, s.destination[1] - targetWorld.y);
        if (d < bestD) {
            bestD = d;
            best = s;
        }
    }
    return (best && bestD < 500) ? { x: best.origin[0], y: best.origin[1] } : null;
}

const ENGAGE_OPTS = {
    pitchDeg: CINEMATIC_ENGAGE_PITCH_DEG,
    axisOffsetDeg: CINEMATIC_ENGAGE_AXIS_OFFSET_DEG,
    distanceFactor: CINEMATIC_ENGAGE_DISTANCE_FACTOR,
    minDistance: CINEMATIC_ENGAGE_MIN_DISTANCE,
    maxDistance: CINEMATIC_ENGAGE_MAX_DISTANCE,
    lookAtBias: CINEMATIC_LOOKAT_TARGET_BIAS,
};
const SINGLE_OPTS = {
    distance: CINEMATIC_SINGLE_SUBJECT_DISTANCE,
    pitchDeg: CINEMATIC_ENGAGE_PITCH_DEG,
};
const TORPEDO_OPTS = {
    sideAngleDeg: CINEMATIC_TORPEDO_SIDE_ANGLE_DEG,
    pitchDeg: CINEMATIC_TORPEDO_PITCH_DEG,
    distanceFactor: CINEMATIC_TORPEDO_DISTANCE_FACTOR,
};

function pairOrFallbackPose(cut, vehById, activeEvents, heightSampler) {
    const aV = vehById.get(cut.attackerId);
    const tV = vehById.get(cut.targetId);
    const mode = cut.oneSidedInvalid;

    if (!mode && aV && tV) {
        return computePairPose(aV, tV, cut.sideSign, ENGAGE_OPTS, heightSampler);
    }
    if (mode === 'target' && aV) {
        // 被害艦が無効(照準先が未視認)→加害艦の単独framing、脅威方向=砲弾の着弾方向
        const ref = findAttackerFiringRef(cut, activeEvents) || tV || aV;
        return computeSinglePose(aV, ref, SINGLE_OPTS, heightSampler);
    }
    if (mode === 'attacker' && tV) {
        // 加害艦が無効(隠蔽射撃)→被害艦の単独framing、脅威方向=砲弾の発射元
        const ref = findIncomingFireRef(cut, activeEvents, tV) || aV || tV;
        return computeSinglePose(tV, ref, SINGLE_OPTS, heightSampler);
    }
    // 保険: 両方揃わない異常系（無効化優先ルールでショットが打ち切られるはずなので
    // 通常到達しない）は俯瞰へフォールバック
    return computeEstablishingPose(Array.from(vehById.values()));
}

function fireImpactPose(cut, vehById, activeEvents, kind, heightSampler) {
    if (kind === 'FIRE') {
        const aV = vehById.get(cut.attackerId);
        if (!aV) return computeEstablishingPose(Array.from(vehById.values()));
        const tV = vehById.get(cut.targetId);
        const ref = (cut.fatalShot && { x: cut.fatalShot.destination[0], y: cut.fatalShot.destination[1] })
            || findAttackerFiringRef(cut, activeEvents)
            || tV || aV;
        return computeSinglePose(aV, ref, SINGLE_OPTS, heightSampler);
    }
    // IMPACT: 被害艦(killed)は死亡直後でも位置は残っているのでaliveは見ない
    const tV = vehById.get(cut.targetId);
    if (!tV) return computeEstablishingPose(Array.from(vehById.values()));
    const aV = vehById.get(cut.attackerId);
    const ref = (cut.fatalShot && { x: cut.fatalShot.origin[0], y: cut.fatalShot.origin[1] })
        || findIncomingFireRef(cut, activeEvents, tV)
        || aV || tV;
    return computeSinglePose(tV, ref, SINGLE_OPTS, heightSampler);
}

function torpedoPose(cut, vehById, activeEvents, heightSampler) {
    const tV = vehById.get(cut.targetId);
    if (!tV) return computeEstablishingPose(Array.from(vehById.values()));
    const activeTorps = activeEvents.torpedoes.filter((tp) => cut.torpedoShotIds.includes(tp.shot_id));
    let centroid;
    if (activeTorps.length > 0) {
        let sx = 0;
        let sy = 0;
        for (const tp of activeTorps) { sx += tp.x; sy += tp.y; }
        centroid = { x: sx / activeTorps.length, y: sy / activeTorps.length };
    } else if (cut.torpedoRefOrigin) {
        centroid = cut.torpedoRefOrigin;
    } else {
        centroid = { x: tV.x, y: tV.y };
    }
    return computeTorpedoPose(centroid, tV, cut.sideSign, TORPEDO_OPTS, heightSampler);
}

/**
 * 現在のcutと時刻からカメラの目標pose(スムージング前)を求める。
 * frameVehicles: Timeline.sample(time).vehicles、activeEvents: Timeline.activeEvents(time)
 * heightSampler: (worldX, worldY) => 地形の高さ(m)。省略可(未指定なら遮蔽回避をスキップ)
 */
export function computeRawPose(cut, frameVehicles, activeEvents, heightSampler) {
    const vehById = new Map(frameVehicles.map((v) => [v.id, v]));
    switch (cut.type) {
        case 'ENGAGEMENT':
        case 'KILL':
            return pairOrFallbackPose(cut, vehById, activeEvents, heightSampler);
        case 'FIRE':
            return fireImpactPose(cut, vehById, activeEvents, 'FIRE', heightSampler);
        case 'IMPACT':
            return fireImpactPose(cut, vehById, activeEvents, 'IMPACT', heightSampler);
        case 'TORPEDO':
            return torpedoPose(cut, vehById, activeEvents, heightSampler);
        case 'ESTABLISHING':
        default:
            return computeEstablishingPose(frameVehicles);
    }
}

// ESTABLISHING(戦況俯瞰)以外の「演出カメラ」カット種別。倍速再生中に一時的に
// 等速へ戻す「見せ場等速」機能(main.js)がどのカットで介入すべきかの判定に使う。
export const ACTION_CUT_TYPES = new Set(['ENGAGEMENT', 'TORPEDO', 'KILL', 'FIRE', 'IMPACT']);

function findCutIndex(cuts, time) {
    let lo = 0;
    let hi = cuts.length - 1;
    if (time <= cuts[0].tStart) return 0;
    if (time >= cuts[hi].tStart) return hi;
    while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1;
        if (cuts[mid].tStart <= time) lo = mid; else hi = mid - 1;
    }
    return lo;
}

/**
 * カット表＋現在時刻からカメラposeを求め、カット内はスムージング、カット切替は
 * スナップ(ストレートカット)するコントローラ。OrbitControlsは呼び出し側
 * (main.js)が無効化・非同期のposition/target直接代入を行う。
 */
export class CinematicCameraController {
    /**
     * heightSampler: (worldX, worldY) => 地形の高さ(m)。main.jsがTerrainHeightFieldから
     * 束縛して渡す。省略可（未指定なら島遮蔽の回避を行わない＝旧来どおりの挙動）。
     */
    constructor(cuts, heightSampler) {
        this.cuts = cuts;
        this.heightSampler = heightSampler || null;
        this._cursor = 0;
        this._smoothPos = null;
        this._smoothTarget = null;
    }

    /**
     * 指定時刻(経過秒)が属するカットを返す（内部カーソルは変更しない、読み取り専用）。
     * 「見せ場等速」機能(main.js)がplayback.timeを進める前に、これから入ろうとしている
     * カット種別を判定するために使う。
     */
    cutAt(time) {
        return this.cuts[findCutIndex(this.cuts, time)];
    }

    /**
     * time: 経過秒数。delta: 前フレームからの経過秒。
     * frameVehicles/activeEvents: main.jsが既に計算済みのものを渡す(二重計算を避ける)。
     * 戻り値: { position:{x,y,z}, target:{x,y,z}, cutIndex, cut }
     */
    update(time, delta, frameVehicles, activeEvents) {
        const cuts = this.cuts;
        let idx = this._cursor;
        if (idx < 0 || idx >= cuts.length || time < cuts[idx].tStart || time >= cuts[idx].tEnd) {
            idx = findCutIndex(cuts, time);
        }
        const justCut = idx !== this._cursor || this._smoothPos === null;
        this._cursor = idx;
        const cut = cuts[idx];

        const raw = computeRawPose(cut, frameVehicles, activeEvents, this.heightSampler);

        if (justCut) {
            this._smoothPos = { ...raw.position };
            this._smoothTarget = { ...raw.target };
        } else {
            const factor = 1 - Math.exp(-Math.max(0, delta) / CINEMATIC_CAMERA_SMOOTHING);
            this._smoothPos.x += (raw.position.x - this._smoothPos.x) * factor;
            this._smoothPos.y += (raw.position.y - this._smoothPos.y) * factor;
            this._smoothPos.z += (raw.position.z - this._smoothPos.z) * factor;
            this._smoothTarget.x += (raw.target.x - this._smoothTarget.x) * factor;
            this._smoothTarget.y += (raw.target.y - this._smoothTarget.y) * factor;
            this._smoothTarget.z += (raw.target.z - this._smoothTarget.z) * factor;
        }

        return {
            position: { ...this._smoothPos },
            target: { ...this._smoothTarget },
            cutIndex: idx,
            cut,
            justCut,
        };
    }
}
