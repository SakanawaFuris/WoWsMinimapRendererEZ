import * as THREE from '../vendor/three/three.module.min.js';
import {
    RELATION_COLORS,
    SPECIES_DIMS,
    SPECIES_ABBR,
    SPECIES_BADGE_COLOR,
    BAND_COLOR,
    BAND_WIDTH_FACTOR,
    BAND_HEIGHT_FACTOR,
    BAND_LENGTH_RATIO,
    GHOST_COLOR,
    GHOST_OPACITY,
    SHIP_SCALE,
    SHIP_DYNAMIC_SCALE_ENABLED,
    SHIP_DYNAMIC_SCALE_REF_DISTANCE,
    SHIP_DYNAMIC_SCALE_MAX,
    LABEL_SCALE,
    LABEL_Y_OFFSET,
    HPBAR_WIDTH,
    HPBAR_HEIGHT,
    HPBAR_Y_OFFSET,
    HPBAR_BORDER_COLOR,
} from './constants.js';

const DEFAULT_DIMS = SPECIES_DIMS.Cruiser;

function box(w, h, d, x, y, z, material) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    return mesh;
}

/**
 * 2D多角形(points: [[x,y], ...]、yは艦首方向がプラス)を厚みthicknessで押し出した
 * 平板メッシュを作る。y座標がそのままローカル-Zにマップされるので、艦首を+yに置けば
 * updateShipTransformのyaw規約（ローカル前方=-Z）と自然に一致する。
 * 押し出し方向(深さ)はローカルYになり、板はy=0(喫水線)からy=thicknessまでの厚みを持つ。
 */
function extrudeFlatShape(points, thickness, material) {
    const shape = new THREE.Shape();
    shape.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) {
        shape.lineTo(points[i][0], points[i][1]);
    }
    shape.closePath();
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
    geometry.rotateX(-Math.PI / 2);
    return new THREE.Mesh(geometry, material);
}

// 艦種ごとにWoWSのミニマップ艦種マーカー（renderer/resources/ship_icons/配下のアイコン、
// 実ピクセルを解析して輪郭を再現）を模した平板形状にする。上から見たときの見分けやすさを
// 2Dアイコンそのものに合わせることで、艦種識別を確実にする狙い。
// ローカル座標では船首が -Z を向く（updateShipTransformのyaw規約と対応）。

// 駆逐艦: 先端から一直線に末端幅まで広がるシンプルな三角形
function buildDestroyer(dims, material) {
    const group = new THREE.Group();
    const halfW = dims.width * 0.5;
    const halfL = dims.length * 0.5;
    const thickness = dims.height * 0.35;
    const points = [
        [0, halfL],
        [halfW, -halfL],
        [-halfW, -halfL],
    ];
    group.add(extrudeFlatShape(points, thickness, material));
    return group;
}

// 喫水線塗装のような黒い帯をcount本、船体に巻く。船体から浮かせた別パーツにすると
// 「浮いた箱」に見えるとのフィードバックだったため、高さは船体とほぼ同じ
// （BAND_HEIGHT_FACTOR分だけZファイティング回避のためわずかに高い）にし、
// 幅もBAND_WIDTH_FACTOR分だけごくわずかに広げるに留め、暗い色の別マテリアルで
// 「塗装されている」ように見せる（船体色は引き続き陣営色のまま）。
// bowBaseLocalZ/bodyLengthはローカルZ座標系（extrudeFlatShapeと同じ、艦首=-Z）で渡すこと。
// bandMaterialは呼び出し側で艦ごとに新規生成したものを渡すこと（以前は全艦で1つの
// マテリアルを共有しており、ある艦の不透明度変更が他の全艦の帯にも反映される
// バグがあった。ゴーストマーカー実装で艦ごとの色/不透明度制御が必要になり発覚・修正）。
function addPaintBands(group, dims, hullThickness, bowBaseLocalZ, bodyLength, count, bandMaterial) {
    const bandWidth = dims.width * BAND_WIDTH_FACTOR;
    const bandThickness = hullThickness * BAND_HEIGHT_FACTOR;
    const bandLength = dims.length * BAND_LENGTH_RATIO;
    for (let i = 0; i < count; i++) {
        const t = (i + 1) / (count + 1);
        const z = bowBaseLocalZ + bodyLength * t;
        group.add(box(bandWidth, bandThickness, bandLength, 0, bandThickness * 0.5, z, bandMaterial));
    }
}

