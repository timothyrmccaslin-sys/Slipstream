#!/usr/bin/env python3
"""Pack an OpenF1 race session into a compact JSON pack for F1Dash.

Respects the free-tier budget (well under 3 req/s and 30 req/min).
Aligns TUM racetrack-database geometry when a matching track file exists.

Usage:
  python3 scripts/pack_session.py --session-key 9558 --tum-name Silverstone \\
      --out web/classic/data/silverstone_2024_race.json
"""

from __future__ import annotations

import argparse
import json
import math
import os
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

UA = "F1Dash/0.1 (unofficial fan project; +https://github.com/timothyrmccaslin-sys/F1Dash)"
MIN_INTERVAL = 2.2  # seconds between requests (~27/min)
_last_req = 0.0


def parse_dt(s: str) -> datetime:
    if not s:
        raise ValueError("empty date")
    s = s.replace("Z", "+00:00")
    # OpenF1 sometimes has 6-digit micros without tz already handled
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        # trim excess fractional digits
        if "." in s:
            head, rest = s.split(".", 1)
            frac = "".join(c for c in rest if c.isdigit())[:6].ljust(6, "0")
            tz = rest[len("".join(c for c in rest if c.isdigit())) :]
            dt = datetime.fromisoformat(f"{head}.{frac}{tz}")
        else:
            raise
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def to_ms(dt: datetime) -> int:
    return int(dt.timestamp() * 1000)


def get_json(url: str, retries: int = 6):
    global _last_req
    wait = MIN_INTERVAL - (time.time() - _last_req)
    if wait > 0:
        time.sleep(wait)
    last_err = None
    for attempt in range(retries):
        _last_req = time.time()
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                raw = r.read()
            print(f"  OK {len(raw):>9} B  {url}", flush=True)
            return json.loads(raw.decode())
        except urllib.error.HTTPError as e:
            last_err = e
            body = e.read()[:200] if e.fp else b""
            print(f"  HTTP {e.code} {url} {body!r}", flush=True)
            if e.code in (429, 500, 502, 503, 504):
                time.sleep(5 * (attempt + 1))
                continue
            raise
        except Exception as e:
            last_err = e
            print(f"  ERR {e} {url}", flush=True)
            time.sleep(4 * (attempt + 1))
    raise RuntimeError(f"failed {url}: {last_err}")


def openf1(path: str, optional: bool = False, **params):
    """GET an OpenF1 endpoint. optional=True turns a 404 'No results found' into []."""
    q = urllib.parse.urlencode({k: v for k, v in params.items() if v is not None}, safe=":><=")
    # OpenF1 uses date> and date< as keys; urlencode will encode them
    url = f"https://api.openf1.org/v1/{path}"
    if q:
        url += "?" + q
    try:
        return get_json(url)
    except urllib.error.HTTPError as e:
        if optional and e.code == 404:
            return []
        raise


# ---------- geometry ----------

def cumlen(pts):
    acc = [0.0]
    for i in range(1, len(pts)):
        dx = pts[i][0] - pts[i - 1][0]
        dy = pts[i][1] - pts[i - 1][1]
        acc.append(acc[-1] + math.hypot(dx, dy))
    return acc


def resample_closed(pts, n):
    if len(pts) < 3:
        return list(pts)
    ring = list(pts)
    if math.hypot(ring[0][0] - ring[-1][0], ring[0][1] - ring[-1][1]) > 1e-6:
        ring.append(ring[0])
    s = cumlen(ring)
    total = s[-1] or 1.0
    out = []
    j = 0
    for i in range(n):
        target = total * i / n
        while j + 1 < len(s) and s[j + 1] < target:
            j += 1
        t = 0.0 if s[j + 1] == s[j] else (target - s[j]) / (s[j + 1] - s[j])
        x = ring[j][0] + t * (ring[j + 1][0] - ring[j][0])
        y = ring[j][1] + t * (ring[j + 1][1] - ring[j][1])
        out.append((x, y))
    return out


def polyline_length(pts):
    return cumlen(pts)[-1] if pts else 0.0


def centroid(pts):
    if not pts:
        return 0.0, 0.0
    return sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)


def apply_tf(pts, ang, scale, fx, fy, tx, ty, yflip):
    ca, sa = math.cos(ang), math.sin(ang)
    out = []
    for x, y in pts:
        y = -y if yflip else y
        xr, yr = ca * x - sa * y, sa * x + ca * y
        out.append((xr * scale + tx, yr * scale + ty))
    return out


def rms_dist(a, b):
    # assumed same length, same parameterization
    n = min(len(a), len(b))
    if n == 0:
        return 1e18
    s = 0.0
    for i in range(n):
        s += (a[i][0] - b[i][0]) ** 2 + (a[i][1] - b[i][1]) ** 2
    return math.sqrt(s / n)


