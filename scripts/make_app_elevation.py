#!/usr/bin/env python3
"""Add elevation to web/app/tracks.json (build time only; the app never calls OpenF1).

Per track, two static fields:
  z        metres above the lowest point of the lap, one per outline point.
           Source: OpenF1 car location (x, y, z; public, CC BY-NC-SA 4.0) for one clean race lap,
           matched to the outline by nearest point. Tracks without OpenF1 sessions (pre-2023 venues)
           fall back to the terrain grid below, sampled under the outline.
  ground   a small hillshade grid of the land around the circuit (u8, base64) for the dark map,
           from the repo's existing scenery height grids (AWS Terrain Tiles / Mapzen, SRTM et al.).
Re-run after make_app_tracks.py. Downloads are cached in $OPENF1_CACHE (default ../openf1-cache).
"""
import base64, json, math, os, sys, time, urllib.error, urllib.request, urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = os.path.join(ROOT, "web", "classic", "data")
OUT = os.path.join(ROOT, "web", "app", "tracks.json")
CACHE = os.environ.get("OPENF1_CACHE", os.path.join(os.path.dirname(ROOT), "openf1-cache"))
os.makedirs(CACHE, exist_ok=True)
API = "https://api.openf1.org/v1/"
UNIT = 0.1  # OpenF1 location units are decimetres


def get(path, **q):
    key = path + "_" + "_".join(f"{k}-{v}" for k, v in sorted(q.items()))
    key = "".join(c if c.isalnum() or c in "-_." else "_" for c in key)[:180] + ".json"
    fp = os.path.join(CACHE, key)
    if os.path.exists(fp):
        return json.load(open(fp))
    url = API + path + "?" + "&".join(f"{k}={urllib.parse.quote(str(v), safe=':+-.')}" for k, v in q.items())
    for attempt in range(6):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "slipstream-build"}), timeout=60) as r:
                data = json.load(r)
            break
        except urllib.error.HTTPError as e:
            if e.code == 404:  # OpenF1 answers 404 for "no rows"
                data = []
                break
            print("  retry", attempt, e, file=sys.stderr)
            time.sleep(2 + attempt * 3)
        except Exception as e:  # transient
            print("  retry", attempt, e, file=sys.stderr)
            time.sleep(2 + attempt * 3)
    else:
        raise SystemExit("OpenF1 unreachable: " + url)
    json.dump(data, open(fp, "w"))
    time.sleep(0.4)
    return data


def iso_plus(ts, secs):
    from datetime import datetime, timedelta
    t = datetime.fromisoformat(ts.replace("Z", "+00:00")) + timedelta(seconds=secs)
    return t.isoformat()


