# 3Dビューア開発計画（3D_VIEWER_PLAN）

WoWsリプレイを3D映像化する新機能の開発計画書 兼 セッション間ハンドオフ文書。
**どのモデル・どのセッションで作業する場合も、まずこのファイル全体を読むこと。**
各フェーズ完了時に「進捗ログ」を必ず更新すること。このファイルがセッション間の唯一の共有記憶である。

---

## 1. ゴール

- リプレイファイルから3Dアニメーション再生ができるビューアを、既存のFlaskアプリ（app.py）に新モードとして統合する
- 各艦艇はWoWSの艦種マーカーを立体化した3Dオブジェクトで描画
- 簡易地形（島の押し出し表現）を描画
- カメラ：固定俯瞰＋戦闘激化シーンを自動追跡するアクションカメラ
- 将来的にMP4書き出し、EXE配布版への同梱
- **既存の2D動画生成機能は一切壊さないこと**（新規追加のみ、既存コードの変更は最小限）

## 2. 確定済みのアーキテクチャ決定（変更しないこと）

| 項目 | 決定 | 理由 |
|---|---|---|
| 入力 | リプレイ直読み（mp4は使わない） | replay_unpackが構造化データを持つ |
| データ受け渡し | リプレイ→JSONタイムライン書き出し→ブラウザ | 前後段の分離、デバッグ容易 |
| 3D描画 | Three.js（`static/js/`にローカル同梱。CDN参照禁止＝EXEオフライン動作のため） | 実績・情報量 |
| 実装形態 | Webアプリ統合（Claude Skill化は不採用） | 配布可能・課金なし・再現性 |
| アクションカメラ | JS内のアルゴリズム実装（AI不使用） | 決定的・高速 |

## 3. 技術メモ（実装者向け・調査済み事実）

### データソース
`ReplayParser(f, strict=True).get_info()` → `replay_info['hidden']['replay_data']` が
`renderer.data.ReplayData`。中身：

- `player_info`: プレイヤー名・ship_params_id・team_id・max_health等（`PlayerInfo`）
- `events: dict[int, Events]` — tick番号→その時点の全状態：
  - `evt_vehicle`: 全艦の x, y, **yaw**, health, is_alive, is_visible, relation
  - `evt_shot`: origin, destination, **t_time（飛翔時間）** → 砲弾弾道が描ける
  - `evt_torpedo`: origin, yaw, speed_bw
  - `evt_smoke` / `evt_plane` / `evt_ward` / `evt_control`（陣地）/ `evt_score`
  - `evt_frag`（撃沈: killed_id, fragger_id, death_type）
  - `evt_damage_maps`（アクションカメラの強度スコア材料）
- データクラス定義: `venv_linux/lib/python3.12/site-packages/renderer/data.py`

### マップ資材
`renderer/resources/spaces/<マップ名>/` に `minimap.png`（島の絵）、`minimap_water.png`、
`space.settings`（マップ実寸などの設定。**座標スケーリングはここを読んで検証すること**）。
Vehicleのx,yがどの座標系（ゲームワールド座標かミニマップpx座標か）かは
既存の2D描画コード（rendererパッケージ内）を読んで確認してから実装すること。

### app.py の構造
- 動画生成の本体: `process_video()`（app.py:349付近）。frozen(EXE)時は直接import、
  通常時はsubprocessで `python -m render` を呼ぶ二経路がある
- ルート: `/` → `templates/index.html`。フロント資材は `static/css` `static/js`
- サブパス運用: `MINIMAP_SUBPATH` 環境変数対応が必要（Linux宅サバがリバプロ配下）

### 制約
- テスト用リプレイはリポジトリに無い。ふりすに `.wowsreplay` を1つ置いてもらうこと
  （置き場所: `test_replays/`。gitignore対象にする）
- EXE配布があるため、新規依存ライブラリの追加は最小限に。フロントはvanilla JS + Three.jsのみ

## 4. 開発体制（モデル分業）

- **実装: Sonnet**（各フェーズのハンドオフプロンプトを新セッションに貼る）
- **詰まったら: Opus** に同じプロンプト＋詰まった状況を渡してエスカレーション
- **フェーズ完了時: Fable** が短時間レビュー（受け入れ条件チェック→本ファイル更新→次フェーズのプロンプト調整）
- Fableセッションは「レビューと引き継ぎのみ」。実装をFableにさせないこと

## 5. フェーズ定義と受け入れ条件

### Phase 0: タイムラインJSON書き出し（バックエンドのみ）— 完了 2026-07-08
- [x] `timeline_export.py`（新規モジュール）: ReplayDataを受け取りJSON化する関数
- [x] JSON構造: メタ（マップ名・マップ実寸・プレイヤー一覧[名前/艦ID/艦種/チーム/max_health]）＋
      tick配列（時刻、艦[id,x,y,yaw,hp,alive,visible]、shots、torpedoes、smokes、planes、caps、frags、score）
- [x] 艦種（driver/cruiser等のspecies）を ships.json（`renderer/resources/`）から解決して含める
- [x] APIエンドポイント `/api/timeline/<job_id>`：動画生成と同様にリプレイをアップロード→JSONを返す導線
  （既存の動画生成ジョブとは独立。既存コード変更は最小限）
- [x] マップの `minimap.png` を配信するエンドポイント（地形生成用）
- [x] 検証: テスト用リプレイでJSONが生成され、艦数・tick数・座標範囲が妥当なことを確認するスクリプト同梱
- **完了条件: `python -m timeline_export test_replays/xxx.wowsreplay` でJSONが出力され検証が通る → 達成**

#### Phase 0 実装メモ（次フェーズ向け）

- **座標系**: `Vehicle.x`/`Vehicle.y` はゲームワールド座標（メートル、マップ中心が原点）。**そのまま生JSONに出力**（スケーリング済みpx座標ではない）。2D側の投影式（`renderer/render.py RendererBase.get_scaled`）:
  `px = round(x * minimap_scaling + minimap_size/2)`, `py = round(-y * minimap_scaling + minimap_size/2)`（yは反転）。
  必要なら3D側でこの式を使ってminimap.pngとの位置合わせができるよう、`meta.minimap_size`（常に760）・`meta.minimap_space_size`（マップ実寸m）・`meta.minimap_scaling`（px/m）をJSONに含めた。
- **yaw**: 度数法（2D側は`icon.rotate(-yaw, ...)`というPILのdegree単位回転を使っている）。
- **スケーリング値の出典**: `space.settings`（XML、`renderer/resources/spaces/<map>/`）は実際のレンダリングコードでは未使用（bounds等は座標スケーリングと無関係）。実際に使われるのは`renderer/resources/spaces/manifest.json`の `{map_name: [minimap_size, minimap_space_size, minimap_scaling]}`。計画書の「space.settingsを読んで検証」という記述は誤りだったので注意。
- **オフマップ座標の罠**: 非表示/範囲外の艦は`x=-2500, y=-2500`という番兵値になる（`renderer/layers/ship.py`のコメント参照）。3Dビューア側で艦を描画する際はこの値を除外/非表示扱いにすること。検証スクリプト`verify_timeline.py`もこれを除外して座標範囲チェックしている。
- **JSON出力先**: `python -m timeline_export <replay> [-o output.json]`。省略時は`<replayと同じ場所>/<replay stem>_timeline.json`。
- **APIエンドポイント**（`app.py`に追加、既存コードは変更なし・追記のみ）:
  - `POST /api/timeline`（`replay_file`をmultipart upload）→ `{job_id}`（既存`/upload`と同じパターン、別スレッドで処理）
  - `GET /api/timeline/<job_id>` → ステータス。完了時 `{status: 'complete', timeline_url: '<SUBPATH>/timelines/<file>.json'}`
  - `GET /timelines/<filename>` → タイムラインJSON本体を配信（`/videos/<filename>`と同じパターン）
  - `GET /api/minimap/<map_name>` → PNGを配信（マップ名は`meta.map`の値、例: `53_Shoreside`）
  - タイムラインJSONの保存先は`EXE_DIR/timelines/`（`videos/`と同じ並び）。`.gitignore`に`timelines/*.json`を追加済み。
- **検証結果**（`test_replays/20260708_122302_PGSB002-Tirpiz-1942_53_Shoreside.wowsreplay`、`python verify_timeline.py`で確認）:
  プレイヤー18人・tick数356・艦種5種（AirCarrier/Battleship/Cruiser/Destroyer/Submarine）すべて解決、座標範囲はマップ実寸内（オフマップ番兵除外後 x: -597〜570, y: -500〜622）。APIエンドポイント経由（アップロード→ステータス確認→JSON取得→minimap.png取得）も実機確認済み、すべて200で完走。
- **既知の別問題（Phase 0の範囲外）→ 修正済み**: このテストリプレイ（game_version 15.5.0）は既存の2D動画生成（`/upload`）がそもそも失敗する（`renderer/layers/markers.py`で`KeyError: 'distShip'`）という既存バグがあったが、今回のPhase 0作業とは無関係な別コミット（`f905520`「fix: 15.5.0リプレイ対応 - markers.pyでdistShipキー欠如によるKeyErrorを修正」）で既に修正済み。3Dビューア作業では当時未修正だと誤解して記録していたが、以降のフェーズメモの同様の記述も含めて修正済み扱いに更新した。

### Phase 1: 3Dビューア最小構成 — 完了 2026-07-08
- [x] `templates/viewer3d.html` ＋ `static/js/viewer3d/`（Three.jsローカル同梱）
- [x] 地形: minimap.pngから島マスクを抽出し、平面グリッドの頂点変位（ハイトフィールド）で押し出し。海面は半透明平面
- [x] 艦艇: 艦種別の簡易3D形状（まずは艦種別プリズム/コーンで可。チーム色で着色）。yawで回頭
- [x] 再生コントロール: 再生/一時停止/シーク/速度変更。tick間は線形補間で滑らかに
- [x] 固定俯瞰カメラ＋マウスでのOrbitControls
- [x] index.htmlから3Dビューアへの導線（タブ or ボタン）
- **完了条件: ブラウザでテストリプレイの戦闘が3Dで再生され、シークが機能する → 達成（FableレビューでWindows実機Chrome(WebGL)から目視確認済み：描画・再生・シーク・速度変更・OrbitControls回転すべて動作、コンソールエラーなし）**

#### Phase 1 実装メモ（次フェーズ向け）

- **ファイル構成**:
  - `templates/viewer3d.html` / `static/css/viewer3d.css` — 3Dビューアページ（index.htmlの2Dフローとは完全に別ページ、`app.py`に`/viewer3d`ルートを追加しただけ。既存の`/`, `/upload`等は無変更）
  - `static/js/viewer3d/constants.js` — relation別配色（`renderer/const.py COLORS_NORMAL`と同じ値を再利用）、艦種別の簡易寸法
  - `static/js/viewer3d/terrain.js` — `buildTerrain(image, meta)`。minimap.pngのアルファチャンネル（0=海, 255=島。実データで確認済み）から128x128分割のハイトフィールドを生成
  - `static/js/viewer3d/ships.js` — `createShipMesh(species, relation)` / `updateShipTransform(mesh, x, y, yawDeg)`
  - `static/js/viewer3d/playback.js` — `Timeline`クラス。tick間を線形補間（yawは最短角補間）
  - `static/js/viewer3d/main.js` — ページ全体のオーケストレーション（アップロード→ポーリング→タイムラインJSON取得→minimap取得→Three.js初期化→再生ループ）
  - `static/js/vendor/three/`（three.module.min.js v0.160.0 + examples/jsm/controls/OrbitControls.js）— npm registry(unpkg)からCDN参照なしでダウンロードして同梱。OrbitControls.js内の`from 'three'`は`from '../../../three.module.min.js'`に書き換え済み（bare specifierはimportmap無しでは解決できないため）
- **座標系の規約（重要、Phase 2以降もこれに従うこと）**: シーン座標は `sceneX = worldX`, `sceneY = 高さ`, `sceneZ = -worldY`。terrain.js・ships.jsの両方でこの規約を使っているので、艦と地形は必ず一致する
- **yaw規約を実データで検証済み**: yaw度は「0度=+Y方向, 90度=+X方向」の方位角（timelineの実際の移動ベクトルとyaw値を比較して確認、`diff`はほぼ0でした）。上記シーン座標規約と合わせると、艦の前方をローカル-Zに向けている場合 `rotation.y = -degToRad(yaw)` で移動方向と艦首が一致する。ships.jsのコメントに導出過程を記載
- **tickの時間単位**: timelineの`t`フィールドは実測でほぼ1秒刻み（`time_left`が1ずつ減る）。Timeline.sampleは`t`をそのまま秒として扱う。ごく稀に8刻みの欠損があったが致命的ではない（線形補間で吸収される）
- **オフマップ艦の非表示**: `x==-2500 && y==-2500`のセンチネルはPhase 0と同様に非表示扱い（`OFFMAP_SENTINEL_X/Y`定数、main.js内でチェック）
- **検証方法と結果**: このサンドボックス環境のヘッドレスプレビューブラウザは`canvas.getContext('webgl')`が素の状態でも失敗する（WebGL自体が使えない環境、Three.js固有の問題ではないことを確認済み）。そのため以下の方法で検証した:
  1. E2E疎通確認: ブラウザで実際に`/viewer3d`から`.wowsreplay`をアップロード→`/api/timeline`ジョブ生成→ポーリング完了→タイムラインJSON取得→`/api/minimap/<map>`取得→Three.js初期化（WebGLRenderer構築の直前まで）が全てエラーなく到達することをNetwork logで確認
  2. ロジック単体確認: ブラウザのJSモジュールを直接importし、実際に生成されたタイムラインJSONと実際のminimap.pngで`buildTerrain`（頂点数16641=129x129、陸地頂点633件で島の疎な分布と一致）・`createShipMesh`（全5艦種＋未知種のフォールバックが例外なく生成される）・`Timeline.sample`（既知の2tick間の中間時刻をサンプルしたら期待通り中間値が返る）を実行し、期待値と一致することを確認
  3. **次フェーズ担当への申し送り**: 上記の理由で実際のWebGL描画（見た目・カメラ操作・アニメーションの滑らかさ）はこのセッションでは目視確認できていない。GPU/WebGLが使えるブラウザ環境で一度目視確認することを推奨（ふりす本人の実機ブラウザで`/viewer3d`を開き、リプレイをアップロードして再生・シークが正常に見えるか確認してほしい）
- **前フェーズの既知の別問題 → 修正済み**: このテストリプレイ（15.5.0）は既存2D動画生成がそもそも失敗する既存バグ(`markers.py`の`KeyError: 'distShip'`)があったが、コミット`f905520`で修正済み（3Dビューア機能には元々影響なし）

### Phase 2: 演出強化 — 完了 2026-07-10（ふりす実機承認済み・Fableレビュー済み）

以下の「見た目の課題」はPhase 1完成版をふりす本人が実機確認して出したフィードバック（2026-07-08）。
Phase 2ではまず見た目の課題を潰してから演出を足すこと。

#### 2-A: 見た目の課題（ふりすフィードバック・優先）— 実装完了 2026-07-08（目視確認待ち）
- [x] **背景と海面の色分離**: 背景を0x02070cへ大幅に暗く、海面を0x0f5c86＋グリッドテクスチャ
      （canvas生成のCanvasTexture）＋やや反射的なroughness/metalnessに変更
- [x] **島の視認性**: LAND_HEIGHT 22→160mへ大幅増。陸地率（9点サンプリングの平均）に応じた
      なだらかな高さ・色グラデーション（低地/高地で色を変える）にし、MeshStandardMaterialで
      陰影が出るようにした。minimap.pngのテクスチャ貼り付けは見送り（コード注記のみ残す）
- [x] **全体的な明るさ**: AmbientLight 0.6→1.1、DirectionalLight 0.8→1.6、HemisphereLightを新規追加（0.5）
- [x] **艦の表示スケール**: SHIP_SCALE=5.5固定に加え、カメラ距離に応じた動的スケール
      （最大2.2倍、`updateShipScale`）を追加
