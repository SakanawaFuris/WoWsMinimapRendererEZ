"""Exports a WoWs replay's ReplayData into a JSON timeline for the 3D viewer.

Coordinate system notes (verified against renderer.render.RendererBase):
- Vehicle.x / Vehicle.y are raw world coordinates in meters, centered at (0, 0).
- The 2D minimap image is 760x760px. To reproduce the same projection as the
  existing 2D renderer: px = round(x * minimap_scaling + minimap_size / 2),
  py = round(-y * minimap_scaling + minimap_size / 2) (y is flipped for image
  space). This JSON exports the raw world x/y/yaw untouched and includes
  minimap_size/minimap_space_size/minimap_scaling so consumers can reproduce
  that projection if they need to align with the minimap image.
- Vehicle.yaw is in degrees (2D renderer does icon.rotate(-yaw, ...), a PIL
  rotation which takes degrees).
- minimap_size/minimap_space_size/minimap_scaling come from
  renderer/resources/spaces/manifest.json (per-map [size, space_size,
  scaling]), not the space.settings XML file (which is unused by the
  renderer for coordinate scaling).
"""

import json
from pathlib import Path
from typing import Optional

from renderer.data import ReplayData
from renderer.resman import ResourceManager

DEFAULT_MANIFEST = [760, 1600, 0.475]


def _load_manifest_scaling(resman: ResourceManager, map_name: str) -> list:
    """Loads [minimap_size, minimap_space_size, minimap_scaling] for a map.

    Mirrors renderer.render.RendererBase._load_map_manifest's fallback chain.
    """
    try:
        manifest = resman.load_json("manifest.json", "spaces")
        return manifest[map_name]
    except KeyError:
        pass

    try:
        manifest = resman.load_json("manifest.json", "spaces", True)
        return manifest[map_name]
    except KeyError:
        return DEFAULT_MANIFEST


def _resolve_species(ships: dict, ship_params_id: int) -> str:
    ship = ships.get(ship_params_id)
    if ship is None:
        return "Cruiser"
    return ship.get("species", "Cruiser")


def _resolve_shell_type(projectiles: dict, params_id: int) -> str:
    """Resolves a shot's params_id to a shell type string (HE/AP/CS).

    ResourceManager.load_json converts numeric JSON keys to int (see
    ResourceManager.key_converter), so projectiles.json is keyed by int
    here (matching how renderer/layers/shot.py looks it up: no str()).
    Values are either a type string, or (for some entries, apparently
    unrelated ammo metadata) a [caliber, penetration] list; only the
    string form is a shell type we can color by.
    """
    shell_type = projectiles.get(params_id)
    if not isinstance(shell_type, str):
        return "UNKNOWN"
    return shell_type


def build_timeline(replay_data: ReplayData) -> dict:
    """Converts ReplayData into a JSON-serializable timeline dict."""
    resman = ResourceManager(replay_data.game_version)
    ships = resman.load_json("ships.json")
    projectiles = resman.load_json("projectiles.json")
    minimap_size, minimap_space_size, minimap_scaling = _load_manifest_scaling(
        resman, replay_data.game_map
    )

    players = []
    for pid, p in replay_data.player_info.items():
        players.append(
            {
                "player_id": pid,
                "name": p.name,
                "ship_id": p.ship_id,
                "ship_params_id": p.ship_params_id,
                "species": _resolve_species(ships, p.ship_params_id),
                "team_id": p.team_id,
                "relation": p.relation,
                "max_health": p.max_health,
            }
        )

    ticks = []
    for t in sorted(replay_data.events.keys()):
        events = replay_data.events[t]

        vehicles = [
            {
                "id": v.vehicle_id,
                "player_id": v.player_id,
                "x": v.x,
                "y": v.y,
                "yaw": v.yaw,
                "hp": v.health,
                "alive": v.is_alive,
                "visible": v.is_visible,
                "relation": v.relation,
            }
            for v in events.evt_vehicle.values()
        ]

        shots = [
            {
                "owner_id": s.owner_id,
                "origin": s.origin,
                "destination": s.destination,
                "t_time": s.t_time,
                "shell_type": _resolve_shell_type(projectiles, s.params_id),
            }
            for s in events.evt_shot
        ]

        torpedoes = [
            {
                "shot_id": tp.shot_id,
                "owner_id": tp.owner_id,
                "origin": tp.origin,
                "yaw": tp.yaw,
                "speed_bw": tp.speed_bw,
            }
            for tp in events.evt_torpedo.values()
        ]

        smokes = [
            {"entity_id": sm.entity_id, "radius": sm.radius, "points": sm.points}
            for sm in events.evt_smoke.values()
        ]

        planes = [
            {
                "plane_id": pl.plane_id,
                "owner_id": pl.owner_id,
                "position": pl.position,
                "relation": pl.relation,
            }
            for pl in events.evt_plane.values()
        ]

        caps = [
            {
                "position": c.position,
                "radius": c.radius,
                "team_id": c.team_id,
                "progress": c.progress,
            }
            for c in events.evt_control.values()
        ]

        frags = [
            {
                "killed_id": f.killed_id,
                "fragger_id": f.fragger_id,
                "death_type": f.death_type,
            }
            for f in events.evt_frag
        ]

        score = {relation: s.score for relation, s in events.evt_score.items()}

        ticks.append(
            {
                "t": t,
                "time_left": events.time_left,
                "vehicles": vehicles,
                "shots": shots,
                "torpedoes": torpedoes,
                "smokes": smokes,
                "planes": planes,
                "caps": caps,
                "frags": frags,
                "score": score,
            }
        )

    return {
        "meta": {
            "map": replay_data.game_map,
            "game_version": replay_data.game_version,
            "minimap_size": minimap_size,
            "minimap_space_size": minimap_space_size,
            "minimap_scaling": minimap_scaling,
            "owner_id": replay_data.owner_id,
            "players": players,
        },
        "ticks": ticks,
    }


def export_replay(replay_path: str, output_path: Optional[str] = None) -> str:
    """Parses a replay file and writes its timeline JSON. Returns the output path."""
    from replay_parser import ReplayParser

    path = Path(replay_path)
    if output_path is None:
        output_path = str(path.parent.joinpath(f"{path.stem}_timeline.json"))

    with open(replay_path, "rb") as f:
        replay_info = ReplayParser(f, strict=True, raw_data_output=False).get_info()

    replay_data = replay_info["hidden"]["replay_data"]
    timeline = build_timeline(replay_data)

    with open(output_path, "w") as fp:
        json.dump(timeline, fp)

    return output_path


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("replay", type=str, help="Path to a .wowsreplay file")
    parser.add_argument("-o", "--output", type=str, default=None)
    namespace = parser.parse_args()

    out = export_replay(namespace.replay, namespace.output)
    print(f"Timeline written to: {out}")
