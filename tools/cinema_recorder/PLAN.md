# 公式クライアント・シネマティック録画パイプライン（cinema_recorder）計画書

WoWS公式クライアントのリプレイ再生を自動操作し、実ゲーム映像でシネマティック動画を
自動生成する開発トラックの計画書 兼 セッション間ハンドオフ文書。
もとは `3D_VIEWER_PLAN.md` のセクション8だったものを2026-07-11に分離した
（別プロダクトのため。セクション番号は既存の相互参照——`VERIFY_CHECKLIST.md`や
進捗ログ内の「8.2」「8.7」等——を壊さないよう、分離前の8.x体系をそのまま維持している）。

3Dビューア側の背景（シネマティックカメラの仕様・実装経緯）は `3D_VIEWER_PLAN.md` を参照。
カット割りロジックは3Dビューアの `static/js/viewer3d/cinematicPlanner.js`／
`cinematicCamera.js` を共有資産として直接importしている（`export_edl.mjs`）。


> 2026-07-10夜 ふりす発案・Fable自走で着工。3Dビューアとは**別トラック**（3Dビューアの置き換えではない）。
> 再開時はこのセクションの「8.6 TODO」と「8.7 進捗ログ」を読めば続きから作業できる。

### 8.1 構想

WoWS公式クライアントのリプレイ再生を自動操作し、**実ゲーム映像で**戦場の絆の自動リプレイ投稿システム風の
シネマティック動画を自動生成する。お手本にするのはカメラ切替ルールだけでなく**演出一式**
（冒頭ロゴ・キルカメラ時のプレイヤー名/艦名テロップ等。表示内容はWoWSリプレイから取れる情報に置換）。

カット割り・カメラ配置のロジックは**シネマティックカメラ（cinematicPlanner.js/cinematicCamera.js、
完成・承認済み）をそのまま共有資産として使う**。出力先がThree.jsか実クライアントかの違いだけ。

### 8.2 リサーチ済み事実（2026-07-10 Web調査）

- リプレイ再生を外部制御する公式APIは**無い**。クライアント内ModAPIも戦闘情報の読み取りとファイル書き出しのみで**カメラ制御は不可**
- 再生中のキー操作: フリーカメラ=Ctrl+Shift+Backspace、矢印キーで移動、**B=正面の艦に追従（回転同期）**、**Ctrl+B=位置のみ追従**、
  Insert/Delete=速度増減、Home=等速、End=一時停止、`>`/`<`=20秒スキップ（巻き戻し可）、Ctrl+`>`/`<`=2倍分、**Ctrl+J=UI非表示**
- **スナップショット**: F5で保存→リプレイと同フォルダに `<リプレイ名>_params` XMLが生成され `<Snapshots>` ブロックに
  **カメラ位置・FOV・再生時刻**が記録される。F6=直前/F7=直後/F8=最新のスナップショットへジャンプ（時刻ごと復元、ロード後は一時停止）。
  XMLは手編集可と公式に案内されている → **プログラム生成できる見込み（実機未検証）**
- 制約: リプレイは**同一バージョンのクライアントでしか再生不可**（パッチ後は旧リプレイ録画不能）。Windows+GPU実機必須。実時間再生ベース
- 先行事例なし（既存OSSは全てミニマップ描画系）

### 8.3 アーキテクチャ

```
[どこでも(Linux可)]
 timeline JSON (timeline_export.py, 既存)
   │
   ├─ tools/cinema_recorder/export_edl.mjs   … buildCutList+computeRawPoseでEDL JSON生成
   ├─ tools/cinema_recorder/gen_snapshots.mjs … EDL → <リプレイ名>_params XML（スキーマは全てパラメータ化）
   └─ tools/cinema_recorder/gen_cues.mjs      … EDL+timeline → 演出キューJSON（テロップ・ロゴの時刻表）
[Windows実機]
   └─ tools/cinema_recorder/win/record_replay.py … クライアント起動→UI非表示→スナップショットジャンプ→
                                                    再生→OBS録画(obs-websocket)。骨組みのみ、実機検証後に定数を充填
[どこでも(Linux可)]
   └─ tools/cinema_recorder/compose.py … 生録画+演出キューJSONからffmpegでカット割り・テロップ/ロゴ焼き込み
```

設計原則:
- **EDL JSONが正**（カメラはワールド座標で持つ。シーン座標(sceneX=worldX, sceneY=高さ, sceneZ=-worldY)からの逆変換は
  export_edl.mjs内で実施: worldX=scene.x, worldY=-scene.z, height=scene.y）