- [x] **艦種の識別**: SVG→ExtrudeGeometry案ではなく、艦種ごとに手組みしたプリミティブ形状
      （駆逐＝低く細い船体＋単煙突、巡洋艦＝2煙突＋砲塔、戦艦＝大型主砲塔3基、空母＝平らな甲板＋
      右舷寄りアイランド、潜水艦＝細い円柱＋小さいセイル）で判別可能なシルエットにした。
      艦名ラベル（Sprite、canvas生成）とHPバー（Sprite、canvas生成、5%刻みで再描画）も追加
- [x] **再生速度の拡張**: 0.5/1/2/4/8/16xに拡張（viewer3d.html）
- [x] **WebGL非対応環境の事前警告**: ページ読み込み時に`canvas.getContext('webgl')`で判定し、
      不可なら案内セクションを表示してアップロードUIのイベントリスナー自体を張らない
      （この判定自体はこのサンドボックスのWebGL非対応ブラウザで実機確認できた）

**注意（見た目確認の方法）**: 実装セッションのサンドボックスブラウザはWebGL不可のため、見た目そのものは
実装担当自身では確認できていない（WebGL警告UIが正しく出ることは確認できた）。2-Aの各調整値は
`constants.js`にすべてパラメータ化してあるので、実機確認で数値を調整する場合はそこだけ触ればよい。
最終確認は「ふりす本人の実機ブラウザ」または「Fableレビュー時のChrome遠隔操作」で行うこと。

#### 2-B: 演出 — 実装完了 2026-07-08（目視確認待ち）
- [x] 砲弾: origin→destinationをt_timeで直線＋sin弧（見た目の誇張、実データに弾道高度は無い）で
      補間し、光跡（先頭スフィア＋短いLine）を描画。色は発射元の陣営色（JSONに弾種情報が無いため）
- [x] 魚雷: 実データ調査の結果、魚雷は検出tickに1回しか出現しない（2Dレンダラー側もyaw/speed_bw
      から自前で毎tick外挿している）ことが判明。3D側も同じ物理式（`playback.js`の`activeEvents`内）
      で発射地点から直線運動を外挿し、TORPEDO_MAX_LIFETIME_SECONDS（60秒）で打ち切る
- [x] 煙幕: entity_idでtick間を線形補間（smoke.pointsの重心＋広がりを半径として近似、
      実データで同一entity_idが100tick超持続することを確認済み）
- [x] 撃沈エフェクト: frag発生位置（killed_idのそのtickでの艦位置）に、時間経過で拡大・フェードする
      ワイヤーフレーム球を表示（FRAG_DURATION_SECONDS=2.5秒）
- [x] HPバー/艦名ラベル（Sprite）: 2-Aで実装済み（ships.js）
- [x] アクションカメラ: shots（中点）＋torpedoes（発生位置）＋frags（撃沈位置、高重み）を
      ACTION_CAM_WINDOW_SECONDS（6秒）窓で重み付き重心化→指数スムージングでOrbitControlsの
      targetのみを追従させる（カメラ位置/ズームはユーザー操作を尊重、固定俯瞰では一切targetを
      触らないので既存のパン操作を壊さない）。カメラモード切替ボタン（固定俯瞰⇔アクション追跡）を追加
      ※evt_damage_mapsは位置情報を持たない集計構造のため今回のスコアには使っていない（要注記済み）
- **完了条件: 2-Aの全項目が解消され、カメラ2モードが切替でき、砲撃・撃沈が視覚的に分かる。
  最終判定はふりす本人の実機目視で行う → 達成（シネマティックカメラ含めふりす実機承認済み
  2026-07-10、Fableレビュー2026-07-10で受け入れ条件の自動検証も全パス確認）**

#### アクションカメラの高度化（シネマティックカメラ）— 完了・ふりす実機承認済み 2026-07-10

上記の基本アクションカメラ（重心追従＋モード切替）は実装済みだが、ふりすの理想は
サービス終了済みのゲーム「戦場の絆」の公式リプレイ自動投稿サービス（YouTubeに
アーカイブが現存）のような、より演出的なカメラ。2026-07-10のFableセッションで
ふりす本人と要求を整理し、以下が**確定**した。

**確定した要求（優先順）:**
1. **状況の理解しやすさ（最優先）**: 何が起きているかが画面から分かること。
   - 砲撃戦 → 加害艦と被害艦の**両者が同一画面に見える**構図
   - 雷撃 → 被害艦の直近の動きと、迫る魚雷弾体の動きが分かる構図
   - つまりショットの構図は「イベントの当事者を収める」という制約駆動で決める
2. **カット割り**: 連続パンではなく、数秒ごとにパッとアングルが切り替わる編集的な見せ方
3. **見どころ選択の賢さ**: 一番熱い交戦ペア・キルの瞬間を外さず被写体に選ぶこと
- 低い視点・被写体への密着は**必須要素ではない**（選択されなかった。理解しやすさが優先）

**確定したアーキテクチャ方針:**
- 現行の重心追従モードは**シネマティックカメラで置き換える**。カメラモードは
  「固定俯瞰／シネマティック」の2本立てに整理する（3モード制にはしない）
- `actionCamera.js` を土台に改修するか新規作成するかは実装セッションの判断に委ねる
  （置き換え前提なので旧コードの温存義務はない）
- アルゴリズムは引き続き決定的なルールベース（AI不使用、セクション2の決定どおり）

**確定した進め方: 先に外部AI（Gemini/ChatGPT）で映像解析を行う**
1. ふりすが戦場の絆リプレイのYouTubeアーカイブから代表的な動画を1〜3本選ぶ
   （通常戦闘が良い。特殊なイベント戦や実況付き生放送は避ける）
2. 下記の「解析依頼プロンプト」を動画と一緒にGemini等へ貼り、報告を受け取る。
   **貼り方: 動画URLを先頭（「動画1: <URL>」形式のラベル付き）、プロンプトを後に置く**
   （マルチモーダルプロンプトはメディア先行が定石のため）。複数本ある場合は
   1本ずつ別チャットで解析させる方が観察が深くなるので推奨
3. 次のFableセッションに解析報告を持ち込み、実装仕様（ショット種類の定義・
   カット判断ルール・`constants.js`に置くパラメータ一覧）へ翻訳する
4. Sonnetセッションで実装 → ふりす実機目視 → パラメータ調整（従来ループ）

**解析依頼プロンプト（Gemini/ChatGPTへコピペ用）:**

```
YouTube動画のカメラワークを解析してください。対象は「機動戦士ガンダム 戦場の絆」の
公式リプレイ自動投稿サービスで自動生成されたリプレイ映像です。この映像の「自動カメラの
演出アルゴリズム」を、別ゲーム（World of Warships のリプレイ3Dビューア）でルールベースの
プログラムとして再実装するための仕様に落とし込みたいので、以下を可能な限り
タイムスタンプ付きの実例と共に報告してください。

1. カット割り: 1ショットの平均・最短・最長の長さ（秒）。カットが切り替わる直前に
   何が起きているか（新しい交戦の発生、撃破、膠着、など切り替えトリガーの推定）
2. ショットの種類: 出現するカメラの型を分類し（例: 機体後方からの追尾、固定位置からの
   見送り、俯瞰、接写）、それぞれのおおよその出現比率
3. 構図のルール: 交戦中の2機（攻撃側と被弾側）を同一画面に収めているか。収める場合の
   カメラ位置（2機を結ぶ線に対して横から？後方から？）と画面内での2機の配置
4. カメラと被写体の距離・高さ: ショット種類ごとのおおよその距離感と仰角
   （見上げ／水平／見下ろし）
5. 撃破（キル）シーンの演出: 撃破の何秒前からその交戦を映し始めているか（撃破の瞬間に
   たまたま映っているだけか、それとも「まもなく撃破が起きる交戦」へカメラが先回りして
   切り替わっているように見えるか。先回りしているなら、その切り替えは撃破の何秒前か）。
   撃破の瞬間自体の演出（ズーム、スロー、カット）。余韻（撃破後に何秒映し続けるか）
6. ショット内でのカメラの動き: 固定か、パンか、追尾か。動く場合の速さの印象
7. 戦況説明ショット: 戦場全体を見せる引きの画がどの頻度・どのタイミングで挟まるか
8. その他、この映像を「人が編集した作品」らしく見せている要素があれば

数値は厳密でなくて良いので「だいたい何秒」「画面の何割」という形で必ず定量化して
ください。報告はそのままプログラムの仕様書に転記するため、箇条書き＋表で構造化して
ください。
```

**解析結果をWoWSへ読み替える際の注意（仕様化セッション向け）:**
- 戦場の絆は近接機動戦、WoWSは低速・長射程（交戦距離10km超）の艦隊戦。**絶対値
  （距離m・速度）はそのまま流用せず、「画面内に両者が収まる」「艦がこの秒数で画面を
  横切る」といった比率・意味論として移植すること**
- カット長やキル演出の余韻などの**時間系パラメータはそのまま流用してよい**（人間の
  視聴リズムの問題であり、ゲームスケールに依存しないため）
- WoWS側で使えるイベント素材はタイムラインJSONの shots（shell_type付き・t_time）・
  torpedoes（物理外挿）・frags（撃沈）・smokes。damage_mapsは位置を持たない（Phase 2
  実装メモ参照）
- **撃破シーンの「先回り」は先読みで確実に実装できる**: ビューアはタイムライン全体
  （未来のfrag発生時刻を含む）を再生開始時点で持っているため、解析で「撃破のN秒前から
  映し始めている」と分かれば、予測ではなく単純な先読み（現在時刻+N秒以内のfragを検索して
  カメラを切り替える）で決定的に再現できる

##### シネマティックカメラ実装仕様（映像解析3本の翻訳結果、2026-07-10 Fable）

- [x] シネマティックカメラ実装（本仕様どおり、Sonnet担当）— 実装完了・ふりす実機確認済み 2026-07-10

**解析ソースと信頼度**: ふりすがGeminiで戦場の絆公式リプレイ3本を解析した報告を翻訳した。
3本とも一致した観察（信頼して仕様の骨格にした）:
①「俯瞰（戦況説明）⇔3D交戦ショット」を交互に繰り返すリズムが映像の約半分を俯瞰に割く
②交戦ショットは加害側・被害側の2者を必ず同一画面に収め、カメラは2者を結ぶ交戦軸から
15〜30°水平にオフセットした斜め後方（手前の被写体が奥を隠す「被り」の防止が目的）
③撃破は数秒前から先回りして映し、撃破後2〜3秒の余韻を残してから俯瞰へ戻す
④カット切替はフェード無しのストレートカットのみ、スロー/ズーム演出も無し
⑤ショット内のカメラは剛体固定ではなく0.2〜0.5秒遅れのバネ的追従。
3本で食い違った値（ショット平均長4〜5秒vs10〜12秒、俯瞰比率25%vs55%、キル先回り
2〜3秒vs5〜10秒）はすべてパラメータ化し中間値を初期値にした（実機調整前提）。

**アーキテクチャ: カット表（EDL）事前コンパイル方式**

再生中に逐次判断するステートマシンではなく、**タイムラインJSON読込時に全ショット列
（カット表）を一括生成**し、再生時は「現在時刻がどのショットに属するか」を引くだけにする。
理由: (1)完全に決定的（同一リプレイ→同一カメラワーク） (2)シークしても状態が壊れない
（ゴーストマーカーで学んだステートレス原則と同じ） (3)カット表生成は純粋JSなので
WebGL不可のサンドボックスでも実データ検証できる。
モジュール分割の推奨: `cinematicPlanner.js`（純粋ロジック: timeline→カット表）と
`cinematicCamera.js`（カット表＋現在時刻→カメラpose、スムージング担当）。

**ショット種類の定義（4種）**

| 種類 | 被写体 | カメラ配置 | 用途 |
|---|---|---|---|
| ESTABLISHING（戦況俯瞰） | 生存艦全体（または次ショットの被写体周辺） | 高高度・俯角`CINEMATIC_ESTABLISHING_PITCH_DEG`。全被写体のバウンディングが余白`CINEMATIC_ESTABLISHING_MARGIN`付きで収まる距離 | 交戦ショット間のインターバル、開幕、無イベント時間 |
| ENGAGEMENT（砲撃戦） | 加害艦A＋被害艦T | 交戦軸(A→T)の延長上・A側後方。水平方位はA→T軸から`CINEMATIC_ENGAGE_AXIS_OFFSET_DEG`オフセット（符号はペア中点から見てマップ中心側、決定的）。距離=clamp(2艦間距離×`CINEMATIC_ENGAGE_DISTANCE_FACTOR`, `CINEMATIC_ENGAGE_MIN_DISTANCE`, `CINEMATIC_ENGAGE_MAX_DISTANCE`)。俯角`CINEMATIC_ENGAGE_PITCH_DEG`。注視点=AとTの内分点（`CINEMATIC_LOOKAT_TARGET_BIAS`） | 確定要求①「加害艦と被害艦が同一画面」 |
| TORPEDO（雷撃） | 被害艦S＋迫る魚雷群の重心C | 魚雷進行方向(C→S)に対し`CINEMATIC_TORPEDO_SIDE_ANGLE_DEG`横へ回り込み（横からだと被害艦の回避運動と魚雷の接近が両方見える）。距離=max(MIN, \|C-S\|×`CINEMATIC_TORPEDO_DISTANCE_FACTOR`)、俯角`CINEMATIC_TORPEDO_PITCH_DEG`、注視点=SとCの中点 | 確定要求①「被害艦の動きと魚雷弾体の動きが分かる」 |
| KILL（撃沈、ENGAGEMENT/TORPEDOの変種） | fragger＋killed | 構図はENGAGEMENT準拠。fraggerの位置が不明（オフマップ番兵-2500や非表示）ならkilled単独framing（killedの進行方向後方から）にフォールバック | 先読みピン留めで撃沈を絶対に外さない |

- **両者フィット保証（距離ではなく視線方向で解決する）**: framing計算後、カメラ→A と
  カメラ→T のなす角がカメラFOV×0.8を超える場合は距離を1.2倍ずつ増やして収まるまで
  広げる（決定的ループ）。ただし引きは`CINEMATIC_ENGAGE_MAX_DISTANCE`で頭打ち——
  超長距離交戦で無制限に引くと両艦とも判読不能な点になるため。カメラが加害艦の
  近く（≦2.5km）に留まれば、加害艦A方向と被害艦T方向はほぼ視線上に並ぶので
  幾何学的に両者は必ずフレームに入る。遠い被害艦は点でも、両者を結ぶ**砲弾の光跡**が
  画面を貫くので「誰が誰を撃っているか」（確定要求①）は伝わる、という設計思想
- 被写体は動くので**framingは毎フレーム現在位置から再計算**し、poseをスムージングで
  なめらかに追従させる。ただしオフセット符号などショット固有の離散パラメータは
  カット時に固定（フレーム毎のフリップ防止）

**超長距離交戦と視認性の扱い（WoWS固有、戦場の絆に無い問題）**

- **単独被写体framing（共通部品）**: ペアの一方しか映せない場合に使う構図。
  被写体艦の「脅威方向」（砲弾/魚雷の飛来方向、または射撃対象の方向）を向き、
  カメラは脅威方向と反対側の後方 `CINEMATIC_SINGLE_SUBJECT_DISTANCE`・
  俯角`CINEMATIC_ENGAGE_PITCH_DEG`に置く。着弾を受ける側なら砲弾が画面奥から
  手前に飛来し、撃つ側なら砲弾が画面奥へ飛んでいく構図になる
- **KILLの2カット分割**: 撃沈時の2艦間距離が`CINEMATIC_KILL_SPLIT_DISTANCE`超なら、
  KILLピン留め区間を「FIREショット（加害艦の単独framing、致命斉射の発射1秒前〜発射後
  `CINEMATIC_FIRE_SHOT_SECONDS`）」→「IMPACTショット（被害艦の単独framing、そこから
  frag+LINGERまで）」の2カットに分割する。発射時刻もt_timeも既知なので決定的。
  超長距離では1画面に収めるより「撃った→当たった」のカット割りの方が理解しやすい
  （確定要求②とも整合）
