#!/usr/bin/env python3
"""web/classic/data/tracks/index.json: the Tracks browser manifest (every circuit, map only; never the Race Playlist).

Two kinds of entry:
  * "race": a circuit in web/classic/data/circuits.json (it also has races in the Race Playlist); the app builds
    its map from circuits.json, so the entry only names the circuitKey.
  * "map":  a circuit with no OpenF1 race data, built by build_trackmap.py into web/classic/data/tracks/<slug>_track.json.
Years and Grand Prix names come from scripts/f1_circuits.json (Jolpica / Ergast schedules, 1950-2026).

  python3 scripts/tracks_index.py        # (re)seed the race-circuit entries, keep the map entries
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web" / "classic"
IDX = WEB / "data/tracks/index.json"
F1 = json.loads((ROOT / "scripts/f1_circuits.json").read_text())["circuits"]

# circuits.json key (F1 timing / MultiViewer circuit key) -> Jolpica circuitId
RACE_CIRCUITS = {
    2: "silverstone", 4: "hungaroring", 6: "imola", 7: "spa", 9: "americas", 10: "albert_park", 12: "sepang",
    14: "interlagos", 15: "catalunya", 19: "red_bull_ring", 22: "monaco", 23: "villeneuve", 39: "monza",
    46: "suzuka", 49: "shanghai", 55: "zandvoort", 61: "marina_bay", 63: "bahrain", 65: "rodriguez",
    70: "yas_marina", 144: "baku", 149: "jeddah", 150: "losail", 151: "miami", 152: "vegas", 153: "madring",
}


def f1_fields(cid):
    c = F1[cid]
    ys = c["years"]
    return {"jolpica": cid, "name": c["name"], "place": c["place"], "country": c["country"], "gp": c["gp"],
            "first": ys[0], "last": ys[-1], "seasons": len(ys)}


def load():
    if IDX.exists():
        return json.loads(IDX.read_text())
    return {"v": 1, "note": "Tracks browser manifest: every circuit, map only. Never part of the Race Playlist.", "tracks": []}


def save(man):
    man["tracks"].sort(key=lambda t: (-int(t.get("last") or 0), t["name"]))
    IDX.parent.mkdir(parents=True, exist_ok=True)
    IDX.write_text(json.dumps(man, indent=1, ensure_ascii=False) + "\n")


def upsert(entry):
    man = load()
    man["tracks"] = [t for t in man["tracks"] if t.get("id") != entry["id"]]
    man["tracks"].append(entry)
    save(man)


def seed_races():
    circ = json.loads((WEB / "data/circuits.json").read_text())["circuits"]
    races = json.loads((WEB / "data/packs/index.json").read_text())["races"]
    man = load()
    keep = [t for t in man["tracks"] if t.get("kind") != "race"]
    for key, cid in RACE_CIRCUITS.items():
        c = circ[str(key)]
        n = sum(1 for r in races if r.get("circuitKey") == key)
        keep.append({"id": f"track_{cid}", "kind": "race", **f1_fields(cid), "circuitKey": key,
                     "scenery": c.get("scenery"), "playlistRaces": n, "source": c.get("source", "")})
    man["tracks"] = keep
    save(man)
    return man


if __name__ == "__main__":
    m = seed_races()
    print(len(m["tracks"]), "tracks")
