#!/usr/bin/env python3
"""
WoWS ゲームクライアントの GameParams.data から、レンダラー用の resources/*.json の
「足りない項目」を作る（新しい艦・消耗品・艦載機・砲弾・モジュール・迷彩・近代化改修）。

なぜ要るか:
  上流（WoWs-Builder-Team/minimap_renderer）のデータは 14.11 で止まっている。
  それより後に出た艦がリプレイにいると、ships.json に無いので地図に描かれない
  （"[ship skip] unknown ship_params_id"）。

使い方（Windows でも Linux でもよい。Python 3.9 以上）:
  python tools/gen_resources.py <client_dir> <今の resources ディレクトリ> <出力ディレクトリ> [--check]

    <client_dir>  "bin" と "res_packages" を含むフォルダ（最新ビルドを自動で選ぶ）
    <今の resources ディレクトリ>
                  いま使っている renderer/resources（ships.json などがあるところ）。
                  ここに既にある項目は変えない。足りない項目だけを作る。
    <出力ディレクトリ>
                  <名前>_extra.json を書く。例: renderer_patch/resources/
                  （サーバーの組み立てで app.merge_ships_to_default() が既定のファイルに足し込む）
    --check       既にある項目も作ってみて、今のデータと食い違う数を表示する（生成の確かめ用）

GameParams.data の読み方（反転 → zlib → pickle）は広く知られているもの。
クラスは中身の辞書だけ取り出せればよいので、知らないクラスは空のクラスに置き換えて読む。
"""
import io
import json
import os
import pickle
import sys
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extract_scripts  # noqa: E402  同じ tools/ にある idx/pkg の読み出し


# ---------------------------------------------------------------- GameParams の読み込み

class _GPObject:
    def __init__(self, *args, **kwargs):
        pass

    def __setstate__(self, state):
        if isinstance(state, tuple) and len(state) == 2:
            state = state[0] or {}
        if isinstance(state, dict):
            self.__dict__.update(state)


class _Unpickler(pickle.Unpickler):
    _classes = {}

    def find_class(self, module, name):
        if module in ("copy_reg", "copyreg") and name == "_reconstructor":
            return lambda cls, base, state: cls()
        if module in ("__builtin__", "builtins") and name in (
                "object", "dict", "list", "set", "tuple", "frozenset"):
            import builtins
            return getattr(builtins, name)
        # それ以外のクラスは中身を入れる箱として扱う（コードは一切読み込まない）
        if name not in self._classes:
            self._classes[name] = type(name, (_GPObject,), {})
        return self._classes[name]