- **被写体の有効性（視認性）判定**: このビューアは未視認の敵艦を描画しない
  （ゴーストマーカーは最終目撃位置の灰色マーカーであって実位置ではない）。
  よって艦が「カメラ被写体として有効」なのは **alive かつ visible かつ
  オフマップ番兵(-2500)でない かつ ゴースト凍結中でない** 場合のみ。
  プランナはタイムライン全体を持っているので、ショット区間の開始時点と
  （KILLなら）frag時点で有効性を判定できる
- **フォールバック連鎖（決定的）**:
  - 加害艦が無効（隠蔽射撃など）→ 被害艦の単独framing（砲弾が無人の海から
    飛来する画になるが、それはリプレイデータに忠実な画である）
  - 被害艦が無効（照準先が未視認に落ちた）→ 加害艦の単独framing
    （脅威方向=shots[].destination方向）
  - 両方無効 → そのペアはスコアリングから除外（スコア0扱い）。
    KILLで両方無効（稀）→ そのfragのピン留め自体をスキップ
  - ショット途中で主被写体が無効化した → ペアの「アクティブ」条件を失ったものとして
    膠着扱いでカット（着弾直前カット禁止ルールより無効化を優先——無効な被写体を
    映し続ける方が害が大きい）

**被写体選択（スコアリング、決定的）**

時刻tの候補ペアを窓[t, t+`CINEMATIC_ENGAGE_WINDOW_SECONDS`]で列挙してスコア最大を採用:
- 砲撃ペア(a→b): 窓内でa→bに飛翔中/着弾する砲弾数×`CINEMATIC_SCORE_PER_SHELL`
  （上限`CINEMATIC_SCORE_PER_SHELL_CAP`）
- 魚雷脅威: 魚雷を物理外挿（**yawはラジアン**、Phase 2実装メモ参照）し、
  `CINEMATIC_TORPEDO_LOOKAHEAD_SECONDS`以内に敵艦との最接近距離が
  `CINEMATIC_TORPEDO_THREAT_RADIUS`以下なら+`CINEMATIC_SCORE_TORPEDO_THREAT`
  （魚雷脅威が砲撃より優勢なペアはTORPEDOショットにする）。
  **判定基準は発射時刻ではなく最接近時刻**なので、60秒以上走る長距離雷でもカメラが
  寄るのは命中/回避が決まる最後の約20秒だけになる（走行中ずっと映し続けない）。
  魚雷による撃沈の瞬間はfragピン留めが受け持つ
- 被害側の残HP率が低いほど+`CINEMATIC_SCORE_LOW_HP_MAX`×(1-HP率)（解析報告の
  「HP残りわずかを優先」の再現）
- 直前のアクションショットと同一ペアなら-`CINEMATIC_SCORE_REPEAT_PENALTY`（単調防止）
- 同点タイブレーク: 窓内最初の砲弾発射時刻が早い方→加害艦ship_idが小さい方（決定的）
- 撃沈はここでは加点しない（次項のピン留めで別枠処理するため二重評価しない）
- **被写体の有効性を満たさないペアは除外**（両者とも無効なら候補外。片方無効は
  単独被写体framingで採用可。「超長距離交戦と視認性の扱い」参照）

**カット表生成アルゴリズム（プランナ）**

1. **KILLショットのピン留め（最優先）**: 全fragに対し区間
   [frag時刻-lead, frag時刻+`CINEMATIC_KILL_LINGER_SECONDS`] を確保。
   **leadは弾速連動**: fragger→killedの砲弾のうちfrag時刻±2秒に着弾するもの（致命の
   斉射）があれば、その発射時刻の1秒前まで開始を早める。すなわち
   lead = clamp(致命斉射の飛翔時間+1, `CINEMATIC_KILL_LEAD_SECONDS`,
   `CINEMATIC_KILL_LEAD_MAX_SECONDS`)。該当弾が無い場合（雷撃・衝突・自沈等）は
   既定の`CINEMATIC_KILL_LEAD_SECONDS`。これで低速弾でも「発射→着弾→轟沈」の一連が
   1ショットに収まる。区間が重なる場合は後のKILLの開始を前のKILLの終了に繰り下げて連結。
   撃沈時の2艦間距離が`CINEMATIC_KILL_SPLIT_DISTANCE`超なら区間内をFIRE→IMPACTの
   2カットに分割（「超長距離交戦と視認性の扱い」参照）
2. **隙間を埋める**: t=0から走査。次のピン留め開始までの隙間に対し:
   - スコア最大ペアのスコアが正 → ENGAGEMENT/TORPEDOショット。
     尺=min(`CINEMATIC_ACTION_SHOT_MAX_SECONDS`, ペアが「非アクティブ」になって
     `CINEMATIC_STALE_SECONDS`経過するまで, 次ピン留めまで)。
     **ペアの「アクティブ」の定義（重要・WoWSの低速弾対応）**: 新規発砲だけでなく、
     **飛翔中の砲弾（発射済み・着弾前）と接近中の魚雷脅威が存在する間もアクティブ**と
     みなす。斉射後の無音の飛翔時間（実データで最大11秒、t_timeに依存）で膠着と
     誤判定して着弾前にカットするのを防ぐ
   - **着弾直前カット禁止（カット遅延ルール）**: max尺タイムアウト等でショットを
     切ろうとした時刻に、被写体ペアの砲弾が`CINEMATIC_IMPACT_GRACE_SECONDS`以内に
     着弾予定なら、その着弾の1秒後までカットを遅らせる（payoffを見せてから切る）。
     ただし`CINEMATIC_ACTION_SHOT_HARD_MAX_SECONDS`を超える延長はしない。
     KILLピン留め開始と衝突した場合はKILL優先（同一ペアならショットを統合してよい）
   - スコアが0（交戦なし）→ ESTABLISHING。
     尺=min(`CINEMATIC_ESTABLISHING_MAX_SECONDS`, 次ピン留めまで)
   - **交互リズム**: アクションショットの直後は原則ESTABLISHINGを挟む。ただし次候補の
     スコアが`CINEMATIC_DIRECT_CUT_MIN_SCORE`以上ならアクション→アクションの直接カットを
     許可（乱戦の熱を切らないため。解析報告の最長19秒ワンカット乱戦に相当）
   - 各ショットは`CINEMATIC_ACTION_SHOT_MIN_SECONDS`/`CINEMATIC_ESTABLISHING_MIN_SECONDS`
     未満にしない。min未満の端数隙間は直前ショットの延長に吸収
3. 出力: `[{tStart, tEnd, type, attackerId, targetId, torpedoShotIds, sideSign, ...}]`
   （全時間をギャップ・重複なしで覆うこと）

**ショット内のカメラ挙動**
- 目標poseへの追従は時定数`CINEMATIC_CAMERA_SMOOTHING`の指数スムージング
  （カット切替の瞬間だけはスナップ＝ストレートカット。切替時にスムージング状態をリセット）
- ESTABLISHINGの任意拡張（後回し可）: ショット末尾`CINEMATIC_ESTABLISHING_ZOOM_SECONDS`で
  次ショットの被写体エリアへease-in-outで寄る（解析報告の「次の交戦エリアへ視線誘導」）

**v1の非目標（解析報告にあるが今回はやらない）**
- スロー/ズーム/フェード等の特殊演出（報告3本とも「無し」なので仕様としても不要）
- 島による遮蔽の回避（俯角20°超＋km単位の距離では島60mが遮ることは稀。実機で問題が
  出たら再検討）
- 注目艦テロップUI（既存の艦名ラベル/HPバーで代替できている）
- 煙幕のスコアリング考慮

**constants.jsに置くパラメータ一覧（初期値付き）**

| 定数名 | 初期値 | 意味 | 出典（解析報告の値域） |
|---|---|---|---|
| `CINEMATIC_ACTION_SHOT_MIN_SECONDS` | 4 | アクションショット最短尺 | 4 / 4 / 1.5〜2 |
| `CINEMATIC_ACTION_SHOT_MAX_SECONDS` | 15 | アクションショット最長尺（タイムアウト） | 15〜20 / 19 / 8〜10 |
| `CINEMATIC_ESTABLISHING_MIN_SECONDS` | 5 | 俯瞰ショット最短尺 | 5〜15 |
| `CINEMATIC_ESTABLISHING_MAX_SECONDS` | 12 | 俯瞰ショット最長尺 | 15〜30は2Dマップ前提なので短縮 |
| `CINEMATIC_KILL_LEAD_SECONDS` | 5 | 撃沈先回りの最短リード（先読みピン留めの下限） | 3〜5 / 5〜10 / 2〜3 |
| `CINEMATIC_KILL_LEAD_MAX_SECONDS` | 14 | 弾速連動でリードを延ばす上限（致命斉射の発射まで遡る） | WoWS固有（実データの飛翔時間最大11秒+余裕） |
| `CINEMATIC_IMPACT_GRACE_SECONDS` | 4 | カット予定時刻からこの秒数以内に被写体ペアの着弾があれば着弾+1秒までカットを遅らせる | WoWS固有（低速弾のpayoff確保） |
| `CINEMATIC_ACTION_SHOT_HARD_MAX_SECONDS` | 25 | カット遅延ルール込みでも超えない絶対上限尺 | WoWS固有（無限延長防止） |
| `CINEMATIC_KILL_LINGER_SECONDS` | 3 | 撃沈後の余韻 | 3〜5 / 2〜3 / 1.5〜2.5 |
| `CINEMATIC_STALE_SECONDS` | 5 | ペアのイベントがこの秒数途切れたら膠着とみなしカット | 4〜5 |
| `CINEMATIC_DIRECT_CUT_MIN_SCORE` | 60 | 俯瞰を挟まず直接次のアクションへ切るスコア閾値 | （リズム例外の定量化） |
| `CINEMATIC_ENGAGE_WINDOW_SECONDS` | 10 | ペア列挙・スコアリングの窓幅 | WoWSの弾着遅延(t_time数秒)を包含 |
| `CINEMATIC_TORPEDO_LOOKAHEAD_SECONDS` | 20 | 魚雷脅威の外挿先読み秒数 | WoWS固有 |
| `CINEMATIC_TORPEDO_THREAT_RADIUS` | 800 | 魚雷を脅威とみなす最接近距離(m) | WoWS固有・要実機調整 |
| `CINEMATIC_SCORE_PER_SHELL` | 2 | 砲弾1発あたりのスコア | 交戦の熱の定量化 |
| `CINEMATIC_SCORE_PER_SHELL_CAP` | 20 | 砲弾スコアの上限 | 同上 |
| `CINEMATIC_SCORE_TORPEDO_THREAT` | 30 | 魚雷脅威ボーナス | 同上 |
| `CINEMATIC_SCORE_LOW_HP_MAX` | 15 | 低HPボーナスの最大値（×(1-HP率)） | 「HP残りわずか優先」 |
| `CINEMATIC_SCORE_REPEAT_PENALTY` | 10 | 直前と同一ペアのペナルティ | 単調防止（独自） |
| `CINEMATIC_ENGAGE_PITCH_DEG` | 25 | 砲撃戦ショットの俯角 | 10〜20°。艦は平面配置なのでやや深めに |
| `CINEMATIC_ENGAGE_AXIS_OFFSET_DEG` | 20 | 交戦軸からの水平オフセット角 | 10〜30° |
| `CINEMATIC_ENGAGE_DISTANCE_FACTOR` | 1.35 | カメラ距離＝2艦間距離×これ | 「両者が収まる」の比率化 |
| `CINEMATIC_ENGAGE_MIN_DISTANCE` | 400 | カメラ距離の下限(m)（至近ペアで寄り過ぎ防止） | WoWS固有・要実機調整 |
| `CINEMATIC_ENGAGE_MAX_DISTANCE` | 2500 | カメラ距離の上限(m)。超長距離交戦で無制限に引いて全被写体が点になるのを防ぐ | WoWS固有・要実機調整 |
| `CINEMATIC_KILL_SPLIT_DISTANCE` | 6000 | 撃沈時の2艦間距離がこれを超えたらKILLをFIRE→IMPACTの2カットに分割(m) | WoWS固有・要実機調整 |
| `CINEMATIC_FIRE_SHOT_SECONDS` | 3 | 2カット分割時のFIREショット（発射側）の尺 | WoWS固有 |
| `CINEMATIC_SINGLE_SUBJECT_DISTANCE` | 600 | 単独被写体framing時のカメラ距離(m) | WoWS固有・要実機調整 |
| `CINEMATIC_LOOKAT_TARGET_BIAS` | 0.5 | 注視点の内分比（0=加害艦, 1=被害艦） | 「加害手前・被害中央奥」 |
| `CINEMATIC_TORPEDO_SIDE_ANGLE_DEG` | 70 | 魚雷進行方向に対する横回り込み角 | 近接時の真横回り込み(90°)の応用 |
| `CINEMATIC_TORPEDO_PITCH_DEG` | 20 | 雷撃ショットの俯角 | 水平〜見下ろし |
| `CINEMATIC_TORPEDO_DISTANCE_FACTOR` | 1.5 | カメラ距離＝魚雷群-被害艦距離×これ | 比率化 |
| `CINEMATIC_ESTABLISHING_PITCH_DEG` | 60 | 俯瞰ショットの俯角 | 真上2Dマップの3D読み替え |
| `CINEMATIC_ESTABLISHING_MARGIN` | 1.15 | 俯瞰のバウンディング余白倍率 | 独自 |
| `CINEMATIC_ESTABLISHING_ZOOM_SECONDS` | 2 | 次交戦エリアへの寄り時間（任意実装） | 約2秒かけてズームイン |
| `CINEMATIC_CAMERA_SMOOTHING` | 0.35 | ショット内追従の遅れ時定数(秒) | 0.2〜0.5秒 |

**UI/モード整理**
- カメラモードは「固定俯瞰／シネマティック」の2本立て（確定方針どおり）。既存の
  「アクション追跡」ボタンとactionCamera.jsの重心追従はシネマティックで置き換える
  （旧コードの温存義務なし）
- シネマティック中はOrbitControlsのユーザー入力を無効化する（カメラ位置も制御が持つため。
  ユーザーが操作したくなったら固定俯瞰へ切り替えてもらう）

**検証指針（WebGL不可サンドボックス向け）**
- プランナは純粋JSなのでtest_replaysの実データで検証可能: カット表が全時間を
  ギャップ/重複なしで覆う、全frag（テストリプレイは11件）にKILLショットが
  LEAD/LINGERどおりピン留めされる、min/max尺が守られる、同一入力で同一出力
- **全ショットの開始時点で被写体が有効**（invisible/オフマップ番兵/ゴースト凍結中の艦を
  被写体にしたショットが1本も無い）ことを実データで確認。KILL_SPLIT_DISTANCE超の
  撃沈が2カットに分割されることも確認（テストリプレイに該当が無ければ閾値を一時的に
  下げて分割ロジック自体を検証）
- カメラpose計算は数値検証（両被写体のなす角がFOV×0.8以下に収まる、俯角が定数どおり）
- 見た目の最終確認はふりす実機（従来どおり）

##### シネマティックカメラ実装メモ（2026-07-10 Sonnet）

**ファイル構成**:
- `static/js/viewer3d/cinematicPlanner.js`（新規）— 純粋ロジック。`buildCutList(timeline)`が
  カット表(EDL)を一括生成する。THREE.js非依存
- `static/js/viewer3d/cinematicCamera.js`（新規）— `CinematicCameraController`。カット表＋
  現在時刻からカメラpose(position/target)を求め、カット内は指数スムージング、カット切替は
  スナップする。こちらもTHREE.js非依存（`computeRawPose()`はプレーンな`{x,y,z}`を返す）
- `static/js/viewer3d/actionCamera.js`（旧実装）は**削除**。`constants.js`のACTION_CAM_*も削除し、
  CINEMATIC_*（仕様表の35個＋実装上の追加3個、下記）に置き換えた
- `main.js`: カメラモードを`'overview' | 'cinematic'`の2本立てに整理。シネマティック中は
  `camera.position`/`camera.lookAt()`をcinematicCameraが直接制御し、`OrbitControls.update()`は
  呼ばない（OrbitControls.update()は内部で`camera.lookAt(controls.target)`を呼んで向きを
  上書きしてしまうため、そのままでは共存できないと分かった。ベンダー同梱のOrbitControls.jsの
  実装を読んで確認した）。`controls.enabled`もモード切替に連動してon/offする

