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

### Phase 2: 演出強化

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
  最終判定はふりす本人の実機目視で行う → 実装・ロジック検証は完了、実機目視のみ未実施**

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

### Phase 3: MP4書き出し
- [ ] まず canvas.captureStream + MediaRecorder（WebM）→可能ならWebCodecsでMP4
- [ ] カメラモード・画質・尺の指定UI
- **完了条件: ビューアから動画ファイルがダウンロードできる**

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
| 2026-07-09 | Sonnet | 別ブランチ`3d-viewer-visual-variant`で艦艇モデルの別デザインを検討・実装（`main`は前回チェックポイントのまま保護）。(1)艦艇3DモデルをWoWS艦種マーカーアイコン風の形状に変更（`ship_icons/`の実ピクセル解析→ExtrudeGeometryで再現）。巡洋艦/戦艦はプレビューSVG・簡易3Dプレビューでふりす本人と形状をすり合わせた上で「艦首三角柱＋船体角柱＋喫水線塗装風の黒帯(1本/2本)」に確定。実装中に船体ボックスの座標系変換ミス（艦首が船体に埋もれて消えるバグ）を発見・修正。(2)HPバーを艦名ラベルから分離して船体すぐ上に移動、縁取り追加、サイズを大幅拡大（5倍/2倍）。(3)艦名(ship_name)をタイムラインJSONに追加し、艦種バッジ/プレイヤー名/艦名/HPゲージを個別に表示切替できるUIを追加。(4)煙幕の重心圧縮バグを発見・修正——2Dレンダラー(`smoke.py`)は軌跡の各点に固定半径の円を描く方式だが、3D実装は点群を1点に圧縮し「重心から最遠点までの距離」を半径にしていたため、展開が進むほど発生地点から円が広がって見える不具合があった。点ごとの半透明ドーム（`SphereGeometry`の上半分、地形高さの30%基準の絶対高さ）に変更。(5)未検知になった生存艦がその場に留まり続ける問題に対応し、A案（最終目撃位置に固定した灰色ゴーストマーカー、半透明）を新規実装。`Timeline.sample()`に最終目撃位置の凍結ロジックを追加（シーク時も正しく動作するようステートレスに実装）。実装中に巡洋艦/戦艦の帯マテリアルが全艦で共有されている別のバグ（ある艦の色変更が他艦にも波及）を発見・修正。**すべて実データ（全艦種・全時間帯）で例外なく動作することを確認済み、引き続きWebGL非対応サンドボックスのため最終的な見た目確認は実機で必要** | 完了（コミット・main統合待ち） |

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

### フェーズレビュー用（Fableセッションに貼る）

```
/home/huris_w/share/minimap_renderer_gui の 3D_VIEWER_PLAN.md を読んで、
Phase N が完了したのでレビューして。git diffで実装を確認し、受け入れ条件を実際に
動かして検証、問題があれば修正指示（軽微なら自分で修正）、OKなら計画書を更新して
次フェーズのハンドオフプロンプトを必要に応じて具体化して。レビューは簡潔に。
```
