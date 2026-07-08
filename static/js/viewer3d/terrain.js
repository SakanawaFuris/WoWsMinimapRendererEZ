import * as THREE from '../vendor/three/three.module.min.js';
import {
    LAND_HEIGHT,
    LAND_COLOR_LOW,
    LAND_COLOR_HIGH,
    LAND_COLOR_WATER_BLEND_RATIO,
    SEA_COLOR,
    SEA_OPACITY,
    SEA_GRID_LINE_COLOR,
    SEA_GRID_CELL_METERS,
} from './constants.js';

// minimap.png はアルファ0=海、255=島（timeline_export.pyのメタで確認済みの
// px = round(x * scaling + size/2), py = round(-y * scaling + size/2) 変換を使う）
const LAND_COLOR_LOW_C = new THREE.Color(LAND_COLOR_LOW);
const LAND_COLOR_HIGH_C = new THREE.Color(LAND_COLOR_HIGH);
const SEA_COLOR_C = new THREE.Color(SEA_COLOR);

// 陸地率(ratio)から頂点色を決める。0付近(純水域)はSEA_COLORへ、
// LAND_COLOR_WATER_BLEND_RATIOを超えたら通常の低地/高地グラデーションにする
function landVertexColor(ratio) {
    if (ratio <= LAND_COLOR_WATER_BLEND_RATIO) {
        const t = ratio / LAND_COLOR_WATER_BLEND_RATIO;
        return SEA_COLOR_C.clone().lerp(LAND_COLOR_LOW_C, t);
    }
    const t = (ratio - LAND_COLOR_WATER_BLEND_RATIO) / (1 - LAND_COLOR_WATER_BLEND_RATIO);
    return LAND_COLOR_LOW_C.clone().lerp(LAND_COLOR_HIGH_C, t);
}

function extractAlpha(image, size) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, size, size);
    return ctx.getImageData(0, 0, size, size).data;
}

function sampleAlpha(alphaData, size, px, py) {
    const x = Math.min(size - 1, Math.max(0, px));
    const y = Math.min(size - 1, Math.max(0, py));
    return alphaData[(y * size + x) * 4 + 3];
}

// 島の輪郭付近をなだらかにする簡易ぼかし（隣接サンプルの陸地率で高さを重み付け）
function landRatioAround(alphaData, size, px, py, radius) {
    let hits = 0;
    let total = 0;
    for (let dy = -radius; dy <= radius; dy += radius) {
        for (let dx = -radius; dx <= radius; dx += radius) {
            total++;
            if (sampleAlpha(alphaData, size, px + dx, py + dy) > 10) hits++;
        }
    }
    return hits / total;
}

function buildSeaGridTexture() {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    // 背景を不透明の白で塗りつぶす。THREE.jsのmap_fragmentシェーダは
    // diffuseColor *= texelColor をRGBだけでなくAlphaにも適用するため、
    // 背景を透明(alpha=0)のままにするとSEA_COLOR/SEA_OPACITYがほぼ全域で
    // 0倍されて消え、下に重なるlandMeshの水域頂点色（緑）が透けて見えてしまう
    // 不具合があった（実機で「海が緑っぽい」と報告されたのはこれが原因）。
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = SEA_GRID_LINE_COLOR;
    ctx.lineWidth = 2;
    const step = size / 8;
    for (let i = 0; i <= 8; i++) {
        const p = i * step;
        ctx.beginPath();
        ctx.moveTo(p, 0);
        ctx.lineTo(p, size);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, p);
        ctx.lineTo(size, p);
        ctx.stroke();
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    return texture;
}

/**
 * minimap.png の島マスクからハイトフィールド地形を作る。
 * ワールド座標(x, y)はシーン座標(x, -y)に対応させる（terrain/ships/cameraで共通の規約）。
 */
export function buildTerrain(image, meta) {
    const { minimap_size, minimap_space_size, minimap_scaling } = meta;
    const alphaData = extractAlpha(image, minimap_size);
    const segments = 160;
    const half = minimap_space_size / 2;
    const pxRadius = Math.max(1, Math.round(minimap_scaling * (minimap_space_size / segments) * 0.5));

    const positions = [];
    const colors = [];
    const indices = [];

    for (let j = 0; j <= segments; j++) {
        const worldY = -half + (j / segments) * minimap_space_size;
        for (let i = 0; i <= segments; i++) {
            const worldX = -half + (i / segments) * minimap_space_size;
            const px = Math.round(worldX * minimap_scaling + minimap_size / 2);
            const py = Math.round(-worldY * minimap_scaling + minimap_size / 2);
            const ratio = landRatioAround(alphaData, minimap_size, px, py, pxRadius);
            const height = ratio * LAND_HEIGHT;

            positions.push(worldX, height, -worldY);
            const color = landVertexColor(ratio);
            colors.push(color.r, color.g, color.b);
        }
    }

    for (let j = 0; j < segments; j++) {
        for (let i = 0; i < segments; i++) {
            const a = j * (segments + 1) + i;
            const b = a + 1;
            const c = a + segments + 1;
            const d = c + 1;
            // 元の巻き順(a,c,b / b,c,d)は法線が下(-Y)を向き、上空カメラから見ると
            // 背面カリングで島が消える不具合があった。巻き順を反転して法線を+Yに揃える
            indices.push(a, b, c, b, d, c);
        }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const landMesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({
            vertexColors: true,
            roughness: 0.95,
            metalness: 0,
            side: THREE.DoubleSide,
        })
    );

    const gridTexture = buildSeaGridTexture();
    const repeats = Math.max(1, Math.round(minimap_space_size / SEA_GRID_CELL_METERS));
    gridTexture.repeat.set(repeats, repeats);

    const seaGeometry = new THREE.PlaneGeometry(minimap_space_size, minimap_space_size);
    seaGeometry.rotateX(-Math.PI / 2);
    const seaMesh = new THREE.Mesh(
        seaGeometry,
        new THREE.MeshStandardMaterial({
            color: SEA_COLOR,
            map: gridTexture,
            transparent: true,
            opacity: SEA_OPACITY,
            roughness: 0.25,
            metalness: 0.15,
            side: THREE.DoubleSide,
        })
    );

    const group = new THREE.Group();
    group.add(landMesh);
    group.add(seaMesh);
    return group;
}
