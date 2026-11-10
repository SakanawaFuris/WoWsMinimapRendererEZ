"""cinema_recorder Step4: 録画映像+演出キューJSONからテロップ・ロゴを焼き込んだMP4を出力する。

方式: キューごとにPillowで透過PNGのテロップ画像を描画し、ffmpegのoverlayフィルタを
enable='between(t,開始,終了)'で連結して一括合成する。
(imageio-ffmpeg同梱のffmpegバイナリにはdrawtextフィルタが無いため、テキスト描画は
 Pillow側で行う。演出の自由度もこちらの方が高い)

見た目のスタイルは各render_*関数に集約。戦場の絆の演出仕様(ジェミニ調査)が届いたら
ここを差し替える。キューの「いつ・何を」はgen_cues.mjsが決めるので本ファイルは関知しない。

Usage:
  python tools/cinema_recorder/compose.py <cues.json> --video <raw.mp4> -o out.mp4
  python tools/cinema_recorder/compose.py <cues.json> --dummy -o out.mp4   # 検証用ダミー映像
  追加オプション: --size 1280x720 --clip 120:180 (検証用に時間帯を切り出し、単位はリプレイ時刻)
  追加オプション: --manifest <edl_manifest.json> (record_replay.pyの出力。録画は全編回しっぱなしで
                  スナップショットジャンプのたびに実時間が飛ぶため、キュー/--clipのリプレイ時刻を
                  マニフェストのmark_cut_start/mark_cut_endイベント(replayT↔wallT)で録画上の
                  実時間に区分線形補間して再マップする。省略時はリプレイ時刻=映像時刻とみなす
                  (Three.js側や等速録画を想定した従来動作)

ffmpegバイナリは imageio_ffmpeg(venv) → PATH の順で探す。
"""

import argparse
import json
import os
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFont

# ---------------------------------------------------------------------------
# スタイル定数(戦場の絆演出仕様が届いたらここを調整)
# ---------------------------------------------------------------------------
FONT_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "C:/Windows/Fonts/meiryob.ttc",
    "C:/Windows/Fonts/meiryo.ttc",
]
BAND_COLOR = (0, 0, 0, 176)          # 帯の半透明黒
TEXT_COLOR = (255, 255, 255, 255)
ALLY_COLOR = (120, 220, 130, 255)    # 味方(relation 0/-1)
ENEMY_COLOR = (255, 96, 96, 255)     # 敵(relation 1)
ACCENT_COLOR = (255, 200, 60, 255)   # 見出しアクセント
CUT_TYPE_LABELS = {
    "ENGAGEMENT": "砲撃戦",
    "TORPEDO": "雷撃",
    "KILL": "撃沈",
    "FIRE": "砲撃",
    "IMPACT": "着弾",
}


def find_font(size):
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def find_ffmpeg():
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        return "ffmpeg"


def load_manifest_anchors(manifest_path):
    """record_replay.pyのマニフェストから (replayT, wallT) のアンカー点列を作る(replayT昇順)。

    mark_cut_start/mark_cut_endイベントは各カットのスナップショットジャンプ直後・
    尺待機終了時に記録される。カット間(スナップショットジャンプ中)は実時間が
    数秒飛ぶため、区分線形補間ではジャンプ区間もなだらかに繋いでしまうが、
    テロップは各カットのreplayT区間内に収まる想定なので実用上問題ない。
    """
    with open(manifest_path, encoding="utf-8") as fp:
        manifest = json.load(fp)
    anchors = [
        (e["replayT"], e["wallT"])
        for e in manifest["events"]
        if e["action"] in ("mark_cut_start", "mark_cut_end")
    ]
    anchors.sort(key=lambda a: a[0])
    return anchors, manifest.get("videoFile")


def remap_replay_to_video(anchors, t):
    """アンカー点列を使い、リプレイ時刻tを録画映像上の時刻へ区分線形補間で変換する。

    範囲外は両端の区間の傾きで線形外挿する。
    """
    if not anchors:
        return t
    if len(anchors) == 1:
        rt0, wt0 = anchors[0]
        return wt0 + (t - rt0)
    if t <= anchors[0][0]:
        (rt0, wt0), (rt1, wt1) = anchors[0], anchors[1]
    elif t >= anchors[-1][0]:
        (rt0, wt0), (rt1, wt1) = anchors[-2], anchors[-1]
    else:
        (rt0, wt0), (rt1, wt1) = anchors[0], anchors[-1]
        for i in range(len(anchors) - 1):
            if anchors[i][0] <= t <= anchors[i + 1][0]:
                (rt0, wt0), (rt1, wt1) = anchors[i], anchors[i + 1]
                break
    if rt1 == rt0:
        return wt0
    return wt0 + (t - rt0) * (wt1 - wt0) / (rt1 - rt0)


