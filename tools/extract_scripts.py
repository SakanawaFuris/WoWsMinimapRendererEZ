#!/usr/bin/env python3
"""
WoWS ゲームクライアントから replay_unpack 用の scripts/(entity_defs 等) を抽出する。

新バージョン対応の手順:
  1. 最新クライアントを用意（例: /path/to/World_of_Warships）
  2. 実行:
       python tools/extract_scripts.py <client_dir> replay_unpack_extra_<VER>/scripts
     <client_dir> は "bin" と "res_packages" を含むフォルダ。
     bin 配下の最新ビルドの idx/system_data.idx を自動選択する。
  3. 生成された scripts/ を replay_unpack_extra_<VER>/scripts として commit し、
     .github/workflows/release.yml に 15_3_0 と同様のコピー手順を追加する。
     ライブ(venv)側は versions/<VER>/ に「既存の動く版の *.py + この scripts/」を配置。

.idx/.pkg フォーマット(ISFP/PFS)は wows-tools/wows-depack の構造定義に基づき、
実際の 15.6.0 system_data.idx で検証済み(相対オフセットは 0x10 起点)。
"""
import struct
import sys
import os
import zlib

ROOT_PARENT_ID = 0xdbb1a1d1b108b927
META_START = 0x38  # == 0x10 + header_size


def _u32(b, o):
    return struct.unpack_from('<I', b, o)[0]


def _u64(b, o):
    return struct.unpack_from('<Q', b, o)[0]


def parse_idx(path):
    """system_data.idx をパースして (resources, volumes, files, full_path) を返す。"""
    with open(path, 'rb') as f:
        data = f.read()
    if data[:4] != b'ISFP':
        raise ValueError('not an ISFP idx: %r' % data[:4])

    n_meta = _u32(data, 0x10)
    n_data = _u32(data, 0x14)
    # 相対オフセットは 0x10 起点
    meta_tbl = 0x10 + _u64(data, 0x20)
    data_tbl = 0x10 + _u64(data, 0x28)
    foot_tbl = 0x10 + _u64(data, 0x30)
    assert meta_tbl == META_START, meta_tbl

    resources = {}  # id -> (filename, parent_id)
    for i in range(n_meta):
        base = meta_tbl + i * 32
        size = _u64(data, base)          # file_name_size (末尾 NUL 含む)
        name_ptr = _u64(data, base + 8)  # entry 先頭からの相対
        rid = _u64(data, base + 16)      # id (murmur hash)
        parent = _u64(data, base + 24)   # parent_id
        off = base + name_ptr
        name = data[off:off + size].split(b'\x00', 1)[0].decode('utf-8', 'replace')
        resources[rid] = (name, parent)

    volumes = {}  # volume_id -> pkg name
    base = foot_tbl
    while base + 24 <= len(data):
        ln = _u64(data, base)
        name_ptr = _u64(data, base + 8)
        vid = _u64(data, base + 16)
        off = base + name_ptr
        if off >= len(data) or ln == 0 or ln > 256:
            break
        name = data[off:off + ln].split(b'\x00', 1)[0].decode('utf-8', 'replace')
        if not name:
            break
        volumes[vid] = name
        base = off + ln

    files = []
    for i in range(n_data):
        base = data_tbl + i * 48
        files.append(dict(
            resource_id=_u64(data, base + 0),
            volume_id=_u64(data, base + 8),
            offset=_u64(data, base + 16),
            comp=_u64(data, base + 24),
            size=_u32(data, base + 32),       # 格納(圧縮)サイズ
            unpacked=_u32(data, base + 40),   # 展開後サイズ
        ))

    def full_path(rid):
        parts = []
        cur = rid
        seen = set()
        while cur in resources and cur not in seen:
            seen.add(cur)
            fn, parent = resources[cur]
            parts.append(fn)
            if parent == ROOT_PARENT_ID or parent not in resources:
                break
            cur = parent
        return '/'.join(reversed(parts))

    return resources, volumes, files, full_path


