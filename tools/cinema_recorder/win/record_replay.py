"""cinema_recorder Step5: Windows実機でWoWSクライアントのリプレイ再生を自動操作し録画する(骨組み)。

!!! このスクリプトは実機未検証の骨組み !!!
KEYS/TIMINGSのTODO_VERIFY項目をtools/cinema_recorder/VERIFY_CHECKLIST.mdの結果で
確定させるまで本番実行はできない。--dry-run(既定)はLinuxでも動き、
アクション台本(何秒後に何をするか)の妥当性だけ先に検証できる。

前提:
  - リプレイと同じフォルダに gen_snapshots.mjs が生成した <リプレイ名>_params を配置済み
    (スナップショット = カットごとのカメラ位置+再生時刻。F7で次のスナップショットへジャンプ)
  - OBS Studioが起動済みで obs-websocket (v5) が有効
  - クライアントのバージョンがリプレイと一致している

実行フロー:
  1. EDLを読み、アクション台本(スナップショットジャンプ→再生→カット尺ぶん待機 の繰り返し)を構築
  2. クライアントをリプレイ引数付きで起動、ロード待ち
  3. Ctrl+JでゲームUIを非表示
  4. OBS録画開始(録画は全編回しっぱなし。カット切り出しは後段のcompose側で行う)
  5. 台本を実行しつつ、各アクションの実行壁時計時刻をマニフェストに記録
  6. 録画停止・クライアント終了・マニフェストJSON書き出し
     (マニフェスト = 録画動画の何秒目がどのカットに対応するかの対応表。
      compose.pyの--manifest対応(未実装)がこれを使ってカット切り出し+キュー時刻の再マップを行う)

依存(実機のみ): pip install pydirectinput-rgx obsws-python
Usage:
  python record_replay.py <edl.json> --replay <path.wowsreplay> [--exe <WorldOfWarships64.exe>] [--dry-run|--live]
"""

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

# ============================================================================
# 実機検証(VERIFY_CHECKLIST.md)で確定させる定数。TODO_VERIFYは全部仮置き。
# ============================================================================
KEYS = {
    # 公式ガイド(wows-gamer-blog/公式Wiki)より。物理キーの送信名はpydirectinput準拠
    "hide_ui": ["ctrl", "j"],          # UI非表示トグル
    "snapshot_next": ["f7"],           # 次のスナップショットへジャンプ(ロード後は一時停止状態)
    "snapshot_latest": ["f8"],         # 最新スナップショットへ
    # TODO_VERIFY(K1): スナップショットロード後の一時停止を解除するキー。
    # ガイドでは Home=等速(一時停止解除はしない?) / End=play・pause と記述が割れている。
    # 実機でF6/F7ジャンプ後にHome・End・Spaceのどれで再生が始まるか確認して確定する。
    "resume_play": ["end"],
    "speed_x1": ["home"],
}
TIMINGS = {
    # TODO_VERIFY(T1): クライアント起動→戦闘ロード完了までの秒数(実機のストレージ性能依存)。
    # 将来的にはウィンドウタイトルやピクセル検出に置き換える。
    "load_wait_seconds": 90.0,
    # TODO_VERIFY(T2): スナップショットジャンプ後、シーンが安定するまでの待ち
    "snapshot_settle_seconds": 1.0,
    "key_interval_seconds": 0.15,
    # 録画の頭に入れる余白(OBS開始直後のフレーム落ち対策)
    "recording_lead_seconds": 2.0,
}
OBS = {
    "host": "localhost",
    "port": 4455,
    "password": "",  # 実機のobs-websocket設定に合わせる
}
# ============================================================================


def build_action_script(edl):
    """EDLからアクション台本を組み立てる。

    台本 = [(offset_seconds, action, payload)] のリスト。offsetは「台本開始からの経過秒」。
    録画は回しっぱなしにして、F7ジャンプ→再生→カット実時間ぶん待機を繰り返す。
    スナップショットXML(gen_snapshots.mjs)はカット順=時刻順に並んでいるため、
    F7を1回ずつ押せばカットを順に辿れる想定(TODO_VERIFY(K2): F6/F7の基準が
    「現在再生時刻の前後」なのか「作成順」なのか実機で確認)。
    """
    script = []
    offset = TIMINGS["recording_lead_seconds"]
    for cut in edl["cuts"]:
        duration = cut["tEnd"] - cut["tStart"]
        script.append((offset, "snapshot_jump", {"cutIndex": cut["index"], "name": f"cut_{cut['index']:03d}_{cut['type']}"}))
        offset += TIMINGS["snapshot_settle_seconds"]
        script.append((offset, "resume_play", {"cutIndex": cut["index"]}))
        script.append((offset, "mark_cut_start", {"cutIndex": cut["index"], "replayT": cut["tStart"]}))
        offset += duration
        script.append((offset, "mark_cut_end", {"cutIndex": cut["index"], "replayT": cut["tEnd"]}))
    return script