def _plain(o):
    if isinstance(o, _GPObject):
        o = o.__dict__
    if isinstance(o, dict):
        return {k: _plain(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_plain(v) for v in o]
    return o


def read_gameparams_bytes(client_dir):
    """クライアントの最新ビルドから content/GameParams.data を取り出す。"""
    idx_path, build = extract_scripts.find_latest_idx(client_dir)
    resources, volumes, files, full_path = extract_scripts.parse_idx(idx_path)
    for fi in files:
        rid = fi["resource_id"]
        if rid in resources and full_path(rid) == "content/GameParams.data":
            vol = next(iter(volumes.values()))
            with open(os.path.join(client_dir, "res_packages", vol), "rb") as fp:
                fp.seek(fi["offset"])
                raw = fp.read(fi["size"])
            if fi["comp"] == 0 and fi["size"] == fi["unpacked"]:
                return raw, build
            try:
                return zlib.decompress(raw, -15), build
            except zlib.error:
                return zlib.decompress(raw), build
    raise FileNotFoundError("content/GameParams.data が見つかりません: %s" % idx_path)


def load_gameparams(data):
    obj = _Unpickler(io.BytesIO(zlib.decompress(data[::-1])), encoding="latin1").load()
    if isinstance(obj, list):
        obj = obj[0]
    obj = _plain(obj)
    # 地域ごとの辞書（"", "RU", "NA", ...）になっている。"" が共通の値
    if "" in obj and isinstance(obj[""], dict):
        obj = obj[""]
    return obj


# ---------------------------------------------------------------- 艦名（英語の表示名）

def load_ship_names(client_dir):
    """res/texts/en/LC_MESSAGES/global.mo から IDS_<index> の英語名を読む。"""
    import struct
    _, build = extract_scripts.find_latest_idx(client_dir)
    mo = os.path.join(client_dir, "bin", build, "res", "texts", "en", "LC_MESSAGES", "global.mo")
    if not os.path.exists(mo):
        return {}
    with open(mo, "rb") as fp:
        buf = fp.read()
    # .mo の形式（gettext）。ヘッダーの文字コード指定が無いので gettext モジュールでは読めず、自分で読む
    magic, = struct.unpack_from("<I", buf, 0)
    e = "<" if magic == 0x950412de else ">"
    _, n, o_orig, o_trans = struct.unpack_from(e + "4I", buf, 4)
    names = {}
    for i in range(n):
        ln, off = struct.unpack_from(e + "2I", buf, o_orig + i * 8)
        tl, toff = struct.unpack_from(e + "2I", buf, o_trans + i * 8)
        key = buf[off:off + ln].decode("utf-8", "replace")
        if key.startswith("IDS_"):
            names[key] = buf[toff:toff + tl].decode("utf-8", "replace")
    return names  # {"IDS_PJSB705": "Kongō", ...}


# ---------------------------------------------------------------- 各ファイルの作り方

def _typeinfo(v):
    ti = v.get("typeinfo") if isinstance(v, dict) else None
    return ti if isinstance(ti, dict) else {}


def _ammo_ids(gp_by_name, component):
    """砲塔（HP_*）の ammoList を、名前ではなく GameParams の id の並びにする（重複は除く）。"""
    ids = []
    for key, val in component.items():
        if not (key.startswith("HP_") and isinstance(val, dict)):
            continue
        for ammo in val.get("ammoList", []) or []:
            a = gp_by_name.get(ammo)
            if a is not None and a.get("id") not in ids:
                ids.append(a.get("id"))
    return ids


def make_ship(gp_by_name, ship, names):
    info = _typeinfo(ship)
    hulls = {}
    components = {}
    upgrades = ship.get("ShipUpgradeInfo", {}) or {}
    for up_name, up in upgrades.items():
        if not (isinstance(up, dict) and "ucType" in up):
            continue
        comps = up.get("components", {}) or {}
        if up.get("ucType") == "_Hull":
            up_id = gp_by_name.get(up_name, {}).get("id")
            hull_names = comps.get("hull", []) or []
            if up_id is not None and hull_names:
                hull = ship.get(hull_names[0], {}) or {}
                hulls[str(up_id)] = [len(hull.get("burnNodes", []) or []),
                                     len(hull.get("floodNodes", []) or [])]
        for kind in ("atba", "artillery", "fireControl"):
            for cname in comps.get(kind, []) or []:
                comp = ship.get(cname)
                if not isinstance(comp, dict) or cname in components:
                    continue
                if kind == "fireControl":
                    components[cname] = {"maxDistCoef": comp.get("maxDistCoef")}
                elif kind == "artillery":
                    components[cname] = {"maxDist": comp.get("maxDist"),
                                         "ammo_list": _ammo_ids(gp_by_name, comp)}
                else:
                    components[cname] = {"ammo_list": _ammo_ids(gp_by_name, comp)}
    index = ship.get("index")
    name = names.get("IDS_%s" % index) or ship.get("name") or index
    return {
        "index": index,
        "name": name.upper(),
        "species": info.get("species"),
        "level": ship.get("level"),
        "hulls": hulls,
        "components": components,
        "nation": info.get("nation"),
    }


def make_abilities(gp_by_name, ship, type_ids, keys_by_type):
    """消耗品。type_ids は consumableType（"crashCrew" など）→ 番号、keys_by_type は残す値の名前。"""
    out = {"id_to_subtype": {}, "id_to_index": {},
           "params_id_to_subtype": {}, "params_id_to_index": {}}
    slots = ship.get("ShipAbilities", {}) or {}
    for slot in slots.values():
        for abil_name, subtype in (slot.get("abils", []) if isinstance(slot, dict) else []):
            abil = gp_by_name.get(abil_name)
            if not isinstance(abil, dict) or not isinstance(abil.get(subtype), dict):
                continue
            sub = abil[subtype]
            ctype = sub.get("consumableType")
            if ctype not in type_ids:
                continue
            tid = str(type_ids[ctype])
            out["id_to_subtype"][tid] = subtype
            out["id_to_index"][tid] = abil_name
            out["params_id_to_subtype"][str(abil["id"])] = subtype
            out["params_id_to_index"][str(abil["id"])] = abil.get("index")
            # 15.x では一部の値（regenerationHPSpeed など）が "logic" の下に移っている
            logic = sub.get("logic") if isinstance(sub.get("logic"), dict) else {}
            values = {}
            for k in keys_by_type.get(ctype, ()):
                if k in sub:
                    values[k] = sub[k]
                elif k in logic:
                    values[k] = logic[k]
            out["%s.%s" % (abil_name, subtype)] = values
    return out


def learn_ability_format(gp_by_name, abilities):
    """今の abilities.json から「consumableType → 番号」と「種類ごとに残す値の名前」を読み取る。"""
    type_ids, keys_by_type = {}, {}
    for entry in abilities.values():
        for tid, abil_name in entry.get("id_to_index", {}).items():
            subtype = entry.get("id_to_subtype", {}).get(tid)
            abil = gp_by_name.get(abil_name, {})
            sub = abil.get(subtype) if isinstance(abil, dict) else None
            if not isinstance(sub, dict):
                continue
            ctype = sub.get("consumableType")
            type_ids.setdefault(ctype, int(tid))
            keys = entry.get("%s.%s" % (abil_name, subtype), {})
            keys_by_type.setdefault(ctype, [])
            for k in keys:
                if k not in keys_by_type[ctype]:
                    keys_by_type[ctype].append(k)
    return type_ids, keys_by_type


def make_plane(gp_by_name, plane):
    bomb = gp_by_name.get(plane.get("bombName"), {})
    return [_typeinfo(plane).get("species"), bomb.get("ammoType")]


def make_modernization(mod):
    return {"modifiers": mod.get("modifiers", {}), "index": mod.get("index")}


# ---------------------------------------------------------------- 本体

def generate(gp, names, current):
    gp_by_name = {k: v for k, v in gp.items() if isinstance(v, dict)}
    type_ids, keys_by_type = learn_ability_format(gp_by_name, current["abilities"])
    gen = {"ships": {}, "abilities": {}, "planes": {}, "projectiles": {},
           "units": {}, "exteriors": {}, "modernizations": {}}
    for name, v in gp_by_name.items():
        t = _typeinfo(v).get("type")
        gid = v.get("id")
        if gid is None:
            continue
        key = str(gid)
        if t == "Ship":
            gen["ships"][key] = make_ship(gp_by_name, v, names)
            gen["abilities"][key] = make_abilities(gp_by_name, v, type_ids, keys_by_type)
        elif t == "Aircraft":
            gen["planes"][key] = make_plane(gp_by_name, v)
        elif t == "Projectile":
            if _typeinfo(v).get("species") == "Torpedo" and "speed" in v and "maxDist" in v:
                # 魚雷は [速さ（ノット → m/s）, 射程（km）]（今の projectiles.json と同じ形）
                gen["projectiles"][key] = [round(v["speed"] * 0.5144),
                                           round(v["maxDist"] * 30 / 1000)]
            else:
                gen["projectiles"][key] = v.get("ammoType")
        elif t == "Unit":
            gen["units"][key] = name
        elif t == "Exterior":
            gen["exteriors"][key] = name
        elif t == "Modernization":
            gen["modernizations"][key] = make_modernization(v)
    return gen


def _current_dict(current, kind):
    d = current.get(kind, {})
    if kind == "modernizations":
        d = d.get("modernizations", {})
    return d


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    check = "--check" in sys.argv
    if len(args) != 3:
        print(__doc__)
        sys.exit(1)
    client_dir, cur_dir, out_dir = args

    data, build = read_gameparams_bytes(client_dir)
    print("client build: %s（GameParams.data %d バイト）" % (build, len(data)))
    gp = load_gameparams(data)
    names = load_ship_names(client_dir)
    current = {}
    for kind in ("ships", "abilities", "planes", "projectiles", "units", "exteriors", "modernizations"):
        with open(os.path.join(cur_dir, kind + ".json"), encoding="utf-8") as fp:
            current[kind] = json.load(fp)
    gen = generate(gp, names, current)

    os.makedirs(out_dir, exist_ok=True)
    for kind, items in gen.items():
        cur = _current_dict(current, kind)
        missing = {k: v for k, v in items.items() if k not in cur}
        if kind == "abilities":
            # 艦として足すものだけ（ships に無い艦の消耗品）
            missing = {k: v for k, v in missing.items() if k in gen["ships"]}
        if check:
            same = [k for k in items if k in cur]
            diff = [k for k in same if json.loads(json.dumps(items[k])) != cur[k]]
            print("%-14s 既存 %5d 件と比べて 食い違い %4d 件（例: %s）"
                  % (kind, len(same), len(diff), diff[:3]))
        path = os.path.join(out_dir, kind + "_extra.json")
        with open(path, "w", encoding="utf-8", newline="\n") as fp:
            json.dump(dict(sorted(missing.items())), fp, ensure_ascii=False, indent=1, sort_keys=True)
            fp.write("\n")
        print("%-14s 足りない %4d 件 → %s" % (kind, len(missing), path))


if __name__ == "__main__":
    main()
