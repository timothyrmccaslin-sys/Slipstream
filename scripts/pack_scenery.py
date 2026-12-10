#!/usr/bin/env python3
"""Build a track scenery pack (buildings, roads, other circuits, water, woods,
terrain contours and a hillshade) in the same metre frame as a race pack.

Sources (fetched once, cached in scenery-cache/, which is not committed):
  * OpenStreetMap via Overpass (ODbL, (c) OpenStreetMap contributors)
  * AWS Terrain Tiles, terrarium encoding (Mapzen; SRTM / other public DEMs)

The OSM raceway geometry is aligned onto the OpenF1 reference outline with
ICP (rotation, translation, mirror, scale), so every layer lines up with
where the cars are drawn.

  python3 scripts/pack_scenery.py --pack web/classic/data/silverstone_2024_race.json \
      --bbox 52.050,-1.045,52.092,-0.985 --out web/classic/data/silverstone_scenery.json
"""
import argparse, os, io, json, math, time, urllib.parse, urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

UA = "F1Dash-scenery-packer/1.0 (+https://github.com/timothyrmccaslin-sys/F1Dash)"
OVERPASS = [
    "https://lz4.overpass-api.de/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
TERRAIN = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "scenery-cache"


def http(url, data=None, timeout=180):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def overpass(query, name):
    path = CACHE / name
    if path.exists():
        return json.loads(path.read_text())
    body = urllib.parse.urlencode({"data": query}).encode()
    last = None
    for ep in [e for _ in range(3) for e in OVERPASS]:  # mirrors are flaky: three rounds
        try:
            raw = http(ep, body)
            data = json.loads(raw)  # only cache a real JSON answer
            path.write_bytes(raw)
            time.sleep(2)
            return data
        except Exception as e:  # try the next mirror
            last = e
            time.sleep(8)
    raise SystemExit(f"overpass failed: {last}")


# --- projection ---------------------------------------------------------
class LocalProj:
    def __init__(self, lat0, lon0):
        self.lat0, self.lon0 = lat0, lon0
        self.kx = 111320.0 * math.cos(math.radians(lat0))
        self.ky = 110540.0

    def __call__(self, lat, lon):
        return ((lon - self.lon0) * self.kx, (lat - self.lat0) * self.ky)


def densify(pts, step):
    out = []
    for (x0, y0), (x1, y1) in zip(pts[:-1], pts[1:]):
        d = math.hypot(x1 - x0, y1 - y0)
        k = max(1, int(d / step))
        for i in range(k):
            a = i / k
            out.append((x0 + a * (x1 - x0), y0 + a * (y1 - y0)))
    if pts:
        out.append(pts[-1])
    return out


# --- alignment ----------------------------------------------------------
def nn_dist(a, b):
    """For each row of a, distance to nearest row of b, and that index."""
    try:
        from scipy.spatial import cKDTree
        d, i = cKDTree(np.asarray(b, float)).query(np.asarray(a, float))
        return d, i
    except ImportError:
        pass
    best_d = np.full(len(a), np.inf)
    best_i = np.zeros(len(a), dtype=int)
    for s in range(0, len(b), 2048):
        blk = b[s:s + 2048]
        d = ((a[:, None, :] - blk[None, :, :]) ** 2).sum(-1)
        i = d.argmin(1)
        v = d[np.arange(len(a)), i]
        m = v < best_d
        best_d[m] = v[m]
        best_i[m] = i[m] + s
    return np.sqrt(best_d), best_i


def fit_similarity(src, dst, allow_scale=True):
    sc, dc = src.mean(0), dst.mean(0)
    s0, d0 = src - sc, dst - dc
    h = s0.T @ d0
    u, sig, vt = np.linalg.svd(h)
    r = vt.T @ u.T
    if np.linalg.det(r) < 0:
        vt[-1] *= -1
        r = vt.T @ u.T
    scale = (sig.sum() / (s0 ** 2).sum()) if allow_scale else 1.0
    t = dc - scale * (r @ sc)
    return scale, r, t


def align(osm_pts, outline, mirrors=(False, True)):
    """Find T(osm) ~ outline. Returns (scale, R, mirror, t, rms)."""
    dst = np.asarray(outline, float)
    best = None
    for mirror in mirrors:
        src0 = np.asarray(osm_pts, float).copy()
        if mirror:
            src0[:, 1] *= -1
        for deg in range(0, 360, 4):
            a = math.radians(deg)
            r = np.array([[math.cos(a), -math.sin(a)], [math.sin(a), math.cos(a)]])
            s = 1.0
            # outline centroid ~ GP loop centroid; the GP loop is most of the OSM raceways
            t = dst.mean(0) - (r @ src0.mean(0))
            for _ in range(30):
                cur = (s * (r @ src0.T)).T + t
                d, idx = nn_dist(cur, dst)  # each GP-corner point -> nearest outline point
                keep = d <= np.quantile(d, 0.92)
                s, r, t = fit_similarity(src0[keep], dst[idx[keep]])
                s = float(np.clip(s, 0.9, 1.1))
            cur = (s * (r @ src0.T)).T + t
            d, _ = nn_dist(cur, dst)
            rms = float(np.sqrt((d ** 2).mean()))
            if best is None or rms < best[4]:
                best = (s, r, mirror, t, rms)
    return best


def make_tf(rec):
    s, r, mirror, t, _ = rec

    def tf(pts):
        a = np.asarray(pts, float).reshape(-1, 2).copy()
        if mirror:
            a[:, 1] *= -1
        return (s * (r @ a.T)).T + t

    return tf


# --- terrain ------------------------------------------------------------
def tile_xy(lat, lon, z):
    n = 2 ** z
    x = (lon + 180.0) / 360.0 * n
    y = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n
    return x, y


def fetch_dem(bbox, z=14):
    s, w, n, e = bbox
    x0, y1 = tile_xy(s, w, z)
    x1, y0 = tile_xy(n, e, z)
    tx0, tx1, ty0, ty1 = int(x0), int(x1), int(y0), int(y1)
    rows = []
    for ty in range(ty0, ty1 + 1):
        row = []
        for tx in range(tx0, tx1 + 1):
            p = CACHE / f"terrarium_{z}_{tx}_{ty}.png"  # tiles are keyed by x/y so they never collide
            if not p.exists():
                p.write_bytes(http(TERRAIN.format(z=z, x=tx, y=ty)))
                time.sleep(0.4)
            im = np.asarray(Image.open(p).convert("RGB"), float)
            row.append(im[..., 0] * 256 + im[..., 1] + im[..., 2] / 256 - 32768)
        rows.append(np.hstack(row))
    dem = np.vstack(rows)

    def lonlat_of(px, py):
        nn = 2 ** z
        lon = (tx0 + px / 256.0) / nn * 360.0 - 180.0
        lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (ty0 + py / 256.0) / nn))))
        return lat, lon

    return dem, lonlat_of, (tx0, ty0, z)