def openf1_laps(circuit_key):
    """Yield (x, y, z) metre laps at this circuit, newest race first."""
    sessions = [s for s in get("sessions", circuit_key=circuit_key, session_name="Race") if not s.get("is_cancelled")]
    sessions.sort(key=lambda s: s["date_start"], reverse=True)
    for s in sessions[:4]:
        laps = get("laps", session_key=s["session_key"], driver_number=1) or []
        if not laps:
            drivers = get("drivers", session_key=s["session_key"])
            if not drivers:
                continue
            laps = get("laps", session_key=s["session_key"], driver_number=drivers[0]["driver_number"])
        good = [l for l in laps if l.get("lap_duration") and l.get("date_start") and not l.get("is_pit_out_lap") and (l.get("lap_number") or 0) > 3]
        if not good:
            continue
        good.sort(key=lambda l: l["lap_duration"])
        lap = good[len(good) // 3]  # a representative clean lap, not an outlier
        a = lap["date_start"]
        b = iso_plus(a, lap["lap_duration"] + 0.5)
        loc = get("location", session_key=s["session_key"], driver_number=lap["driver_number"], **{"date>": a, "date<": b})
        pts = [(p["x"] * UNIT, p["y"] * UNIT, p["z"] * UNIT) for p in loc if p.get("x") is not None]
        if len(pts) > 100:
            yield pts, f'{s["year"]} {s["location"]} race, lap {lap["lap_number"]}'


def nearest(px, py, pts):
    best, bi = 1e18, 0
    for i, q in enumerate(pts):
        d = (q[0] - px) ** 2 + (q[1] - py) ** 2
        if d < best:
            best, bi = d, i
    return bi, math.sqrt(best)


def smooth_closed(v, r):
    n = len(v)
    return [sum(v[(i + k) % n] for k in range(-r, r + 1)) / (2 * r + 1) for i in range(n)]


def decode_heights(g):
    b = base64.b64decode(g["cm"])
    return [(b[2 * i] | (b[2 * i + 1] << 8)) / 100 for i in range(g["w"] * g["h"])]


def sampler(g, H):
    def z(x, y):
        fx = min(max((x - g["x0"]) / g["step"], 0), g["w"] - 1.001)
        fy = min(max((y - g["y0"]) / g["step"], 0), g["h"] - 1.001)
        i, j = int(fx), int(fy)
        ax, ay, w = fx - i, fy - j, g["w"]
        return (H[j * w + i] * (1 - ax) * (1 - ay) + H[j * w + i + 1] * ax * (1 - ay)
                + H[(j + 1) * w + i] * (1 - ax) * ay + H[(j + 1) * w + i + 1] * ax * ay)
    return z


def ground_grid(outline, g, H, n=48):
    """Hillshade (0..255) on an n×n-ish grid covering the outline bounds plus a margin."""
    z = sampler(g, H)
    xs, ys = [p[0] for p in outline], [p[1] for p in outline]
    span = max(max(xs) - min(xs), max(ys) - min(ys))
    m = span * 0.18
    x0, y0, x1, y1 = min(xs) - m, min(ys) - m, max(xs) + m, max(ys) + m
    step = max(x1 - x0, y1 - y0) / (n - 1)
    w, h = int((x1 - x0) / step) + 1, int((y1 - y0) / step) + 1
    vals = []
    light = (-0.62, 0.55, 0.56)
    e = 6.0  # stronger slopes for shading, the heights here are gentle
    for j in range(h):
        for i in range(w):
            x, y = x0 + i * step, y0 + j * step
            hx = (z(x + step, y) - z(x - step, y)) / (2 * step) * e
            hy = (z(x, y + step) - z(x, y - step)) / (2 * step) * e
            l = math.sqrt(hx * hx + hy * hy + 1)
            lam = (-hx * light[0] - hy * light[1] + light[2]) / l
            vals.append(max(0, min(255, int(round(lam * 255)))))
    return {"x0": round(x0, 1), "y0": round(y0, 1), "step": round(step, 2), "w": w, "h": h,
            "shade": base64.b64encode(bytes(vals)).decode()}


def main():
    tf = json.load(open(OUT))
    idx = {t["id"]: t for t in json.load(open(os.path.join(D, "tracks", "index.json")))["tracks"]}
    report = []
    for t in tf["tracks"]:
        meta = idx[t["id"]]
        sc = json.load(open(os.path.join(D, os.path.basename(meta["scenery"]))))
        g = sc.get("heights")
        H = decode_heights(g) if g and g.get("cm") else None
        out = t["outline"]
        zs, src = None, None
        if meta.get("kind") == "race" and meta.get("circuitKey"):
            for pts, label in openf1_laps(meta["circuitKey"]):
                # outline and OpenF1 share a frame (outlines were built from OpenF1 x/y); check the fit
                near = [nearest(p[0], p[1], pts) for p in out]
                rms = math.sqrt(sum(d * d for _, d in near) / len(near))
                if rms < 15:
                    zs = [pts[i][2] for i, _ in near]
                    src = f"OpenF1 {label} (fit {rms:.1f} m)"
                    break
                print(f"  {t['id']}: {label} does not line up (rms {rms:.0f} m)", file=sys.stderr)
        if zs is None and H:
            z = sampler(g, H)
            zs = [z(p[0], p[1]) for p in out]
            src = "terrain grid (AWS Terrain Tiles)"
        if zs is None:
            zs, src = [0.0] * len(out), "flat"
        zs = smooth_closed(smooth_closed(zs, 3), 3)
        lo = min(zs)
        t["z"] = [round(v - lo, 1) for v in zs]
        t["z_src"] = src
        if H:
            t["ground"] = ground_grid(out, g, H)
        else:
            t.pop("ground", None)
        report.append((t["id"], round(max(t["z"]), 1), src))
        print(f"{t['id']:28s} relief {max(t['z']):6.1f} m  {src}", flush=True)
    tf["v"] = 2
    tf["source"] = ("Slipstream track data (public OpenF1 / MultiViewer outlines); elevation from OpenF1 car location z "
                    "where available, otherwise AWS Terrain Tiles (Mapzen, SRTM et al.)")
    json.dump(tf, open(OUT, "w"), separators=(",", ":"))
    print(len(tf["tracks"]), "tracks", os.path.getsize(OUT), "bytes")


if __name__ == "__main__":
    main()
