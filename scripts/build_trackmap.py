#!/usr/bin/env python3
"""Track-only map for a circuit with no OpenF1 race data (Tracks browser, never the Race Playlist).

Outline source, best first:
  * MultiViewer (--mv-key): the F1 timing frame, so MultiViewer turn numbers line up exactly.
  * OSM raceway (--osm-km): the closed loop of raceway ways whose length is closest to the GP lap.
Writes web/classic/data/tracks/<slug>_track.json (a replay pack with no cars), web/classic/data/<slug>_scenery.json
(pack_scenery aligned to that outline) and one entry in web/classic/data/tracks/index.json.

  python3 scripts/build_trackmap.py --circuit portimao --mv-key 147 --mv-year 2021 --relief 6
(name, place, years, Grand Prix and lat/lon come from scripts/f1_circuits.json via the Jolpica circuitId)
"""
import argparse, json, math, os, re, subprocess, sys, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web" / "classic"
sys.path.insert(0, str(ROOT / "scripts"))
import pack_scenery as PS  # noqa: E402
import tracks_index as TI  # noqa: E402
from pack_session import resample_closed, normals, cumlen  # noqa: E402

UA = "F1Dash-trackmap/1.0 (+https://github.com/timothyrmccaslin-sys/F1Dash)"
SKIP = re.compile(r"pit|box|kart|cart|rally|paddock(?! hill)|service|lane|stand|access|parking|drift|skid|test|track day|offroad|motocross|dirt|oval", re.I)


def skip_way(t):
    """Raceway ways that are not part of a GP layout: pit lanes, karting, rally/dirt, areas, narrow service roads."""
    if SKIP.search(t.get("name", "") + " " + t.get("service", "") + " " + t.get("raceway", "")):
        return True
    if t.get("area") == "yes" or t.get("sport") in ("karting", "motocross", "rc_car") or t.get("surface") in ("dirt", "gravel", "unpaved", "ground", "grass", "sand"):
        return True
    m = re.match(r"\s*([\d.]+)", t.get("width", ""))
    return bool(m and float(m.group(1)) < 6)


def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def mv_outline(key, year, slug):
    cache = PS.CACHE / f"{slug}_mv.json"
    if cache.exists():
        mv = json.loads(cache.read_text())
    else:
        mv = get_json(f"https://api.multiviewer.app/api/v1/circuits/{key}/{year}")
        PS.CACHE.mkdir(exist_ok=True)
        cache.write_text(json.dumps(mv))
    pts = [(x / 10, y / 10) for x, y in zip(mv["x"], mv["y"])]
    corners = []
    for c in mv.get("corners", []):
        tp = c.get("trackPosition") or {}
        try:
            item = {"n": int(c["number"]), "x": round(float(tp["x"]) / 10, 2), "y": round(float(tp["y"]) / 10, 2), "a": round(float(c["angle"]), 2)}
        except (KeyError, TypeError, ValueError):
            continue
        if str(c.get("letter") or "").strip():
            item["l"] = str(c["letter"]).strip()
        corners.append(item)
    corners.sort(key=lambda c: (c["n"], c.get("l", "")))
    return pts, corners