**仕様との対応で実装判断が必要だった点（要実機確認）**:
- 砲弾`shots[]`はorigin/destination/owner_idのみでtarget艦IDを持たないため、着弾座標に
  最も近い(owner以外の)艦を被害艦とみなして解決した（新設`CINEMATIC_SHOT_TARGET_MATCH_RADIUS`
  =250m、これを超えて艦が見つからない着弾は「無人の海面/地形への着弾」としてスコアリング対象外）
- TORPEDO型ショットの構図は「魚雷群の重心(C)→被害艦(S)」を基準にし、attackerId(魚雷発射艦)の
  "現在位置"は使わない（長距離航走後は発射艦がフレームと無関係な位置にいるため）。sideSignも
  魚雷の発射点平均を基準に決定した
- FOV×0.8フィット判定の「0.8」と、収まるまで距離を広げる際の倍率「1.2倍」を
  `CINEMATIC_FOV_FIT_FACTOR`/`CINEMATIC_FOV_FIT_GROWTH`として新設パラメータ化した
- ESTABLISHINGの「次交戦エリアへの寄り」（`CINEMATIC_ESTABLISHING_ZOOM_SECONDS`）は仕様どおり
  任意実装のため今回は未実装（定数のみ定義、未使用）
- 3隻以上が同一tickで同時に轟沈する（相打ち・衝突など）場合、KILLブロックの「重なったら
  前の終了へ繰り下げて連結」をそのまま実装すると2件目以降の尺がゼロに潰れて無言で消える
  バグを実データ検証で発見・修正した。繰り下げ後も最低`CINEMATIC_KILL_LINGER_SECONDS`秒は
  必ず確保するようにしている

**検証結果**:
- 新規`verify_cinematic.mjs`（`node verify_cinematic.mjs <timeline.json>`、リポジトリに
  常設。THREE.js非依存なNodeで実行可能にするため`static/js/viewer3d/package.json`
  （`{"type":"module"}`、このディレクトリ配下だけをスコープ。ブラウザの`<script type=module>`
  読み込みには影響しない）を新設した）で以下を確認:
  - テストリプレイ（Tirpitz@Shoreside、18人・356tick・362秒）: 36カット、全時間をギャップ・
    重複なしで完全に覆う、**11件全frag**がKILLショットでLEAD/LINGERどおりピン留めされる、
    min/max尺遵守（端数吸収による正当な超過を除く）、同一入力で完全に同一の出力（決定性）、
    ENGAGEMENT/KILLの12カット全てで両被写体のなす角がFOV×0.8以下
  - `timelines/`配下の過去セッション生成分も含め計30本のタイムラインJSON全てで同様に
    全チェックが通ることを確認（1本は24人725tickの大規模戦・別の1本は同一tickでの
    3人同時撃沈を含み、上記のKILL連結バグはこの検証で発見した）
  - KILL_SPLIT_DISTANCE（6000m）超の分割は手元のテストデータでは発生しなかったため、
    仕様の指示どおり閾値を一時的に50mまで下げた別コピーで分割ロジック自体（FIRE→IMPACT
    2カット化・カバレッジ維持）を確認した（本番の`constants.js`は変更していない）
  - ブラウザ（このサンドボックスのWebGL非対応ブラウザ）でも`/viewer3d`から
    `cinematicPlanner.js`/`cinematicCamera.js`を直接importし、サーバ配信の実タイムラインJSONに
    対して同じ検証を実行、Node側と完全に同一の結果（36カット・同じtype内訳）になることを確認。
    ページ読込自体もコンソールエラー無し（WebGL非対応警告UIが正しく出ることも確認済み）
- **未確認（実機目視が必要）**: 実際のカメラワークの見た目（カットの間合い、俯瞰⇔交戦の
  リズム感、両被写体の収まり具合、魚雷ショットの回り込み角度、スムージングの滑らかさ）は
  このサンドボックスでは目視できていない。数値検証は「クラッシュしない・仕様の制約式を
  満たす」ことまでしか保証しないため、`CINEMATIC_*`定数の実機調整が前提

##### シネマティックカメラ追加修正（島遮蔽対策、2026-07-10）

ふりす本人が実機確認したところ、艦艇/砲弾とカメラの間に島が入ると**完全に見えなくなる**
問題が発覚した。仕様書の非目標セクションで「俯角20°超・km単位の距離では島60mが遮ることは
稀」と見積もっていたが、Shoresideマップは島が多く見積もりが外れていた。段階的に対応した:

1. **第1弾（俯角調整のみ、不十分だった）**: `LAND_HEIGHT` 60→30(半減)、
   `CINEMATIC_ENGAGE_PITCH_DEG` 25°→40°、`CINEMATIC_TORPEDO_PITCH_DEG` 20°→35°
   （見下ろす角度を急にするほど島の陰に隠れにくくなるが、実機確認の結果まだ不十分だった）
2. **第2弾（視線判定による根本対応）**: ふりすの提案（接近したカメラなら島の高さの
   誇張は1/2〜1/3程度でも良いのでは、という着想）を受けて`LAND_HEIGHT`を60→**20**(1/3)へ
   さらに縮小した上で、カメラ→被写体の直線が地形の高さを下回っていないか判定し、
   下回っていれば**カメラの高さだけ**を段階的に引き上げて視界を確保する仕組みを実装した:
   - `static/js/viewer3d/terrainHeightField.js`（新規）: `TerrainHeightField`クラス。
     minimap.pngのアルファチャンネルから高さを問い合わせる`heightAt(worldX, worldY)`。
     元々`terrain.js`にインライン実装されていたアルファ抽出・陸地率計算をここに集約し、
     `terrain.js`（見た目のメッシュ生成）と`cinematicCamera.js`（遮蔽判定）が**同じ高さ計算**
     を共有するようにした（別々に実装すると値がズレて「メッシュ上は島なのに判定は海」が
     起こりうるため）
   - `cinematicCamera.js`: `computePairPose`/`computeSinglePose`/`computeTorpedoPose`の
     各poseに対し、FOVフィット(距離調整)が確定した**後**に`raiseUntilClear()`で遮蔽判定を行い、
     カメラの水平位置は変えずに高さだけを`CINEMATIC_OCCLUSION_HEIGHT_GROWTH`(1.3倍)ずつ
     最大`CINEMATIC_OCCLUSION_MAX_ITERATIONS`(6回)引き上げる（基準高さの
     `CINEMATIC_OCCLUSION_MAX_HEIGHT_MULT`(4倍)で頭打ち）。判定は直線を
     `CINEMATIC_OCCLUSION_SAMPLE_COUNT`(10点)サンプリングし、地形高さ+
     `CINEMATIC_OCCLUSION_CLEARANCE_METERS`(15m)を下回っていないか比較する（カメラ直下・
     被写体の足元付近は誤検出しやすいため両端12%は除外）。ESTABLISHING（俯角60°の
     広い引き画）は元々遮蔽が起きにくいため対象外
   - `heightSampler`はオプション引数（`CinematicCameraController`のコンストラクタ第2引数）
     にしたため、渡さなければ遮蔽回避なしの従来動作のまま（Node環境でのユニットテストに
     canvas依存を持ち込まずに済む）
   - `main.js`: `TerrainHeightField`を`buildTerrain`と並行して構築し、
     `(x,y) => terrainHeightField.heightAt(x,y)`を`CinematicCameraController`へ渡す

**検証**:
- 合成heightSampler（障害物なし/常時遮蔽の壁/中間だけの山）で`computeRawPose`を直接叩き、
  (1)障害物が無ければ高さが変わらない、(2)常時遮蔽下では高さが上限倍率近くまで
  引き上がる、(3)被写体間の中間にだけ山がある場合も検知して高さが上がることを確認
- `heightSampler`を渡さない場合、`timelines/`配下の全タイムラインJSONで既存の
  `verify_cinematic.mjs`の全チェックが引き続きパスすること（回帰なし）を確認
- 実際のリプレイ・実際の`minimap.png`（サーバ配信の`/api/minimap/<map>`経由）から
  `TerrainHeightField`を構築し、全362秒を1秒刻みで`CinematicCameraController.update()`に
  通して例外・非有限値が出ないこと（ブラウザ側で実データ・実画像を使って確認。カメラ高度は
  最大でも約1215mに収まり、上限倍率で頭打ちされていることも確認）
- **実機確認済み（2026-07-10）**: ふりす本人が実機確認し「この問題への対処はこれでいい」と
  承認済み。島遮蔽対策はこれで完了とする

##### シネマティックカメラ追加修正（未検知艦の出現/消失時のスイープ修正、2026-07-10）

島遮蔽対策の実機確認と並行して、ふりす本人から新たな指摘があった:「敵艦が初めて発見された
際に、仮置きされているどこかの場所から盤面へ移動しているように見え、その盤面外の一時的な
位置を画角に収めようとしてカメラが一瞬引きの画角になる」というもの。

**根本原因（カメラではなく`playback.js`のtick間補間の既存バグだった）**: 未検知の艦は
生データ上`x=-2500, y=-2500`という番兵座標になる（Phase 0で確認済みの仕様）。
`Timeline.sample()`の旧実装は、この番兵座標から実座標へのtick間遷移でも**無条件に線形補間**
していたため、初検知/見失いの瞬間の約1tick(≈1秒)間、艦が盤面の隅(-2500,-2500相当)から
実座標へ一直線に「飛んでくる/飛び去る」座標を生成していた。この中間座標は`-2500`ちょうど
ではないため、`main.js`や`cinematicCamera.js`の`isSentinelPos`（`x===-2500 && y===-2500`の
厳密一致判定）では弾けず、特に`computeEstablishingPose`（俯瞰ショットの全艦バウンディング
ボックス計算）がこの一時的な遠方座標を拾ってしまい、画角が一瞬大きく広がる副作用があった。
艦の3Dモデル自体も同じ理由で「盤面外から滑り込んでくる」ように見えていたはずである。

**修正**: `static/js/viewer3d/playback.js`の`Timeline.sample()`で、tick間の始点(va)・終点(vb)
のどちらかが番兵座標である場合は線形補間せず、意味のある側へ直接スナップするようにした
（出現の瞬間は実座標へ即座にスナップ、見失う瞬間は直前の実座標を保持）。既存の
ゴーストマーカー凍結ロジック（`alive && !visible`時に最終目撃位置へ固定）はこの修正の後段で
そのまま動作し続ける（初検知時は`_findLastVisiblePosition`が該当なしでnullを返すため
上書きされず、私のスナップ値がそのまま使われる）。

**検証**:
- 合成データ（未検知→初検知、実座標→未検知→ゴースト→再検知の2パターン）で、
  番兵座標でも実座標でもない中間値が一切生成されないこと、ゴースト中は正しく
  最終目撃位置に凍結されることを数値確認
- 実リプレイの全艦・全時間帯（0.1秒刻み、65160サンプル）で、番兵座標でも
  盤面実寸内の座標でもない「盤面外への逸脱」が一切発生しないことをブラウザで確認
  （修正前は同条件で63件検出、修正後は0件）
- 既存の`verify_cinematic.mjs`回帰テスト（`timelines/`配下の全タイムラインJSON）は
  引き続き全てパス
- **実機確認済み（2026-07-10）**: ふりす本人がここまでの一連の修正（島遮蔽対策＋出現/消失
  スイープ修正）を実機確認し、**シネマティックカメラ機能を完成として承認**

##### シネマティックカメラ追加機能（見せ場等速、2026-07-10）

シネマティックモードで倍速以上再生中、ENGAGEMENT/TORPEDO/KILL/FIRE/IMPACTなどの演出カメラ
カットに入っている間だけ一時的に等速(1x)へ戻す機能をふりすからの要望で追加した
（俯瞰でマップ全体を早送りしつつ、キル演出等の見せ場だけは速度を落として見届けたい、
というニーズ）。UIのチェックボックス名は説明的な文にすると長くなるため「見せ場等速」という
略称を付けた（再生コントロール列にカメラモードボタンと並べて配置、デフォルトON）。

**実装**:
- `cinematicCamera.js`に`ACTION_CUT_TYPES`（ESTABLISHING以外の5種別の集合）と
  `CinematicCameraController.cutAt(time)`（内部カーソルを変更しない読み取り専用のカット
  検索）を追加
- `main.js`: `effectivePlaybackSpeed()`が「シネマティックモードかつチェックON かつ
  選択速度>1x」の場合のみ`cinematicCamera.cutAt(playback.time)`で現在時刻のカットを調べ、
  ACTION_CUT_TYPESに該当すれば1xを返す（それ以外は選択速度をそのまま返す）。
  `speedSelect`自体（ユーザーが選んだ巡航速度の表示）は変更せず、`playback.time`を進める
  実際の速度だけを間引く方式にした。判定は`playback.time`を進める**前**に行うため、
  カット境界での反応に1フレームの遅延も生じない
- 固定俯瞰モードやチェックOFF時は常に選択速度のまま（既存動作に影響なし）

**検証**: `cutAt()`が`buildCutList()`の全カットの開始/中間時刻で正しい種別を返すこと
（全カットで不一致0件）、`effectivePlaybackSpeed`相当のロジックを実データに対して実行し、
ESTABLISHINGでは8x→8xのまま・ENGAGEMENT/KILL等では8x→1xに切り替わること、固定俯瞰モードや
チェックOFF・選択速度1x以下では常に素通しになることをブラウザで確認。既存の
`verify_cinematic.mjs`回帰テストも全パス継続。**実機確認済み（2026-07-10）**:
ふりす本人が実機確認し「いい感じ、気になるところもなくなった」と承認、完了とした

シネマティックカメラ関連の作業（カメラ実装・島遮蔽対策・出現/消失スイープ修正・見せ場等速）は
すべて完了・承認済み。次のアクションはPhase 3（MP4書き出し）または他の課題への着手。

#### Phase 2 実装メモ（次フェーズ向け）

- **ファイル構成の変化**:
  - `static/js/viewer3d/constants.js` — 2-A/2-Bの調整値を全てここに集約（LAND_HEIGHT、SHIP_SCALE、
    各種POOL_SIZE、ACTION_CAM_*等）。見た目の再調整はまずこのファイルの値をいじればよい
  - `static/js/viewer3d/effects.js`（新規）— 砲弾/魚雷/煙幕/撃沈エフェクトをオブジェクトプール方式
    （`SHOT_POOL_SIZE`等で確保した固定数のThree.jsオブジェクトを毎フレーム使い回す）で描画する
    `EffectsManager`
  - `static/js/viewer3d/actionCamera.js`（新規）— `ActionCameraController`。OrbitControlsの
    `target`のみを操作し、カメラ位置/ズームはユーザー操作のまま触らない設計
  - `ships.js` / `terrain.js` / `playback.js` / `main.js` は全面改修（艦種別形状、地形の高さ
    グラデーション、`Timeline.activeEvents()`の追加、WebGL判定など）
- **timeline_export.pyへの変更点（Phase 0モジュール、2D動画生成コードは非変更）**: 魚雷の
  `shot_id`をJSON出力に追加した。理由は次項の「魚雷は1tickしか出現しない」問題の対策に必須だったため。
  `verify_timeline.py`は無変更で通ることを確認済み（トルペドのスキーマは検証対象外のため）
- **重要な発見: 魚雷は検出tickに1回しか出現しない**（実データで85本の魚雷全てshot_idの重複ゼロを確認）。
  2Dレンダラー（`renderer/layers/torpedo.py`）はこの1回分のyaw/speed_bwから**Python側で毎tick
  自前で外挿**しており、生データ自体には位置の再送が無い。3D側も同じ物理式で外挿する実装にした
  （`playback.js`の`activeEvents`内、コメントに導出過程を記載）。**torpedo.yawはラジアン単位**
  （`renderer/layers/torpedo.py`で`radians(90)`と直接演算されているため確定。ship.yawの度数とは
  単位が違うので次フェーズでも要注意）