def find_latest_idx(client_dir):
    bin_dir = os.path.join(client_dir, 'bin')
    builds = [d for d in os.listdir(bin_dir)
              if d.isdigit() and os.path.isdir(os.path.join(bin_dir, d))]
    if not builds:
        raise FileNotFoundError('no build folders under %s' % bin_dir)
    latest = max(builds, key=int)
    return os.path.join(bin_dir, latest, 'idx', 'system_data.idx'), latest


def extract(idx_path, pkg_dir, out_root, prefix='scripts/'):
    """prefix 配下のファイルを out_root/<relpath> に展開する。"""
    resources, volumes, files, full_path = parse_idx(idx_path)
    vol_name = next(iter(volumes.values())) if volumes else None
    if not vol_name:
        raise RuntimeError('no volume in idx')
    fp = open(os.path.join(pkg_dir, vol_name), 'rb')
    n = 0
    try:
        for fi in files:
            rid = fi['resource_id']
            if rid not in resources:
                continue
            p = full_path(rid)
            if not p.startswith(prefix):
                continue
            fp.seek(fi['offset'])
            raw = fp.read(fi['size'])
            if fi['comp'] == 0 and fi['size'] == fi['unpacked']:
                out = raw
            else:
                try:
                    out = zlib.decompress(raw)
                except Exception:
                    out = zlib.decompress(raw, -15)
            if len(out) != fi['unpacked']:
                print('  WARN size mismatch %s: %d != %d' % (p, len(out), fi['unpacked']))
            # prefix を除いた相対パスで出力
            rel = p[len(prefix):] if prefix else p
            dst = os.path.join(out_root, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            with open(dst, 'wb') as w:
                w.write(out)
            n += 1
    finally:
        fp.close()
    return n, vol_name


MAP_FILES = ('minimap.png', 'minimap_water.png', 'space.settings')


def extract_map(client_dir, map_name, out_root):
    """新マップのレンダラー用リソース(minimap.png/minimap_water.png/space.settings
    ＋__init__.py)を抽出する。マップの空間データは spaces_*.idx に分かれて格納され、
    idx名(例: spaces_ridgeNew.idx)はマップ名(58_RidgeNew)と一致しないため、
    全 spaces_*.idx を走査して該当マップを含むものを探す。
    出力先例: renderer_patch/resources/spaces/<map_name>/
    """
    import glob
    bin_dir = os.path.join(client_dir, 'bin')
    build = max((d for d in os.listdir(bin_dir) if d.isdigit()), key=int)
    pkg_dir = os.path.join(client_dir, 'res_packages')
    prefix = 'spaces/%s/' % map_name
    os.makedirs(out_root, exist_ok=True)
    for idx_path in sorted(glob.glob(os.path.join(bin_dir, build, 'idx', 'spaces_*.idx'))):
        resources, volumes, files, full_path = parse_idx(idx_path)
        wanted = {prefix + f for f in MAP_FILES}
        hits = [fi for fi in files
                if fi['resource_id'] in resources and full_path(fi['resource_id']) in wanted]
        if not hits:
            continue
        vol_name = next(iter(volumes.values()))
        with open(os.path.join(pkg_dir, vol_name), 'rb') as fp:
            for fi in hits:
                fp.seek(fi['offset'])
                raw = fp.read(fi['size'])
                if fi['comp'] == 0 and fi['size'] == fi['unpacked']:
                    out = raw
                else:
                    try:
                        out = zlib.decompress(raw)
                    except Exception:
                        out = zlib.decompress(raw, -15)
                name = os.path.basename(full_path(fi['resource_id']))
                with open(os.path.join(out_root, name), 'wb') as w:
                    w.write(out)
        open(os.path.join(out_root, '__init__.py'), 'w').close()
        print('extracted map %s (%d files) from %s -> %s'
              % (map_name, len(hits), os.path.basename(idx_path), out_root))
        return len(hits)
    raise FileNotFoundError('map %s not found in any spaces_*.idx' % map_name)


def extract_ship_bars(client_dir, current_dir, out_dir):
    """体力バーの画像（gui/ship_bars/*.png）のうち、current_dir に無いものを out_dir に取り出す。
    current_dir は今の renderer/resources/ship_bars を手元に写したもの。
    新しい艦の画像が無いと、その艦に乗ったリプレイで動画の生成が失敗する
    （renderer/layers/health.py が <index>_h.png・_h_bg.png・_h_bgdead.png を読む）。
    出力先例: renderer_patch/resources/ship_bars/
    """
    bin_dir = os.path.join(client_dir, 'bin')
    build = max((d for d in os.listdir(bin_dir) if d.isdigit()), key=int)
    idx_path = os.path.join(bin_dir, build, 'idx', 'gui.idx')
    pkg_dir = os.path.join(client_dir, 'res_packages')
    prefix = 'gui/ship_bars/'
    have = set(os.listdir(current_dir))
    resources, volumes, files, full_path = parse_idx(idx_path)
    hits = []
    for fi in files:
        rid = fi['resource_id']
        if rid not in resources:
            continue
        p = full_path(rid)
        if p.startswith(prefix) and p.endswith('.png') and os.path.basename(p) not in have:
            hits.append((p, fi))
    os.makedirs(out_dir, exist_ok=True)
    vol_name = next(iter(volumes.values()))
    with open(os.path.join(pkg_dir, vol_name), 'rb') as fp:
        for p, fi in hits:
            fp.seek(fi['offset'])
            raw = fp.read(fi['size'])
            if fi['comp'] == 0 and fi['size'] == fi['unpacked']:
                out = raw
            else:
                try:
                    out = zlib.decompress(raw)
                except Exception:
                    out = zlib.decompress(raw, -15)
            if len(out) != fi['unpacked']:
                print('  WARN size mismatch %s: %d != %d' % (p, len(out), fi['unpacked']))
            with open(os.path.join(out_dir, os.path.basename(p)), 'wb') as w:
                w.write(out)
    print('client build: %s' % build)
    print('extracted %d ship bars (current has %d) from %s -> %s'
          % (len(hits), len(have), os.path.basename(idx_path), out_dir))
    return len(hits)


def main():
    if len(sys.argv) >= 4 and sys.argv[1] == '--ship-bars':
        # python tools/extract_scripts.py --ship-bars <client_dir> <今の ship_bars> [out_dir]
        client_dir, current_dir = sys.argv[2], sys.argv[3]
        out_dir = sys.argv[4] if len(sys.argv) > 4 else 'renderer_patch/resources/ship_bars'
        extract_ship_bars(client_dir, current_dir, out_dir)
        return
    if len(sys.argv) >= 3 and sys.argv[1] == '--map':
        # python tools/extract_scripts.py --map <MapName> <client_dir> <out_dir>
        map_name, client_dir = sys.argv[2], sys.argv[3]
        out_dir = sys.argv[4] if len(sys.argv) > 4 else \
            'renderer_patch/resources/spaces/%s' % map_name
        extract_map(client_dir, map_name, out_dir)
        return
    if len(sys.argv) < 3:
        print('usage:')
        print('  scripts: python tools/extract_scripts.py <client_dir> <out_scripts_dir> [prefix]')
        print('  map:     python tools/extract_scripts.py --map <MapName> <client_dir> [out_dir]')
        print('  bars:    python tools/extract_scripts.py --ship-bars <client_dir> <今の ship_bars> [out_dir]')
        print('  例(scripts): python tools/extract_scripts.py '
              '/home/huris_w/share/wows_client/World_of_Warships replay_unpack_extra_15_7_0/scripts')
        print('  例(map):     python tools/extract_scripts.py --map 58_RidgeNew '
              '/home/huris_w/share/wows_client/World_of_Warships')
        sys.exit(1)
    client_dir = sys.argv[1]
    out_dir = sys.argv[2]
    prefix = sys.argv[3] if len(sys.argv) > 3 else 'scripts/'
    idx_path, build = find_latest_idx(client_dir)
    pkg_dir = os.path.join(client_dir, 'res_packages')
    print('client build: %s' % build)
    print('idx: %s' % idx_path)
    n, vol = extract(idx_path, pkg_dir, out_dir, prefix)
    print('extracted %d files from %s -> %s' % (n, vol, out_dir))


if __name__ == '__main__':
    main()
