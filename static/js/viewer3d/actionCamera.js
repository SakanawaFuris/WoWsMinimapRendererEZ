import {
    ACTION_CAM_SHOT_WEIGHT,
    ACTION_CAM_TORPEDO_WEIGHT,
    ACTION_CAM_FRAG_WEIGHT,
    ACTION_CAM_WINDOW_SECONDS,
    ACTION_CAM_SMOOTHING_TAU,
    ACTION_CAM_IDLE_TARGET,
} from './constants.js';
import { lowerBoundIndex } from './playback.js';

// 戦闘強度スコアの重み付け材料は shots / torpedoes / frags の発生位置を使う。
// evt_damage_maps（累積ダメージマップ）はダメージ種別ごとのdict[vehicle_id, (count, damage)]という
// 集計構造で、tick単位の空間座標を持たずtimeline_export.pyでも未出力のため、今回のスコアには含めない
// （計画書の技術メモに記載の「材料」候補の一つだが、位置情報が無く重心計算に使えないための簡略化）。

/**
 * timeline中のtime付近（過去ACTION_CAM_WINDOW_SECONDS秒）の戦闘イベントから
 * 重み付き重心を計算する。イベントが無ければnullを返す。
 */
function computeHotspot(timeline, time) {
    const ticks = timeline.ticks;
    if (ticks.length === 0) return null;

    const targetT = timeline.minT + Math.min(Math.max(time, 0), timeline.duration);
    const windowStart = targetT - ACTION_CAM_WINDOW_SECONDS;
    const startIdx = lowerBoundIndex(ticks, windowStart);

    let sx = 0;
    let sy = 0;
    let totalWeight = 0;

    for (let i = startIdx; i < ticks.length; i++) {
        const tick = ticks[i];
        if (tick.t > targetT) break;

        for (const s of tick.shots) {
            const mx = (s.origin[0] + s.destination[0]) / 2;
            const my = (s.origin[1] + s.destination[1]) / 2;
            sx += mx * ACTION_CAM_SHOT_WEIGHT;
            sy += my * ACTION_CAM_SHOT_WEIGHT;
            totalWeight += ACTION_CAM_SHOT_WEIGHT;
        }
        for (const tp of tick.torpedoes) {
            sx += tp.origin[0] * ACTION_CAM_TORPEDO_WEIGHT;
            sy += tp.origin[1] * ACTION_CAM_TORPEDO_WEIGHT;
            totalWeight += ACTION_CAM_TORPEDO_WEIGHT;
        }
        for (const f of tick.frags) {
            const vehicle = tick.vehicles.find((v) => v.id === f.killed_id);
            if (!vehicle) continue;
            sx += vehicle.x * ACTION_CAM_FRAG_WEIGHT;
            sy += vehicle.y * ACTION_CAM_FRAG_WEIGHT;
            totalWeight += ACTION_CAM_FRAG_WEIGHT;
        }
    }

    if (totalWeight <= 0) return null;
    return { x: sx / totalWeight, y: sy / totalWeight };
}

/**
 * OrbitControlsのtargetを戦闘の重心へ滑らかに追従させるコントローラ。
 * カメラの位置・ズームはOrbitControlsに任せ、注視点だけを動かす（ユーザー操作を奪わない）。
 */
export class ActionCameraController {
    constructor() {
        this.current = { x: ACTION_CAM_IDLE_TARGET.x, y: ACTION_CAM_IDLE_TARGET.y };
    }

    /**
     * delta: 前フレームからの経過秒数。mode: 'overview' | 'action'
     */
    update(timeline, time, delta, mode) {
        const goal = mode === 'action' ? computeHotspot(timeline, time) : null;
        const targetPoint = goal || ACTION_CAM_IDLE_TARGET;

        const factor = 1 - Math.exp(-delta / ACTION_CAM_SMOOTHING_TAU);
        this.current.x += (targetPoint.x - this.current.x) * factor;
        this.current.y += (targetPoint.y - this.current.y) * factor;

        // シーン座標: sceneX = worldX, sceneZ = -worldY（terrain/ships と同じ規約）
        return { x: this.current.x, z: -this.current.y };
    }
}