def bilinear(img, x, y):
    h, w = img.shape
    x = np.clip(x, 0, w - 1.001)
    y = np.clip(y, 0, h - 1.001)
    x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
    ax, ay = x - x0, y - y0
    return (img[y0, x0] * (1 - ax) * (1 - ay) + img[y0, x0 + 1] * ax * (1 - ay)
            + img[y0 + 1, x0] * (1 - ax) * ay + img[y0 + 1, x0 + 1] * ax * ay)


def marching_squares(grid, level, xs, ys):
    """Return polylines (in world coords) for one iso level."""
    h, w = grid.shape
    segs = []
    b = grid >= level
    for j in range(h - 1):
        for i in range(w - 1):
            c = (b[j, i] << 3) | (b[j, i + 1] << 2) | (b[j + 1, i + 1] << 1) | b[j + 1, i]
            if c == 0 or c == 15:
                continue
            v = (grid[j, i], grid[j, i + 1], grid[j + 1, i + 1], grid[j + 1, i])
            p = ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1))

            def edge(k):
                a, bb = k, (k + 1) % 4
                va, vb = v[a], v[bb]
                f = 0.5 if vb == va else (level - va) / (vb - va)
                return (p[a][0] + f * (p[bb][0] - p[a][0]), p[a][1] + f * (p[bb][1] - p[a][1]))

            table = {1: [(2, 3)], 2: [(1, 2)], 3: [(1, 3)], 4: [(0, 1)], 5: [(0, 3), (1, 2)],
                     6: [(0, 2)], 7: [(0, 3)], 8: [(0, 3)], 9: [(0, 2)], 10: [(0, 1), (2, 3)],
                     11: [(0, 1)], 12: [(1, 3)], 13: [(1, 2)], 14: [(2, 3)]}
            for e0, e1 in table[c]:
                segs.append((edge(e0), edge(e1)))
    # chain segments
    key = lambda q: (round(q[0], 4), round(q[1], 4))
    adj = {}
    for k, (a, bb) in enumerate(segs):
        adj.setdefault(key(a), []).append(k)
        adj.setdefault(key(bb), []).append(k)
    used = [False] * len(segs)
    lines = []
    for k in range(len(segs)):
        if used[k]:
            continue
        used[k] = True
        a, bb = segs[k]
        line = [a, bb]
        for end in (1, 0):
            while True:
                tip = line[-1] if end else line[0]
                nxt = None
                for kk in adj.get(key(tip), []):
                    if not used[kk]:
                        nxt = kk
                        break
                if nxt is None:
                    break
                used[nxt] = True
                s0, s1 = segs[nxt]
                q = s1 if key(s0) == key(tip) else s0
                if end:
                    line.append(q)
                else:
                    line.insert(0, q)
        if len(line) >= 4:
            lines.append([(xs[0] + x * (xs[1] - xs[0]), ys[0] + y * (ys[1] - ys[0])) for x, y in line])
    return lines


