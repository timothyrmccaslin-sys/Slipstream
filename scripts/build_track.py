#!/usr/bin/env python3
"""Build one season race for the Race Playlist (public OpenF1 only, no credentials).

  python3 scripts/build_track.py --session-key 11420 --round 21 --gp "Las Vegas Grand Prix" \
      --date 2026-11-22 --circuit-key 152 --circuit "Las Vegas" --slug las_vegas \
      --lat 36.1147 --lon -115.173 [--span 0.03] [--tum-name X] [--gp-ways auto]

Writes web/classic/data/packs/<year>_r<NN>_<slug>_{race,meta,weather}.json, web/classic/data/<slug>_scenery.json
(unless the circuit already has scenery), adds the circuit to circuits.json with MultiViewer
corners, and adds/replaces the playlist entry in web/classic/data/packs/index.json. Does not commit.
"""
import argparse, json, math, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web" / "classic"


def run(cmd, log):
    print("+", " ".join(cmd), flush=True)
    with open(log, "a") as f:
        r = subprocess.run(cmd, cwd=ROOT, stdout=f, stderr=subprocess.STDOUT)
    if r.returncode:
        sys.exit(f"step failed ({r.returncode}): see {log}")


def reuse_current_photos(m):
    """Reuse the shipped current-season headshots, matched by driver NAME (numbers change between seasons:
    2025's #1 Verstappen must not get 2026's #1 Norris). No match -> no photo (initials)."""
    ref = json.loads((WEB / "data/packs/2026_r23_abu_dhabi_meta.json").read_text())["drivers"]
    by_name = {f"{d.get('first','')} {d.get('last','')}".strip().lower(): d["photo"] for d in ref.values() if d.get("photo")}
    for n, d in m.get("drivers", {}).items():
        ph = by_name.get(f"{d.get('first','')} {d.get('last','')}".strip().lower())
        if ph:
            d["photo"] = ph
        else:
            d.pop("photo", None)


def main():
    ap = argparse.ArgumentParser()
    for a in ("--gp", "--date", "--circuit", "--slug"):
        ap.add_argument(a, required=True)
    for a in ("--session-key", "--round", "--circuit-key"):
        ap.add_argument(a, type=int, required=True)
    ap.add_argument("--lat", type=float, required=True)
    ap.add_argument("--lon", type=float, required=True)
    ap.add_argument("--span", type=float, default=0.02, help="bbox half-size in degrees latitude")
    ap.add_argument("--tum-name", default="none")
    ap.add_argument("--gp-ways", default="auto")
    ap.add_argument("--year", type=int, default=2026)
    ap.add_argument("--streets", default=None, help="street circuits: OSM street names (pack_scenery --streets)")
    ap.add_argument("--relief", default=None, help="pass --relief to pack_scenery (flatten DEM spikes)")
    ap.add_argument("--rebuild-scenery", action="store_true")
    ap.add_argument("--skip-pack", action="store_true")
    a = ap.parse_args()

    stem = f"{a.year}_r{a.round:02d}_{a.slug}"
    rel = f"data/packs/{stem}"
    pack, meta, weather = (WEB / f"{rel}_{k}.json" for k in ("race", "meta", "weather"))
    log = f"/tmp/build_{stem}.log"
    Path(log).write_text("")
    if not (a.skip_pack and pack.exists()):
        run(["python3", "scripts/pack_session.py", "--session-key", str(a.session_key), "--tum-name", a.tum_name, "--out", str(pack)], log)
    run(["python3", "scripts/pack_drivers.py", "--session-key", str(a.session_key), "--pack", str(pack), "--out", str(meta)], log)
    # pack_drivers writes img/drivers/<n>.webp: keep the shipped current-season headshots instead
    subprocess.run(["git", "checkout", "--", "web/classic/img/drivers"], cwd=ROOT)
    subprocess.run(["git", "clean", "-fq", "--", "web/classic/img/drivers"], cwd=ROOT)
    m = json.loads(meta.read_text())
    reuse_current_photos(m)
    meta.write_text(json.dumps(m, separators=(",", ":")))
    run(["python3", "scripts/pack_weather.py", "--session-key", str(a.session_key), "--pack", str(pack), "--out", str(weather)], log)

    reg_path = WEB / "data/circuits.json"
    reg = json.loads(reg_path.read_text())
    have = reg["circuits"].get(str(a.circuit_key))
    scen_rel = (have or {}).get("scenery")
    if not scen_rel or a.rebuild_scenery:
        scen_rel = f"./data/{a.slug}_scenery.json"
        dlon = a.span / max(0.2, math.cos(math.radians(a.lat)))
        bbox = f"{a.lat - a.span:.4f},{a.lon - dlon:.4f},{a.lat + a.span:.4f},{a.lon + dlon:.4f}"
        run(["python3", "scripts/pack_scenery.py", "--pack", str(pack), f"--bbox={bbox}", "--tag", f"{a.slug}_",
             "--gp-ways", a.gp_ways, "--out", str(WEB / scen_rel[2:])] + (["--relief", a.relief] if a.relief else []) + (["--streets", a.streets] if a.streets else []), log)
    if not have:
        run(["node", "scripts/slim_circuit.mjs", str(a.circuit_key), str(pack), a.circuit, scen_rel, "--merge", str(reg_path)], log)
        run(["node", "scripts/bake_corners.mjs"], log)

    man_path = WEB / "data/packs/index.json"
    man = json.loads(man_path.read_text())
    entry = {"id": f"{stem}_race", "year": a.year, "round": a.round, "gp": a.gp, "date": a.date, "circuit": a.circuit,
             "circuitKey": a.circuit_key, "pack": f"./{rel}_race.json", "meta": f"./{rel}_meta.json",
             "weather": f"./{rel}_weather.json", "scenery": scen_rel}
    man["races"] = [r for r in man["races"] if r["id"] != entry["id"]] + [entry]
    man["races"].sort(key=lambda r: r.get("date", ""), reverse=True)
    man_path.write_text(json.dumps(man, indent=1) + "\n")
    print("done", stem, "log", log)


if __name__ == "__main__":
    main()
