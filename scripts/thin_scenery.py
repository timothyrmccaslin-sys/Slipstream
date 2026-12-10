#!/usr/bin/env python3
"""Thin a very large scenery file (long public-road circuits such as Pescara): keep buildings within --bld m of the
lap and minor roads within --road m; major roads (k>=3: tertiary and up), terrain, water, woods and grass are kept.
  python3 scripts/thin_scenery.py web/classic/data/pescara_scenery.json web/classic/data/tracks/pescara_track.json --bld 250"""
import argparse, json
import numpy as np
from scipy.spatial import cKDTree

ap = argparse.ArgumentParser()
ap.add_argument("scenery"); ap.add_argument("pack")
ap.add_argument("--bld", type=float, default=250.0); ap.add_argument("--road", type=float, default=600.0)
a = ap.parse_args()
sc = json.load(open(a.scenery)); pk = json.load(open(a.pack))
tree = cKDTree(np.asarray(pk["outline"], float))
near = lambda poly, r: tree.query(np.asarray(poly, float).mean(0))[0] <= r
n0 = (len(sc["buildings"]), len(sc["roads"]))
sc["buildings"] = [b for b in sc["buildings"] if near(b["p"], a.bld)]
sc["roads"] = [r for r in sc["roads"] if r.get("k", 0) >= 3 or near(r["p"], a.road)]
json.dump(sc, open(a.scenery, "w"), separators=(",", ":"))
print(f"buildings {n0[0]} -> {len(sc['buildings'])}, roads {n0[1]} -> {len(sc['roads'])}")