def best_rigid_align(src, dst):
    """Align src onto dst with rotation, translation, optional Y flip and start offset.
    Both are closed loops. Scale is fitted but softly preferred near 1 after unit normalization.
    """
    n = 256
    d = resample_closed(dst, n)
    dcx, dcy = centroid(d)
    d0 = [(p[0] - dcx, p[1] - dcy) for p in d]
    best = None
    src_len = polyline_length(src) or 1.0
    dst_len = polyline_length(dst) or 1.0
    scale0 = dst_len / src_len
    for yflip in (False, True):
        sflip = [(x, -y if yflip else y) for x, y in src]
        # try a few start offsets
        sres = resample_closed(sflip, n)
        for off in range(0, n, 4):
            s_off = sres[off:] + sres[:off]
            scx, scy = centroid(s_off)
            s0 = [(p[0] - scx, p[1] - scy) for p in s_off]
            # rotation via covariance
            xx = xy = yx = yy = 0.0
            for (sx, sy), (dx, dy) in zip(s0, d0):
                xx += sx * dx
                xy += sx * dy
                yx += sy * dx
                yy += sy * dy
            # Kabsch 2D
            ang = math.atan2(xy - yx, xx + yy)
            # also try +pi
            for extra in (0.0, math.pi):
                a = ang + extra
                ca, sa = math.cos(a), math.sin(a)
                # fit scale
                num = den = 0.0
                for (sx, sy), (dx, dy) in zip(s0, d0):
                    rx, ry = ca * sx - sa * sy, sa * sx + ca * sy
                    num += rx * dx + ry * dy
                    den += rx * rx + ry * ry
                scale = (num / den) if den > 1e-12 else scale0
                # translation
                # src centered -> rot/scale -> should match d0, then add dc
                # tx,ty such that rot(scale(s-sc)) + t = d, t = (dcx,dcy) because both centered
                tx, ty = dcx, dcy
                # reconstruct in original src coords (without prior flip/center)
                # We'll apply: yflip, translate to -sc (of flipped), rotate, scale, +dc
                aligned = []
                for x, y in src:
                    yy = -y if yflip else y
                    x0, y0 = x - scx, yy - scy
                    xr, yr = (ca * x0 - sa * y0) * scale, (sa * x0 + ca * y0) * scale
                    aligned.append((xr + tx, yr + ty))
                # compare resampled
                ar = resample_closed(aligned, n)
                # also need same start: already offset in src
                err = rms_dist(ar, d)
                rec = (err, a, scale, yflip, off, scx, scy, tx, ty)
                if best is None or err < best[0]:
                    best = rec
    return best


def transform_src(src, rec):
    err, a, scale, yflip, off, scx, scy, tx, ty = rec
    ca, sa = math.cos(a), math.sin(a)
    out = []
    for x, y in src:
        yy = -y if yflip else y
        x0, y0 = x - scx, yy - scy
        xr, yr = (ca * x0 - sa * y0) * scale, (sa * x0 + ca * y0) * scale
        out.append((xr + tx, yr + ty))
    return out


def load_tum(vendor: Path, name: str):
    track = vendor / "tracks" / f"{name}.csv"
    race = vendor / "racelines" / f"{name}.csv"
    if not track.exists():
        return None

    def load_xy(path, n=2):
        pts = []
        widths = []
        with path.open() as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                parts = [float(x) for x in line.split(",")]
                pts.append((parts[0], parts[1]))
                if n >= 4 and len(parts) >= 4:
                    widths.append((parts[2], parts[3]))  # right, left
        return pts, widths

    center, widths = load_xy(track, 4)
    raceline, _ = load_xy(race, 2) if race.exists() else (None, None)
    return {"center": center, "widths": widths, "raceline": raceline}


def normals(pts):
    n = len(pts)
    out = []
    for i in range(n):
        p0 = pts[i - 1]
        p1 = pts[(i + 1) % n]
        dx, dy = p1[0] - p0[0], p1[1] - p0[1]
        L = math.hypot(dx, dy) or 1.0
        # left normal (-dy, dx) wait, perpendicular
        out.append((-dy / L, dx / L))
    return out


def edges_from_center(center, widths):
    nrm = normals(center)
    left, right = [], []
    for (x, y), (nx, ny), (wr, wl) in zip(center, nrm, widths):
        # TUM: w_tr_right, w_tr_left
        right.append((x + nx * wr, y + ny * wr))  # need consistent side
        left.append((x - nx * wl, y - ny * wl))
    return left, right


# ---------- gap helpers ----------

def gap_to_cs(v):
    """Return (centiseconds, laps_down). laps_down > 0 means +N LAP."""
    if v is None:
        return None, 0
    if isinstance(v, str):
        s = v.strip().upper()
        if "LAP" in s:
            # +1 LAP, +2 LAPS
            num = "".join(c for c in s if c.isdigit())
            return None, int(num) if num else 1
        try:
            return int(round(float(s) * 100)), 0
        except ValueError:
            return None, 0
    try:
        return int(round(float(v) * 100)), 0
    except (TypeError, ValueError):
        return None, 0


def downsample_xy(samples, hz=2.0):
    """samples: list of (ms, x, y) sorted. Return uniformly spaced."""
    if not samples:
        return [], [], []
    t0, t1 = samples[0][0], samples[-1][0]
    step = int(round(1000 / hz))
    times, xs, ys = [], [], []
    j = 0
    t = t0
    while t <= t1:
        while j + 1 < len(samples) and samples[j + 1][0] < t:
            j += 1
        if j + 1 < len(samples) and samples[j][0] <= t:
            t0s, x0, y0 = samples[j]
            t1s, x1, y1 = samples[j + 1]
            a = 0.0 if t1s == t0s else (t - t0s) / (t1s - t0s)
            a = max(0.0, min(1.0, a))
            times.append(t)
            xs.append(x0 + a * (x1 - x0))
            ys.append(y0 + a * (y1 - y0))
        else:
            times.append(t)
            xs.append(samples[j][1])
            ys.append(samples[j][2])
        t += step
    return times, xs, ys


