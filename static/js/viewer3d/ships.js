import * as THREE from '../vendor/three/three.module.min.js';
import {
    RELATION_COLORS,
    SPECIES_DIMS,
    SPECIES_ABBR,
    SPECIES_BADGE_COLOR,
    SHIP_SCALE,
    SHIP_DYNAMIC_SCALE_ENABLED,
    SHIP_DYNAMIC_SCALE_REF_DISTANCE,
    SHIP_DYNAMIC_SCALE_MAX,
    LABEL_SCALE,
    LABEL_Y_OFFSET,
    HPBAR_WIDTH,
    HPBAR_HEIGHT,
    HPBAR_Y_OFFSET,
} from './constants.js';

const DEFAULT_DIMS = SPECIES_DIMS.Cruiser;

function box(w, h, d, x, y, z, material) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    return mesh;
}

function cylinder(radiusTop, radiusBottom, h, x, y, z, material) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radiusTop, radiusBottom, h, 12), material);
    mesh.position.set(x, y, z);
    return mesh;
}

// 艦種ごとに上から見て判別できるシルエットにする（艦種識別対策）。
// ローカル座標では船首が -Z を向く（updateShipTransformのyaw規約と対応）。

function buildDestroyer(dims, material) {
    const group = new THREE.Group();
    const hullH = dims.height * 0.6;
    group.add(box(dims.width * 0.7, hullH, dims.length * 0.92, 0, hullH / 2, 0, material));
    group.add(cylinder(dims.width * 0.14, dims.width * 0.18, dims.height * 1.1,
        0, hullH + dims.height * 0.55, dims.length * 0.05, material));
    group.add(box(dims.width * 0.4, dims.height * 0.5, dims.length * 0.12,
        0, hullH + dims.height * 0.25, dims.length * 0.28, material));
    const bowLength = dims.length * 0.3;
    const bow = new THREE.Mesh(new THREE.ConeGeometry(dims.width * 0.4, bowLength, 4), material);
    bow.rotation.x = -Math.PI / 2;
    bow.rotation.y = Math.PI / 4;
    bow.position.set(0, hullH / 2, -(dims.length / 2 + bowLength / 2 - dims.length * 0.05));
    group.add(bow);
    return group;
}

function buildCruiser(dims, material) {
    const group = new THREE.Group();
    const hullH = dims.height * 0.75;
    group.add(box(dims.width * 0.85, hullH, dims.length * 0.94, 0, hullH / 2, 0, material));
    group.add(box(dims.width * 0.45, dims.height * 0.6, dims.length * 0.18,
        0, hullH + dims.height * 0.3, dims.length * 0.05, material));
    group.add(cylinder(dims.width * 0.16, dims.width * 0.2, dims.height * 1.2,
        -dims.width * 0.05, hullH + dims.height * 0.6, dims.length * 0.18, material));
    group.add(cylinder(dims.width * 0.16, dims.width * 0.2, dims.height * 1.2,
        dims.width * 0.05, hullH + dims.height * 0.6, dims.length * 0.4, material));
    group.add(box(dims.width * 0.35, dims.height * 0.35, dims.length * 0.15,
        0, hullH + dims.height * 0.18, -dims.length * 0.32, material));
    group.add(box(dims.width * 0.3, dims.height * 0.3, dims.length * 0.12,
        0, hullH + dims.height * 0.15, dims.length * 0.38, material));
    return group;
}

