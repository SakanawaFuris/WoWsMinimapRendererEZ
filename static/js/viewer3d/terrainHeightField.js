// minimap.png の島マスクから地形の高さを問い合わせるための共通ロジック。
// terrain.js（見た目のメッシュ生成）とcinematicCamera.js（島による視界遮蔽の回避）の
// 両方から同じ高さ計算を使うことで、「メッシュ上は島なのにカメラ判定では海」といった
// 食い違いが起きないようにする（両者が別々に高さ計算を実装すると容易にズレるため）。
import { LAND_HEIGHT } from './constants.js';

function extractAlpha(image, size) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, size, size);
    return ctx.getImageData(0, 0, size, size).data;
}

function sampleAlphaAt(alphaData, size, px, py) {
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
            if (sampleAlphaAt(alphaData, size, px + dx, py + dy) > 10) hits++;
        }
    }
    return hits / total;
}

export class TerrainHeightField {
    constructor(image, meta, segments = 160) {
        this.size = meta.minimap_size;
        this.scaling = meta.minimap_scaling;
        this.spaceSize = meta.minimap_space_size;
        this.alphaData = extractAlpha(image, this.size);
        // terrain.jsのメッシュ分割(segments)と同程度の平滑化半径にすることで、
        // 見た目のメッシュ形状と高さ判定のズレを抑える
        this.pxRadius = Math.max(1, Math.round(this.scaling * (this.spaceSize / segments) * 0.5));
    }

    /**
     * ワールド座標(worldX, worldY)における陸地率(0=純水域〜1=完全な陸地)を返す。
     * terrain.jsは頂点色のグラデーションにこの値をそのまま使う。
     */
    ratioAt(worldX, worldY) {
        const px = Math.round(worldX * this.scaling + this.size / 2);
        const py = Math.round(-worldY * this.scaling + this.size / 2);
        return landRatioAround(this.alphaData, this.size, px, py, this.pxRadius);
    }

    /**
     * ワールド座標(worldX, worldY)における地形の高さ(m)を返す(0=海面)。
     */
    heightAt(worldX, worldY) {
        return this.ratioAt(worldX, worldY) * LAND_HEIGHT;
    }
}