// 巡洋艦: 先端の三角柱＋矩形の船体（アイコンの艦首/船体の分割構成を再現）＋黒い帯1本
function buildCruiser(dims, material) {
    const group = new THREE.Group();
    const halfW = dims.width * 0.5;
    const halfL = dims.length * 0.5;
    const hullThickness = dims.height * 0.4;
    const bowLength = dims.length * 0.32;
    // bowBackShapeY: extrudeFlatShape用の2D形状座標（艦首方向が+Y）。
    // bowBaseLocalZ: 同じ位置をローカルZ座標（艦首方向が-Z）で表したもの＝-bowBackShapeY。
    // box()は形状座標系の変換を経由しないため、ローカルZは必ずこちらを使うこと
    // （以前ここでbowBackShapeYをそのままローカルZとして使ってしまい、船体ボックスが
    // 艦首側に丸ごとずれて三角形の艦首と重なり、見た目上「艦首が消えた」バグがあった）。
    const bowBackShapeY = halfL - bowLength;
    const bowBaseLocalZ = -bowBackShapeY;
    const bodyLength = dims.length - bowLength;

    const bowPoints = [
        [0, halfL],
        [halfW, bowBackShapeY],
        [-halfW, bowBackShapeY],
    ];
    group.add(extrudeFlatShape(bowPoints, hullThickness, material));
    group.add(box(dims.width, hullThickness, bodyLength,
        0, hullThickness * 0.5, bowBaseLocalZ + bodyLength * 0.5, material));

    const bandMaterial = new THREE.MeshStandardMaterial({ color: BAND_COLOR, roughness: 0.8, metalness: 0 });
    addPaintBands(group, dims, hullThickness, bowBaseLocalZ, bodyLength, 1, bandMaterial);
    group.userData.bandMaterial = bandMaterial;
    return group;
}

// 戦艦: 巡洋艦とほぼ同じ幅（わずかに幅広）の三角柱＋矩形の船体＋黒い帯2本
// （帯の本数の違いで巡洋艦との判別をつける）
function buildBattleship(dims, material) {
    const group = new THREE.Group();
    const halfW = dims.width * 0.5;
    const halfL = dims.length * 0.5;
    const hullThickness = dims.height * 0.45;
    const bowLength = dims.length * 0.3;
    const bowBackShapeY = halfL - bowLength;
    const bowBaseLocalZ = -bowBackShapeY;
    const bodyLength = dims.length - bowLength;

    const bowPoints = [
        [0, halfL],
        [halfW, bowBackShapeY],
        [-halfW, bowBackShapeY],
    ];
    group.add(extrudeFlatShape(bowPoints, hullThickness, material));
    group.add(box(dims.width, hullThickness, bodyLength,
        0, hullThickness * 0.5, bowBaseLocalZ + bodyLength * 0.5, material));

    const bandMaterial = new THREE.MeshStandardMaterial({ color: BAND_COLOR, roughness: 0.8, metalness: 0 });
    addPaintBands(group, dims, hullThickness, bowBaseLocalZ, bodyLength, 2, bandMaterial);
    group.userData.bandMaterial = bandMaterial;
    return group;
}

// 空母: 艦首寄りの短い三角形（艦橋/アイランド）＋その後方に中央で分かれた2本の矩形（飛行甲板）
function buildAirCarrier(dims, material) {
    const group = new THREE.Group();
    const halfW = dims.width * 0.5;
    const halfL = dims.length * 0.5;
    const thickness = dims.height * 0.3;

    const islandBackY = halfL - dims.length * 0.35;
    const islandPoints = [
        [0, halfL],
        [halfW * 0.9, islandBackY],
        [-halfW * 0.9, islandBackY],
    ];
    group.add(extrudeFlatShape(islandPoints, thickness, material));

    const deckFrontY = islandBackY - dims.length * 0.05;
    const deckBackY = -halfL;
    const gap = halfW * 0.18;
    const rightDeckPoints = [
        [halfW, deckFrontY], [halfW, deckBackY], [gap, deckBackY], [gap, deckFrontY],
    ];
    const leftDeckPoints = [
        [-gap, deckFrontY], [-gap, deckBackY], [-halfW, deckBackY], [-halfW, deckFrontY],
    ];
    group.add(extrudeFlatShape(rightDeckPoints, thickness, material));
    group.add(extrudeFlatShape(leftDeckPoints, thickness, material));
    return group;
}

// 潜水艦: 駆逐艦よりずんぐりした短い三角形の船体＋隙間を空けた後方の旗（矩形）
function buildSubmarine(dims, material) {
    const group = new THREE.Group();
    const halfW = dims.width * 0.5;
    const halfL = dims.length * 0.5;
    const thickness = dims.height * 0.3;

    const bodyBackY = halfL - dims.length * 0.65;
    const bodyPoints = [
        [0, halfL],
        [halfW, bodyBackY],
        [-halfW, bodyBackY],
    ];
    group.add(extrudeFlatShape(bodyPoints, thickness, material));

    const flagFrontY = bodyBackY - dims.length * 0.12;
    const flagBackY = -halfL;
    // 旗の幅は三角形の一番太いところ（船体の最大幅）と同じにする
    const flagPoints = [
        [halfW, flagFrontY], [halfW, flagBackY],
        [-halfW, flagBackY], [-halfW, flagFrontY],
    ];
    group.add(extrudeFlatShape(flagPoints, thickness, material));
    return group;
}