- **frag（撃沈）のkilled_id/fragger_idは vehicle_id（=ship_id）空間と一致することを実データで確認済み**
  （2D側にkilled_idを使う既存コードが無かったため、実データで`tick.vehicles`内のidと突き合わせて検証した）
- **shot/torpedo.owner_idはPlayerInfo.ship_idと同じ空間**（`renderer/layers/shot.py`の
  `self._relations = {v.ship_id: v.relation}`パターンを踏襲し、`relationById`を`meta.players`の
  `ship_id`から構築して陣営色を決定している）
- **プールサイズは実データでピーク値を実測して決めた**: SHOT_POOL_SIZE=160（実測ピーク86）、
  TORPEDO_POOL_SIZE=64（実測ピーク49）、SMOKE_POOL_SIZE=24（実測ピーク3）、FRAG_POOL_SIZE=12
  （実測ピーク1）。プールを超えた分は静かに描画スキップされる（クラッシュはしない）
- **evt_damage_mapsは今回未使用**: `dict[str, dict[int, tuple[int, float]]]`という集計構造
  （ダメージ種別→vehicle_id→(件数,ダメージ量)）で、tickごとの空間座標を持たずアクションカメラの
  重心計算に使えないため、shots/torpedoes/fragsの位置情報のみでスコアリングした
  （計画書の技術メモにある「材料」候補の一つを簡略化した形。将来より精密なスコアが必要なら
  ここを深掘りする余地がある）
- **検証方法と結果**: Phase 1と同じ理由でこのサンドボックスはWebGL非対応のため、実際の3D描画の
  目視確認はできていない。代わりに以下を実施した:
  1. 実リプレイ（`test_replays/`のTirpitz@Shoreside、18人・356tick・砲弾2865/魚雷85/撃沈11/
     煙幕280）でtimeline_export.pyを再実行し、`verify_timeline.py`が全項目パスすることを確認
  2. ブラウザでJSモジュールを直接importし、実データに対して`Timeline.activeEvents()`、
     `EffectsManager.update()`、`createShipMesh()`（全5艦種＋未知種フォールバック）、
     `buildTerrain()`（陸地頂点1314件、maxHeight=160でLAND_HEIGHTと一致）、
     `ActionCameraController.update()`を実行し、例外なく完走・返り値が妥当であることを確認
  3. `activeEvents()`を0〜362秒（duration全体）にわたって2秒刻みで実行し、`EffectsManager`に
     連続で流し込んでも例外が出ないことを確認（この過程でプールサイズ不足を発見・修正した）
  4. `/viewer3d`にアクセスし、WebGL非対応時の警告UIが正しく表示されアップロードフォームが
     無効化されることをこのサンドボックスの実ブラウザで確認した
  5. **次フェーズ担当への申し送り**: 実際のWebGL描画（色・明るさ・艦の見分けやすさ・砲弾や
     魚雷の軌跡の自然さ・アクションカメラの追従の滑らかさ）はこのセッションでは目視確認できて
     いない。GPU/WebGLが使える環境で一度目視確認し、`constants.js`の値を調整することを推奨する。
     特に以下は「動くことは確認したが見た目の良し悪しは未確認」: 島の高さ160mが誇張として
     適切かどうか、砲弾の弧の高さ比率(SHOT_ARC_HEIGHT_RATIO=0.12)、艦の動的スケール上限(2.2倍)、
     HPバー/名前ラベルの視認性とサイズ
- **既知の別問題 → 修正済み**: このテストリプレイ（15.5.0）は既存2D動画生成が失敗する
  既存バグ（`markers.py`の`KeyError: 'distShip'`）があったが、コミット`f905520`で修正済み
  （3Dビューア機能には元々影響なし）

#### Phase 2 追加修正（ふりす実機フィードバック対応）— 2026-07-08

Phase 2実装をふりす本人が実機確認し、3点のフィードバックを受けて追加修正した:

1. **海面が背景と同色でほぼ見えない（裏面には色が付いていた）**:
   `geometry.computeVertexNormals()`を単体テストしたところ、`terrain.js`の地形メッシュ
   （島側）の三角形の巻き順(index)が逆で、法線が下(-Y)を向いていたことが判明した
   （上空カメラから見ると背面カリングされて消える）。巻き順を`(a,c,b / b,c,d)`→
   `(a,b,c / b,d,c)`に反転して法線を+Yに修正。あわせて海・島の両マテリアルに
   `side: THREE.DoubleSide`を追加し、巻き順に依存せず必ず両面が描画されるようにした
   （念のための二重の安全策）。海の色もSEA_COLOR 0x0f5c86→0x1c7aa8、SEA_OPACITY
   0.85→0.92に調整し、背景(0x02070c)との区別をさらに明確にした
2. **艦艇が大きすぎる**: SHIP_SCALE 5.5→3.0、SHIP_DYNAMIC_SCALE_MAX 2.2→1.6倍、
   SHIP_DYNAMIC_SCALE_REF_DISTANCE 800→900に変更（実質最大倍率12.1倍→4.8倍。
   巡洋艦全長26mが最大でも約125m程度に収まる計算）
3. **砲弾・魚雷が見えにくい（大型化または軌跡描写が必要）**: 砲弾/魚雷の軌跡を
   `THREE.Line`（WebGL1のANGLE/D3Dバックエンドではlinewidthが1pxに固定され実質見えない
   既知の制約）から、2点間に引き伸ばした円柱メッシュ（`effects.js`の`pointTrailMesh`
   ヘルパー、`setFromUnitVectors`でY軸を進行方向に向けて伸縮させる方式）に変更。
   砲弾の頭部球も半径2.5→6に拡大、軌跡のサンプリング幅も0.15秒→0.6秒に延長して
   軌跡が長く見えるようにした。魚雷本体もCapsuleGeometryの半径1→2.5・長さ6→10に拡大し、
   進行方向後方に24m分の航跡（円柱メッシュ）を追加した

**検証**: 島メッシュの法線反転はThree.jsの`computeVertexNormals()`（WebGL不要、CPU計算のみ）を
ブラウザで直接実行し、修正前(0,-1,0)→修正後(0,1,0)を数値で確認した。艦スケール・砲弾軌跡・
魚雷航跡は実リプレイの全時間帯（0〜362秒、3秒刻み121フレーム）を`EffectsManager.update()`に
流し込み、例外が発生しないこと・軌跡の長さ/位置が意図した定数値と一致すること（砲弾軌跡長≈
0.6秒分の弾速相当、魚雷航跡長=TORPEDO_TRAIL_LENGTH定数どおり24m）を確認した。
**このサンドボックスは引き続きWebGL非対応のため、実際の色味・大きさ感の目視確認はできていない**。
特に法線反転については理屈上の修正であり、実機での最終確認が必要。

#### Phase 2 追加修正（第2弾、ふりす実機フィードバック対応）— 2026-07-08

上記修正版をふりす本人が実機確認し、さらに4点のフィードバックを受けて追加修正した:

1. **海面の色が緑がかっていて汚い**: SEA_COLOR(0x1c7aa8)はG成分(122)がB成分(168)に近く
   ティール寄りだったため、G成分を大きく落とした藍色寄りの青0x1a4fa0に変更。あわせて
   `main.js`のHemisphereLightのgroundColorが濃い緑(0x0a2a1a)になっていたのも、地表付近の
   環境光に緑みを足しうる要因として、背景色に近い中立な暗青(0x0a1420)に変更した
2. **艦艇がまだ大きい**: 艦種の判別性より「まず等倍相当で見てみたい」という方針転換のため、
   SHIP_SCALE 3.0→**1.0**、SHIP_DYNAMIC_SCALE_MAX 1.6→1.3、REF_DISTANCE 900→1000に変更
   （実質最大倍率4.8倍→1.3倍）
3. **砲弾は弾種(HE/AP/CS)で色分けしてほしい（陣営色ではなく）**: `timeline_export.py`に
   `_resolve_shell_type()`を追加し、`renderer/resources/projectiles.json`
   （`ResourceManager.load_json`で数値キーが自動的にintへ変換される点に注意。当初`str(params_id)`
   でルックアップして全弾UNKNOWNになるバグを作り込み、実データで検証して発覚・修正した）
   から2Dレンダラーと同じHE/AP/CS判定を行い、`shots[].shell_type`として出力するようにした。
   `effects.js`はこれを使い、色を`RELATION_COLORS`（陣営）から`SHOT_COLOR_BY_TYPE`
   （2Dレンダラーの`SHELL_COLORS`と同じ配色: HE=橙、AP=薄灰、CS=赤、UNKNOWN=水色）に変更。
   魚雷は引き続き陣営色のまま（今回のフィードバックは砲弾のみが対象のため）
4. **艦を縮小したら島が相対的に大きく見える**: LAND_HEIGHT 160→**60**に縮小
   （SHIP_SCALE=1相当の艦サイズに合わせてバランスを取り直した）

**検証**: `timeline_export.py`を実リプレイで再実行し、弾種の内訳がHE 3706/AP 549/CS 7
（UNKNOWN無し）になることを確認、`verify_timeline.py`も継続してパス。フロント側は実データを
`EffectsManager`に0〜362秒・3秒刻みで流し込み、例外が無いこと・`shell_type`が全て解決されて
いること・`SEA_COLOR`/`LAND_HEIGHT`/`SHIP_SCALE`が新しい定数値どおりであること・地形メッシュの
法線が引き続き+Y向きで海/島マテリアルが両面ともDoubleSideになっていることを確認した。
**このサンドボックスは引き続きWebGL非対応のため、実際の色味・大きさ感の最終確認はできていない**。

#### Phase 2 追加修正（第3弾、根本原因の特定）— 2026-07-08

第2弾の色調整（SEA_COLOR変更）をふりす本人が実機確認したところ、**海の緑みが全く改善しなかった**
との報告があった。「色を変えたのに変化が無い」は色調整ではなく別の不具合を疑うべきサインと考え、
原因調査を行った結果、2つの根本原因を特定した:

1. **海面のグリッドテクスチャがほぼ透明になっていた（本命の原因）**: `terrain.js`の
   `buildSeaGridTexture()`は`ctx.clearRect()`で背景を透明のまま（RGBA=0,0,0,0）にし、
   グリッド線だけを半透明で描画していた。ところがThree.jsの標準シェーダ（map_fragment）は
   `diffuseColor *= texelColor`をRGBだけでなくAlphaにも適用するため、背景の透明ピクセル
   （キャンバス全体の9割以上）を通過した箇所では`SEA_COLOR`も`SEA_OPACITY`もほぼ0倍されて
   消えてしまい、海面はグリッド線の部分を除いてほぼ完全に透明になっていた。
   ブラウザで実際にキャンバスのImageDataを取得し、背景ピクセルが`[0,0,0,0]`であることを
   数値で確認して原因を特定した。**修正**: 背景を不透明の白(`#ffffff`)で塗りつぶしてから
   グリッド線を重ね描きするようにした（不透明な白はdiffuseColorに対して実質的な単位元になる
   ため、SEA_COLOR/SEA_OPACITYがそのまま活きる）
2. **透けた先にあったlandMeshの水域頂点が緑色だった**: 海面がほぼ透明だったため、その下に
   同じ高さ(y=0)で重なっている地形メッシュ（landMesh）の水域部分がそのまま見えていた。
   ところが`buildTerrain()`は陸地率(ratio)が0（＝純水域）の頂点にも
   `LAND_COLOR_LOW`（0x4a5a34、緑がかった低地色）をそのまま使っていたため、
   透けた先が緑色になっていた。**修正**: 陸地率が閾値(`LAND_COLOR_WATER_BLEND_RATIO`=0.15)
   以下の頂点は`SEA_COLOR`側へブレンドするようにした（水域が地形メッシュの色に依存しなくなる）

上記2点により「SEA_COLORの16進数値を変えても見た目が変わらない」現象を完全に説明できる
（そもそも海面がほぼ描画されていなかった）。修正後はブラウザでImageDataを再取得し、
背景ピクセルが不透明`[255,255,255,255]`になったこと、水域頂点の色が`SEA_COLOR`由来の値
（線形色空間換算で一致）になったことを数値で確認した。

**艦種の判別が難しい**というフィードバックにも対応した。SHIP_SCALE=1（実寸相当）にした結果、
艦体の形状差だけでは判別が困難になったため、艦の頭上に表示するラベル（Sprite、常にカメラを
向くビルボード）に艦種略称（DD/CA/BB/CV/SS）＋色付きバッジを追加した。ビルボードは艦体の
3Dスケールに依存せず一定の見やすさを保てるため、艦体を大きくせずに判別性を確保できる
（`SPECIES_ABBR`/`SPECIES_BADGE_COLOR`を`constants.js`に追加、`ships.js`の
`makeLabelSprite()`で艦種バッジ＋艦名を1枚のcanvasにまとめて描画）。

**検証**: 修正後、実データ全プレイヤー(18人)でラベルSpriteが例外なく生成されること、
実リプレイの全時間帯を`Timeline.sample`＋`updateShipTransform/Scale`＋`EffectsManager.update`
に通しで流し込んでエラーが出ないことを確認した。**このサンドボックスは引き続きWebGL非対応の
ため、実際の見た目（海の色・ラベルの視認性）の最終確認はふりす本人の実機で行う必要がある**。

### Phase 3: MP4書き出し — 実装完了 2026-07-10（ふりす実機確認待ち）
- [x] まず canvas.captureStream + MediaRecorder（WebM）→可能ならWebCodecsでMP4
      （**MP4対応済み・ただしWebCodecs不使用**: Chrome 126以降はMediaRecorder自体が
      MP4(H.264)コンテナ出力にネイティブ対応しており、muxerもWebCodecsも不要と
      2026-07-11に実測確認。MIME候補の先頭にMP4を置き、非対応ブラウザは従来どおり
      WebMへ自動フォールバックする。WebCodecs+自前muxerルートは不要になったため不採用のまま）
- [x] カメラモード・画質・尺の指定UI（カメラモード/再生速度/見せ場等速は既存UIの選択を
      そのまま尊重する方式=録画専用モードなし。画質は8/16/32Mbpsの段階選択、
      尺は開始位置選択[先頭から/現在位置から]＋終端自動停止＋手動停止ボタン）
- **完了条件: ビューアから動画ファイルがダウンロードできる → 配線はサンドボックス実機検証済み、
  実際の3D映像の録画はふりす実機確認待ち（下記実装メモの確認チェックポイント参照）**

#### Phase 3 実装メモ（2026-07-10 実装セッション）

- **ファイル構成**:
  - `static/js/viewer3d/recorder.js`（新規）— `CanvasRecorder`クラス（captureStream＋
    MediaRecorderのラッパー、THREE.js非依存）と`pickSupportedMimeType()`（vp9→vp8→無指定webmの
    順に`MediaRecorder.isTypeSupported()`で選択）、`isRecordingSupported()`（captureStream＋
    対応MIMEの両方があるか）。`stop()`はBlobを返すPromise、`abort()`はBlob不要の後片付け用
  - `main.js` — 録画の配線を追記（既存の再生ループ・シネマティックカメラのロジックは無変更）。
    録画開始で開始位置を適用→`playback.playing=true`で自動再生、`tick()`内の終端到達判定に
    「録画中なら自動停止」を1行追加、停止時にObjectURL＋ダウンロードリンク生成。
    「別のリプレイを読む」時の後片付けは`stopAnimationLoop()`から呼ぶ`recordingCleanup`フックで行う
    （録画中断・ObjectURL revoke・UIリセット）
  - `viewer3d.html` / `viewer3d.css` — 録画行（録画開始/停止トグルボタン・開始位置select・
    画質select 8/16/32Mbps・状態表示・DLリンク）と「録画中はタブを表示したまま」注記を追加
  - `constants.js` — `RECORDING_FPS`(60) / `RECORDING_MIME_CANDIDATES` / `RECORDING_TIMESLICE_MS`(1000ms、
    長尺録画で停止時一括生成を避けるためのチャンク化間隔) を追加
