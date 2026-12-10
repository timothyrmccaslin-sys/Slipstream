#!/usr/bin/env python3
"""Build web/app/tracks.json (geometry for the Rust app) from the classic track data."""
import json, math, os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = os.path.join(ROOT, "web", "classic", "data")
idx = json.load(open(os.path.join(D, "tracks", "index.json")))["tracks"]
circ = json.load(open(os.path.join(D, "circuits.json")))["circuits"]

def dec(pts, n=360):
    if len(pts) <= n: return pts
    return [pts[int(i * len(pts) / n)] for i in range(n)]

def rnd(pts): return [[round(x, 1), round(y, 1)] for x, y in pts]

def length(o):
    return sum(math.dist(o[i], o[(i + 1) % len(o)]) for i in range(len(o)))

out = []
for t in idx:
    if t.get("kind") == "race":
        g = circ[str(t["circuitKey"])]["track"]
    else:
        g = json.load(open(os.path.join(D, "tracks", os.path.basename(t["track"]))))
    o, l, r = g["outline"], g.get("left"), g.get("right")
    n = min(len(o), 360)
    o2 = dec(o, n)
    half = 6.0
    if l and r and len(l) == len(o):
        ws = [math.dist(a, b) / 2 for a, b in zip(dec(l, n), dec(r, n))]
        half = round(sorted(ws)[len(ws) // 2], 1)
    lap = t.get("lapM") or g.get("len") or length(o)
    out.append({"id": t["id"], "name": t["name"], "place": t.get("place", ""), "country": t.get("country", ""),
                "lap_m": round(lap, 1), "half_w": half, "outline": rnd(o2)})
json.dump({"v": 1, "source": "Slipstream classic track data (public OpenF1 / MultiViewer outlines)", "tracks": out},
          open(os.path.join(ROOT, "web", "app", "tracks.json"), "w"), separators=(",", ":"))
print(len(out), "tracks", os.path.getsize(os.path.join(ROOT, "web", "app", "tracks.json")), "bytes")