def subject_color(subj):
    if not subj:
        return TEXT_COLOR
    return ENEMY_COLOR if subj.get("relation") == 1 else ALLY_COLOR


def ship_label(subj):
    if not subj:
        return "?"
    ship = subj.get("shipName") or subj.get("species") or "?"
    return f"{subj['name']} [{ship}]"


# ---------------------------------------------------------------------------
# キュー種別ごとのテロップ描画(透過PNG)。戻り値: (Image, 画面上のx比率, y比率)
# x/y比率は画像中心の配置位置(0.5=中央)。
# ---------------------------------------------------------------------------
def render_logo_intro(cue, w, h):
    img = Image.new("RGBA", (w, int(h * 0.28)), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, w, img.height], fill=(0, 0, 0, 200))
    f1 = find_font(int(h * 0.07))
    f2 = find_font(int(h * 0.035))
    title = "REPLAY THEATER"
    d.text((w / 2, img.height * 0.32), title, font=f1, fill=ACCENT_COLOR, anchor="mm")
    data = cue["data"]
    owner = data.get("owner") or {}
    sub = f"{data.get('map', '?')}  /  v{str(data.get('gameVersion', '?')).replace('_', '.')}  /  視点: {ship_label(owner)}"
    d.text((w / 2, img.height * 0.72), sub, font=f2, fill=TEXT_COLOR, anchor="mm")
    return img, 0.5, 0.5


def render_cut_title(cue, w, h):
    f = find_font(int(h * 0.03))
    data = cue["data"]
    label = CUT_TYPE_LABELS.get(data.get("cutType"), data.get("cutType", "?"))
    parts = [label]
    if data.get("attacker"):
        parts.append(ship_label(data["attacker"]))
    if data.get("target"):
        parts.append("→ " + ship_label(data["target"]))
    text = "  ".join(parts)
    pad = int(h * 0.012)
    tw = int(f.getlength(text))
    img = Image.new("RGBA", (tw + pad * 4, int(h * 0.03) + pad * 2), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, img.width, img.height], fill=BAND_COLOR)
    d.rectangle([0, 0, int(h * 0.008), img.height], fill=ACCENT_COLOR)
    d.text((pad * 2, img.height / 2), text, font=f, fill=TEXT_COLOR, anchor="lm")
    # 左上に配置(画像中心比率で指定)
    return img, (img.width / 2 + w * 0.02) / w, (img.height / 2 + h * 0.03) / h


def render_kill_banner(cue, w, h):
    img = Image.new("RGBA", (int(w * 0.72), int(h * 0.14)), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, img.width, img.height], fill=BAND_COLOR)
    d.rectangle([0, 0, img.width, int(h * 0.006)], fill=ACCENT_COLOR)
    d.rectangle([0, img.height - int(h * 0.006), img.width, img.height], fill=ACCENT_COLOR)
    f1 = find_font(int(h * 0.045))
    f2 = find_font(int(h * 0.028))
    data = cue["data"]
    d.text((img.width / 2, img.height * 0.30), "撃 沈", font=f1, fill=ACCENT_COLOR, anchor="mm")
    atk = ship_label(data.get("attacker"))
    tgt = ship_label(data.get("target"))
    d.text((img.width * 0.44, img.height * 0.72), atk, font=f2,
           fill=subject_color(data.get("attacker")), anchor="rm")
    d.text((img.width * 0.50, img.height * 0.72), "▶", font=f2, fill=TEXT_COLOR, anchor="mm")
    d.text((img.width * 0.56, img.height * 0.72), tgt, font=f2,
           fill=subject_color(data.get("target")), anchor="lm")
    return img, 0.5, 0.80


def render_result(cue, w, h):
    img = Image.new("RGBA", (int(w * 0.5), int(h * 0.5)), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, img.width, img.height], fill=(0, 0, 0, 208))
    f1 = find_font(int(h * 0.05))
    f2 = find_font(int(h * 0.028))
    data = cue["data"]
    d.text((img.width / 2, img.height * 0.12), "戦 闘 終 了", font=f1, fill=ACCENT_COLOR, anchor="mm")
    score = data.get("score", {})
    own = data.get("ownerTeamId")
    score_text = "  -  ".join(f"{'自軍' if int(k) == own else '敵軍'} {v}" for k, v in sorted(score.items()))
    d.text((img.width / 2, img.height * 0.26), score_text, font=f2, fill=TEXT_COLOR, anchor="mm")
    y = 0.40
    kills = sorted(data.get("killCounts", {}).items(), key=lambda kv: -kv[1])
    for name, count in kills[:7]:
        d.text((img.width / 2, img.height * y), f"{name}  x{count}", font=f2, fill=TEXT_COLOR, anchor="mm")
        y += 0.08
    return img, 0.5, 0.5