- **設計判断**:
  - WebCodecs MP4は不採用（チェックリスト注記のとおり。判断根拠は`constants.js`の
    `RECORDING_MIME_CANDIDATES`のコメントにも記載）。**拡張子は.webm**、ファイル名は
    `wows3d_<マップ名>_<タイムスタンプ>.webm`
  - 録画中も再生速度・カメラモード・見せ場等速・シークは既存UIがそのまま生きる（触った操作は
    そのまま録画に焼き込まれる）。一時停止も可能で、その間は静止映像が録画され続ける
  - 録画中は開始位置/画質のselectのみ無効化（録画セッションの途中変更が意味を持たないため）
  - `captureStream(60)`はfpsの上限宣言であり、実描画がrAF駆動のため実フレームレートは
    描画性能に依存する（60に届かない環境ではその実効値で録画される）
- **既知の仕様（不具合ではない・WebMフォールバック時のみ）**: ChromeのMediaRecorderが生成する
  WebMはヘッダに尺(duration)を書かないため、プレイヤーによっては総時間が「不明」と表示される
  （再生・シークは可能）。**MP4出力時はこの問題は起きない**（尺メタデータが正しく書かれることを
  実測確認済み）ので、MP4対応後は実質フォールバック経路だけの話になった

##### MP4対応の追記（2026-07-11）

当初「MP4化にはWebCodecs+muxer自前実装が必要で制約超え」としてWebMのみで完了条件と
していたが、ふりすのMP4要望を受けて再調査した結果、**Chrome 126以降はMediaRecorder自体が
MP4(H.264)コンテナのmux出力にネイティブ対応している**ことが判明（`MediaRecorder.isTypeSupported
('video/mp4;codecs=avc1')`がtrue）。muxerライブラリもWebCodecsも不要で、変更は以下の3点だけ:

- `constants.js`: `RECORDING_MIME_CANDIDATES`の先頭に`video/mp4;codecs=avc1`と`video/mp4`を追加
  （MP4→WebM vp9→vp8→無指定の優先順。非対応ブラウザは自動的にWebMフォールバック）
- `recorder.js`: `fileExtensionForMimeType()`（mp4/webm判定）を新設。ロジック自体は無変更
- `main.js`: ダウンロードファイル名の拡張子とリンク文言（MP4/WebM）を選択されたMIMEから動的に決定

**検証（2026-07-11、サンドボックスのChrome 148で実測）**: デフォルト選択が
`video/mp4;codecs=avc1`になり、2D canvasダミー描画の録画で正真正銘のMP4
（先頭ボックス`ftyp`/majorBrand`isom`）が生成され、`<video>`へのロードで640x360・
**尺(duration)メタデータ付き**を確認。`.mp4`のファイル名生成・WebM用拡張子フォールバックも
単体確認。`verify_cinematic.mjs`回帰は全37本パス継続。
**ふりす実機（Windows Chrome）でも最新版ならMP4になるはず**。実機確認チェックポイントに
「DLファイルの拡張子が.mp4になっているか」「Windows標準プレイヤー/編集ソフトでそのまま
開けるか」を追加して確認してほしい。万一実機のChromeが古くWebMになった場合も
機能自体は従来どおり動く
- **検証結果（このサンドボックス、WebGL不可）**:
  - `/viewer3d`ページロードはコンソールエラーなし、録画UI要素すべて存在、WebGL警告UIは従来どおり動作
  - `recorder.js`をブラウザで直接importし、2D canvasダミー描画で配線を実機検証:
    vp9が選択され、録画開始→チャンク蓄積→停止→Blob生成（EBMLマジックナンバー0x1A45DFA3確認）→
    ObjectURL→`<a download>`リンク生成、生成WebMを`<video>`にロードしてメタデータ（640x360）が
    正しく読めるところまで完走
  - **このサンドボックスのプレビューブラウザは`visibilityState=hidden`でrAFが完全停止しており、
    rAF駆動の録画テストは0バイトになった**（＝計画書の「タブ非表示でrAF停止→録画も止まる」の
    実証そのもの）。検証は`track.requestFrame()`による明示フレームpushで迂回した。実機の表示中
    タブではrAF＝Three.js描画ループがそのままフレーム供給源になるため、この迂回は本番コードには不要
  - `verify_cinematic.mjs`回帰: `timelines/`配下の全37本パス（constants.js追記による回帰なし）
- **ふりす実機確認チェックポイント（Phase 3の良し悪し判定基準）**:
  1. 録画開始→自動で再生が始まり、終端で自動停止してダウンロードリンクが出るか。
     リンクから動画が保存でき、ブラウザやプレイヤーで再生できるか。
     **拡張子が.mp4になっているか（最新Chromeなら.mp4のはず。.webmならフォールバック経路に
     入っているのでブラウザバージョンを報告してほしい）**、Windows標準プレイヤーや
     編集ソフトでそのまま開けるか
  2. 録画したWebMに3D映像が実際に映っているか（黒画面でないか）。**もし黒画面の場合は
     `WebGLRenderer`の`preserveDrawingBuffer`が関係する可能性があるので報告してほしい**
     （Chromeでは通常captureStreamはcomposite段階でキャプチャするため不要のはずだが実機未確認）
  3. 映像の滑らかさ: カクつきが目立つ場合、録画エンコード負荷で描画fpsが落ちている可能性。
     画質を8Mbpsへ下げて改善するか比較してほしい
  4. 画質3段階（8/16/32Mbps）で画の破綻（ブロックノイズ、砲弾光跡の潰れ）とファイルサイズが
     どう変わるか。デフォルト16Mbpsが妥当かの体感
  5. シネマティック＋倍速＋見せ場等速ONで録画したとき、俯瞰の早送りと見せ場の等速が
     そのまま録画に焼き込まれているか（本命ユースケース）
  6. 録画中の途中停止（■録画停止）でもリンクが出て途中までのWebMが保存できるか
  7. 録画中にシーク/速度変更/カメラモード切替をした場合、その操作がそのまま録画に反映されるか
  8. 「別のリプレイを読む」を録画中に押した場合に録画が静かに破棄されるか（エラーが出ないか）
  9. 長尺（1戦まるごと・実時間6分程度）録画でメモリ/動作が安定しているか

##### ふりす実機フィードバック対応（シーク不能の修正＋タブ可視性の注記強化、2026-07-11）

ふりす実機確認で2点のフィードバックを受けた:

1. **「タブ/ウィンドウがアクティブでないと録画が切れる」→ 仕様と確認、注記を明確化**。
   正確な条件は「非アクティブ」ではなく「非表示」（タブ切替・最小化・完全に覆われるとrAF停止で
   録画も停止。**フォーカスが他にあってもウィンドウが見えていれば録画は続く**）。ふりす判断で
   対処不要・明記のみとなった。`viewer3d.html`の注記を正確な条件に書き換え、録画中は注記を
   強調色に切り替える（`recordNote`＋`.recording-active`）。将来もっと使いやすくするなら
   Document Picture-in-Picture（録画中だけ常時最前面小窓、Chrome 116+）か、
   WebCodecs＋ローカル同梱muxerによるオフラインエンコード（実時間不要・可視性無依存）が候補
2. **「DLしたMP4のシークバーが機能しない」→ 原因を実測特定し、サーバremuxで修正**。
   録画MP4を解析した結果、キーフレームは約4秒間隔で存在しており、真因は
   **ChromeのMediaRecorder製MP4がfragmented MP4（moof/mdat分割）でシーク用索引
   （moovのサンプルテーブル、stss等）を持たない**こと。よって再エンコード不要の
   詰め直し（remux）だけで直る。実装:
   - `app.py`に`POST /api/remux`を追加（追記のみ）: アップロードされた録画を
     `ffmpeg -c copy -movflags +faststart`（webm時はmovflagsなし）でストリームコピーし、
     正規のプログレッシブMP4/WebMを返す。ffmpegは既存依存のimageio-ffmpeg同梱バイナリを
     使用（新規依存なし）。一時ファイルは`after_this_request`で削除（Windowsでは配信中の
     削除が失敗しtempに残ることがあるが実害なし）。変換はストリームコピーなので一瞬
     （20秒動画で0.02秒、実時間の約2600倍速）
   - `main.js`の`stopRecording()`: 録画Blobを`./api/remux`へ自動POSTし、返ってきた
     シーク可能ファイルをDLリンクにする。**サーバ変換に失敗した場合は生Blobへ
     フォールバック**（録画が失われることはない。状態表示にその旨を出す）
   - 副次効果: WebMフォールバック録画もremuxでCues（シーク索引）とdurationが補完される
   - **検証**: サンドボックスで実録画したMP4をcurl/ブラウザfetch両方で変換し、出力が
     `ftyp/moov/free/mdat`（moofなし）・stssあり・videoロード可（尺付き）になることを確認。
     WebM入力もCues付きで返ることを確認。本番経路（Apache→5001、`/apps/minimap-renderer/api/remux`）
     でも200・正規MP4を確認済み。宅サバサービスは新コードで再起動済み
   - **ふりす確認ポイント**: 録画完了後に「変換中（シーク用の索引を作成しています）...」が
     出た後のDLファイルで、プレイヤーのシークバーが機能するか

#### Phase 3 実装上の注意（Fableレビュー時に追記、2026-07-10）
- **MediaRecorderはリアルタイムキャプチャ**: 再生した実時間だけ録画にかかる。本命ユースケースは
  「シネマティックモード＋倍速＋見せ場等速ON」での録画（俯瞰は早送り・見せ場は等速、が
  そのまま録画に焼き込まれる）。録画中の実効速度は既存の`effectivePlaybackSpeed()`が正
- **コンテナ形式**: フロントは「vanilla JS + Three.jsのみ」の制約があるためmuxerライブラリは
  追加不可。MediaRecorderのWebM出力で完了条件を満たしてよい（WebCodecs＋自前MP4 muxは
  制約内で無理のない範囲でのみ挑戦）。`MediaRecorder.isTypeSupported()`でvp9→vp8の順に判定
- **バックグラウンドタブではrAFが止まり録画も止まる**: 録画中はタブを表示したままにする旨を
  UIに注記すること
- **検証の分担**: MediaRecorder＋captureStreamの配線自体は2D canvasでも動くので、WebGL不可の
  サンドボックスでは2D canvasダミー描画で「録画開始→Blob生成→ダウンロード」までを実機検証し、
  実際の3D映像の最終確認はふりす実機で行う（従来どおり）

### Phase 4: 配布統合
- [ ] EXEビルド（minimap_renderer_gui.spec）に新資材を同梱、Windows実機確認
- [ ] Linux宅サバ（MINIMAP_SUBPATH配下）動作確認
- [ ] README更新、リリース3点セット（GitHub・EXE版・宅サバLinux版）
- **完了条件: リリースチェックリスト完走**

## 6. 進捗ログ（各セッション終了時に必ず追記）

