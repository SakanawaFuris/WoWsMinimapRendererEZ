// 2Dレンダラー（renderer/const.py COLORS_NORMAL）と同じ配色を使用
export const RELATION_COLORS = {
    '-1': 0xffffff, // self
    '0': 0x4ce8aa,  // ally
    '1': 0xfe4d2a,  // enemy
};

// 生存中だが未検知（＝現在の実座標を表示すべきでない）艦は、最終目撃位置に固定した
// 「ゴーストマーカー」として表示する（実ゲームクライアントのミニマップの挙動を再現。
// 2Dレンダラー本体は未検知になった瞬間に艦を消す実装だったため、これは2D側からの
// 移植ではなく3D独自の新規実装）。白に近い色は自艦（relation=-1、白）と紛らわしいとの
// フィードバックにより、はっきり区別できる灰色にした
export const GHOST_COLOR = 0x808080;
export const GHOST_OPACITY = 0.35;

// 艦種別の簡易寸法（メートル）。艦種アイコン（ship_icons/）の実ピクセルを解析すると
// 幅:長さがおよそ0.5:1と、実寸の艦影（0.15〜0.35程度）よりかなり幅広に誇張されている
// ことが判明した。「駆逐艦が細すぎる」というフィードバックを受け、アイコンの比率に
// 近づけて幅を拡張した（AirCarrierは評判が良かったため元の比率のまま）。
// 巡洋艦と戦艦は「太さの違いはなし、もしくは戦艦がわずかに大きい程度」という
// フィードバックにより、幅をほぼ同じ（戦艦がわずかに広い）にした
export const SPECIES_DIMS = {
    Destroyer: { width: 10, height: 6, length: 20 },
    Cruiser: { width: 13, height: 8, length: 26 },
    Battleship: { width: 14, height: 11, length: 32 },
    AirCarrier: { width: 12, height: 9, length: 34 },
    Submarine: { width: 9, height: 4, length: 18 },
};

export const OFFMAP_SENTINEL_X = -2500;
export const OFFMAP_SENTINEL_Y = -2500;

// ---- Phase 2-A: 見た目調整パラメータ（ふりすフィードバック対応、要チューニング） ----

// 背景と海面の色分離（背景をより暗く、海面をより青く）
// 前回のSEA_COLOR(0x1c7aa8、G成分がB成分に近くティール/緑がかって見える)を
// 「緑っぽくて汚い」とフィードバックがあったため、G成分を大きく落とした
// はっきりした藍色(インディゴ)寄りの青に再選定した
export const BACKGROUND_COLOR = 0x02070c;
export const SEA_COLOR = 0x1a4fa0;
export const SEA_OPACITY = 0.92;
export const SEA_GRID_LINE_COLOR = 'rgba(150, 195, 255, 0.45)';
export const SEA_GRID_CELL_METERS = 100; // グリッド線の間隔（m）

// 島の視認性: 艦を実寸ベース(SHIP_SCALE=1)に縮小したのに合わせて、
// 相対的に大きく見えすぎないよう高さの誇張も控えめにした
export const LAND_HEIGHT = 60;
export const LAND_COLOR_LOW = 0x4a5a34;  // 海際
export const LAND_COLOR_HIGH = 0x8a7a55; // 頂上（見た目のメリハリ用）
// 地形メッシュは陸地マスクの陸地率(0=純水域〜1=完全な陸地)を頂点色に反映しているが、
// 純水域(ratio=0)がそのままLAND_COLOR_LOW(緑)になっていたため、海面の透過/重なり越しに
// 緑がにじんで見える一因になっていた。ratio<=この閾値の範囲はSEA_COLORへブレンドする
export const LAND_COLOR_WATER_BLEND_RATIO = 0.15;

// 全体的な明るさ
export const AMBIENT_LIGHT_INTENSITY = 1.1;
export const SUN_LIGHT_INTENSITY = 1.6;
export const HEMI_LIGHT_INTENSITY = 0.5;