function buildBattleship(dims, material) {
    const group = new THREE.Group();
    const hullH = dims.height * 0.85;
    group.add(box(dims.width, hullH, dims.length * 0.95, 0, hullH / 2, 0, material));
    group.add(box(dims.width * 0.55, dims.height * 0.9, dims.length * 0.2,
        0, hullH + dims.height * 0.45, dims.length * 0.02, material));
    // 主砲塔（艦首2基・艦尾1基、大型化して視認しやすくする）
    group.add(box(dims.width * 0.4, dims.height * 0.35, dims.length * 0.14,
        0, hullH + dims.height * 0.18, -dims.length * 0.36, material));
    group.add(box(dims.width * 0.4, dims.height * 0.45, dims.length * 0.14,
        0, hullH + dims.height * 0.28, -dims.length * 0.22, material));
    group.add(box(dims.width * 0.4, dims.height * 0.35, dims.length * 0.14,
        0, hullH + dims.height * 0.18, dims.length * 0.34, material));
    group.add(cylinder(dims.width * 0.18, dims.width * 0.22, dims.height * 1.1,
        0, hullH + dims.height * 0.6, dims.length * 0.2, material));
    return group;
}

function buildAirCarrier(dims, material) {
    const group = new THREE.Group();
    const hullH = dims.height * 0.5;
    // 甲板全体を平らな長方形にして艦種を明確に分離する（主砲塔なし）
    group.add(box(dims.width, hullH, dims.length, 0, hullH / 2, 0, material));
    group.add(box(dims.width * 0.98, dims.height * 0.12, dims.length * 0.98,
        0, hullH + dims.height * 0.06, 0, material));
    // 艦橋（アイランド）を右舷側にオフセットして配置
    group.add(box(dims.width * 0.14, dims.height * 0.9, dims.length * 0.18,
        dims.width * 0.36, hullH + dims.height * 0.5, dims.length * 0.05, material));
    return group;
}

function buildSubmarine(dims, material) {
    const group = new THREE.Group();
    const hullH = dims.height * 0.55;
    const hull = new THREE.Mesh(
        new THREE.CylinderGeometry(dims.width * 0.42, dims.width * 0.42, dims.length * 0.85, 10),
        material
    );
    hull.rotation.x = Math.PI / 2;
    hull.position.set(0, hullH, 0);
    group.add(hull);
    group.add(box(dims.width * 0.3, dims.height * 0.6, dims.length * 0.12,
        0, hullH + dims.height * 0.4, dims.length * 0.02, material));
    return group;
}

const SPECIES_BUILDERS = {
    Destroyer: buildDestroyer,
    Cruiser: buildCruiser,
    Battleship: buildBattleship,
    AirCarrier: buildAirCarrier,
    Submarine: buildSubmarine,
};

/**
 * 艦種略称の色付きバッジ＋艦名を1枚のSpriteにまとめたラベルを作る。
 * SHIP_SCALE=1（実寸相当）では艦体の形状だけで艦種を見分けるのが難しいため、
 * 距離・スケールに依存しないビルボードラベル側で艦種を判別できるようにする。
 */
function makeLabelSprite(species, name) {
    const abbr = SPECIES_ABBR[species] || '??';
    const badgeColor = SPECIES_BADGE_COLOR[species] || '#9e9e9e';
    const text = name || species;
    const fontSpec = '26px sans-serif';
    const boldFontSpec = 'bold 26px sans-serif';

    const canvas = document.createElement('canvas');
    let ctx = canvas.getContext('2d');
    ctx.font = boldFontSpec;
    const abbrWidth = Math.ceil(ctx.measureText(abbr).width) + 14;
    ctx.font = fontSpec;
    const nameWidth = Math.ceil(ctx.measureText(text).width) + 12;

    canvas.width = abbrWidth + nameWidth;
    canvas.height = 36;
    ctx = canvas.getContext('2d');
    ctx.textBaseline = 'middle';

    ctx.fillStyle = badgeColor;
    ctx.fillRect(0, 0, abbrWidth, canvas.height);
    ctx.fillStyle = '#0a0a0a';
    ctx.font = boldFontSpec;
    ctx.textAlign = 'center';
    ctx.fillText(abbr, abbrWidth / 2, canvas.height / 2 + 1);

    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(abbrWidth, 0, nameWidth, canvas.height);
    ctx.fillStyle = '#ffffff';
    ctx.font = fontSpec;
    ctx.textAlign = 'left';
    ctx.fillText(text, abbrWidth + 6, canvas.height / 2 + 1);

    const texture = new THREE.CanvasTexture(canvas);
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(material);
    const aspect = canvas.width / canvas.height;
    sprite.scale.set(LABEL_SCALE * aspect, LABEL_SCALE, 1);
    sprite.renderOrder = 998;
    return sprite;
}