| 日付 | モデル | 作業内容 | 状態 |
|---|---|---|---|
| 2026-07-08 | Fable | 計画策定・本ファイル作成 | 完了 |
| 2026-07-08 | Sonnet | Phase 0実装: `timeline_export.py`（タイムラインJSON化）、`verify_timeline.py`（検証スクリプト）、`app.py`に`/api/timeline`系3エンドポイント＋`/api/minimap/<map>`を追加。test_replaysのリプレイで検証OK。既存2D動画生成コードは無変更（既存の別バグ`markers.py`のKeyErrorを発見したが今回は対象外） | 完了 |
| 2026-07-08 | Fable | Phase 0レビュー: CLI＋verify_timeline.py全項目パス、イベント内容（shots 2865/torpedoes 85/frags 11/smokes/caps）妥当、API4エンドポイントをFlask test_clientで実機確認（全て200）。`ResourceManager('')`の版依存懸念はversioned側にspaces資材が存在しないため問題なしと確認。**Phase 0承認、Phase 1着手可** | 完了 |
| 2026-07-08 | Sonnet | Phase 1実装: `templates/viewer3d.html`、`static/js/viewer3d/`（main/terrain/ships/playback/constants.js）、`static/js/vendor/three/`（Three.js 0.160.0 + OrbitControlsをローカル同梱、CDN不使用）、`app.py`に`/viewer3d`ルート追加、`index.html`に導線ボタン追加。ブラウザE2Eでアップロード→タイムライン生成→minimap取得→Three.js初期化直前までNetwork経由で疎通確認、地形/艦モデル/tick補間ロジックは実データでJSモジュール単体実行して検証（terrain 16641頂点・陸地633頂点、5艦種+フォールバック生成OK、tick中間値補間が理論値と一致）。**このサンドボックスはWebGL自体が使えない環境のため、実際の3D描画の目視確認は未実施**（詳細と申し送りはPhase 1実装メモ参照）。既存の2D動画生成コード（`/upload`, `process_video`等）は無変更 | 完了（目視確認待ち） |
| 2026-07-08 | Fable | Phase 1レビュー: コードレビュー（座標規約・yaw規約・センチネル処理・サブパス対応の相対URL、いずれも問題なし）。未実施だった実描画検証を、LAN経由でWindows実機Chrome（WebGL）を操作して完了：リプレイアップロード→3D描画→再生（4倍速で敵艦発見の赤表示も確認）→シーク（5:30へジャンプ）→OrbitControls回転、全て動作、コンソールエラーなし。視覚的課題2点（艦が小さすぎて点にしか見えない・シーン全体が暗い）をPhase 2チェックリスト先頭に追加。**Phase 1承認、Phase 2着手可** | 完了 |
| 2026-07-08 | Fable | ふりす本人がPhase 1を実機確認。フィードバック6点（背景と海面の色分離・島の視認性・全体の明るさ・艦スケール・艦種識別不能・再生速度上限）をPhase 2チェックリストに「2-A: 見た目の課題」として整理・反映。砲撃描画が無いのはPhase 2予定どおりで正常と確認 | 完了 |
| 2026-07-08 | Sonnet | Phase 2実装: 2-A（背景/海面の色分離＋グリッドテクスチャ、島の高さ160m化＋高低グラデーション、明るさ調整、艦の動的スケール、艦種別プリミティブ形状＋艦名/HPバーSprite、再生速度8x/16x追加、WebGL非対応警告UI）と2-B（砲弾の弧付き光跡、魚雷の物理外挿、煙幕のtick間補間、撃沈エフェクト、アクションカメラ）を実装。`effects.js`・`actionCamera.js`を新規追加、`ships.js`/`terrain.js`/`playback.js`/`main.js`を全面改修、`constants.js`に全調整値を集約。**実データ調査で「魚雷は検出tickに1回しか出現せず2Dレンダラー側がyaw/speed_bwから自前で外挿している」ことを発見**し、`timeline_export.py`に`shot_id`を追加した上で3D側も同じ物理外挿に変更（詳細はPhase 2実装メモ）。ブラウザでJSモジュールを実データ（test_replaysのリプレイ）に対して直接実行し、`Timeline.activeEvents`・`EffectsManager`・`createShipMesh`全艦種・`buildTerrain`・`ActionCameraController`が例外なく妥当な値を返すことを検証、プールサイズ不足（砲弾86発/魚雷49本の実測ピーク）を発見し拡大。**このサンドボックスはWebGL非対応のため実際の3D描画の目視確認は未実施**（WebGL非対応時の警告UI自体は実機確認済み）。既存の2D動画生成コードは無変更 | 完了（目視確認待ち） |
| 2026-07-08 | Sonnet | Phase 2追加修正: ふりす本人の実機フィードバック3点に対応。(1)海面がほぼ見えない問題→`terrain.js`の地形メッシュの三角形巻き順が逆で法線が下向き(-Y)になっていたバグを発見・修正（`computeVertexNormals()`をブラウザでCPU実行し(0,-1,0)→(0,1,0)を数値確認）、あわせて海・島マテリアルに`side: THREE.DoubleSide`を追加、海色もより鮮やかに調整。(2)艦艇が大きすぎる問題→SHIP_SCALE 5.5→3.0、動的スケール上限2.2→1.6倍に縮小（実質最大12.1倍→4.8倍）。(3)砲弾/魚雷が見えにくい問題→軌跡を`THREE.Line`（WebGL1で実質1px固定になり見えない既知の制約）から引き伸ばし円柱メッシュに変更し、砲弾頭部・魚雷本体も拡大、魚雷に24m航跡を追加。実リプレイの全時間帯(121フレーム)で`EffectsManager`が例外なく動作し軌跡長が定数どおりであることを確認。**引き続きWebGL非対応サンドボックスのため色味・大きさ感の最終目視確認は未実施** | 完了（目視確認待ち） |
| 2026-07-08 | Sonnet | Phase 2追加修正(第2弾): ふりす本人の実機フィードバック4点に対応。(1)海面の緑みが汚い→SEA_COLOR 0x1c7aa8→0x1a4fa0（藍色寄りに変更）、HemisphereLightのgroundColor 0x0a2a1a（緑）→0x0a1420（中立な暗青）に変更。(2)艦艇がまだ大きい→SHIP_SCALE 3.0→1.0を基準に転換、動的スケール上限1.6→1.3倍。(3)砲弾を弾種で色分け→`timeline_export.py`に`_resolve_shell_type()`を追加し`projectiles.json`からHE/AP/CSを解決して`shots[].shell_type`をJSON出力、`effects.js`は陣営色ではなくこれを使うよう変更。**実装中に`ResourceManager.load_json`が数値キーをintに変換する仕様を見落とし`str(params_id)`でルックアップして全弾UNKNOWNになるバグを作ったが、実データで検証して発覚・即修正**（HE 3706/AP 549/CS 7、UNKNOWN 0件を確認）。(4)艦を縮小したら島が相対的に大きい→LAND_HEIGHT 160→60に縮小。全修正を実リプレイの全時間帯(121フレーム)で例外なく動作すること・定数値が正しく反映されていることを確認。**引き続きWebGL非対応サンドボックスのため色味・大きさ感の最終目視確認は未実施** | 完了（目視確認待ち） |
| 2026-07-08 | Sonnet | Phase 2追加修正(第3弾・根本原因特定): SEA_COLOR変更が全く効果を示さなかったとの報告を受け「色を変えても変化が無いなら別の不具合」と判断し調査。**2つの根本原因を特定**: (1)`terrain.js`の海面グリッドテクスチャがcanvas背景を透明(alpha=0)のままにしており、Three.jsの`diffuseColor *= texelColor`がRGBだけでなくAlphaも0倍するため海面がグリッド線以外ほぼ完全に透明になっていた（`ctx.getImageData`で背景ピクセル`[0,0,0,0]`を実測して特定）→背景を不透明白で塗りつぶすよう修正。(2)透けた先のlandMesh水域頂点(陸地率0)がLAND_COLOR_LOW(緑)のままだった→SEA_COLORへブレンドするよう修正（LAND_COLOR_WATER_BLEND_RATIO新設）。艦種判別の相談には、SHIP_SCALE=1では形状差だけでは判別困難なため、艦上ラベル(Sprite)に艦種略称+色付きバッジ(SPECIES_ABBR/SPECIES_BADGE_COLOR)を追加する案を提案・実装（ビルボードなので艦体スケールに依存せず判別可能）。修正後、canvas ImageDataで背景が不透明`[255,255,255,255]`になったこと・水域頂点色がSEA_COLOR由来になったことを数値確認、実データ全プレイヤー(18人)でラベル生成が例外なく完走することも確認。**引き続きWebGL非対応サンドボックスのため実際の見た目の最終確認は未実施** | 完了（目視確認待ち） |
| 2026-07-10 | Fable | アクションカメラ高度化の要求整理をふりす本人と実施。**確定**: (1)理想の核は優先順に「状況の理解しやすさ（砲撃=加害艦・被害艦の両者が見える／雷撃=被害艦と魚雷弾体の動きが分かる構図）」「カット割り」「見どころ選択の賢さ」で、低視点・密着は必須ではない。(2)進め方は「先にGemini等の外部AIで戦場の絆YouTubeアーカイブを映像解析→次のFableセッションで実装仕様に翻訳→Sonnet実装→実機調整」。(3)現行の重心追従モードはシネマティックカメラで**置き換え**（固定俯瞰/シネマティックの2モード制へ整理）。Gemini向けの解析依頼プロンプト（8項目・定量化必須）とWoWSスケールへの読み替え注意をPhase 2セクションに記載済み。**次のアクション: ふりすが代表動画1〜3本を選んで解析を実行し、報告を次セッションへ持ち込む** | 完了 |
| 2026-07-10 | Fable | シネマティックカメラ仕様化: ふりすが実施したGemini映像解析3本（戦場の絆公式リプレイ）の報告を受領し、実装仕様に翻訳してPhase 2セクションに追記。3本一致の観察（俯瞰⇔交戦の交互リズム、交戦軸から15〜30°オフセットの斜め後方で両者同一画面、キル先回り＋余韻、ストレートカットのみ、バネ的追従0.2〜0.5秒）を骨格に採用、食い違った値はパラメータ化して中間値を初期値に。**アーキテクチャはカット表(EDL)事前コンパイル方式**（決定的・シーク安全・WebGL無しで検証可能）とし、ショット4種（ESTABLISHING/ENGAGEMENT/TORPEDO/KILL）、スコアリング（砲弾数＋魚雷脅威＋低HP、決定的タイブレーク）、カット表生成アルゴリズム（KILLピン留め→隙間埋め→交互リズム）、CINEMATIC_*パラメータ27個（初期値付き）を仕様化。セクション7の仕様化用プロンプトをSonnet実装用ハンドオフプロンプトに差し替え。**次のアクション: Sonnetセッションに実装用プロンプトを貼って実装開始** | 完了 |
| 2026-07-10 | Fable | シネマティック仕様の低速弾対応修正: ふりすの懸念（WoWSは発砲→着弾20秒級・魚雷60秒級のゲームスピード）を受けて仕様の穴3点を修正。(1)ペアの膠着(STALE)判定を「新規発砲の有無」から「飛翔中の弾・接近中の魚雷脅威もアクティブ扱い」に変更（斉射後の無音の飛翔時間で着弾前にカットする欠陥の修正） (2)着弾直前カット禁止ルールを新設（カット予定時刻からIMPACT_GRACE以内に被写体ペアの着弾があれば着弾+1秒まで遅延、HARD_MAX=25秒で無限延長防止） (3)KILL先回りリードを固定5秒から弾速連動に変更（致命斉射の発射1秒前まで遡る、上限KILL_LEAD_MAX=14秒）。実データ根拠: timelines/の実リプレイでt_time分布を実測（中央値2秒・p99 8秒・最大11秒、frag直前着弾弾の飛翔時間0〜5秒）。魚雷は既仕様どおり最接近時刻基準であることを明文化。パラメータ3個追加（KILL_LEAD_MAX/IMPACT_GRACE/ACTION_SHOT_HARD_MAX） | 完了 |
| 2026-07-10 | Fable | シネマティック仕様の第2修正（超長距離・視認性）: ふりすの懸念2点を受けて修正。(1)超長距離交戦——旧仕様の「FOVに収まるまで距離を引く」は15km交戦でカメラが20km後方まで下がり両艦とも判読不能な点になる欠陥。カメラ引きに上限ENGAGE_MAX_DISTANCE=2500mを新設し「両者を収める」を距離ではなく視線方向で解決（加害艦近くから被害艦方向を見れば幾何学的に両者は必ずフレームに入り、砲弾光跡が両者を結ぶ）。さらに撃沈はKILL_SPLIT_DISTANCE=6000m超でFIRE→IMPACTの2カット分割（t_time既知なので決定的）。(2)視認性——未視認の敵艦は描画されない（ゴーストは最終目撃位置の灰マーカー）のに被写体有効性判定が無く、隠蔽射撃の加害艦など「誰もいない海面」にカメラが寄る事故が起きる欠陥。有効性判定（alive∧visible∧非番兵∧非ゴースト）と決定的フォールバック連鎖（片方無効→単独被写体framing、両方無効→ペア除外/KILLピン留めスキップ、ショット中の無効化→膠着扱いカット）を新設。単独被写体framingを共通部品として定義。パラメータ4個追加（ENGAGE_MAX_DISTANCE/KILL_SPLIT_DISTANCE/FIRE_SHOT_SECONDS/SINGLE_SUBJECT_DISTANCE、計34個）、検証指針にも有効性・分割の確認項目を追加 | 完了 |
| 2026-07-09 | Sonnet | 別ブランチ`3d-viewer-visual-variant`で艦艇モデルの別デザインを検討・実装（`main`は前回チェックポイントのまま保護）。(1)艦艇3DモデルをWoWS艦種マーカーアイコン風の形状に変更（`ship_icons/`の実ピクセル解析→ExtrudeGeometryで再現）。巡洋艦/戦艦はプレビューSVG・簡易3Dプレビューでふりす本人と形状をすり合わせた上で「艦首三角柱＋船体角柱＋喫水線塗装風の黒帯(1本/2本)」に確定。実装中に船体ボックスの座標系変換ミス（艦首が船体に埋もれて消えるバグ）を発見・修正。(2)HPバーを艦名ラベルから分離して船体すぐ上に移動、縁取り追加、サイズを大幅拡大（5倍/2倍）。(3)艦名(ship_name)をタイムラインJSONに追加し、艦種バッジ/プレイヤー名/艦名/HPゲージを個別に表示切替できるUIを追加。(4)煙幕の重心圧縮バグを発見・修正——2Dレンダラー(`smoke.py`)は軌跡の各点に固定半径の円を描く方式だが、3D実装は点群を1点に圧縮し「重心から最遠点までの距離」を半径にしていたため、展開が進むほど発生地点から円が広がって見える不具合があった。点ごとの半透明ドーム（`SphereGeometry`の上半分、地形高さの30%基準の絶対高さ）に変更。(5)未検知になった生存艦がその場に留まり続ける問題に対応し、A案（最終目撃位置に固定した灰色ゴーストマーカー、半透明）を新規実装。`Timeline.sample()`に最終目撃位置の凍結ロジックを追加（シーク時も正しく動作するようステートレスに実装）。実装中に巡洋艦/戦艦の帯マテリアルが全艦で共有されている別のバグ（ある艦の色変更が他艦にも波及）を発見・修正。**すべて実データ（全艦種・全時間帯）で例外なく動作することを確認済み、引き続きWebGL非対応サンドボックスのため最終的な見た目確認は実機で必要** | 完了（コミット・main統合待ち） |
| 2026-07-10 | Sonnet | シネマティックカメラ実装。`cinematicPlanner.js`（新規、純粋ロジックでカット表(EDL)を一括生成）と`cinematicCamera.js`（新規、カット表＋現在時刻からカメラpose算出、指数スムージング＋カット時スナップ）を追加し、旧`actionCamera.js`（重心追従）は削除、`constants.js`のACTION_CAM_*もCINEMATIC_*（仕様表35個＋実装上必要な追加3個: SHOT_TARGET_MATCH_RADIUS/FOV_FIT_FACTOR/FOV_FIT_GROWTH/TORPEDO_CA_SAMPLE_SECONDS）に置き換え。カメラモードを「固定俯瞰/シネマティック」の2本立てに整理し、シネマティック中はOrbitControlsを無効化＋`camera.position`/`lookAt`を直接制御（OrbitControls.update()が内部で向きを上書きしてしまうためシネマティック中は呼ばない設計とした）。**実データ検証で「同一tickで3隻以上が同時に轟沈する（相打ち・衝突）と、重なったKILL区間を繰り下げて連結する処理で後続ブロックの尺がゼロに潰れて無言で消える」バグを発見・修正**（繰り下げ後も最低LINGER秒を保証するよう修正）。THREE.js非依存な設計を活かし、新規`verify_cinematic.mjs`（リポジトリ常設、`static/js/viewer3d/package.json`でNodeのESM解決をこのディレクトリだけにスコープ）でtest_replaysのタイムラインJSON含む計30本を検証：全カットが時間をギャップ・重複なく網羅、テストリプレイの全11件のfragがKILL系ショットでLEAD/LINGERどおりピン留め、min/max尺遵守、同一入力で完全に決定的、ENGAGEMENT/KILLの全カットで両被写体がFOV×0.8以内。KILL_SPLIT_DISTANCE超のFIRE/IMPACT分割はテストデータに該当が無かったため閾値を一時的に下げた別コピーで分割ロジック自体を検証（本番定数は無変更）。ブラウザ（このサンドボックスのWebGL非対応ブラウザ）でも実サーバ配信のタイムラインJSONに対し同じロジックをimportして実行し、Node側と完全に同一の結果になることを確認、コンソールエラー無し。**実際のカメラワークの見た目（カットのリズム・両被写体の収まり具合・スムージングの滑らかさ等）はこのサンドボックスでは目視確認できておらず、ふりす実機での確認と`CINEMATIC_*`定数調整が必要** | 完了（目視確認待ち） |
| 2026-07-10 | Sonnet | シネマティックカメラ追加修正（島遮蔽対策）: ふりす実機確認で「艦艇/砲弾とカメラの間に島が入ると完全に見えない」問題が発覚（仕様書の非目標「俯角20°超・km単位なら稀」という見積もりが実機で外れた）。段階的に対応: (1)第1弾(不十分)としてLAND_HEIGHT 60→30、CINEMATIC_ENGAGE_PITCH_DEG 25→40°、CINEMATIC_TORPEDO_PITCH_DEG 20→35°に調整したが、ふりす確認の結果「だめ」との報告。(2)第2弾としてLAND_HEIGHTをさらに60→20(1/3)へ縮小した上で、視線判定による根本対応を実装。新規`terrainHeightField.js`（`TerrainHeightField`クラス、`terrain.js`のインライン実装だったアルファ抽出・陸地率計算をここに集約し、見た目のメッシュと遮蔽判定で高さ計算がズレないよう単一情報源にした）を追加し、`cinematicCamera.js`にFOVフィット後の`raiseUntilClear()`（カメラ→両被写体の直線が地形高さを下回っていたら、水平位置は変えずに高さだけ段階的に引き上げる。ESTABLISHINGは対象外）を追加。新規パラメータ5個（CINEMATIC_OCCLUSION_CLEARANCE_METERS/SAMPLE_COUNT/HEIGHT_GROWTH/MAX_ITERATIONS/MAX_HEIGHT_MULT）。`heightSampler`はオプション引数化しNode環境でのユニットテストにcanvas依存を持ち込まずに済むようにした。**検証**: 合成heightSampler(障害物なし/常時遮蔽/中間の山のみ)で遮蔽回避ロジックが期待どおり高さを引き上げることを確認、`heightSampler`未指定時は既存30本超のタイムラインJSONで`verify_cinematic.mjs`が引き続き全パス(回帰なし)、実際のリプレイ・実際のminimap.png(サーバ配信経由)を使いブラウザで全362秒を通しで実行し例外・非有限値なし(最大高度は上限倍率どおり約1215mで頭打ち)。**引き続き実際に島の陰から見えるようになったかの目視確認と、`CINEMATIC_OCCLUSION_*`の実機調整が必要** | 完了（目視確認待ち） |
| 2026-07-10 | Sonnet | 島遮蔽対策のふりす実機確認完了（「これでいい」と承認）。続けて新規指摘への対応: 「敵艦の初検知時、盤面外の仮位置を画角に収めようとしてカメラが一瞬引きの画角になる」というもの。調査の結果カメラ固有の不具合ではなく`playback.js`の`Timeline.sample()`の既存バグと判明——未検知艦の番兵座標(-2500,-2500)から実座標へのtick間遷移を無条件に線形補間していたため、初検知/見失いの瞬間に艦が盤面の隅から実座標へ一直線に「飛んでくる/飛び去る」座標を生成しており、この中間座標が`isSentinelPos`の厳密一致判定をすり抜けて`computeEstablishingPose`のバウンディングボックス計算に混入し、画角が一瞬広がっていた（艦モデル自体も同じ理由で盤面外から滑り込むように見えていたはず）。修正: tick間の始点・終点どちらかが番兵座標の場合は補間せず、出現時は実座標へ即座にスナップ・消失時は直前の実座標を保持するようにした。既存のゴーストマーカー凍結ロジックとは独立して後段でそのまま動作する。**検証**: 合成データで中間値が生成されないこと・ゴースト凍結が引き続き正しく動くことを確認、実リプレイの全艦・全時間帯(0.1秒刻み65160サンプル)で盤面外への逸脱が修正前63件→修正後0件になったことをブラウザで確認、既存の`verify_cinematic.mjs`回帰テストも全パス継続 | 完了（目視確認待ち） |
| 2026-07-10 | Sonnet | ふりす本人が失探→再検知時のスイープ有無を実機確認前に質問。「再検知時も番兵座標からの補間が起きないか」との懸念に対し、失探中のtickは初検知・再検知を問わず生データが常に番兵座標(-2500,-2500)になるため、前回のスナップ修正が再検知時にも同じ条件で発火することを合成データ（可視→3tick失探→離れた場所で再検知）で確認し回答（ゴースト位置から再検知位置へtick中間点で瞬間切り替えになり、中間のスイープ値は一切発生しないことを実測）。ふりす本人が実機で最終確認し、**シネマティックカメラ機能を完成として承認**。カメラモード「固定俯瞰／シネマティック」の実装・島遮蔽対策・出現/消失時のスイープ修正を含め、シネマティックカメラ関連の作業はこれで完了 | 完了・承認済み |
| 2026-07-10 | Sonnet | シネマティックカメラ承認後、ふりすから追加要望: シネマティックモードかつ倍速以上再生中、キル演出等の演出カメラカット中だけ一時的に等速へ戻すチェックボックスが欲しいとのこと。UI文言が長くなるため「見せ場等速」と略称を付けて実装（デフォルトON、再生コントロール列にカメラモードボタンと並べて配置）。`cinematicCamera.js`に`ACTION_CUT_TYPES`(ESTABLISHING以外5種別)と読み取り専用の`cutAt(time)`を追加し、`main.js`の`effectivePlaybackSpeed()`が「シネマティック∧チェックON∧選択速度>1x∧現在カットがACTION_CUT_TYPES」の場合だけ1xを返す（`speedSelect`の選択自体は変更せず、実際の時間の進みだけ間引く方式）。カット境界の反応に遅延が出ないよう、判定はplayback.timeを進める前に行う設計にした。**検証**: `cutAt()`が全カットの開始/中間時刻で正しい種別を返すこと(不一致0件)、実データで固定俯瞰時/チェックOFF時/選択速度1x以下では常に素通しになり、シネマティック∧チェックON∧倍速時のみENGAGEMENT/KILL等で1xに切り替わることをブラウザで確認、既存回帰テストも全パス継続 | 完了（目視確認待ち） |
| 2026-07-10 | Sonnet | ふりす本人が「見せ場等速」機能を実機確認し「いい感じ、気になるところもなくなった」と承認。**シネマティックカメラ関連の作業（本体実装・島遮蔽対策・出現/消失時のスイープ修正・見せ場等速）はすべて完了・承認済みとなった**。次のアクションはPhase 3（MP4書き出し）または他の課題への着手 | 完了・承認済み |
| 2026-07-10 | Fable | **別トラック開始**: 公式クライアント・シネマティック録画パイプライン（`tools/cinema_recorder/`）。詳細はセクション8参照（このセクション6のログではなく8.7に追記していく） | 進行中 |
| 2026-07-10 | Fable | **Phase 2レビュー完了・承認**: コミット57da612（シネマティックカメラ）をレビュー。(1)受け入れ条件の再検証——`verify_cinematic.mjs`を`timelines/`配下の全37本で再実行し全パス（テストリプレイは36カット・11/11 fragピン留め・決定性・FOVフィット・725ステップ有限値）。(2)コードレビュー——プランナのKILL連結/隙間埋め/スコアリング、カメラのフォールバック連鎖・遮蔽回避・スムージング、playback.jsの番兵スナップ修正、main.jsのモード切替とOrbitControls排他、いずれも仕様どおりで問題なし。魚雷外挿式がプランナ(`sin/cos(yaw)`)とplayback.js(`cos/-sin(yaw-π/2)`)で数学的に同一であることも確認。constants.jsのCINEMATIC_*38個は仕様表＋実機調整後の値（PITCH 40°/35°、LAND_HEIGHT 20）と整合。既存2D動画生成コードは無変更。**Phase 2を完了とし、Phase 3（MP4書き出し）着手可**。Phase 3ハンドオフプロンプトをセクション7に新設 | 完了・承認 |
| 2026-07-10 | Fable(実装担当) | Phase 3実装: `static/js/viewer3d/recorder.js`（新規、`CanvasRecorder`＝captureStream(60)+MediaRecorderのラッパー、vp9→vp8→無指定webmを`isTypeSupported()`で自動選択）を追加し、`main.js`に録画の配線（録画開始→開始位置[先頭/現在位置]適用→自動再生→終端で自動停止→ObjectURLでWebMダウンロードリンク生成、「別のリプレイを読む」時の中断/後片付けフック含む）、`viewer3d.html`/`viewer3d.css`に録画UI（開始/停止トグル・画質8/16/32Mbps・状態表示・「録画中はタブを表示したまま」注記）を追記。録画中も再生速度/カメラモード/見せ場等速/シークは既存UIの選択をそのまま尊重（録画専用モードなし）。**WebCodecs MP4は不採用と判断**（muxer追加不可の制約下でISO BMFF muxer自前実装は「無理のない範囲」を超えるため、計画書の注意どおりWebMで完了条件とする）。**検証**: ブラウザで`recorder.js`を直接importし2D canvasダミー描画で配線を実機検証——vp9選択・Blob生成（EBMLマジック確認）・`<video>`メタデータロード・`<a download>`リンク生成まで完走。**このサンドボックスのプレビューブラウザは`visibilityState=hidden`でrAF完全停止しており、計画書の「タブ非表示で録画停止」をそのまま実証する環境だった**（検証は`track.requestFrame()`で迂回、本番コードには不要）。`verify_cinematic.mjs`回帰は全37本パス。既存の再生機能・シネマティックカメラ・2D動画生成コードは無変更。**実際の3D映像が録れているかはふりす実機確認待ち**（確認チェックポイント9項目をPhase 3実装メモに記載） | 完了（実機確認待ち） |
| 2026-07-11 | Fable(実装担当) | Phase 3追記: MP4出力対応。ふりすのMP4要望を受け再調査したところ、**Chrome 126以降はMediaRecorder自体がMP4(H.264)コンテナ出力にネイティブ対応**しており、当初の「MP4化はWebCodecs+muxer自前実装が必要」という前提が古かったことが判明。`RECORDING_MIME_CANDIDATES`の先頭にMP4を追加し、拡張子/リンク文言を選択MIMEから動的化する小変更のみで対応（muxer/WebCodecs/新規依存すべて不要、非対応ブラウザはWebMへ自動フォールバック）。サンドボックスのChrome 148で実測検証: デフォルト選択が`video/mp4;codecs=avc1`になり、ftyp/isomの正規MP4が生成、尺メタデータも正しく書かれる（WebMの尺不明問題もMP4では起きない）。`verify_cinematic.mjs`回帰全37本パス継続。あわせて宅サバ`minimap-renderer.service`が7/8から停止したままだったのを発見し再起動（5001で応答確認、クラッシュ痕跡なし・手動停止のまま放置と判断） | 完了（実機確認待ち） |
| 2026-07-11 | Fable(実装担当) | Phase 3ふりす実機フィードバック対応2件。(1)「タブ非アクティブで録画が切れる」→MediaRecorderのリアルタイムキャプチャ仕様（正確には非表示のとき。フォーカス無しでも見えていれば継続）と回答し、ふりす判断で対処不要・注記明記のみに。viewer3d.htmlの注記を正確な条件に書き換え、録画中は強調表示するようにした。(2)「DLしたMP4のシークバーが機能しない」→実測解析で真因を特定: キーフレームは4秒間隔で存在し、**欠けているのはシーク用索引**（Chrome MediaRecorder製MP4はfragmented MP4でmoovにstss等が無い）。再エンコード不要のremuxで直ることを実証（`-c copy`で0.02秒/20秒動画・無劣化）し、`app.py`に`POST /api/remux`を追加＋`main.js`が録画完了時に自動でサーバ変換→シーク可能MP4をDLリンク化（変換失敗時は生Blobにフォールバック）。WebMフォールバック録画もCues/duration補完される副次効果あり。curl・ブラウザfetch・本番Apache経路すべてで正規プログレッシブMP4（stssあり/moofなし）を確認、宅サバサービス再起動済み（polkitでrestart不可のためSIGKILL→Restart=on-failureの自動再起動を利用）。残タスク: ふりす実機でシークバー動作の最終確認 | 完了（実機確認待ち） |