// 巡洋艦/戦艦の識別帯（喫水線塗装のような黒い帯を船体に巻く）。船体から浮かせた別パーツ
// にすると「浮いた箱」に見えるとのフィードバックだったため、高さは船体とほぼ同じ
// （Zファイティング回避のためBAND_HEIGHT_FACTORぶんだけわずかに高い）にし、
// 幅もBAND_WIDTH_FACTOR分だけごくわずかに広げるに留め、暗い色で塗装のように見せる
export const BAND_COLOR = 0x1c1c1c;
export const BAND_WIDTH_FACTOR = 1.05;
export const BAND_HEIGHT_FACTOR = 1.02;
export const BAND_LENGTH_RATIO = 0.06; // 艦の全長に対する帯の太さ(長さ方向)の比率

// 艦の表示スケール。5.5倍→3.0倍でもまだ大きいとのフィードバックのため、
// 艦種の見分けやすさより「まず実寸に近い1倍を基準に見てみる」方針に転換した
export const SHIP_SCALE = 1.0;
// カメラ距離に応じた動的スケール（遠いほど少し大きく見せて視認性を保つ）。
// 基準を1倍にしたため、変動幅も控えめにして「1倍基準」から大きく外れないようにする
export const SHIP_DYNAMIC_SCALE_ENABLED = true;
export const SHIP_DYNAMIC_SCALE_REF_DISTANCE = 1000; // この距離でSHIP_SCALE=基準
export const SHIP_DYNAMIC_SCALE_MAX = 1.3; // 基準に対する最大倍率

// 艦名/艦種ラベル
// SHIP_SCALE=1にしたことで艦体の形状差だけでは艦種判別が難しくなったため、
// ラベルに艦種略称＋色付きバッジを付けて距離・スケールに依存しない判別手段にする
// （Spriteは常にカメラを向くビルボードなので、艦体が小さくても文字は読める）
export const LABEL_SCALE = 26;
export const LABEL_Y_OFFSET = 34;
export const SPECIES_ABBR = {
    Destroyer: 'DD',
    Cruiser: 'CA',
    Battleship: 'BB',
    AirCarrier: 'CV',
    Submarine: 'SS',
};
export const SPECIES_BADGE_COLOR = {
    Destroyer: '#ffb74d',
    Cruiser: '#64b5f6',
    Battleship: '#e57373',
    AirCarrier: '#ba68c8',
    Submarine: '#90a4ae',
};
// HPバーは艦名ラベル(34)のすぐ下ではなく船体のすぐ上に表示する（船体の厚みは3〜5程度）。
// 「名前とほぼ同じ位置でほとんど見えない」というフィードバックにより、ラベルから
// 明確に切り離して船体に乗っているように見せた。さらに「小さすぎる」とのフィードバックで
// 長さを5倍・太さを2倍に拡大した
export const HPBAR_WIDTH = 110;
export const HPBAR_HEIGHT = 6;
export const HPBAR_Y_OFFSET = 7.5;
export const HPBAR_BORDER_COLOR = 'rgba(255, 255, 255, 0.9)';

// 再生速度の選択肢
export const PLAYBACK_SPEEDS = [0.5, 1, 2, 4, 8, 16];

// ---- Phase 2-B: 演出パラメータ ----

