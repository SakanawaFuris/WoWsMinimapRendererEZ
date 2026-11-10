#!/usr/bin/env bash
# build-server.sh — 宅内サーバー用の venv（.venv）をリリースのディレクトリに組み立てる
#
# 呼ばれ方: サーバーの /srv/apps/minimap-renderer/deploy.conf の hook_build から、
#           リリースのディレクトリをカレントにして `bash deploy/build-server.sh` で呼ばれる。
#           shared/ へのリンク（videos など）は、呼ばれる前に作られている。
#
# 組み立ての順番（あとのものが前のものを上書きする）:
#   1. requirements-server.txt で pip install --no-deps（サーバーの venv の pip freeze をそのまま固定したもの）
#   2. renderer_patch/            → renderer パッケージに上書き（release.yml と同じ）
#   3. replay_unpack_extra*/      → replay_unpack の versions/<版>/ に追加（release.yml と同じ）
#        15_2_0             = replay_unpack_extra/ そのもの
#        <版>（例: 15_7_0） = replay_unpack_extra/ ＋ replay_unpack_extra_<版>/ の中身（scripts/ と、あれば *.py）
#   4. server_overlay/site-packages/ → site-packages に上書き
#        2026-11-10 まで動いていた venv（venv_linux）に手で入れてあった更新をそのまま写したもの。
#        2〜3 に組み込み直したら、ここから消してよい。
#   5. renderer の ships.json / achievements.json をまとめておく（www-data は venv に書けないため）
#   6. .pyc を作っておく（同じ理由）
set -euo pipefail

[[ -f app.py && -f requirements-server.txt ]] || { echo "リリースのディレクトリで実行してください" >&2; exit 1; }

echo "[build] venv を作ります"
python3 -m venv .venv
# requirements-server.txt は pip freeze なので、依存パッケージも全部版を固定して書いてある。
# minimap-renderer が宣言している依存（imageio-ffmpeg の版など）は今の組み合わせと合わないため、
# 依存関係の解決はしないで、書いてあるものをそのまま入れる（--no-deps）。
.venv/bin/pip install --no-input --disable-pip-version-check --quiet --no-deps -r requirements-server.txt

SP=$(.venv/bin/python -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')
[[ -d $SP/renderer && -d $SP/replay_unpack ]] || { echo "renderer / replay_unpack が入っていません: $SP" >&2; exit 1; }

echo "[build] renderer_patch を当てます"
cp -r renderer_patch/. "$SP/renderer/"

echo "[build] replay_unpack_extra を当てます"
V=$SP/replay_unpack/clients/wows/versions
mkdir -p "$V/15_2_0"
cp -r replay_unpack_extra/. "$V/15_2_0/"
for d in replay_unpack_extra_*/; do
  ver=${d%/}
  ver=${ver#replay_unpack_extra_}
  [[ $ver =~ ^[0-9]+_[0-9]+_[0-9]+$ ]] || { echo "版の名前が読めません: $d" >&2; exit 1; }
  mkdir -p "$V/$ver"
  cp -r replay_unpack_extra/. "$V/$ver/"
  # scripts/ と、その版だけで変える .py（例: 15_10_0 の battle_controller.py）を上に重ねる
  cp -r "${d}." "$V/$ver/"
  echo "[build]   $ver"
done

if [[ -d server_overlay/site-packages ]]; then
  echo "[build] server_overlay を当てます"
  cp -r server_overlay/site-packages/. "$SP/"
fi

echo "[build] ships.json / achievements.json をまとめます"
.venv/bin/python -c 'import app; app.merge_ships_to_default()'

echo "[build] .pyc を作ります"
.venv/bin/python -m compileall -q "$SP/renderer" "$SP/replay_unpack" "$SP/replay_parser.py" "$SP/render.py" >/dev/null \
  || echo "[build] 注意: .pyc を作れなかったファイルがあります（動作には影響しません）"
.venv/bin/python -m compileall -q -x '/\.venv/' . >/dev/null \
  || echo "[build] 注意: .pyc を作れなかったファイルがあります（動作には影響しません）"

echo "[build] 完了"
