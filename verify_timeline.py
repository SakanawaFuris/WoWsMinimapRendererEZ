"""Sanity-checks a timeline_export.py JSON output against basic expectations.

Usage: python verify_timeline.py <path/to/replay_timeline.json>
"""

import json
import sys


def verify(path: str) -> bool:
    with open(path, "r") as f:
        data = json.load(f)

    ok = True

    def check(label, cond):
        nonlocal ok
        status = "OK" if cond else "FAIL"
        if not cond:
            ok = False
        print(f"[{status}] {label}")

    meta = data.get("meta", {})
    ticks = data.get("ticks", [])

    check("meta present", bool(meta))
    check("map name set", bool(meta.get("map")))
    check("players present", len(meta.get("players", [])) > 0)
    check(
        "minimap_size is 760",
        meta.get("minimap_size") == 760,
    )
    check(
        "minimap_space_size > 0",
        meta.get("minimap_space_size", 0) > 0,
    )
    check(
        "minimap_scaling > 0",
        meta.get("minimap_scaling", 0) > 0,
    )
    check("ticks present", len(ticks) > 0)

    n_players = len(meta.get("players", []))
    print(f"  players: {n_players}")
    print(f"  ticks: {len(ticks)}")

    if ticks:
        max_vehicles = max(len(t["vehicles"]) for t in ticks)
        check("some tick has vehicles", max_vehicles > 0)
        print(f"  max vehicles in a single tick: {max_vehicles}")

        # (-2500, -2500) is the renderer's "off-map" sentinel for vehicles
        # that are not visible / out of range (see renderer/layers/ship.py),
        # not a real world coordinate. Exclude it from the range check.
        xs, ys = [], []
        for t in ticks:
            for v in t["vehicles"]:
                if (v["x"], v["y"]) == (-2500, -2500):
                    continue
                xs.append(v["x"])
                ys.append(v["y"])

        if xs:
            space = meta.get("minimap_space_size", 0)
            half = space / 2 if space else float("inf")
            x_range = (min(xs), max(xs))
            y_range = (min(ys), max(ys))
            print(f"  x range: {x_range}")
            print(f"  y range: {y_range}")
            check(
                "x range within map bounds",
                -half - 100 <= x_range[0] and x_range[1] <= half + 100,
            )
            check(
                "y range within map bounds",
                -half - 100 <= y_range[0] and y_range[1] <= half + 100,
            )

        species = {p["species"] for p in meta.get("players", [])}
        print(f"  species seen: {sorted(species)}")
        check("species resolved (no empty set)", len(species) > 0)

    return ok


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("Usage: python verify_timeline.py <timeline.json>")
        sys.exit(1)

    success = verify(sys.argv[1])
    sys.exit(0 if success else 1)