RENDERERS = {
    "logo_intro": render_logo_intro,
    "cut_title": render_cut_title,
    "kill_banner": render_kill_banner,
    "result": render_result,
}


def main():
    ap = argparse.ArgumentParser(description="演出キューJSONをMP4へ焼き込む")
    ap.add_argument("cues")
    ap.add_argument("--video", help="生録画ファイル。省略時は--dummy必須")
    ap.add_argument("--dummy", action="store_true", help="testsrc2のダミー映像で検証する")
    ap.add_argument("-o", "--out", required=True)
    ap.add_argument("--size", default="1280x720")
    ap.add_argument("--clip", help="検証用の切り出し 開始秒:終了秒 (例 120:180、単位はリプレイ時刻)")
    ap.add_argument("--manifest", help="record_replay.pyが出力したマニフェストJSON。"
                     "指定するとキュー/--clipの時刻(リプレイ時刻)を録画映像の実時間へ再マップする")
    args = ap.parse_args()

    with open(args.cues, encoding="utf-8") as fp:
        cue_doc = json.load(fp)
    cues = cue_doc["cues"]
    duration = float(cue_doc["source"]["durationSeconds"])
    w, h = (int(v) for v in args.size.split("x"))

    anchors = []
    video_path = args.video
    if args.manifest:
        anchors, manifest_video = load_manifest_anchors(args.manifest)
        if not video_path and manifest_video:
            video_path = manifest_video

    def to_video_t(replay_t):
        return remap_replay_to_video(anchors, replay_t) if anchors else replay_t

    clip_start, clip_end = 0.0, duration
    if args.clip:
        clip_start, clip_end = (float(v) for v in args.clip.split(":"))
    clip_start_v, clip_end_v = to_video_t(clip_start), to_video_t(clip_end)

    ffmpeg = find_ffmpeg()
    workdir = tempfile.mkdtemp(prefix="cinema_compose_")

    # 1) キューごとにテロップPNGを描画(キュー時刻はリプレイ時刻→映像時刻に再マップしてから
    #    クリップ開始を引いて、ffmpeg入力(クリップ後)上の相対時刻にする)
    overlays = []  # (png_path, t_start, t_end, cx_ratio, cy_ratio)
    for i, cue in enumerate(cues):
        if cue["tEnd"] < clip_start or cue["t"] > clip_end:
            continue
        renderer = RENDERERS.get(cue["kind"])
        if renderer is None:
            print(f"  skip unknown kind: {cue['kind']}", file=sys.stderr)
            continue
        img, cx, cy = renderer(cue, w, h)
        png = os.path.join(workdir, f"cue_{i:03d}_{cue['kind']}.png")
        img.save(png)
        t0 = max(0.0, to_video_t(cue["t"]) - clip_start_v)
        t1 = max(t0, to_video_t(cue["tEnd"]) - clip_start_v)
        overlays.append((png, t0, t1, cx, cy))

    # 2) ffmpegフィルタグラフを構築(入力0=映像、以降テロップPNG)
    cmd = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error"]
    if args.dummy:
        cmd += ["-f", "lavfi", "-i",
                f"testsrc2=size={w}x{h}:rate=30:duration={clip_end_v - clip_start_v}"]
    elif video_path:
        if args.clip:
            cmd += ["-ss", str(clip_start_v), "-to", str(clip_end_v)]
        cmd += ["-i", video_path]
    else:
        ap.error("--video か --dummy のどちらかが必要")

    filter_parts = []
    prev = "0:v"
    for idx, (png, t0, t1, cx, cy) in enumerate(overlays):
        cmd += ["-i", png]
        out_label = f"v{idx + 1}"
        img_w, img_h = Image.open(png).size
        x = int(cx * w - img_w / 2)
        y = int(cy * h - img_h / 2)
        filter_parts.append(
            f"[{prev}][{idx + 1}:v]overlay={x}:{y}:enable='between(t,{t0:.2f},{t1:.2f})'[{out_label}]"
        )
        prev = out_label
    filter_graph = ";".join(filter_parts) if filter_parts else "null"

    cmd += ["-filter_complex", filter_graph, "-map", f"[{prev}]" if filter_parts else "0:v",
            "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", args.out]

    clip_desc = f"{clip_start}:{clip_end}"
    if anchors:
        clip_desc += f" (video {clip_start_v:.2f}:{clip_end_v:.2f} via --manifest)"
    print(f"overlays={len(overlays)} clip={clip_desc} ffmpeg={ffmpeg}")
    result = subprocess.run(cmd)
    if result.returncode != 0:
        print("ffmpeg failed", file=sys.stderr)
        sys.exit(1)
    print(f"composed: {args.out}")


if __name__ == "__main__":
    main()