const SPECIES_BUILDERS = {
    Destroyer: buildDestroyer,
    Cruiser: buildCruiser,
    Battleship: buildBattleship,
    AirCarrier: buildAirCarrier,
    Submarine: buildSubmarine,
};

export const DEFAULT_DISPLAY_OPTIONS = { badge: true, playerName: true, shipName: true, hpGauge: true };

// 艦種バッジ／プレイヤー名／艦名を、visibilityで有効な項目だけ横に並べて1枚のcanvasに描く。
// 非表示の項目は幅ごと詰めるので空白ができない。
function drawLabelCanvas(species, playerName, shipName, visibility) {
    const abbr = SPECIES_ABBR[species] || '??';
    const badgeColor = SPECIES_BADGE_COLOR[species] || '#9e9e9e';
    const fontSpec = '26px sans-serif';
    const boldFontSpec = 'bold 26px sans-serif';

    const measure = document.createElement('canvas').getContext('2d');
    const segments = [];
    if (visibility.badge) {
        measure.font = boldFontSpec;
        segments.push({
            type: 'badge',
            text: abbr,
            width: Math.ceil(measure.measureText(abbr).width) + 14,
            color: badgeColor,
        });
    }
    if (visibility.playerName && playerName) {
        measure.font = fontSpec;
        segments.push({
            type: 'text',
            text: playerName,
            width: Math.ceil(measure.measureText(playerName).width) + 12,
        });
    }
    if (visibility.shipName && shipName) {
        measure.font = fontSpec;
        segments.push({
            type: 'text',
            text: shipName,
            width: Math.ceil(measure.measureText(shipName).width) + 12,
        });
    }

    const canvas = document.createElement('canvas');
    if (segments.length === 0) {
        canvas.width = 1;
        canvas.height = 1;
        return canvas;
    }

    canvas.width = segments.reduce((sum, s) => sum + s.width, 0);
    canvas.height = 36;
    const ctx = canvas.getContext('2d');
    ctx.textBaseline = 'middle';

    let x = 0;
    for (const seg of segments) {
        if (seg.type === 'badge') {
            ctx.fillStyle = seg.color;
            ctx.fillRect(x, 0, seg.width, canvas.height);
            ctx.fillStyle = '#0a0a0a';
            ctx.font = boldFontSpec;
            ctx.textAlign = 'center';
            ctx.fillText(seg.text, x + seg.width / 2, canvas.height / 2 + 1);
        } else {
            ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
            ctx.fillRect(x, 0, seg.width, canvas.height);
            ctx.fillStyle = '#ffffff';
            ctx.font = fontSpec;
            ctx.textAlign = 'left';
            ctx.fillText(seg.text, x + 6, canvas.height / 2 + 1);
        }
        x += seg.width;
    }
    return canvas;
}

/**
 * 艦種略称の色付きバッジ／プレイヤー名／艦名を、それぞれ個別に表示・非表示にできる
 * ラベルSpriteを作る。SHIP_SCALE=1（実寸相当）では艦体の形状だけで艦種を見分けるのが
 * 難しいため、距離・スケールに依存しないビルボードラベル側で艦種を判別できるようにする。
 * 戻り値のsetContent(visibility)で表示項目を切り替えられる（毎フレームではなく、
 * ユーザーがチェックボックスを操作した時だけ呼ぶ想定）。
 */
function makeLabelSprite(species, playerName, shipName, visibility) {
    const canvas = drawLabelCanvas(species, playerName, shipName, visibility);
    const texture = new THREE.CanvasTexture(canvas);
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(material);
    const aspect = canvas.width / canvas.height;
    sprite.scale.set(LABEL_SCALE * aspect, LABEL_SCALE, 1);
    sprite.renderOrder = 998;
    sprite.visible = canvas.width > 1;

    function setContent(newVisibility) {
        const newCanvas = drawLabelCanvas(species, playerName, shipName, newVisibility);
        sprite.material.map.dispose();
        sprite.material.map = new THREE.CanvasTexture(newCanvas);
        sprite.material.needsUpdate = true;
        const newAspect = newCanvas.width / newCanvas.height;
        sprite.scale.set(LABEL_SCALE * newAspect, LABEL_SCALE, 1);
        sprite.visible = newCanvas.width > 1;
    }

    return { sprite, setContent };
}