// 砲弾（放物線の誇張具合。実際の弾道データはorigin/destination/t_timeの直線のみのため
// 見た目の演出として progress に応じたsin弧を高さに加算する）
// 色は陣営ではなく弾種(HE/AP/CS)で分ける（2Dレンダラーのrenderer/layers/shot.py
// SHELL_COLORSと同じ配色）。timeline_export.pyがprojectiles.jsonから解決した
// shell_typeフィールドを使う
export const SHOT_ARC_HEIGHT_RATIO = 0.12; // 距離に対する頂点の高さ比率
export const SHOT_COLOR_BY_TYPE = {
    HE: 0xf7a72f,
    AP: 0xdedede,
    CS: 0xff3030,
    UNKNOWN: 0xb4dcff,
};
export const SHOT_FALLBACK_COLOR = SHOT_COLOR_BY_TYPE.UNKNOWN;
// 実データ（18人乱戦、SHOT_LOOKBACK_SECONDS=20窓）で同時飛翔弾が80発に達する瞬間を
// 確認したため、余裕を持たせたプールサイズにする
export const SHOT_POOL_SIZE = 160;
export const SHOT_LOOKBACK_SECONDS = 20; // 砲弾の最大飛翔時間を十分カバーする探索窓
// 砲弾/魚雷が見えにくいとのフィードバックがあったため、頭部を大きく＋軌跡を
// 「線(THREE.Line)」ではなく実体のあるメッシュ(円柱)にする。THREE.Lineは
// WebGL1のANGLE/D3Dバックエンドではlinewidthが1px固定になり、事実上見えないため
export const SHOT_HEAD_RADIUS = 6;
export const SHOT_TRAIL_RADIUS = 2.2;
export const SHOT_TRAIL_SAMPLE_SECONDS = 0.6; // 軌跡として遡って表示する秒数

// 実データで同時に外挿描画される魚雷が最大49本に達したため余裕を持たせる
export const TORPEDO_POOL_SIZE = 64;
export const TORPEDO_FALLBACK_COLOR = 0xfff07a;
// 実データを調査した結果、魚雷は発射(検出)されたtickに一度だけ出現し、以降は
// 2Dレンダラー側がyaw/speed_bwから自前で毎tick位置を外挿している（生データには
// 位置の再送が無い）ことが判明した。3D側も同様にyaw/speed_bwから直線運動を
// 外挿する。命中/消滅タイミングが分からないため見た目上の寿命で打ち切る。
export const TORPEDO_MAX_LIFETIME_SECONDS = 60;
export const TORPEDO_RADIUS = 2.5;
export const TORPEDO_LENGTH = 10;
export const TORPEDO_TRAIL_LENGTH = 24; // 進行方向後方に伸ばす航跡の長さ(m)
export const TORPEDO_TRAIL_RADIUS = 1.4;

// 煙幕は2Dレンダラーと同じく「軌跡上の各点に固定半径の円（3DではドームMesh）を1つずつ」
// 描く方式。SMOKE_POOL_SIZEは煙幕エンティティ数ではなく点（ドーム）の総数の上限
// （実データで同時最大3エンティティ・合計17点を観測したため余裕を持たせた）
export const SMOKE_POOL_SIZE = 60;
export const SMOKE_COLOR = 0xcfd8dc;
export const SMOKE_OPACITY = 0.45;
// ドームの高さは煙幕の半径に比例させず、地形（島）の高さを基準にした絶対値にする
// （「もっと大げさでいい、地形の高さの30%程度」というフィードバックで変更）
export const SMOKE_DOME_HEIGHT = LAND_HEIGHT * 0.3;
export const SMOKE_LOOKBACK_SECONDS = 3;

export const FRAG_POOL_SIZE = 12;
export const FRAG_DURATION_SECONDS = 2.5;
export const FRAG_MAX_RADIUS = 60;
export const FRAG_COLOR = 0xff5522;

// アクションカメラ
export const ACTION_CAM_SHOT_WEIGHT = 1;
export const ACTION_CAM_TORPEDO_WEIGHT = 1.5;
export const ACTION_CAM_FRAG_WEIGHT = 6;
export const ACTION_CAM_WINDOW_SECONDS = 6;
export const ACTION_CAM_SMOOTHING_TAU = 1.4; // 秒。大きいほど滑らかだが追従が遅い
export const ACTION_CAM_IDLE_TARGET = { x: 0, y: 0 }; // ホットスポットが無い時の追従先（マップ中心）