def osm_outline(bbox, slug, target_m, ids=None, tol=0.06, rel=None, roads=None):
    """Closed raceway loop closest to the GP length, in the same LocalProj frame pack_scenery uses.
    rel: an OSM route relation id (e.g. "Circuit de Montjuic"): the loop is searched over its member ways.
    roads: a regex on road name/ref (public-road circuits): the loop is searched over the matching highway ways."""
    import networkx as nx
    s, w, n, e = bbox
    if rel:
        race = PS.overpass(f'[out:json][timeout:90];rel({rel});way(r);out geom;', f"{slug}_rel{rel}.json")
    elif roads:
        rx = re.compile(roads, re.I)
        race = PS.overpass(f'[out:json][timeout:120];way["highway"]({s},{w},{n},{e});out geom;', f"{slug}_roads.json")
        race = {"elements": [el for el in race["elements"] if el.get("tags", {}).get("highway") not in ("footway", "path", "cycleway", "steps", "track", "pedestrian")
                             and rx.search(el.get("tags", {}).get("name", "") + " | " + el.get("tags", {}).get("ref", "") + f" | id:{el['id']} |")]}
    else:
        race = PS.overpass(f'[out:json][timeout:60];way["highway"="raceway"]({s},{w},{n},{e});out geom;', f"{slug}_raceways.json")
    proj = PS.LocalProj((s + n) / 2, (w + e) / 2)
    want = set(ids.split(",")) if ids else None
    ways = []
    for el in race["elements"]:
        t = el.get("tags", {})
        if want is not None:
            if f"id:{el['id']}" not in want:
                continue
        elif not (rel or roads) and skip_way(t):
            continue
        if len(el.get("nodes", [])) >= 2 and len(el.get("geometry", [])) == len(el["nodes"]):
            ways.append(el)
    use = {}
    for el in ways:
        for nd in el["nodes"]:
            use[nd] = use.get(nd, 0) + 1
    xy = {}
    for el in ways:
        for nd, g in zip(el["nodes"], el["geometry"]):
            xy[nd] = proj(g["lat"], g["lon"])
    bridges = []
    if rel or roads:  # bridge small mapping gaps: a dangling way end joins the nearest node of another way within 40 m
        owner = {}
        for el in ways:
            for nd in el["nodes"]:
                owner.setdefault(nd, set()).add(el["id"])
        dang = [(el["id"], nd) for el in ways for nd in {el["nodes"][0], el["nodes"][-1]} if use[nd] == 1]
        for wid, u in dang:
            best_v = min(((math.dist(xy[u], xy[v]), v) for v in xy if wid not in owner[v]), default=(1e9, None))
            if best_v[0] < 40:
                v = best_v[1]
                bridges.append((u, v))
                use[v] += 1  # cut the other way there
                use[u] += 1
        if rel:  # wider gaps in a route relation: follow the actual road between two dangling ends (up to 250 m)
            far = [(wid, u) for wid, u in dang if use[u] == 1]
            if far:
                rd = PS.overpass(f'[out:json][timeout:120];way["highway"]({s},{w},{n},{e});out geom;', f"{slug}_roads.json")
                R = nx.Graph()
                for el in rd["elements"]:
                    if el.get("tags", {}).get("highway") in ("steps", "construction", "proposed") or len(el.get("geometry", [])) != len(el.get("nodes", [])):
                        continue
                    for nd, g in zip(el["nodes"], el["geometry"]):
                        xy.setdefault(nd, proj(g["lat"], g["lon"]))
                    for a_, b_ in zip(el["nodes"], el["nodes"][1:]):
                        R.add_edge(a_, b_, L=math.dist(xy[a_], xy[b_]))
                done = set()
                for wid, u in far:
                    if u in done or u not in R:
                        continue
                    opts = [(math.dist(xy[u], xy[v]), v) for w2, v in far if w2 != wid and v not in done and v in R]
                    # or join the nearest node of another member way (within 100 m)
                    opts += [(math.dist(xy[u], xy[v]), v) for v in owner if wid not in owner[v] and v in R and math.dist(xy[u], xy[v]) < 100]
                    for dd, v in sorted(opts):
                        if dd > 250:
                            break
                        try:
                            path = nx.shortest_path(R, u, v, weight="L")
                        except nx.NetworkXNoPath:
                            path = [u, v] if dd < 80 else None
                        if path is None:
                            continue
                        if dd < 80 and sum(math.dist(xy[path[i]], xy[path[i + 1]]) for i in range(len(path) - 1)) >= 1.6 * dd + 30:
                            path = [u, v]  # the road way round is a detour (dual carriageway): a short straight bridge
                        if sum(math.dist(xy[path[i]], xy[path[i + 1]]) for i in range(len(path) - 1)) < 1.6 * dd + 30:
                            bridges.append(tuple(path))
                            done.update((u, v))
                            use[u] += 1
                            use[v] += 1
                            break
    if os.environ.get("BTM_DEBUG"):
        print("bridges", [(b[0], b[-1], len(b), round(sum(math.dist(xy[b[i]], xy[b[i + 1]]) for i in range(len(b) - 1)))) for b in bridges], flush=True)
    G = nx.MultiGraph()
    for el in ways:
        nodes = el["nodes"]
        cut = [0] + [i for i in range(1, len(nodes) - 1) if use[nodes[i]] > 1] + [len(nodes) - 1]
        for a, b in zip(cut, cut[1:]):
            seg = nodes[a:b + 1]
            L = sum(math.dist(xy[seg[i]], xy[seg[i + 1]]) for i in range(len(seg) - 1))
            G.add_edge(nodes[a], nodes[b], seg=seg, L=L, way=el["id"])
    for br in bridges:
        u, v = br[0], br[-1]
        if not G.has_edge(u, v):
            G.add_edge(u, v, seg=list(br), L=sum(math.dist(xy[br[i]], xy[br[i + 1]]) for i in range(len(br) - 1)), way=0)
    # parallel edges -> split with a midpoint node so simple_cycles on a Graph sees them
    H = nx.Graph()
    seen = set()
    for u, v, d in G.edges(data=True):
        if u == v:
            continue
        key = tuple(d["seg"]) if d["seg"][0] <= d["seg"][-1] else tuple(d["seg"][::-1])
        if key in seen:  # two ways sharing the same stretch (GP + national layout): one edge
            continue
        seen.add(key)
        if H.has_edge(u, v):
            mid = ("m", u, v, len(H))
            seg = d["seg"] if d["seg"][0] == u else d["seg"][::-1]
            H.add_edge(u, mid, seg=seg[: len(seg) // 2 + 1], L=d["L"] / 2, way=d["way"])
            H.add_edge(mid, v, seg=seg[len(seg) // 2:], L=d["L"] / 2, way=d["way"])
        else:
            H.add_edge(u, v, **d)
    best = None
    count = 0
    for cyc in nx.simple_cycles(H):
        count += 1
        if count > 200000:
            break
        if len(cyc) < 2:
            continue
        L = sum(H[cyc[i]][cyc[(i + 1) % len(cyc)]]["L"] for i in range(len(cyc)))
        err = abs(L - target_m)
        if best is None or err < best[0]:
            best = (err, cyc, L)
    for el in ways:  # a single closed way (the whole GP lap as one ring) is a self-loop the cycle search skips
        nodes = el["nodes"]
        if nodes[0] == nodes[-1]:
            L = sum(math.dist(xy[nodes[i]], xy[nodes[i + 1]]) for i in range(len(nodes) - 1))
            if best is None or abs(L - target_m) < best[0]:
                best = (abs(L - target_m), ("ring", el["id"]), L)
    if best is None:
        raise SystemExit("no closed raceway loop in OSM")
    err, cyc, L = best
    if target_m and abs(L - target_m) > tol * target_m:
        raise SystemExit(f"no OSM raceway loop near the GP length (best {L:.0f} m, target {target_m:.0f} m)")
    if isinstance(cyc, tuple) and cyc[0] == "ring":
        el = next(e for e in ways if e["id"] == cyc[1])
        print(f"OSM loop: one closed way {cyc[1]}, {L:.0f} m (target {target_m:.0f} m)", flush=True)
        osm_outline.ways = [f"id:{cyc[1]}"]
        return [xy[nd] for nd in el["nodes"][:-1]], L
    print(f"OSM loop: {len(cyc)} junctions, {L:.0f} m (target {target_m:.0f} m, {count} cycles scanned)", flush=True)
    pts = []
    osm_outline.ways = sorted({f"id:{H[cyc[i]][cyc[(i + 1) % len(cyc)]]['way']}" for i in range(len(cyc))})
    for i in range(len(cyc)):
        u, v = cyc[i], cyc[(i + 1) % len(cyc)]
        seg = H[u][v]["seg"]
        if seg[0] != u if not isinstance(u, tuple) else False:
            seg = seg[::-1]
        p = [xy[nd] for nd in seg]
        if pts and math.dist(pts[-1], p[0]) > math.dist(pts[-1], p[-1]):
            p = p[::-1]
        pts.extend(p if not pts else p[1:])
    return pts, L


def road_route(bbox, slug, waypoints, prefer=None):
    """Public-road circuit: shortest paths over the OSM road graph through waypoints "lat,lon;lat,lon;..." (the lap,
    in driving order, closed back to the first). Roads matching the prefer regex ("name | ref | id:<way> |") cost a
    quarter, so the route keeps to the circuit's roads. Same LocalProj frame as pack_scenery."""
    import networkx as nx
    s, w, n, e = bbox
    data = PS.overpass(f'[out:json][timeout:120];way["highway"]({s},{w},{n},{e});out geom;', f"{slug}_roads.json")
    proj = PS.LocalProj((s + n) / 2, (w + e) / 2)
    rx = re.compile(prefer, re.I) if prefer else None
    bad = ("footway", "path", "cycleway", "steps", "track", "pedestrian", "bridleway", "construction", "proposed", "platform", "corridor")
    G = nx.DiGraph()  # one-way streets and motorway carriageways are driven in their own direction only
    xy = {}
    pref_nodes = set()
    for el in data["elements"]:
        t = el.get("tags", {})
        if t.get("highway") in bad or t.get("area") == "yes" or len(el.get("geometry", [])) != len(el.get("nodes", [])):
            continue
        hit = bool(rx and rx.search(t.get("name", "") + " | " + t.get("ref", "") + f" | id:{el['id']} |"))
        k = 0.25 if hit else 1.0
        for nd, g in zip(el["nodes"], el["geometry"]):
            xy[nd] = proj(g["lat"], g["lon"])
            if hit:
                pref_nodes.add(nd)
        ow = t.get("oneway", "")
        fwd = ow != "-1"
        back = not (ow in ("yes", "1", "true", "-1") or (t.get("highway") in ("motorway", "motorway_link") and ow != "no") or t.get("junction") == "roundabout")
        for a, b in zip(el["nodes"], el["nodes"][1:]):
            L = math.dist(xy[a], xy[b])
            for u, v, ok in ((a, b, fwd), (b, a, back or ow == "-1")):
                if ok and (not G.has_edge(u, v) or G[u][v]["w"] > L * k):
                    G.add_edge(u, v, w=L * k, L=L, way=el["id"])
    cand = list(pref_nodes) if pref_nodes else list(G.nodes)
    snaps, jump = [], set()
    for wp in waypoints.split(";"):
        if wp.startswith(">"):  # ">lat,lon": straight on from the previous waypoint (a hairpin across a central reservation)
            jump.add(len(snaps))
            wp = wp[1:]
        la, lo = map(float, wp.split(","))
        p = proj(la, lo)
        nd = min(cand, key=lambda q: math.dist(xy[q], p))
        if math.dist(xy[nd], p) > 150:
            raise SystemExit(f"waypoint {wp} is {math.dist(xy[nd], p):.0f} m from the circuit roads")
        snaps.append(nd)
    route = []
    for i, (a, b) in enumerate(zip(snaps, snaps[1:] + snaps[:1])):
        path = [a, b] if (i + 1) % len(snaps) in jump else nx.shortest_path(G, a, b, weight="w")
        route.extend(path if not route else path[1:])
    if route[0] == route[-1]:
        route = route[:-1]
    changed = True  # drop out-and-back spurs (a waypoint snapped beside the lap, or onto the other carriageway)
    while changed and len(route) > 3:
        changed = False
        for i in range(len(route)):
            if route[i - 1] == route[(i + 1) % len(route)]:
                j = (i + 1) % len(route)
                route = [nd for k, nd in enumerate(route) if k not in (i, j)]
                changed = True
                break
    L = sum(math.dist(xy[route[i]], xy[route[(i + 1) % len(route)]]) for i in range(len(route)))
    off = sum(math.dist(xy[route[i]], xy[route[i + 1]]) for i in range(len(route) - 1) if not (route[i] in pref_nodes and route[i + 1] in pref_nodes))
    print(f"road route: {len(snaps)} waypoints, {L:.0f} m, {off:.0f} m off the preferred roads", flush=True)
    return [xy[nd] for nd in route], L


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--circuit", required=True, help="Jolpica circuitId (scripts/f1_circuits.json): name, place, years, GP, lat/lon")
    ap.add_argument("--slug", default=None)
    ap.add_argument("--name", default=None)
    ap.add_argument("--place", default="")
    ap.add_argument("--country", default="")
    ap.add_argument("--gp", default="")
    ap.add_argument("--years", default="")
    ap.add_argument("--lat", type=float, default=None)
    ap.add_argument("--lon", type=float, default=None)
    ap.add_argument("--span", type=float, default=0.02)
    ap.add_argument("--mv-key", type=int, default=0)
    ap.add_argument("--mv-year", type=int, default=2021)
    ap.add_argument("--osm-km", type=float, default=0.0, help="GP lap length for the OSM loop pick")
    ap.add_argument("--osm-tol", type=float, default=0.06, help="max loop-length mismatch vs the GP lap (layout changed since)")
    ap.add_argument("--osm-rel", default=None, help="OSM route relation id whose member ways form the lap")
    ap.add_argument("--osm-roads", default=None, help="regex on road \"name | ref | id:<way> |\": the lap is a loop of those public roads")
    ap.add_argument("--osm-route", default=None, help='waypoints "lat,lon;lat,lon;..." in driving order: shortest road route (prefers --osm-roads); ">lat,lon" jumps straight there')
    ap.add_argument("--outline-latlon", default=None, help="JSON file [[lat,lon],...] (a lap stitched from OSM ways by hand)")
    ap.add_argument("--osm-ways", default=None, help="explicit OSM way ids for the loop (id:1,id:2)")
    ap.add_argument("--width", type=float, default=7.0, help="half track width, m")
    ap.add_argument("--gp-ways", default="auto")
    ap.add_argument("--streets", default=None)
    ap.add_argument("--relief", default="4", help="terrain clip, m (low keeps hills from hiding the track)")
    ap.add_argument("--smooth", default="3")
    ap.add_argument("--clear", default="20", help="drop buildings within this many metres of the track (pack_scenery --clear)")
    ap.add_argument("--note", default="")
    ap.add_argument("--layout", default="", help="short layout note shown under the map, e.g. 'post-2002 layout'")
    a = ap.parse_args()
    f1 = TI.F1[a.circuit]
    a.slug = a.slug or a.circuit
    a.name = a.name or f1["name"]
    a.place = a.place or f1["place"]
    a.country = a.country or f1["country"]
    a.gp = a.gp or f1["gp"]
    a.lat = a.lat if a.lat is not None else f1["lat"]
    a.lon = a.lon if a.lon is not None else f1["lon"]
    ys = f1["years"]
    a.years = a.years or (f"{ys[0]}" if ys[0] == ys[-1] else f"{ys[0]}-{ys[-1]}")

    dlon = a.span / max(0.2, math.cos(math.radians(a.lat)))
    bbox = (round(a.lat - a.span, 4), round(a.lon - dlon, 4), round(a.lat + a.span, 4), round(a.lon + dlon, 4))
    corners = []
    if a.mv_key:
        raw, corners = mv_outline(a.mv_key, a.mv_year, a.slug)
        source = f"MultiViewer circuit {a.mv_key} outline"
    else:
        if a.outline_latlon:
            proj = PS.LocalProj((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2)
            raw = [proj(la, lo) for la, lo in json.loads(Path(a.outline_latlon).read_text())]
            _L = sum(math.dist(raw[i], raw[(i + 1) % len(raw)]) for i in range(len(raw)))
            print(f"stitched outline: {_L:.0f} m", flush=True)
        elif a.osm_route:
            raw, _L = road_route(bbox, a.slug, a.osm_route, a.osm_roads)
            if a.osm_km and abs(_L - a.osm_km * 1000) > a.osm_tol * a.osm_km * 1000:
                raise SystemExit(f"road route {_L:.0f} m is too far from the GP lap {a.osm_km * 1000:.0f} m")
        else:
            raw, _L = osm_outline(bbox, a.slug, a.osm_km * 1000, a.osm_ways, a.osm_tol, a.osm_rel, a.osm_roads)
        if a.osm_rel or a.osm_roads or a.osm_route or a.outline_latlon:
            source = "OpenStreetMap " + ("circuit route relation" if a.osm_rel else "public roads of the old circuit")
            if a.gp_ways == "auto":  # same frame as the outline (identity seed), refined against raceways + roads
                a.gp_ways = "icproads:tf=1;0;0;0"
        else:
            source = "OpenStreetMap raceway loop"
        if a.gp_ways == "auto":  # same frame as the outline: fit on the loop's own ways
            a.gp_ways = "icp:" + ",".join(osm_outline.ways)
    outline = resample_closed(raw, 400)
    lap_m = cumlen(outline + [outline[0]])[-1]
    print(f"outline {lap_m:.0f} m from {source}", flush=True)
    nrm = normals(outline)
    W = a.width
    left = [(x - nx * W, y - ny * W) for (x, y), (nx, ny) in zip(outline, nrm)]
    right = [(x + nx * W, y + ny * W) for (x, y), (nx, ny) in zip(outline, nrm)]
    cs = cumlen(outline + [outline[0]])
    lapT = lap_m / 50.0  # nominal 180 km/h, only used for the empty replay clock
    year = int(a.years.split("-")[-1]) if a.years else 0
    r2 = lambda v: round(v, 2)
    pack = {
        "v": 1, "source": source, "license": "Outline: " + ("MultiViewer" if a.mv_key else "© OpenStreetMap contributors (ODbL)"),
        "session": {"key": 0, "meetingKey": 0, "year": year, "name": a.name, "session": "Track map",
                    "location": a.place, "circuit": a.name, "country": a.country, "start": ""},
        "t0": 0, "durationMs": 60000, "unitScale": 1.0, "tLapRef": round(lapT, 3),
        "pitLoss": {"green": 20.0, "vsc": 14.0, "sc": 12.0}, "tum": {"used": False, "name": None, "rmsM": None, "widthSource": f"constant {W:g} m"},
        "sectors": [round(lapT / 3, 3), round(2 * lapT / 3, 3)],
        "drivers": [],
        "outline": [[r2(x), r2(y)] for x, y in outline],
        "left": [[r2(x), r2(y)] for x, y in left],
        "right": [[r2(x), r2(y)] for x, y in right],
        "raceline": [],
        "refLap": {"t": [int(s / lap_m * lapT * 1000) for s in cs[:-1]], "s": [r2(s) for s in cs[:-1]],
                   "x": [r2(p[0]) for p in outline], "y": [r2(p[1]) for p in outline]},
        "gaps": {"t": [], "byDrv": {}}, "loc": {}, "stints": [], "pits": [], "laps": [], "raceControl": [], "neutral": [], "results": [],
    }
    tdir = WEB / "data/tracks"
    tdir.mkdir(parents=True, exist_ok=True)
    tpath = tdir / f"{a.slug}_track.json"
    tpath.write_text(json.dumps(pack, separators=(",", ":")))
    print("wrote", tpath.relative_to(ROOT), flush=True)

    scen = WEB / f"data/{a.slug}_scenery.json"
    cmd = ["python3", "scripts/pack_scenery.py", "--pack", str(tpath), f"--bbox={','.join(map(str, bbox))}",
           "--tag", f"{a.slug}_", "--gp-ways", a.gp_ways, "--out", str(scen)]
    if a.relief: cmd += ["--relief", a.relief]
    if a.smooth: cmd += ["--smooth", a.smooth]
    if a.streets: cmd += ["--streets", a.streets]
    if a.clear: cmd += ["--clear", a.clear]
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
    sys.stdout.write("\n".join(l for l in r.stdout.splitlines() if re.search(r"align|rms|terrain|wrote|fallback|candidate", l)) + "\n")
    if r.returncode:
        sys.stderr.write(r.stderr[-2000:])
        raise SystemExit("pack_scenery failed")
    m = re.search(r"align: rms=([\d.]+) m scale=([\d.]+) mirror=(\w+)", r.stdout)
    rms = float(m.group(1)) if m else None

    TI.upsert({
        "id": f"track_{a.slug}", "kind": "map", **TI.f1_fields(a.circuit), "slug": a.slug,
        "circuitKey": a.mv_key or None, "track": f"./data/tracks/{a.slug}_track.json", "scenery": f"./data/{a.slug}_scenery.json",
        "corners": corners, "source": source + (f"; {a.note}" if a.note else ""), "alignRmsM": rms, "lapM": round(lap_m),
        **({"layout": a.layout} if a.layout else {}),
    })
    print(f"done track_{a.slug}: {len(corners)} turns, scenery rms {rms} m", flush=True)


if __name__ == "__main__":
    main()