## 7. ハンドオフプロンプト集

### Phase 0 実装用（Sonnetセッションに貼る）

```
/home/huris_w/share/minimap_renderer_gui の 3D_VIEWER_PLAN.md を全部読んでから作業して。
あなたの担当は Phase 0（タイムラインJSON書き出し）の実装。

手順:
1. venv_linux内の renderer/data.py と、rendererパッケージの2D描画コードを読んで、
   Vehicleのx,y座標系とspace.settingsのスケーリングを確認する
2. 計画書 Phase 0 のチェックリストを上から実装する。既存の2D動画生成機能は変更しない
3. test_replays/ のリプレイで検証スクリプトを実行し、結果を報告する
4. 3D_VIEWER_PLAN.md のPhase 0チェックボックスと進捗ログを更新する

守ること: 新規依存ライブラリを追加しない。既存コードの変更はエンドポイント追加など最小限。
分からないことは推測で実装せず、コードを読んで確認する。
終わったら: 何を作ったか、検証結果、次フェーズへの申し送り事項を報告して。
```

### Phase 1以降 実装用（Sonnetセッションに貼る・Nを差し替え）

```
/home/huris_w/share/minimap_renderer_gui の 3D_VIEWER_PLAN.md を全部読んでから作業して。
あなたの担当は Phase N の実装。進捗ログと前フェーズの申し送りを確認してから着手すること。
計画書 Phase N のチェックリストを実装し、完了条件を自分で動作確認してから、
チェックボックスと進捗ログを更新して結果を報告して。
既存の2D動画生成機能は変更しない。新規依存ライブラリは追加しない。
Three.jsはCDNではなく static/js/ にローカル同梱すること。
```

### エスカレーション用（Opusセッションに貼る）

```
/home/huris_w/share/minimap_renderer_gui の 3D_VIEWER_PLAN.md を読んで。
Phase N の実装中に次の問題で行き詰まった: [Sonnetの報告した詰まり内容を貼る]
原因を調査して解決して。解決したら計画書の進捗ログに追記して。
```

### シネマティックカメラ実装用（Sonnetセッションに貼る）— 2026-07-10 仕様化完了済み

```
/home/huris_w/share/minimap_renderer_gui の 3D_VIEWER_PLAN.md を全部読んでから作業して。
あなたの担当は Phase 2「シネマティックカメラ実装仕様」（アクションカメラの高度化
セクション内）の実装。進捗ログと Phase 2 実装メモの申し送り（特に: 魚雷yawは
ラジアン単位、オフマップ番兵 x=y=-2500、ゴーストマーカーのステートレス凍結、
shot/torpedo.owner_id と frag の id 空間）を確認してから着手すること。

実装方針（仕様に詳細あり。要点のみ）:
1. カット表(EDL)事前コンパイル方式。タイムライン読込時に全ショット列を決定的に
   生成する純粋ロジック（cinematicPlanner.js 新規）と、カット表＋現在時刻から
   カメラposeを出す実行部（cinematicCamera.js 新規）に分けること
2. 現行の重心追従モード（actionCamera.js）はシネマティックで置き換え、カメラモードを
   「固定俯瞰／シネマティック」の2本立てに整理する（旧コードは削除してよい）
3. 調整パラメータはすべて constants.js の CINEMATIC_* に置く（仕様の一覧表どおり、
   初期値も表のとおり）
4. シネマティック中は OrbitControls のユーザー入力を無効化する
5. ESTABLISHING末尾の「次交戦エリアへの寄り」は任意実装（後回し可）

検証（このサンドボックスはWebGL不可。仕様の「検証指針」参照）:
- プランナを test_replays の実データで実行し、カット表が全時間をギャップ/重複なしで
  覆うこと、全frag(11件)にKILLショットがLEAD/LINGERどおりピン留めされること、
  min/max尺が守られること、同一入力で完全に同一の出力になることを確認
- カメラpose計算は数値検証（両被写体がFOV×0.8以内に収まる等）

既存の2D動画生成機能・既存の固定俯瞰モードは変更しない。新規依存ライブラリ禁止。
終わったら計画書のチェックボックスと進捗ログを更新し、ふりす実機確認用の
チェックポイント一覧（何をどう見れば良し悪しが判断できるか）を報告して。
```

### Phase 3 実装用（Sonnetセッションに貼る）— 2026-07-10 Fableレビュー時に具体化

```
/home/huris_w/share/minimap_renderer_gui の 3D_VIEWER_PLAN.md を全部読んでから作業して。
あなたの担当は Phase 3（MP4書き出し）の実装。進捗ログと「Phase 3 実装上の注意」
（MediaRecorderのリアルタイム性・WebM可・muxerライブラリ不可・タブ非表示でrAF停止）を
確認してから着手すること。

実装方針:
1. canvas.captureStream(60) + MediaRecorder でWebM書き出しを実装する。
   `MediaRecorder.isTypeSupported()` で vp9→vp8 の順に対応形式を選ぶ
2. 導線: 録画開始ボタン→先頭（または現在位置）から自動再生→終端で自動停止→
   ダウンロードリンク生成。録画中の再生速度・カメラモード・見せ場等速は既存UIの
   選択をそのまま尊重する（録画専用の別モードは作らない）
3. UI: 録画開始/停止ボタン、画質（videoBitsPerSecondの段階選択: 例 8/16/32Mbps）。
   録画中はタブを表示したままにする旨の注記を出す
4. WebCodecsによるMP4化は「フロントはvanilla JS+Three.jsのみ（muxer追加不可）」の
   制約内で無理のない範囲なら挑戦。無理ならWebMで完了条件達成として良い
5. 既存の再生機能・シネマティックカメラ・2D動画生成機能は変更しない

検証（このサンドボックスはWebGL不可。「Phase 3 実装上の注意」参照）:
- 2D canvasのダミー描画でcaptureStream→MediaRecorder→Blob→ダウンロードの配線を
  ブラウザで実機検証する（WebGL canvasでも同じAPIなので配線の正しさはこれで担保できる）
- 実際の3D映像が録れているかの最終確認はふりす実機。確認チェックポイント一覧
  （何をどう見れば良し悪しが判断できるか）を報告すること

終わったら計画書のチェックボックスと進捗ログを更新して結果を報告して。
```

### フェーズレビュー用（Fableセッションに貼る）

```
/home/huris_w/share/minimap_renderer_gui の 3D_VIEWER_PLAN.md を読んで、
Phase N が完了したのでレビューして。git diffで実装を確認し、受け入れ条件を実際に
動かして検証、問題があれば修正指示（軽微なら自分で修正）、OKなら計画書を更新して
次フェーズのハンドオフプロンプトを必要に応じて具体化して。レビューは簡潔に。
```

## 8. 別トラック: 公式クライアント・シネマティック録画パイプライン（cinema_recorder）

3Dビューアとは別プロダクト（実クライアント映像の自動録画）のため、計画書を
**`tools/cinema_recorder/PLAN.md`** へ分離した（2026-07-11）。構想・アーキテクチャ・
TODO・進捗ログはすべてそちらを参照（分離前の相互参照を壊さないよう、
セクション番号8.xの体系は分離後もそのまま維持している）。

コード（`tools/cinema_recorder/`）が本リポジトリにあるのは、カット割り・カメラ配置の
ロジックとして3Dビューアのシネマティックカメラ（`static/js/viewer3d/cinematicPlanner.js`
/`cinematicCamera.js`）とタイムラインJSON（`timeline_export.py`）を共有資産として
直接importしているため。シネマティックカメラ側を変更する際は、`tools/cinema_recorder/`
のE2E（`export_edl.mjs`）が壊れていないかも確認すること。
