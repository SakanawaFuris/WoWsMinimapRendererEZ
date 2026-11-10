# cinema_recorder — 公式クライアント・シネマティック録画パイプライン

WoWS公式クライアントのリプレイ再生を自動操作し、実ゲーム映像でシネマティック動画を
自動生成するツール群。カット割り・カメラ配置は3Dビューアのシネマティックカメラ
(`static/js/viewer3d/cinematicPlanner.js` / `cinematicCamera.js`、承認済み)を共有する。

全体設計・経緯・進捗は `3D_VIEWER_PLAN.md` セクション8を参照。
**実機検証前**のため、スナップショットXMLのスキーマとキー操作は仮置き
(`VERIFY_CHECKLIST.md` を実施して確定させる)。

## パイプライン

```bash
# 0) タイムラインJSONは既存機能で生成済みの前提(timelines/ or timeline_export.py)

# 1) EDL(カット表+カメラpose)を生成
node tools/cinema_recorder/export_edl.mjs timelines/timeline_XXXX.json -o work/edl.json

# 2) スナップショットXML(<リプレイ名>_params)を生成 → リプレイと同フォルダに置く
node tools/cinema_recorder/gen_snapshots.mjs work/edl.json -o work/replay_params.xml

# 3) 演出キュー(テロップ時刻表)を生成
node tools/cinema_recorder/gen_cues.mjs work/edl.json timelines/timeline_XXXX.json -o work/cues.json

# 4) [Windows実機] クライアント自動操作+OBS録画(実機検証後に--live解禁)
python tools/cinema_recorder/win/record_replay.py work/edl.json --replay xxx.wowsreplay --dry-run

# 5) テロップ・ロゴを焼き込んで完成(検証はダミー映像でも可: --dummy)
venv_linux/bin/python tools/cinema_recorder/compose.py work/cues.json --video raw.mp4 -o final.mp4

# 5b) 録画を全編回しっぱなしにした場合(4のマニフェスト付き実行)は --manifest を足す。
#     キュー/--clipのリプレイ時刻を、マニフェストのカット境界(replayT↔wallT)を使って
#     録画映像の実時間へ区分線形補間で再マップする
venv_linux/bin/python tools/cinema_recorder/compose.py work/cues.json --video raw.mp4 \
    --manifest work/edl_manifest.json -o final.mp4
```

## ファイル構成

| ファイル | 役割 | 実行環境 |
|---|---|---|
| `export_edl.mjs` | カット表+カメラpose(ワールド座標)をEDL JSONへ | Node どこでも |
| `gen_snapshots.mjs` | EDL→スナップショットXML。**SCHEMA_CONFIGが仮置き** | Node どこでも |
| `gen_cues.mjs` | EDL+timeline→演出キューJSON(kind拡張可能) | Node どこでも |
| `compose.py` | キューをPillowでPNG化しffmpeg overlayで焼き込み | Python(venv) どこでも |
| `win/record_replay.py` | クライアント自動操作+OBS録画の骨組み。**KEYS/TIMINGSが仮置き** | Windows実機(dry-runは可) |
| `VERIFY_CHECKLIST.md` | 実機検証手順(30分)と結果の反映先 | — |

## 既知の制約

- リプレイは**同一バージョンのクライアントでしか再生できない**(録画はパッチ前に)
- Node環境では島遮蔽回避(heightSampler)なしでカメラを計算する(実害があればPNGデコーダ導入)
- 演出の見た目は仮デザイン。戦場の絆風の本番演出はジェミニ映像解析の結果待ち
  (`compose.py` の `render_*` 関数と `gen_cues.mjs` の kind を差し替える)