def simplify(pts, tol):
    if len(pts) < 3:
        return pts
    a = np.asarray(pts)
    keep = np.zeros(len(a), bool)
    keep[0] = keep[-1] = True
    stack = [(0, len(a) - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        p, q = a[i], a[j]
        d = q - p
        L = math.hypot(*d)
        seg = a[i + 1:j]
        if L < 1e-6:
            # closed ring (first == last): use distance to that point, or the
            # whole ring collapses to its endpoints
            dist = np.hypot(seg[:, 0] - p[0], seg[:, 1] - p[1])
        else:
            dist = np.abs(d[0] * (seg[:, 1] - p[1]) - d[1] * (seg[:, 0] - p[0])) / L
        k = int(dist.argmax())
        if dist[k] > tol:
            keep[i + 1 + k] = True
            stack += [(i, i + 1 + k), (i + 1 + k, j)]
    return a[keep].tolist()


def poly_area(p):
    a = np.asarray(p)
    return 0.5 * abs(np.dot(a[:, 0], np.roll(a[:, 1], 1)) - np.dot(a[:, 1], np.roll(a[:, 0], 1)))


def q(pts):
    return [[round(x, 1), round(y, 1)] for x, y in pts]


def building_height(tags, area):
    for k in ("height", "building:height"):
        v = tags.get(k)
        if v:
            try:
                return float(str(v).split()[0])
            except ValueError:
                pass
    lv = tags.get("building:levels")
    if lv:
        try:
            return float(lv) * 3.4
        except ValueError:
            pass
    if tags.get("building") in ("grandstand",) or "grandstand" in tags.get("name", "").lower():
        return 14.0
    if area > 6000:
        return 13.0
    if area > 1500:
        return 9.0
    if area > 300:
        return 6.0
    return 4.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pack", required=True)
    ap.add_argument("--bbox", required=True, help="south,west,north,east")
    ap.add_argument("--out", required=True)
    ap.add_argument("--margin", type=float, default=420.0)
    ap.add_argument("--floor", type=float, default=None, help="clamp terrain at/above this height (m); hides sea-floor bathymetry on coastal circuits")
    ap.add_argument("--relief", type=float, default=None, help="clip terrain to median +/- this many metres")
    ap.add_argument("--smooth", type=int, default=2, help="terrain smoothing passes (more for flat circuits)")
    ap.add_argument("--streets", default="", help="street circuits: comma-separated OSM street names the race runs on; "
                    "fits the outline onto those roads (trimmed ICP) instead of raceway ways")
    ap.add_argument("--clear", type=float, default=8.0, help="drop buildings within this many metres of the "
                    "racing line (the track runs under/through halls at e.g. Madring; they would hide it)")
    ap.add_argument("--tag", default="", help="cache-file prefix for this circuit (keeps circuits' caches apart)")
    ap.add_argument("--gp-ways", default="Abbey,Farm Curve,Village,The Loop,Aintree,Wellington Straight,"
                    "Brooklands,Luffield,Woodcote,Copse,Maggotts,Becketts,Chapel Curve,Hangar Straight,"
                    "Stowe,Vale,Club,Hamilton Straight",
                    help="OSM raceway names that belong to the race layout (used for alignment)")
    args = ap.parse_args()
    CACHE.mkdir(exist_ok=True)
    s, w, n, e = [float(v) for v in args.bbox.split(",")]
    bb = f"({s},{w},{n},{e})"

    pack = json.loads(Path(args.pack).read_text())
    outline = pack["outline"]

    race = overpass(f'[out:json][timeout:60];way["highway"="raceway"]{bb};out geom;', f"{args.tag}raceways.json")
    osm = overpass(
        "[out:json][timeout:160];("
        f'way["building"]{bb};way["highway"]{bb};way["natural"="water"]{bb};'
        f'way["landuse"]{bb};way["natural"="wood"]{bb};);out geom;',
        f"{args.tag}osm.json",
    )
    proj = LocalProj((s + n) / 2, (w + e) / 2)

    def geo(el):
        return [proj(g["lat"], g["lon"]) for g in el.get("geometry", [])]

    gp_names = set(a.strip().lower() for a in args.gp_ways.split(","))
    rpts = []
    raceways = []
    for el in race["elements"]:
        g = geo(el)
        if len(g) >= 2:
            tags = el.get("tags", {})
            raceways.append((tags, g))
            if tags.get("name", "").strip().lower() in gp_names or f"id:{el.get('id')}" in gp_names:  # id:<osm way> for unnamed GP loops
                rpts += densify(g, 6.0)
    dst = densify([tuple(p) for p in outline] + [tuple(outline[0])], 6.0)
    if args.streets:
        names = set(x.strip() for x in args.streets.split(",") if x.strip())
        rp = np.asarray([pt for el in osm["elements"]
                         if el.get("tags", {}).get("highway") and el["tags"].get("name") in names
                         for pt in densify(geo(el), 4.0)], float)
        if len(rp) < 200:
            raise SystemExit("--streets: too few named road points")
        si, ri, _, ti, _ = align(dst, rp, mirrors=(False,))  # outline -> named streets
        src = np.asarray(dst, float)
        ra = np.asarray([pt for el in osm["elements"] if el.get("tags", {}).get("highway")
                         for pt in densify(geo(el), 4.0)], float)
        # trimmed ICP: named streets at scale 1 (coarse), then every road at scale 1, then every road with scale.
        # Sections off the named streets (bridges, plazas) don't pull the fit.
        for rp_, free, qq in ((rp, False, 0.7), (ra, False, 0.85), (ra, True, 0.85)):
            for _ in range(40):
                cur = (si * (ri @ src.T)).T + ti
                d, idx = nn_dist(cur, rp_)
                keep = d <= np.quantile(d, qq)
                s2, ri, ti = fit_similarity(src[keep], rp_[idx[keep]], allow_scale=free)
                if free:
                    si = s2
                else:
                    si = 1.0
                    ti = rp_[idx[keep]].mean(0) - (ri @ src[keep].T).T.mean(0)
        rp = ra
        d, _ = nn_dist((si * (ri @ src.T)).T + ti, rp)
        rms_all = float(np.sqrt((d ** 2).mean()))
        rms_in = float(np.sqrt((d[d <= np.quantile(d, 0.9)] ** 2).mean()))
        print(f"  streets fit: {len(rp)} road pts, rms={rms_all:.2f} m, inlier(90%) rms={rms_in:.2f} m, median={float(np.median(d)):.2f} m scale={si:.4f}")
        if not (0.95 < si < 1.05) or rms_in > 6.0:
            raise SystemExit("--streets fit rejected (scale or inlier rms out of range)")
        rt = ri.T
        rec = (1.0 / si, rt, False, -(1.0 / si) * (rt @ ti), rms_all)
    elif args.gp_ways.startswith(("icp:", "icproads:")):
        # --gp-ways icp:id:1,id:2,...: seed the fit with those raceway ways, then refine with a reverse trimmed ICP
        # (every outline point -> nearest raceway point of the whole circuit). Robust to layout variants, chicane
        # bypasses and long ways that only partly follow the GP loop. rms reported = outline->raceway over matched points.
        roads_too = args.gp_ways.startswith("icproads:")  # circuits partly on public roads (OSM raceway incomplete)
        seed = set(x.strip() for x in args.gp_ways.split(":", 1)[1].split(",") if x.strip())
        sp = [pt for el in race["elements"] if f"id:{el.get('id')}" in seed for pt in densify(geo(el), 6.0)]
        tfseed = [x for x in seed if x.startswith("tf=")]
        if tfseed:  # explicit seed transform "tf=scale,deg,tx,ty" (OSM local -> outline), e.g. from a brute-force search
            sc0, dg0, tx0, ty0 = map(float, tfseed[0][3:].split(";"))
            a0 = math.radians(dg0)
            r0 = (sc0, np.array([[math.cos(a0), -math.sin(a0)], [math.sin(a0), math.cos(a0)]]), False, np.array([tx0, ty0]), float("nan"))
        elif len(sp) >= 20:
            r0 = align(sp, dst, mirrors=(False,))
        elif roads_too:  # no seed ways: outline -> every road and raceway, inverted (as the street fallback)
            rp = [pt for el in osm["elements"] if el.get("tags", {}).get("highway") for pt in densify(geo(el), 8.0)]
            rp += [pt for t, g in raceways for pt in densify(g, 8.0)]
            si, ri, _, ti, rmsi = align(dst, rp, mirrors=(False,))
            r_ = ri.T
            r0 = (1.0 / si, r_, False, -(1.0 / si) * (r_ @ ti), rmsi)
        else:
            raise SystemExit("icp: seed ways not found")
        skip = ("pit", "kart", "motocross", "moto track", "drag", "rallycross", "skid", "drift")
        allp = np.asarray([pt for t, g in raceways if t.get("area") != "yes" and not any(k in t.get("name", "").lower() for k in skip)
                           for pt in densify(g, 4.0)], float).reshape(-1, 2)
        if roads_too:
            allp = np.concatenate([allp, np.asarray([pt for el in osm["elements"] if el.get("tags", {}).get("highway")
                                                     for pt in densify(geo(el), 4.0)], float)])
        dd = np.asarray(dst, float)
        sc_, R_, t_ = r0[0], r0[1], r0[3]
        for T in (40, 25, 15, 10, 8, 6, 6, 6, 6):
            d, idx = nn_dist(dd, (sc_ * (R_ @ allp.T)).T + t_)
            m = d < T
            if m.sum() < 0.5 * len(dd):
                break
            sc_, R_, t_ = fit_similarity(allp[idx[m]], dd[m])
        d, _ = nn_dist(dd, (sc_ * (R_ @ allp.T)).T + t_)
        m = d < 8
        rms_in = float(np.sqrt((d[m] ** 2).mean()))
        print(f"  icp fit: seed rms={r0[4]:.2f} m; outline matched (<8 m) {100 * m.mean():.0f}%, "
              f"matched rms={rms_in:.2f} m, median={float(np.median(d)):.2f} m scale={sc_:.4f}")
        if os.environ.get("ICP_PNG"):
            from PIL import ImageDraw
            cur = (sc_ * (R_ @ allp.T)).T + t_
            c0 = dd.min(0) - 150; c1 = dd.max(0) + 150; k = 1400 / max(c1 - c0)
            im = Image.new("RGB", (1400, 1400), "white"); dr = ImageDraw.Draw(im)
            for qp in cur[::2]:
                if (c0 <= qp).all() and (qp <= c1).all(): dr.point(((qp[0] - c0[0]) * k, 1400 - (qp[1] - c0[1]) * k), fill=(150, 150, 150))
            for i, qp in enumerate(dd):
                dr.point(((qp[0] - c0[0]) * k, 1400 - (qp[1] - c0[1]) * k), fill=(0, 160, 0) if m[i] else (255, 0, 0))
            im.save(os.environ["ICP_PNG"])
        if m.mean() < (0.6 if roads_too else 0.85) or not (0.92 < sc_ < 1.08):
            raise SystemExit("icp fit rejected (coverage or scale out of range)")
        rec = (sc_, R_, False, t_, rms_in)
    elif "auto" in gp_names:
        # --gp-ways auto: try likely GP-layout way sets, keep the best-aligned one
        lap = sum(math.dist(a, b) for a, b in zip(dst[:-1], dst[1:]))
        def wlen(g):
            return sum(math.dist(a, b) for a, b in zip(g[:-1], g[1:]))
        skip = ("pit", "kart", "moto", "drag", "long lap", "rallycross", "oval", "skid")
        main = [(t, g) for t, g in raceways if not any(k in t.get("name", "").lower() for k in skip)]
        cands = [[g] for t, g in sorted(main, key=lambda tg: -wlen(tg[1])) if 0.5 * lap <= wlen(g) <= 1.25 * lap][:3]
        cands.append([g for t, g in main])
        names = {}
        for t, g in main:
            if t.get("name"):
                names.setdefault(t["name"], []).append(g)
        if names:
            cands.append(max(names.values(), key=lambda gs: sum(map(wlen, gs))))
        best = None
        for gs in cands:
            pts = [q for g in gs for q in densify(g, 6.0)]
            if len(pts) < 20:
                continue
            if len(pts) < 0.3 * lap / 6.0:  # too little of the lap to pin the fit
                continue
            r = align(pts, dst, mirrors=(False,))
            print(f"  auto candidate: {len(gs)} ways, {len(pts)} pts, rms={r[4]:.2f} m scale={r[0]:.3f}")
            for _ in range(2):  # prune ways that don't sit on the GP outline, refit
                tfp = make_tf(r)
                keep = []
                for t, g in main:
                    qq = tfp(densify(g, 6.0))
                    if len(qq) and float(np.median(nn_dist(qq, np.asarray(dst, float))[0])) < 12.0:
                        keep.append(g)
                kp = [pt for g in keep for pt in densify(g, 6.0)]
                if len(kp) < 0.5 * lap / 6.0:
                    break
                r2 = align(kp, dst, mirrors=(False,))
                print(f"    pruned to {len(keep)} ways, rms={r2[4]:.2f} m scale={r2[0]:.3f}")
                if r2[4] < r[4] or len(kp) > len(pts):
                    r, pts = r2, kp
            if 0.92 < r[0] < 1.08 and (best is None or r[4] < best[4]):
                best = r
        if best is None:
            # street circuit: no usable raceway ways. Fit the outline onto the road network
            # (outline -> nearest road is robust to all the extra streets), then invert.
            roadk = ("motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential",
                     "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link", "service", "raceway")
            rp = [pt for el in osm["elements"] if el.get("tags", {}).get("highway") in roadk for pt in densify(geo(el), 8.0)]
            rp += [pt for t, g in raceways for pt in densify(g, 8.0)]
            if len(rp) < 200:
                raise SystemExit("no raceway or road geometry to align")
            inv = align(dst, rp, mirrors=(False,))
            si, ri, _, ti, rmsi = inv
            print(f"  street fallback: outline->roads rms={rmsi:.2f} m scale={si:.3f} ({len(rp)} road pts)")
            if not (0.92 < si < 1.08):
                raise SystemExit("street fallback scale out of range")
            if rmsi > 8.0:
                raise SystemExit("street fallback too loose (pass --gp-ways id:... for the GP raceway ways)")
            r_ = ri.T
            best = (1.0 / si, r_, False, -(1.0 / si) * (r_ @ ti), rmsi)
        rec = best
    else:
        print("GP alignment points:", len(rpts))
        rec = align(rpts, dst)
    print(f"OSM->OpenF1 align: rms={rec[4]:.2f} m scale={rec[0]:.4f} mirror={rec[2]}")
    tf = make_tf(rec)

    ox = np.asarray(outline)
    x0, y0 = ox.min(0) - args.margin
    x1, y1 = ox.max(0) + args.margin

    def inside(a):
        return ((a[:, 0] > x0) & (a[:, 0] < x1) & (a[:, 1] > y0) & (a[:, 1] < y1)).any()

    buildings, roads, water, woods, grass, circuits = [], [], [], [], [], []
    from matplotlib.path import Path as Path_
    from scipy.spatial import cKDTree
    track_pts = np.asarray(dst, float)
    track_kd = cKDTree(track_pts)
    cleared = 0
    road_class = {
        "motorway": 4, "trunk": 4, "primary": 4, "trunk_link": 3, "secondary": 3, "tertiary": 3,
        "tertiary_link": 2, "unclassified": 2, "residential": 2, "service": 1, "track": 0,
    }
    for el in osm["elements"]:
        t = el.get("tags", {})
        g = geo(el)
        if len(g) < 2:
            continue
        a = tf(g)
        if not inside(a):
            continue
        pts = a.tolist()
        if "building" in t:
            ar = poly_area(pts)
            if ar < 25:
                continue
            if args.clear > 0:
                bd = np.asarray(densify([tuple(p) for p in pts] + [tuple(pts[0])], 3.0), float)
                inside_any = Path_(np.asarray(pts)).contains_points(track_pts).any()
                if inside_any or float(track_kd.query(bd)[0].min()) < args.clear:
                    cleared += 1
                    continue
            buildings.append({"p": q(simplify(pts, 0.8)), "h": round(building_height(t, ar), 1)})
        elif t.get("highway") in road_class:
            roads.append({"p": q(simplify(pts, 1.5)), "k": road_class[t["highway"]]})
        elif t.get("natural") == "water":
            water.append(q(simplify(pts, 1.5)))
        elif t.get("natural") == "wood" or t.get("landuse") == "forest":
            woods.append(q(simplify(pts, 2.5)))
        elif t.get("landuse") in ("grass", "meadow"):
            grass.append(q(simplify(pts, 2.5)))

    # other circuits: raceway ways far from the GP outline (Stowe, National loop, pit lanes)
    out_np = np.asarray(dst)
    for tags, g in raceways:
        a = tf(g)
        d, _ = nn_dist(a, out_np)
        if np.median(d) > 9.0:
            circuits.append(q(simplify(a.tolist(), 1.0)))

    # terrain
    dem, lonlat_of, _ = fetch_dem((s, w, n, e))
    inv_s, r, mirror, t, _ = rec
    rinv = r.T
    step = 18.0
    gx = np.arange(x0, x1 + step, step)
    gy = np.arange(y0, y1 + step, step)
    X, Y = np.meshgrid(gx, gy)
    # world -> osm local
    P = np.stack([X.ravel(), Y.ravel()], 1)
    L = (rinv @ ((P - t) / inv_s).T).T
    if mirror:
        L[:, 1] *= -1
    lat = proj.lat0 + L[:, 1] / proj.ky
    lon = proj.lon0 + L[:, 0] / proj.kx
    # lat/lon -> dem pixel
    z = 14
    nn_ = 2 ** z
    tx0, ty0 = int(tile_xy(s, w, z)[0]), int(tile_xy(n, e, z)[1])
    px = ((lon + 180) / 360 * nn_ - tx0) * 256
    py = ((1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * nn_ - ty0) * 256
    H = bilinear(dem, px, py).reshape(X.shape)
    # light smoothing to avoid DEM stair-steps
    k = np.array([1, 4, 6, 4, 1], float)
    k /= k.sum()
    if args.floor is not None:
        H = np.maximum(H, args.floor)
    if args.relief is not None:  # flatten DEM spikes (stadiums, buildings in SRTM) around the median
        med = float(np.median(H))
        H = np.clip(H, med - args.relief, med + args.relief)
    for _ in range(args.smooth):
        H = np.apply_along_axis(lambda v: np.convolve(np.pad(v, 2, mode="edge"), k, "valid"), 1, H)
        H = np.apply_along_axis(lambda v: np.convolve(np.pad(v, 2, mode="edge"), k, "valid"), 0, H)
    hmin, hmax = float(H.min()), float(H.max())
    print("terrain percentiles 5/50/95:", np.percentile(H, [5, 50, 95]).round(1))
    print(f"terrain {hmin:.1f}..{hmax:.1f} m on {H.shape}")
    interval = 1.0 if hmax - hmin < 40 else 2.0
    contours = []
    lv = math.ceil(hmin / interval) * interval
    while lv < hmax:
        major = abs((lv / (interval * 5)) - round(lv / (interval * 5))) < 1e-6
        for line in marching_squares(H, lv, (x0, x0 + step), (y0, y0 + step)):
            sl = simplify(line, 2.0)
            if len(sl) >= 3:
                contours.append({"p": q(sl), "m": 1 if major else 0})
        lv += interval

    # hillshade raster (top-down, world frame), embedded as PNG data URL
    gyy, gxx = np.gradient(H, step)
    az, alt = math.radians(315), math.radians(42)
    exag = 6.0
    slope = np.arctan(exag * np.hypot(gxx, gyy))
    aspect = np.arctan2(-gxx, gyy)
    shade = np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect)
    shade = (shade - shade.min()) / max(1e-6, shade.max() - shade.min())
    img = Image.fromarray((shade[::-1] * 255).astype("uint8"), "L")
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True)
    import base64
    shade_url = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()

    out = {
        "v": 1,
        "track": pack.get("session", {}).get("circuit", ""),
        "attribution": "Map data (c) OpenStreetMap contributors (ODbL). Terrain: AWS Terrain Tiles / Mapzen (SRTM and others).",
        "align": {"rmsM": round(rec[4], 2), "scale": round(rec[0], 4), "mirror": rec[2]},
        "bounds": [round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1)],
        "terrain": {"min": round(hmin, 1), "max": round(hmax, 1), "interval": interval,
                     "shade": shade_url, "shadeBounds": [round(x0, 1), round(y0, 1),
                                                          round(x0 + step * (H.shape[1] - 1), 1),
                                                          round(y0 + step * (H.shape[0] - 1), 1)]},
        # raw height grid so the client can lift terrain, track, and buildings:
        # row-major from (x0, y0), uint16 centimetres above terrain.min, base64
        "heights": {"x0": round(x0, 1), "y0": round(y0, 1), "step": step,
                    "w": int(H.shape[1]), "h": int(H.shape[0]),
                    "cm": base64.b64encode(np.round((H - hmin) * 100).astype("<u2").tobytes()).decode()},
        "contours": contours,
        "buildings": buildings,
        "roads": roads,
        "circuits": circuits,
        "water": water,
        "woods": woods,
        "grass": grass,
    }
    Path(args.out).write_text(json.dumps(out, separators=(",", ":")))
    print(f"cleared {cleared} buildings within {args.clear} m of the track")
    print(f"wrote {args.out}: {Path(args.out).stat().st_size/1024:.0f} KB  "
          f"bld={len(buildings)} roads={len(roads)} circuits={len(circuits)} "
          f"contours={len(contours)} water={len(water)} woods={len(woods)} grass={len(grass)}")


if __name__ == "__main__":
    main()