def quantize_i16(vals, scale):
    """Store as i16 = round(v * scale). Returns list and the scale used."""
    out = []
    for v in vals:
        q = int(round(v * scale))
        q = max(-32767, min(32767, q))
        out.append(q)
    return out


def fit_tum_outline(tum_center, sparse_m):
    """Fit the TUM centreline (metres) onto sparse OpenF1 points (metres) with a coarse loop match
    plus point-to-polyline ICP, start it where the sparse lap starts, and run it the same way round."""
    import numpy as np
    rec = best_rigid_align(tum_center, sparse_m)
    cur = np.asarray(resample_closed(transform_src(tum_center, rec), 2000), float)
    pts = np.asarray(sparse_m, float)
    for _ in range(30):
        d2 = ((pts[:, None, :] - cur[None, :, :]) ** 2).sum(-1)
        nn = cur[d2.argmin(1)]
        mp, mq = pts.mean(0), nn.mean(0)
        H = (nn - mq).T @ (pts - mp)
        U, _s, Vt = np.linalg.svd(H)
        R = Vt.T @ U.T
        if np.linalg.det(R) < 0:
            Vt[-1] *= -1
            R = Vt.T @ U.T
        cur = (cur - mq) @ R.T + mp
    d2 = ((pts[:, None, :] - cur[None, :, :]) ** 2).sum(-1)
    print(f"TUM outline fit: median {np.median(np.sqrt(d2.min(1))):.1f} m to the sparse points", flush=True)
    idx = d2.argmin(1)
    k0 = int(idx[0])
    cur = np.roll(cur, -k0, axis=0)
    # direction check by majority of forward steps
    steps = np.diff(((((pts[:, None, :] - cur[None, :, :]) ** 2).sum(-1)).argmin(1)))
    steps = (steps + len(cur) // 2) % len(cur) - len(cur) // 2
    if (steps < 0).sum() > (steps > 0).sum():
        cur = np.concatenate([cur[:1], cur[1:][::-1]])
    return [tuple(map(float, p)) for p in cur]


def synth_samples(dlaps, outline, ref_t, ref_s, t_start, t_end):
    """Cars on the outline from lap timing: lap k runs from its date_start over lap_duration, and the
    distance within the lap follows the reference lap's time-distance profile. Cheap, smooth, no pit lane."""
    ring = list(outline) + [outline[0]]
    cs = cumlen(ring)
    L = cs[-1]
    rt_end = ref_t[-1] if ref_t and ref_t[-1] > 0 else 1.0
    rs_end = ref_s[-1] if ref_s and ref_s[-1] > 0 else 1.0

    def frac_dist(f):
        t = f * rt_end
        j = 0
        lo, hi = 0, len(ref_t) - 1
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if ref_t[mid] <= t:
                lo = mid
            else:
                hi = mid - 1
        j = min(lo, len(ref_t) - 2)
        a = 0.0 if ref_t[j + 1] == ref_t[j] else (t - ref_t[j]) / (ref_t[j + 1] - ref_t[j])
        return min(1.0, max(0.0, (ref_s[j] + a * (ref_s[j + 1] - ref_s[j])) / rs_end))

    def xy_at(d):
        d %= L
        lo, hi = 0, len(cs) - 2
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if cs[mid] <= d:
                lo = mid
            else:
                hi = mid - 1
        a = 0.0 if cs[lo + 1] == cs[lo] else (d - cs[lo]) / (cs[lo + 1] - cs[lo])
        return ring[lo][0] + a * (ring[lo + 1][0] - ring[lo][0]), ring[lo][1] + a * (ring[lo + 1][1] - ring[lo][1])

    dl = sorted([x for x in dlaps if x.get("date_start")], key=lambda x: x.get("lap_number") or 0)
    out = []
    for i, lap in enumerate(dl):
        a = to_ms(parse_dt(lap["date_start"]))
        if lap.get("lap_duration"):
            b = a + float(lap["lap_duration"]) * 1000
        elif i + 1 < len(dl):
            b = to_ms(parse_dt(dl[i + 1]["date_start"]))
        else:
            continue
        if b <= a:
            continue
        t = a
        while t < b:
            if t_start - 15_000 <= t <= t_end + 15_000:
                x, y = xy_at(frac_dist((t - a) / (b - a)) * L)
                out.append((int(t), x, y))
            t += 250
    if out and dl and dl[0].get("lap_number") == 1:
        # hold on the line from the start of the replay until lights out
        x0, y0 = xy_at(0.0)
        out.insert(0, (int(t_start - 15_000), x0, y0))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--session-key", type=int, required=True)
    ap.add_argument("--tum-name", default="Silverstone")
    ap.add_argument("--out", required=True)
    ap.add_argument("--vendor", default=str(Path(__file__).resolve().parents[1] / "vendor-tum"))
    ap.add_argument("--loc-hz", type=float, default=2.0)
    ap.add_argument("--synth-loc", action="store_true",
                    help="sparse OpenF1 location (2026 Monaco/Hungary): scan every lap for the outline, fall back to the "
                         "TUM centreline fitted to the sparse points, and place cars on the outline from lap timing")
    args = ap.parse_args()

    print("== session", args.session_key, flush=True)
    sessions = openf1("sessions", session_key=args.session_key)
    if not sessions:
        sys.exit("no session")
    session = sessions[0]
    meetings = openf1("meetings", meeting_key=session["meeting_key"])
    meeting = meetings[0] if meetings else {}

    drivers_raw = openf1("drivers", session_key=args.session_key)
    # unique by driver_number (OpenF1 can repeat)
    drivers = {}
    for d in drivers_raw:
        drivers[int(d["driver_number"])] = d
    print("drivers", len(drivers), flush=True)

    laps = openf1("laps", session_key=args.session_key)
    print("laps", len(laps), flush=True)
    pits = openf1("pit", session_key=args.session_key)
    print("pits", len(pits), flush=True)
    stints = openf1("stints", session_key=args.session_key)
    print("stints", len(stints), flush=True)
    # practice / qualifying sessions have no intervals (404); the grid is synthesized below
    intervals = openf1("intervals", optional=True, session_key=args.session_key)
    print("intervals", len(intervals), flush=True)
    positions = openf1("position", session_key=args.session_key)
    print("positions", len(positions), flush=True)
    rc = openf1("race_control", optional=True, session_key=args.session_key)
    print("race_control", len(rc), flush=True)

    # session result if any
    try:
        results = openf1("session_result", session_key=args.session_key)
    except Exception:
        results = []

    # --- reference / fastest clean lap for outline ---
    clean = []
    for L in laps:
        if not L.get("lap_duration"):
            continue
        if L.get("is_pit_out_lap"):
            continue
        if L.get("lap_number") in (None, 1):
            # lap 1 is often not representative
            continue
        clean.append(L)
    if not clean:
        clean = [L for L in laps if L.get("lap_duration")]
    clean.sort(key=lambda L: L["lap_duration"])
    # Fastest clean lap whose location trace has no dropouts (OpenF1 sometimes has gaps that turn
    # corners into straight chords, e.g. 2026 Hungary). Try the quickest few, keep the first dense one.
    def max_gap(pts):
        return max((math.dist(a, b) for a, b in zip(pts, pts[1:])), default=1e9)
    pick = None
    for L in clean[:10]:
        st = parse_dt(L["date_start"])
        en = datetime.fromtimestamp(st.timestamp() + float(L["lap_duration"]), tz=timezone.utc)
        ll = openf1(
            "location",
            optional=True,  # some laps have no location data at all (2026 Monaco)
            session_key=args.session_key,
            driver_number=int(L["driver_number"]),
            **{
                "date>": st.strftime("%Y-%m-%dT%H:%M:%S.%f+00:00"),
                "date<": en.strftime("%Y-%m-%dT%H:%M:%S.%f+00:00"),
            },
        )
        pts = [(float(p["x"]), float(p["y"])) for p in ll if p.get("x") is not None and abs(p["x"]) + abs(p["y"]) > 1]
        if len(pts) < 50:
            print(f"  outline candidate #{L['driver_number']} lap {L['lap_number']}: no location data, skipped", flush=True)
            continue
        g = max_gap(pts)
        print(f"  outline candidate #{L['driver_number']} lap {L['lap_number']}: {len(pts)} pts, max gap {g:.0f} raw", flush=True)
        if pick is None or g < pick[2]:
            pick = (L, ll, g)
        if g < 450:  # ~45 m in decimetres: no dropout
            break
    tum_outline_raw = None
    if args.synth_loc and (pick is None or pick[2] >= 450):
        # Scan every lap of the quickest drivers (one location request per driver, sliced locally).
        order = []
        for L in clean:
            if int(L["driver_number"]) not in order:
                order.append(int(L["driver_number"]))
        for dn in order[:6]:
            ll_all = openf1("location", optional=True, session_key=args.session_key, driver_number=dn)
            ll_all = [p for p in ll_all if p.get("x") is not None and abs(p["x"]) + abs(p["y"]) > 1]
            ll_all.sort(key=lambda p: p["date"])
            tms = [to_ms(parse_dt(p["date"])) for p in ll_all]
            for L in [L for L in laps if int(L["driver_number"]) == dn and L.get("lap_duration") and L.get("date_start")]:
                a = to_ms(parse_dt(L["date_start"]))
                b = a + float(L["lap_duration"]) * 1000
                ll = [p for p, t in zip(ll_all, tms) if a <= t <= b]
                pts = [(float(p["x"]), float(p["y"])) for p in ll]
                if len(pts) < 50:
                    continue
                g = max_gap(pts)
                if pick is None or g < pick[2]:
                    pick = (L, ll, g)
            desc = "none" if pick is None else "lap %s gap %.0f raw" % (pick[0]["lap_number"], pick[2])
            print(f"  scan #{dn}: best so far {desc}", flush=True)
            if pick is not None and pick[2] < 450:
                break
    if pick is None:
        sys.exit("no location data for any of the fastest clean laps (OpenF1 has no positions for this session)")
    best, loc_lap = pick[0], pick[1]
    if args.synth_loc and pick[2] >= 450:
        tum_c = load_tum(Path(args.vendor), args.tum_name)
        if not (tum_c and tum_c["center"]):
            sys.exit("sparse outline and no TUM centreline to replace it")
        tum_outline_raw = tum_c["center"]
        print(f"outline: sparse (max gap {pick[2]:.0f} raw), using TUM {args.tum_name} centreline fitted to it", flush=True)
    best_drv = int(best["driver_number"])
    print(f"outline lap: #{best_drv} lap {best['lap_number']} {best['lap_duration']}s", flush=True)
    print("outline points", len(loc_lap), flush=True)
    outline_raw = [(float(p["x"]), float(p["y"])) for p in loc_lap if p.get("x") is not None]
    # drop near-zero junk
    outline_raw = [p for p in outline_raw if abs(p[0]) + abs(p[1]) > 1]
    # detect units: Silverstone ~5891 m
    olen = polyline_length(outline_raw)
    unit_scale = 1.0
    if olen > 20000:  # probably decimetres (or cm)
        # if ~58910, dm; if ~589100, cm
        if olen > 200000:
            unit_scale = 0.01
        else:
            unit_scale = 0.1
    print(f"outline length {olen:.1f} raw units, scale {unit_scale} -> {olen * unit_scale:.1f} m", flush=True)
    outline_m = [(x * unit_scale, y * unit_scale) for x, y in outline_raw]
    # Y-up for map: OpenF1 Y may need flip later for screen, but keep native and flip in renderer if needed.
    # Close and simplify to ~400 pts
    if tum_outline_raw is not None:
        outline_m = fit_tum_outline(tum_outline_raw, outline_m)
    outline = resample_closed(outline_m, 400)

    # reference time-distance from the same lap
    ref_t, ref_s, ref_x, ref_y = [], [], [], []
    t0_lap = to_ms(parse_dt(loc_lap[0]["date"])) if loc_lap else 0
    acc = 0.0
    prev = None
    for p in loc_lap:
        if p.get("x") is None:
            continue
        x, y = float(p["x"]) * unit_scale, float(p["y"]) * unit_scale
        if prev is not None:
            acc += math.hypot(x - prev[0], y - prev[1])
        prev = (x, y)
        ref_t.append(to_ms(parse_dt(p["date"])) - t0_lap)
        ref_s.append(acc)
        ref_x.append(x)
        ref_y.append(y)
    t_lap_ref = float(best["lap_duration"])

    # --- TUM widths on the OpenF1 outline ---
    # Alignment of TUM's OSM centerline to OpenF1 GPS is often several tens of
    # metres off, so we never draw TUM edges directly. We take TUM's left/right
    # widths and apply them as a corridor around the OpenF1 reference lap, which
    # is the same coordinate frame the cars live in.
    tum = load_tum(Path(args.vendor), args.tum_name)
    left = right = raceline = []
    tum_used = False
    tum_rms = None
    width_source = "constant 8 m"
    w_r = w_l = 8.0
    if tum and tum["widths"]:
        w_r = statistics.median(w[0] for w in tum["widths"])
        w_l = statistics.median(w[1] for w in tum["widths"])
        tum_used = True
        width_source = "TUM median widths on OpenF1 outline"
        print(f"TUM median widths R={w_r:.2f} L={w_l:.2f} m", flush=True)
    if tum and tum["center"]:
        rec = best_rigid_align(tum["center"], outline)
        if rec:
            tum_rms = rec[0]
            print(f"TUM aligned RMS={rec[0]:.2f} m scale={rec[2]:.4f} flip={rec[3]}", flush=True)
            # Only keep the TUM raceline when the fit is tight enough to sit in the ribbon.
            if rec[0] < 12 and tum["raceline"]:
                raceline = resample_closed(transform_src(tum["raceline"], rec), 400)
    nrm = normals(outline)
    left = [(x - nx * w_l, y - ny * w_l) for (x, y), (nx, ny) in zip(outline, nrm)]
    right = [(x + nx * w_r, y + ny * w_r) for (x, y), (nx, ny) in zip(outline, nrm)]

    # --- pit loss calibration ---
    lane_durs = [float(p["lane_duration"]) for p in pits if p.get("lane_duration")]
    median_lane = statistics.median(lane_durs) if lane_durs else 22.0

    # in/out lap extras: laps with pit nearby
    pit_laps_extra = []
    pits_by_drv = {}
    for p in pits:
        pits_by_drv.setdefault(int(p["driver_number"]), []).append(p)
    laps_by_drv = {}
    for L in laps:
        laps_by_drv.setdefault(int(L["driver_number"]), []).append(L)
    # median green lap per driver (no pit in/out)
    extras = []
    for drv, dlaps in laps_by_drv.items():
        dlaps = sorted(dlaps, key=lambda L: L.get("lap_number") or 0)
        green = [
            float(L["lap_duration"])
            for L in dlaps
            if L.get("lap_duration") and not L.get("is_pit_out_lap") and 8 < float(L["lap_duration"]) < t_lap_ref * 1.15
        ]
        if not green:
            continue
        med = statistics.median(green)
        for p in pits_by_drv.get(drv, []):
            ln = p.get("lap_number")
            # time lost ≈ in-lap + out-lap + lane - 2*med, but lane is part of in or out
            # simpler: (in_lap + out_lap) - 2*med  (these already include lane)
            in_l = next((L for L in dlaps if L.get("lap_number") == ln and L.get("lap_duration")), None)
            out_l = next((L for L in dlaps if L.get("lap_number") == (ln or 0) + 1 and L.get("lap_duration")), None)
            if in_l and out_l:
                extras.append(float(in_l["lap_duration"]) + float(out_l["lap_duration"]) - 2 * med)
    extras = [e for e in extras if 8 < e < 50]
    pit_loss_green = statistics.median(extras) if extras else median_lane + 4.0
    print(f"pit loss green={pit_loss_green:.2f}s (n={len(extras)}) lane_median={median_lane:.2f}", flush=True)

    # SC / VSC periods from race control
    def is_sc(msg):
        m = (msg.get("message") or "").upper()
        cat = (msg.get("category") or "").upper()
        flag = (msg.get("flag") or "").upper()
        return "SAFETY CAR" in m or "SAFETY CAR" in cat or flag in ("SAFETY CAR", "VSC") or "VIRTUAL SAFETY" in m

    sc_periods = []  # (start_ms, end_ms, kind)
    open_sc = None
    open_vsc = None
    rc_sorted = sorted(rc, key=lambda x: x.get("date") or "")
    for ev in rc_sorted:
        msg = (ev.get("message") or "").upper()
        flag = (ev.get("flag") or "").upper()
        t = to_ms(parse_dt(ev["date"])) if ev.get("date") else None
        if t is None:
            continue
        if "VIRTUAL SAFETY CAR DEPLOYED" in msg or (flag == "VSC" and "DEPLOY" in msg):
            open_vsc = t
        elif "VIRTUAL SAFETY CAR ENDING" in msg or "VSC END" in msg or ("VIRTUAL SAFETY CAR" in msg and "END" in msg):
            if open_vsc:
                sc_periods.append((open_vsc, t, "vsc"))
                open_vsc = None
        elif "SAFETY CAR DEPLOYED" in msg or (flag == "SAFETY CAR" and "DEPLOY" in msg):
            open_sc = t
        elif "SAFETY CAR IN THIS LAP" in msg or "SAFETY CAR END" in msg or ("SAFETY CAR" in msg and "IN THIS LAP" in msg):
            if open_sc:
                sc_periods.append((open_sc, t, "sc"))
                open_sc = None
    # if still open at end, close later

    def kind_at(tms):
        for a, b, k in sc_periods:
            if a <= tms <= b:
                return k
        return "green"

    sc_losses, vsc_losses = [], []
    for p in pits:
        if not p.get("date"):
            continue
        tms = to_ms(parse_dt(p["date"]))
        k = kind_at(tms)
        # scale from this stop's implied loss if we can, else skip
        # use lane duration ratio as a floor
        if k == "sc" and p.get("lane_duration"):
            sc_losses.append(float(p["lane_duration"]))
        if k == "vsc" and p.get("lane_duration"):
            vsc_losses.append(float(p["lane_duration"]))
    # SC/VSC pit loss is smaller than green. If we only have lane times under SC,
    # estimate total loss as lane * (pit_loss_green / median_lane) * shrink
    pit_loss_sc = (statistics.median(sc_losses) * (pit_loss_green / median_lane) * 0.85) if sc_losses else pit_loss_green * 0.45
    pit_loss_vsc = (statistics.median(vsc_losses) * (pit_loss_green / median_lane) * 0.9) if vsc_losses else pit_loss_green * 0.65
    pit_loss_sc = min(pit_loss_sc, pit_loss_green - 1)
    pit_loss_vsc = min(max(pit_loss_vsc, pit_loss_sc + 0.5), pit_loss_green - 0.5)
    print(f"pit loss SC={pit_loss_sc:.2f} VSC={pit_loss_vsc:.2f}", flush=True)

    # --- sessions without intervals (practice, qualifying) ---
    # Build the position/gap grid from OpenF1 position changes: the gap is each driver's
    # best lap so far minus the best lap so far (the leader's), so the tower shows the
    # usual qualifying deficit. Rows start at the first lap and end at the last lap.
    if not intervals and positions:
        lap_spans = [(int(L["driver_number"]), to_ms(parse_dt(L["date_start"])), float(L["lap_duration"]))
                     for L in laps if L.get("date_start") and L.get("lap_duration")]
        first_lap_ms = min((to_ms(parse_dt(L["date_start"])) for L in laps if L.get("date_start")), default=None)
        last_lap_ms = max((a + int(d * 1000) for _, a, d in lap_spans), default=None)
        flying = sorted((a + int(d * 1000), dn, d) for dn, a, d in lap_spans)
        grid = sorted({to_ms(parse_dt(p["date"])) for p in positions if p.get("date")})
        grid = [t for t in grid if first_lap_ms is not None and first_lap_ms <= t <= last_lap_ms + 60_000]
        best_so_far = {}
        fi = 0
        synth = []
        for t in grid:
            while fi < len(flying) and flying[fi][0] <= t:
                _, dn, d = flying[fi]
                if dn not in best_so_far or d < best_so_far[dn]:
                    best_so_far[dn] = d
                fi += 1
            # classification at t = drivers with a time, fastest first (interval = gap to the car ahead)
            order = sorted(best_so_far, key=best_so_far.get)
            ahead = {dn: (best_so_far[order[i - 1]] if i else None) for i, dn in enumerate(order)}
            lead = best_so_far[order[0]] if order else None
            iso = datetime.fromtimestamp(t / 1000, tz=timezone.utc).isoformat()
            for dn in drivers:
                if dn in best_so_far:
                    gap = round(best_so_far[dn] - lead, 3)
                    itv = round(best_so_far[dn] - ahead[dn], 3) if ahead[dn] is not None else None
                    synth.append({"date": iso, "driver_number": dn, "gap_to_leader": gap, "interval": itv})
                else:
                    synth.append({"date": iso, "driver_number": dn, "gap_to_leader": None, "interval": None})
        intervals = synth
        print("synthesized qualifying grid rows", len(grid), flush=True)

    # --- time range ---
    # Prefer first lights-out-ish: first interval or first lap 1 start
    times = []
    for L in laps:
        if L.get("date_start"):
            times.append(to_ms(parse_dt(L["date_start"])))
    for iv in intervals:
        if iv.get("date"):
            times.append(to_ms(parse_dt(iv["date"])))
    t_start = min(times) if times else to_ms(parse_dt(session["date_start"]))
    t_end_candidates = times[:]
    for iv in intervals:
        if iv.get("date"):
            t_end_candidates.append(to_ms(parse_dt(iv["date"])))
    for L in laps:
        if L.get("date_start") and L.get("lap_duration"):
            t_end_candidates.append(to_ms(parse_dt(L["date_start"])) + int(float(L["lap_duration"]) * 1000))
    t_end = max(t_end_candidates) if t_end_candidates else to_ms(parse_dt(session["date_end"]))

    # --- interval / position series (merged ~4s) ---
    # Build a common time grid from interval dates
    iv_times = sorted({to_ms(parse_dt(iv["date"])) for iv in intervals if iv.get("date")})
    # also include position-only moments if needed
    # pack rows: for each time, list of [drv, pos, gap_cs, int_cs, laps_down]
    # We'll store a dense structure: times[], then parallel arrays per driver later is easier for wasm

    # position is event-based (changes only). Build pos-at-time via scan.
    pos_events = sorted(
        [(to_ms(parse_dt(p["date"])), int(p["driver_number"]), int(p["position"])) for p in positions if p.get("date") and p.get("position")],
        key=lambda x: x[0],
    )
    last_pos = {dn: 0 for dn in drivers}
    pos_i = 0

    # group intervals by time (rounded to 100ms)
    from collections import defaultdict

    iv_by_t = defaultdict(list)
    for iv in intervals:
        if not iv.get("date"):
            continue
        t = to_ms(parse_dt(iv["date"]))
        iv_by_t[t].append(iv)
    iv_keys = sorted(iv_by_t)

    gap_times = []
    # store as dict of driver -> arrays, plus a shared time array
    gap_drv = {dn: {"gap": [], "intv": [], "pos": [], "down": []} for dn in drivers}

    for t in iv_keys:
        while pos_i < len(pos_events) and pos_events[pos_i][0] <= t:
            _, dn, pos = pos_events[pos_i]
            last_pos[dn] = pos
            pos_i += 1
        current = {dn: None for dn in drivers}
        for iv in iv_by_t[t]:
            dn = int(iv["driver_number"])
            gcs, gdown = gap_to_cs(iv.get("gap_to_leader"))
            ics, idown = gap_to_cs(iv.get("interval"))
            current[dn] = (gcs, ics, last_pos.get(dn, 0), max(gdown, idown))
        # carry-forward happens in wasm; here store only this tick's known values, None as null
        gap_times.append(t - t_start)
        for dn in drivers:
            if current[dn] is None:
                gap_drv[dn]["gap"].append(None)
                gap_drv[dn]["intv"].append(None)
                gap_drv[dn]["pos"].append(last_pos.get(dn, 0) or None)
                gap_drv[dn]["down"].append(0)
            else:
                gcs, ics, pos, down = current[dn]
                gap_drv[dn]["gap"].append(gcs)
                gap_drv[dn]["intv"].append(ics)
                gap_drv[dn]["pos"].append(pos or None)
                gap_drv[dn]["down"].append(down)

    # --- location for all drivers (2 Hz) ---
    loc_pack = {}
    drv_nums = sorted(drivers)
    for i, dn in enumerate(drv_nums):
        print(f"location {i+1}/{len(drv_nums)} driver {dn}", flush=True)
        # fetch in 20-min windows to avoid huge payloads
        window = 20 * 60 * 1000
        samples = []
        t = t_start - 15_000
        while t < t_end + 15_000 and not args.synth_loc:
            t2 = min(t + window, t_end + 15_000)
            a = datetime.fromtimestamp(t / 1000, tz=timezone.utc)
            b = datetime.fromtimestamp(t2 / 1000, tz=timezone.utc)
            chunk = openf1(
                "location",
                session_key=args.session_key,
                driver_number=dn,
                **{
                    "date>": a.strftime("%Y-%m-%dT%H:%M:%S.%f+00:00"),
                    "date<": b.strftime("%Y-%m-%dT%H:%M:%S.%f+00:00"),
                },
            )
            for p in chunk:
                if p.get("x") is None or p.get("date") is None:
                    continue
                if abs(p["x"]) + abs(p["y"]) <= 1:
                    continue
                samples.append((to_ms(parse_dt(p["date"])), float(p["x"]) * unit_scale, float(p["y"]) * unit_scale))
            t = t2
        if args.synth_loc:
            samples = synth_samples(laps_by_drv.get(dn, []), outline, ref_t, ref_s, t_start, t_end)
        samples.sort(key=lambda s: s[0])
        # unique times
        uniq = []
        for s in samples:
            if not uniq or s[0] != uniq[-1][0]:
                uniq.append(s)
        ts, xs, ys = downsample_xy(uniq, hz=args.loc_hz)
        # store times relative to t_start; quantize xy * 100 (cm) into i32-safe i16? Silverstone is 5km, cm would be 500000 > i16.
        # use centimetres in i32, or millimetres... JSON numbers are fine as 0.1 m (1 decimal).
        # Keep 2 decimal metres to stay small in JSON.
        loc_pack[str(dn)] = {
            "t0": (ts[0] - t_start) if ts else 0,
            "dt": int(round(1000 / args.loc_hz)),
            "x": [round(x, 2) for x in xs],
            "y": [round(y, 2) for y in ys],
        }
        print(f"  {len(xs)} samples", flush=True)

    # --- drivers compact ---
    drv_out = []
    for dn in drv_nums:
        d = drivers[dn]
        colour = (d.get("team_colour") or "888888").lstrip("#")
        drv_out.append({
            "n": dn,
            "tla": (d.get("name_acronym") or f"{dn:02d}")[:3],
            "name": d.get("broadcast_name") or d.get("full_name") or "",
            "team": d.get("team_name") or "",
            "color": colour.upper(),
        })

    # stints compact
    stint_out = []
    for s in stints:
        stint_out.append({
            "n": int(s["driver_number"]),
            "st": s.get("stint_number"),
            "comp": s.get("compound"),
            "l0": s.get("lap_start"),
            "l1": s.get("lap_end"),
            "tyre": s.get("tyre_age_at_start"),
        })

    pit_out = []
    for p in pits:
        pit_out.append({
            "n": int(p["driver_number"]),
            "t": to_ms(parse_dt(p["date"])) - t_start if p.get("date") else None,
            "lap": p.get("lap_number"),
            "lane": p.get("lane_duration"),
            "stop": p.get("stop_duration"),
        })

    # laps compact: per driver list of {lap, t, dur}
    lap_out = []
    for L in laps:
        if not L.get("date_start"):
            continue
        lap_out.append({
            "n": int(L["driver_number"]),
            "lap": L.get("lap_number"),
            "t": to_ms(parse_dt(L["date_start"])) - t_start,
            "dur": L.get("lap_duration"),
            "pit": bool(L.get("is_pit_out_lap")),
        })

    rc_out = []
    for ev in rc_sorted:
        if not ev.get("date"):
            continue
        rc_out.append({
            "t": to_ms(parse_dt(ev["date"])) - t_start,
            "cat": ev.get("category"),
            "flag": ev.get("flag"),
            "msg": ev.get("message"),
            "scope": ev.get("scope"),
            "drv": ev.get("driver_number"),
            "lap": ev.get("lap_number"),
        })

    sc_out = [{"t0": a - t_start, "t1": b - t_start, "k": k} for a, b, k in sc_periods]

    # sector distances from best lap if available
    sectors = []
    if best.get("duration_sector_1") and best.get("duration_sector_2"):
        s1 = float(best["duration_sector_1"])
        s2 = s1 + float(best["duration_sector_2"])
        sectors = [s1, s2]

    pack = {
        "v": 1,
        "source": "OpenF1",
        "license": "OpenF1 data is CC BY-NC-SA 4.0. Track widths from TUMFTM/racetrack-database (LGPL-3.0)." if tum_used else "OpenF1 data is CC BY-NC-SA 4.0.",
        "session": {
            "key": args.session_key,
            "meetingKey": session.get("meeting_key"),
            "year": meeting.get("year") or session.get("year"),
            "name": meeting.get("meeting_name") or session.get("session_name"),
            "session": session.get("session_name"),
            "location": meeting.get("location") or session.get("location") or session.get("circuit_short_name"),
            "circuit": meeting.get("circuit_short_name") or args.tum_name,
            "country": meeting.get("country_name"),
            "start": session.get("date_start"),
        },
        "t0": t_start,
        "durationMs": t_end - t_start,
        "unitScale": unit_scale,
        "tLapRef": round(t_lap_ref, 3),
        "pitLoss": {
            "green": round(pit_loss_green, 2),
            "vsc": round(pit_loss_vsc, 2),
            "sc": round(pit_loss_sc, 2),
            "laneMedian": round(median_lane, 2),
        },
        "tum": {"used": tum_used, "name": args.tum_name if tum_used else None, "rmsM": None if tum_rms is None else round(tum_rms, 2), "widthSource": width_source},
        "sectors": sectors,
        "drivers": drv_out,
        "outline": [[round(x, 2), round(y, 2)] for x, y in outline],
        "left": [[round(x, 2), round(y, 2)] for x, y in left],
        "right": [[round(x, 2), round(y, 2)] for x, y in right],
        "raceline": [[round(x, 2), round(y, 2)] for x, y in raceline] if raceline else [],
        "refLap": {
            "t": ref_t,
            "s": [round(s, 2) for s in ref_s],
            "x": [round(x, 2) for x in ref_x],
            "y": [round(y, 2) for y in ref_y],
        },
        "gaps": {"t": gap_times, "byDrv": {str(k): v for k, v in gap_drv.items()}},
        "loc": loc_pack,
        "stints": stint_out,
        "pits": pit_out,
        "laps": lap_out,
        "raceControl": rc_out,
        "neutral": sc_out,
        "results": [
            {"n": r.get("driver_number"), "pos": r.get("position"), "dnf": r.get("dnf"), "dns": r.get("dns"), "dsq": r.get("dsq"), "time": r.get("duration")}
            for r in (results or [])
        ],
    }

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(pack, separators=(",", ":"))
    out.write_text(text)
    print(f"wrote {out} ({out.stat().st_size/1e6:.2f} MB)", flush=True)


if __name__ == "__main__":
    main()