function makeHpBarSprite() {
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 14;
    const ctx = canvas.getContext('2d');
    const texture = new THREE.CanvasTexture(canvas);
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(HPBAR_WIDTH, HPBAR_HEIGHT, 1);
    sprite.renderOrder = 999;

    let lastKey = null;
    // fraction: 現在HPの割合(0〜1)。healableFraction: 応急修理班を使った場合に
    // 回復できる分まで含めた割合(0〜1、fraction以上)。省略時はfractionと同じ
    // （回復可能量なし）として扱う。
    function setHealth(fraction, healableFraction) {
        const f = Math.max(0, Math.min(1, fraction));
        const hf = Math.max(f, Math.min(1, healableFraction ?? f));
        const step = Math.round(f * 20);
        const healStep = Math.round(hf * 20);
        const key = step * 100 + healStep;
        if (key === lastKey) return;
        lastKey = key;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = 'rgba(20, 20, 20, 0.9)';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        // 応急修理班で回復可能な範囲をグレーで示す（2Dレンダラーのregenバーと同じ考え方）
        if (hf > f) {
            ctx.fillStyle = 'rgba(200, 200, 200, 0.85)';
            ctx.fillRect(2, 2, Math.max(0, (canvas.width - 4) * hf), canvas.height - 4);
        }
        const color = f > 0.5 ? '#5cd65c' : f > 0.2 ? '#e8c94c' : '#e85c4c';
        ctx.fillStyle = color;
        ctx.fillRect(2, 2, Math.max(0, (canvas.width - 4) * f), canvas.height - 4);
        // 視認性向上のため縁取りを追加（背景が海/地形と近い色でも境界が分かるように）
        ctx.strokeStyle = HPBAR_BORDER_COLOR;
        ctx.lineWidth = 2;
        ctx.strokeRect(1, 1, canvas.width - 2, canvas.height - 2);
        texture.needsUpdate = true;
    }
    setHealth(1, 1);
    return { sprite, setHealth };
}

/**
 * 艦種別の識別可能な3Dオブジェクト＋艦名ラベル＋HPバーを持つ艦を作る。
 * displayOptionsは{badge, playerName, shipName, hpGauge}のbool（省略時は全表示）。
 * 戻り値のgroup.userDataにsetHealth(fraction)・setDisplayOptions(options)・
 * hullGroup（動的スケール対象）を格納する。
 */
export function createShipMesh(species, relation, playerName, shipName, displayOptions) {
    const dims = SPECIES_DIMS[species] || DEFAULT_DIMS;
    const color = RELATION_COLORS[String(relation)] ?? 0xffffff;
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.1 });

    const builder = SPECIES_BUILDERS[species] || buildCruiser;
    const hullGroup = builder(dims, material);
    hullGroup.scale.setScalar(SHIP_SCALE);

    const group = new THREE.Group();
    group.add(hullGroup);

    const options = displayOptions || DEFAULT_DISPLAY_OPTIONS;

    const { sprite: label, setContent: setLabelVisibility } = makeLabelSprite(
        species, playerName, shipName, options
    );
    label.position.set(0, LABEL_Y_OFFSET, 0);
    group.add(label);

    const { sprite: hpSprite, setHealth } = makeHpBarSprite();
    hpSprite.position.set(0, HPBAR_Y_OFFSET, 0);
    hpSprite.visible = options.hpGauge;
    group.add(hpSprite);

    function setDisplayOptions(newOptions) {
        setLabelVisibility(newOptions);
        hpSprite.visible = newOptions.hpGauge;
    }

    // 生存中だが未検知（＝最終目撃位置に固定表示中）の艦は、白っぽい「ゴースト」色に
    // 塗り替えて分かりやすくする。船体本体のmaterialに加え、巡洋艦/戦艦の帯マテリアル
    // （艦ごとに個別生成したもの、他艦とは共有していない）も同じ扱いにする。
    function setGhostMode(isGhost) {
        material.color.setHex(isGhost ? GHOST_COLOR : color);
        material.opacity = isGhost ? GHOST_OPACITY : 1;
        material.transparent = isGhost;
        const bandMaterial = hullGroup.userData.bandMaterial;
        if (bandMaterial) {
            bandMaterial.color.setHex(isGhost ? GHOST_COLOR : BAND_COLOR);
            bandMaterial.opacity = isGhost ? GHOST_OPACITY : 1;
            bandMaterial.transparent = isGhost;
        }
    }

    group.userData.hullGroup = hullGroup;
    group.userData.setHealth = setHealth;
    group.userData.setDisplayOptions = setDisplayOptions;
    group.userData.setGhostMode = setGhostMode;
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