- 実機検証まで不明な値（XMLタグ名・座標系符号・回転表現・時刻の基準）は**全て gen_snapshots.mjs 冒頭の
  SCHEMA_CONFIG オブジェクトに集約**し、検証後に定数を差し替えるだけで済む構造にする
- 演出キューのスキーマは種別(kind)拡張可能にし、戦場の絆の演出仕様（ジェミニ調査待ち）が届いたら差し込む

### 8.4 座標系の仮説（実機検証対象）

timeline JSONのvehicle x,yはリプレイ生パケットのワールド座標そのまま（例: Shoresideで±700、
manifest space_size=1400と一致）。クライアントのスナップショットXMLのカメラ座標も同じBigWorldワールド座標系
（水平x,z+高さy）と**仮定**する。検証方法は tools/cinema_recorder/VERIFY_CHECKLIST.md 参照。

### 8.5 演出キューJSONスキーマ（v1）

```json
{ "version": 1, "source": {...},
  "cues": [ { "t": 123.0, "tEnd": 130.0, "kind": "kill_banner", "cutIndex": 5,
              "data": { "attacker": {"name": "...", "shipName": "...", "species": "...", "relation": 0},
                         "target": {...} } } ] }
```
kind初期セット: `logo_intro`(冒頭ロゴ) / `cut_title`(カット種別の小テロップ) / `kill_banner`(キルカメラ帯) /
`result`(終了リザルト)。絆仕様が届いたらkindを追加・差し替え。

### 8.6 TODO

- [x] EDLエクスポートCLI（export_edl.mjs）実装・実データ検証 — 2026-07-10
- [x] スナップショットXMLジェネレータ（gen_snapshots.mjs、SCHEMA_CONFIG分離）実装 — 2026-07-10
- [x] 演出キューJSON生成（gen_cues.mjs）実装・実データ検証 — 2026-07-10
- [x] ffmpeg演出合成プロトタイプ（compose.py）実装・ダミー映像でMP4出力検証 — 2026-07-10
- [x] Windowsオーケストレーション骨組み（win/record_replay.py）作成（実行は実機検証後） — 2026-07-10
- [x] 実機検証チェックリスト（VERIFY_CHECKLIST.md）作成 — 2026-07-10
- [x] 戦場の絆演出のWeb調査 — 2026-07-10 結論: テキスト情報は皆無に近く演出詳細は
      ジェミニ映像解析（ふりす実施予定）が正解ルート。キュースキーマ側は受け入れ準備済み
- [ ] 【実機・ふりす】VERIFY_CHECKLIST.mdの実施（XMLスキーマ・座標系・キー挙動）← **次はこれ**
- [ ] 【実機検証後】SCHEMA_CONFIG・KEYS/TIMINGS充填 → record_replay.py実走 → E2E1本通し
- [x] 【任意】compose.pyの--manifest対応 — 2026-07-21(保険タスク自走。詳細は8.7)
- [ ] 【任意】ジェミニ演出仕様が届いたらgen_cues.mjsのkind拡張・compose.pyのrender_*差し替え
- [ ] 【任意】export_edl.mjsに島遮蔽回避を足す（PNGデコーダでminimap.pngから高さ場を作りheightSamplerを渡す）

### 8.7 進捗ログ（cinema_recorderトラック専用・随時追記）