function makeHpBarSprite() {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 8;
    const ctx = canvas.getContext('2d');
    const texture = new THREE.CanvasTexture(canvas);
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(HPBAR_WIDTH, HPBAR_HEIGHT, 1);
    sprite.renderOrder = 999;

    let lastStep = null;
    function setHealth(fraction) {
        const f = Math.max(0, Math.min(1, fraction));
        const step = Math.round(f * 20);
        if (step === lastStep) return;
        lastStep = step;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = 'rgba(20, 20, 20, 0.85)';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        const color = f > 0.5 ? '#5cd65c' : f > 0.2 ? '#e8c94c' : '#e85c4c';
        ctx.fillStyle = color;
        ctx.fillRect(1, 1, Math.max(0, (canvas.width - 2) * f), canvas.height - 2);
        texture.needsUpdate = true;
    }
    setHealth(1);
    return { sprite, setHealth };
}

/**
 * 艦種別の識別可能な3Dオブジェクト＋艦名ラベル＋HPバーを持つ艦を作る。
 * 戻り値のgroup.userDataにsetHealth(fraction)とhullGroup（動的スケール対象）を格納する。
 */
export function createShipMesh(species, relation, name) {
    const dims = SPECIES_DIMS[species] || DEFAULT_DIMS;
    const color = RELATION_COLORS[String(relation)] ?? 0xffffff;
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.1 });

    const builder = SPECIES_BUILDERS[species] || buildCruiser;
    const hullGroup = builder(dims, material);
    hullGroup.scale.setScalar(SHIP_SCALE);

    const group = new THREE.Group();
    group.add(hullGroup);

    const label = makeLabelSprite(species, name);
    label.position.set(0, LABEL_Y_OFFSET, 0);
    group.add(label);

    const { sprite: hpSprite, setHealth } = makeHpBarSprite();
    hpSprite.position.set(0, HPBAR_Y_OFFSET, 0);
    group.add(hpSprite);

    group.userData.hullGroup = hullGroup;
    group.userData.setHealth = setHealth;
    return group;
}

/**
 * ワールド座標(x, y)・yaw(度)から艦のシーン変換を更新する。
 * yawは「0度=+Y方向、90度=+X方向」の方位角（timeline_export.pyの実データで検証済み）。
 * シーン座標はterrain.jsと同じ規約(sceneX = x, sceneZ = -y)を使うため、
 * ローカル前方(-Z)をこの方位に向けるにはrotation.y = -yaw(ラジアン)にする。
 */
export function updateShipTransform(mesh, x, y, yawDeg) {
    mesh.position.set(x, 0, -y);
    mesh.rotation.y = THREE.MathUtils.degToRad(-yawDeg);
}

/**
 * カメラ距離に応じて艦体（hullGroupのみ）を追加拡大する。ラベル/HPバーは対象外。
 */
export function updateShipScale(mesh, camera) {
    const hullGroup = mesh.userData.hullGroup;
    if (!hullGroup) return;
    if (!SHIP_DYNAMIC_SCALE_ENABLED) {
        hullGroup.scale.setScalar(SHIP_SCALE);
        return;
    }
    const distance = camera.position.distanceTo(mesh.position);
    const factor = Math.min(
        SHIP_DYNAMIC_SCALE_MAX,
        Math.max(1, distance / SHIP_DYNAMIC_SCALE_REF_DISTANCE)
    );
    hullGroup.scale.setScalar(SHIP_SCALE * factor);
}
