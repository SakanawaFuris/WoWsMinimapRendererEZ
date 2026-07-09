import * as THREE from '../vendor/three/three.module.min.js';
import {
    RELATION_COLORS,
    SHOT_ARC_HEIGHT_RATIO,
    SHOT_COLOR_BY_TYPE,
    SHOT_FALLBACK_COLOR,
    SHOT_POOL_SIZE,
    SHOT_HEAD_RADIUS,
    SHOT_TRAIL_RADIUS,
    SHOT_TRAIL_SAMPLE_SECONDS,
    TORPEDO_POOL_SIZE,
    TORPEDO_FALLBACK_COLOR,
    TORPEDO_RADIUS,
    TORPEDO_LENGTH,
    TORPEDO_TRAIL_LENGTH,
    TORPEDO_TRAIL_RADIUS,
    SMOKE_POOL_SIZE,
    SMOKE_COLOR,
    SMOKE_OPACITY,
    SMOKE_DOME_HEIGHT,
    FRAG_POOL_SIZE,
    FRAG_DURATION_SECONDS,
    FRAG_MAX_RADIUS,
    FRAG_COLOR,
} from './constants.js';

function lerp(a, b, t) {
    return a + (b - a) * t;
}

function relationColor(relationById, ownerId) {
    const relation = relationById.get(ownerId);
    if (relation === undefined) return null;
    return RELATION_COLORS[String(relation)];
}

function createPool(scene, size, factory) {
    const items = [];
    for (let i = 0; i < size; i++) {
        const obj = factory();
        obj.visible = false;
        scene.add(obj);
        items.push(obj);
    }
    return items;
}

// THREE.Line は WebGL1のANGLE/D3Dバックエンドでlinewidthが1px固定になり事実上見えないため、
// 軌跡は実体のある円柱メッシュ（既定でY軸方向に単位長さ）を2点間に引き伸ばして表現する。
const UP = new THREE.Vector3(0, 1, 0);
const _from = new THREE.Vector3();
const _to = new THREE.Vector3();
const _dir = new THREE.Vector3();

function pointTrailMesh(mesh, fromX, fromY, fromZ, toX, toY, toZ) {
    _from.set(fromX, fromY, fromZ);
    _to.set(toX, toY, toZ);
    _dir.subVectors(_to, _from);
    const length = _dir.length();
    if (length < 0.01) {
        mesh.visible = false;
        return;
    }
    mesh.visible = true;
    mesh.position.copy(_from).addScaledVector(_dir, 0.5);
    mesh.scale.set(1, length, 1);
    mesh.quaternion.setFromUnitVectors(UP, _dir.normalize());
}

// ---- 砲弾: origin -> destination を t_time で放物線補間して光跡を描く ----
// 実データはorigin/destination/t_timeの直線移動のみを持つため、
// 見た目の演出としてsin弧の高さを距離に応じて加算する（実弾道ではなく視覚効果）。

function shotScenePosition(shot, elapsed) {
    const tt = Math.max(0.001, shot.t_time);
    const t = Math.min(1, Math.max(0, elapsed / tt));
    const [ox, oy] = shot.origin;
    const [dx, dy] = shot.destination;
    const x = lerp(ox, dx, t);
    const y = lerp(oy, dy, t);
    const dist = Math.hypot(dx - ox, dy - oy);
    const height = Math.sin(Math.PI * t) * dist * SHOT_ARC_HEIGHT_RATIO;
    return { x, y: height, z: -y };
}

function buildShotItem() {
    const group = new THREE.Group();
    const head = new THREE.Mesh(
        new THREE.SphereGeometry(SHOT_HEAD_RADIUS, 8, 8),
        new THREE.MeshBasicMaterial({ color: SHOT_FALLBACK_COLOR })
    );
    group.add(head);

    const trail = new THREE.Mesh(
        new THREE.CylinderGeometry(SHOT_TRAIL_RADIUS, SHOT_TRAIL_RADIUS, 1, 6, 1, true),
        new THREE.MeshBasicMaterial({ color: SHOT_FALLBACK_COLOR, transparent: true, opacity: 0.85 })
    );
    group.add(trail);

    group.userData = { head, trail };
    return group;
}

function updateShots(pool, shots) {
    for (let i = 0; i < pool.length; i++) {
        const item = pool[i];
        const shot = shots[i];
        if (!shot) {
            item.visible = false;
            continue;
        }
        item.visible = true;
        const cur = shotScenePosition(shot, shot.elapsed);
        const prev = shotScenePosition(shot, Math.max(0, shot.elapsed - SHOT_TRAIL_SAMPLE_SECONDS));
        const { head, trail } = item.userData;
        head.position.set(cur.x, cur.y, cur.z);
        pointTrailMesh(trail, prev.x, prev.y, prev.z, cur.x, cur.y, cur.z);

        // 陣営ではなく弾種(HE/AP/CS)で色分けする（2Dレンダラーの非チーム色モードと同じ配色）
        const colorValue = SHOT_COLOR_BY_TYPE[shot.shell_type] ?? SHOT_FALLBACK_COLOR;
        head.material.color.setHex(colorValue);
        trail.material.color.setHex(colorValue);
    }
}

// ---- 魚雷 ----
// mesh/trailはどちらも「グループ(item)は常に単位変換のまま」にして、子の位置・回転を
// そのままワールド座標として扱う（親の回転と子のローカル座標が混ざって計算が破綻するのを防ぐ）。