class DryRunBackend:
    """Linuxでも動く検証用バックエンド。キー送信の代わりにログを出す。"""

    def __init__(self):
        self.t0 = time.monotonic()

    def press(self, key_combo):
        print(f"  [dry] press {'+'.join(key_combo)}")

    def sleep_until(self, offset):
        pass  # dry-runでは待たない

    def launch_client(self, exe, replay):
        print(f"  [dry] launch: {exe} {replay}")

    def obs_start_recording(self):
        print("  [dry] OBS: StartRecord")
        return "dry_run_recording.mp4"

    def obs_stop_recording(self):
        print("  [dry] OBS: StopRecord")


class LiveBackend:
    """実機用バックエンド。pydirectinput+obsws-pythonが必要(実機でのみimport)。"""

    def __init__(self):
        import pydirectinput  # noqa: 実機のみの依存
        import obsws_python
        pydirectinput.PAUSE = TIMINGS["key_interval_seconds"]
        self._input = pydirectinput
        self._obs = obsws_python.ReqClient(host=OBS["host"], port=OBS["port"], password=OBS["password"])
        self._proc = None
        self.t0 = None

    def press(self, key_combo):
        if len(key_combo) == 1:
            self._input.press(key_combo[0])
        else:
            self._input.hotkey(*key_combo)

    def sleep_until(self, offset):
        target = self.t0 + offset
        while True:
            remain = target - time.monotonic()
            if remain <= 0:
                return
            time.sleep(min(remain, 0.2))

    def launch_client(self, exe, replay):
        self._proc = subprocess.Popen([exe, str(replay)])
        time.sleep(TIMINGS["load_wait_seconds"])

    def obs_start_recording(self):
        self._obs.start_record()
        return None  # 出力パスはOBS側設定。stop時のレスポンスで取得する

    def obs_stop_recording(self):
        resp = self._obs.stop_record()
        return getattr(resp, "output_path", None)


def main():
    ap = argparse.ArgumentParser(description="WoWSリプレイ自動録画(骨組み)")
    ap.add_argument("edl")
    ap.add_argument("--replay", required=True)
    ap.add_argument("--exe", default=r"C:\Games\World_of_Warships\bin64\WorldOfWarships64.exe")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", default=True)
    mode.add_argument("--live", dest="dry_run", action="store_false",
                      help="実機でキー送信・OBS制御を行う(TODO_VERIFY確定後のみ)")
    ap.add_argument("-o", "--manifest-out", default=None)
    args = ap.parse_args()

    with open(args.edl, encoding="utf-8") as fp:
        edl = json.load(fp)
    script = build_action_script(edl)
    total = script[-1][0] if script else 0
    print(f"action script: {len(script)} actions, wall duration ~{total:.0f}s "
          f"(cuts={len(edl['cuts'])}, replay duration={edl['source']['durationSeconds']}s)")

    backend = DryRunBackend() if args.dry_run else LiveBackend()

    # --- セットアップ ---
    backend.launch_client(args.exe, args.replay)
    backend.press(KEYS["hide_ui"])
    video_path = backend.obs_start_recording()
    backend.t0 = time.monotonic()

    # --- 台本実行。各アクションの実際の壁時計オフセットをマニフェストへ記録 ---
    manifest = {
        "version": 1,
        "edlFile": str(Path(args.edl).name),
        "replayFile": str(Path(args.replay).name),
        "videoFile": video_path,
        "events": [],
    }
    for offset, action, payload in script:
        backend.sleep_until(offset)
        wall = time.monotonic() - backend.t0 if not args.dry_run else offset
        if action == "snapshot_jump":
            backend.press(KEYS["snapshot_next"])
        elif action == "resume_play":
            backend.press(KEYS["resume_play"])
        manifest["events"].append({"wallT": round(wall, 2), "action": action, **payload})
        if args.dry_run and action in ("snapshot_jump",):
            print(f"  [dry] t={offset:7.1f}s {action} {payload['name']}")

    # --- 終了処理 ---
    stop_path = backend.obs_stop_recording()
    if stop_path:
        manifest["videoFile"] = stop_path
    out = args.manifest_out or (str(Path(args.edl).with_suffix("")) + "_manifest.json")
    with open(out, "w", encoding="utf-8") as fp:
        json.dump(manifest, fp, ensure_ascii=False, indent=1)
    print(f"manifest written: {out}")
    if args.dry_run:
        print("DRY RUN のみ。実機実行(--live)はVERIFY_CHECKLIST.mdのTODO_VERIFY確定後に。")


if __name__ == "__main__":
    main()