| 日時 | モデル | 作業内容 | 状態 |
|---|---|---|---|
| 2026-07-10 22:10 | Fable | リサーチ完了（8.2に集約）、本セクション作成、再開保険タスク(2026-07-11 03:10 JST)仕込み済み。実装自走開始 | 進行中 |
| 2026-07-10 22:20 | Fable | **Linuxで完結する範囲の実装を全て完了**。`tools/cinema_recorder/` 新設: (1)`export_edl.mjs`—シネマティックカメラを流用しカット表+カメラpose(ワールド座標)をEDL JSON化、手持ち37本のタイムライン全部で例外なし・全時間カバー・有限値を検証済み。静止カメラ前提のため代表poseは「カット中間時刻の構図で先回り待ち構え」方式(poseStart/1秒刻みパスも同梱)。(2)`gen_snapshots.mjs`—EDL→スナップショットXML。実機未検証のため**タグ名・座標軸・回転・時刻の全仮定をSCHEMA_CONFIGに集約**(TODO_VERIFY V1〜V6)、整形式XML+実機突き合わせ用debug.jsonを出力。(3)`gen_cues.mjs`—演出キューJSON(logo_intro/cut_title/kill_banner/result)。relation規約(-1=自艦/0=味方/1=敵)を実データで確認、キル帯11/11がKILL系カットに紐付くことを検証。ship_nameは新しいtimeline JSONのみ(旧はspeciesで代替)。(4)`compose.py`—**imageio同梱ffmpegにdrawtextが無い**ことが発覚し、Pillowで透過PNGテロップ→overlayフィルタ方式に設計変更(結果的に演出自由度が向上)。ダミー映像でMP4出力し、ロゴ/カットテロップ/キル帯(金縁帯・撃沈・味方緑/敵赤)をフレーム抽出で目視確認済み。(5)`win/record_replay.py`—台本方式(F7ジャンプ→再生→カット尺待機)の骨組み、dry-runで台本の整合(カット実時間合計=リプレイ尺362s)を検証、KEYS/TIMINGSはTODO_VERIFY。(6)`VERIFY_CHECKLIST.md`—ふりす向け実機検証30分手順(V0〜V6/K1〜K3/D1〜D2、反映先の対応表付き)。(7)`README.md`—5コマンドのパイプライン手順。最後に別リプレイでE2Eリハーサル(全5工程)通過。**次のアクション: ふりすがVERIFY_CHECKLIST.mdを実機実施→結果をセッションに貼る→SCHEMA_CONFIG充填**。戦場の絆演出のWeb調査は空振り(ジェミニ映像解析待ちで設計上ブロックしない) | 完了(実機検証待ち) |
| 2026-07-11 17:15 | Fable | **実機検証で前提が崩れた**: F5スナップショットは実機で無反応・`_params`ファイル生成されず(ふりす実機・v15.5)。追加調査の結果、日本コミュニティWiki(2025-09更新)は「リプレイ中のF5〜F8に機能割り当てなし」と明記しスナップショットの記述自体が無い。**スナップショット機能は現行WGクライアントから削除済みで、英語公式Wikiの記述は2020年の残骸と判定**。8.2の該当記述は無効。gen_snapshots.mjs/record_replay.pyのスナップショット前提部分は方針転換が必要(EDL/演出キュー/composeは無影響)。現行で実測確認済みの操作: End=再生/一時停止、Insert/Delete=速度、Home=等速、`>`/`<`=20秒スキップ、C=視点切替、Ctrl+Shift+Backspace=フリーカメラ、矢印/WSQE=カメラ移動。既知トラブル: スキップでクラッシュあり、空母艦載機にカメラが奪われる事象 | 方針転換検討中 |
| 2026-07-11 17:25 | Fable | ふりす決定: **方針C(実クライアント完全自動化の調査続行)**。3Dビューア合流(A)は選ばず。残存経路の優先順: (1)スナップショット残骸の文字列検索(exe/dll/設定XML) (2)Bキー吸着(任意艦へのカメラ追従)が現行で生きているかの実機確認——生きていれば「フリーカメラ推測航法で接近→B吸着」方式で精密座標制御が不要になる (3)矢印キー移動速度の実測キャリブレーション (4)ゲーム資材のカメラ定数調査。実機検証Phase C-1(a:文字列検索 b:キー生存+B吸着テスト c:移動速度実測)をふりすに依頼中。結果次第でrecord_replay.pyを推測航法+B吸着方式に再設計する | 実機検証待ち |
| 2026-07-21 | 保険タスク(Sonnet) | 再開保険タスクとして起動。方針C・Phase C-1は実機検証待ちで進行中(このセッションはWindows実機なしのため関与不可、スキップ)。Linuxで完結し方針転換の影響を受けない範囲として`compose.py`に`--manifest`対応を実装: record_replay.pyのマニフェスト(mark_cut_start/mark_cut_endのreplayT↔wallT)から区分線形補間でリプレイ時刻→録画映像時刻へキュー/`--clip`を再マップする(`load_manifest_anchors`/`remap_replay_to_video`)。ナビゲーション方式(スナップショット/フリーカメラ推測航法どちらでも)に依存しない設計。ダミーEDL+dry-runマニフェストで単体検証済み(区分線形補間が正しく機能し、`--manifest`無指定時の既存動作は不変)。README.mdにも使用例(5b)を追記。PLAN.md本体の方針転換部分(8.1〜8.4等)は現在進行中の実機検証と競合するため未変更 | 完了 |