function buildTorpedoItem() {
    const group = new THREE.Group();
    // CapsuleGeometryは既定でローカルY軸方向に長軸を持つ。setFromUnitVectors(UP, dir)で
    // そのY軸を進行方向へ直接向けるので、姿勢計算はtrailと全く同じ考え方でよい
    const mesh = new THREE.Mesh(
        new THREE.CapsuleGeometry(TORPEDO_RADIUS, TORPEDO_LENGTH, 2, 8),
        new THREE.MeshBasicMaterial({ color: TORPEDO_FALLBACK_COLOR })
    );
    group.add(mesh);

    const trail = new THREE.Mesh(
        new THREE.CylinderGeometry(TORPEDO_TRAIL_RADIUS, TORPEDO_TRAIL_RADIUS, 1, 6, 1, true),
        new THREE.MeshBasicMaterial({ color: TORPEDO_FALLBACK_COLOR, transparent: true, opacity: 0.7 })
    );
    group.add(trail);

    group.userData = { mesh, trail };
    return group;
}

function updateTorpedoes(pool, torpedoes, relationById) {
    for (let i = 0; i < pool.length; i++) {
        const item = pool[i];
        const torpedo = torpedoes[i];
        if (!torpedo) {
            item.visible = false;
            continue;
        }
        item.visible = true;
        const x = torpedo.x;
        const y = -1.5;
        const z = -torpedo.y;
        const heading = torpedo.headingRad || 0;
        // ships.js/playback.jsと同じ導出: rotation.y=headingのローカル-Z方向 = (-sinθ, 0, -cosθ)
        const dirX = -Math.sin(heading);
        const dirZ = -Math.cos(heading);

        const { mesh, trail } = item.userData;
        mesh.position.set(x, y, z);
        mesh.quaternion.setFromUnitVectors(UP, _dir.set(dirX, 0, dirZ).normalize());

        pointTrailMesh(
            trail,
            x - dirX * TORPEDO_TRAIL_LENGTH, y, z - dirZ * TORPEDO_TRAIL_LENGTH,
            x, y, z
        );

        const colorValue = relationColor(relationById, torpedo.owner_id) ?? TORPEDO_FALLBACK_COLOR;
        mesh.material.color.setHex(colorValue);
        trail.material.color.setHex(colorValue);
    }
}

// ---- 煙幕 ----
// 2Dレンダラー(renderer/layers/smoke.py)はpoints配列の各点に同じ固定半径の円を1つずつ描く
// （軌跡に沿って同サイズの円が並ぶ、細長い煙の帯）。3Dでは平面の円ではなく、半透明の
// ドーム（球の上半分）で立体感を出す。プールは煙幕エンティティ単位ではなく点（ドーム）単位。

function buildSmokeItem() {
    // thetaを0〜PI/2に絞ることで球の上半分＝ドーム形状にする（底面はローカルY=0にある）
    const geometry = new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    const material = new THREE.MeshStandardMaterial({
        color: SMOKE_COLOR,
        transparent: true,
        opacity: SMOKE_OPACITY,
        depthWrite: false,
        roughness: 1,
        metalness: 0,
    });
    return new THREE.Mesh(geometry, material);
}

function updateSmokes(pool, smokes) {
    let idx = 0;
    for (const smoke of smokes) {
        if (!smoke.points || smoke.radius <= 0) continue;
        for (const p of smoke.points) {
            if (idx >= pool.length) break;
            const item = pool[idx++];
            item.visible = true;
            item.position.set(p[0], 1, -p[1]);
            item.scale.set(smoke.radius, SMOKE_DOME_HEIGHT, smoke.radius);
        }
    }
    for (; idx < pool.length; idx++) {
        pool[idx].visible = false;
    }
}

// ---- 撃沈エフェクト ----

function buildFragItem() {
    const geometry = new THREE.SphereGeometry(1, 12, 12);
    const material = new THREE.MeshBasicMaterial({
        color: FRAG_COLOR,
        transparent: true,
        opacity: 0.8,
        wireframe: true,
    });
    return new THREE.Mesh(geometry, material);
}

function updateFrags(pool, frags) {
    for (let i = 0; i < pool.length; i++) {
        const item = pool[i];
        const frag = frags[i];
        if (!frag || frag.x === null || frag.y === null) {
            item.visible = false;
            continue;
        }
        item.visible = true;
        const progress = Math.min(1, frag.elapsed / FRAG_DURATION_SECONDS);
        const radius = 4 + progress * FRAG_MAX_RADIUS;
        item.position.set(frag.x, 6, -frag.y);
        item.scale.set(radius, radius, radius);
        item.material.opacity = 0.8 * (1 - progress);
    }
}

export class EffectsManager {
    constructor(scene, relationById) {
        this.relationById = relationById;
        this.shotPool = createPool(scene, SHOT_POOL_SIZE, buildShotItem);
        this.torpedoPool = createPool(scene, TORPEDO_POOL_SIZE, buildTorpedoItem);
        this.smokePool = createPool(scene, SMOKE_POOL_SIZE, buildSmokeItem);
        this.fragPool = createPool(scene, FRAG_POOL_SIZE, buildFragItem);
    }

    update(activeEvents) {
        updateShots(this.shotPool, activeEvents.shots);
        updateTorpedoes(this.torpedoPool, activeEvents.torpedoes, this.relationById);
        updateSmokes(this.smokePool, activeEvents.smokes);
        updateFrags(this.fragPool, activeEvents.frags);
    }
}
