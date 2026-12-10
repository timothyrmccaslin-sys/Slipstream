#!/usr/bin/env python3
"""Build the off-air replay: the most recent finished session, packed for F1Dash.

When Live is selected and no session is running, the app loops this replay and says
what it is (web/classic/data/latest_session.json) and when the next session starts.

The session is the latest one that has actually finished:
  1. the live relay's current session if its status is Finished / Finalised / Ends
  2. otherwise the newest OpenF1 session whose date_end has passed (short grace)

Pipeline (all OpenF1 public REST history, CC BY-NC-SA 4.0, no credentials):
  pack_session.py   -> web/classic/data/latest_<key>_pack.json   (positions, laps, race control, ...)
  pack_weather.py   -> web/classic/data/latest_<key>_weather.json
  driver names + laps -> web/classic/data/latest_<key>_meta.json (photos come from live_photos.json)
  manifest          -> web/classic/data/latest_session.json

Usage (after a session ends and OpenF1 has published its data, often a few minutes):
  python3 scripts/build_latest_session.py            # newest finished session
  python3 scripts/build_latest_session.py --session-key 11432
  python3 scripts/build_latest_session.py --force    # rebuild even if the manifest already points at it
Then mirror web/classic/ to docs/ (scripts/build.sh does it, or copy web/classic/data), bump the cache name in
web/classic/sw.js, commit and push.

Exit codes: 0 packed (or already up to date), 2 OpenF1 locked / nothing to pack, 1 error.
"""
import argparse, json, subprocess, sys, urllib.error, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "web" / "classic" / "data"
UA = "F1Dash/0.1 (unofficial fan project; +https://github.com/timothyrmccaslin-sys/F1Dash)"
RELAY = "https://f1dash-live.timothymccaslin.workers.dev/status"
TUM = {70: "YasMarina", 2: "Silverstone"}  # circuit key -> vendor-tum track name
ENDED = ("finished", "finalised", "finalized", "ends", "ended")
# OpenF1 date_end is often the scheduled window, which can outlast a race. A short
# grace after date_end is enough for ingest; a finished relay status can pick the
# session earlier, once OpenF1 has unlocked the public API.
END_GRACE = timedelta(minutes=5)

# Distinct from 1 so a scheduled job can "nothing to do" without failing the workflow.
EXIT_SKIP = 2


def http_json(url, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def get(path, **q):
    url = "https://api.openf1.org/v1/" + path + "?" + urllib.parse.urlencode(q, safe=":><=+")
    try:
        return http_json(url)
    except urllib.error.HTTPError as e:
        body = e.read()[:300].decode("utf-8", "replace") if e.fp else ""
        if e.code == 401 or "session in progress" in body.lower() or "restricted" in body.lower():
            raise Locked("OpenF1 public API is locked until the live session fully ends") from e
        raise


class Locked(Exception):
    pass


def ended_status(status):
    s = (status or "").strip().lower()
    return any(s == w or s.startswith(w) for w in ENDED)


def parse_iso(s):
    if not s:
        return None
    s = str(s).replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def current_manifest_key():
    path = DATA / "latest_session.json"
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text()).get("key")
    except Exception:
        return None


def relay_finished_key():
    """Session key the live relay reports as over, if any (no secrets)."""
    try:
        st = http_json(RELAY, timeout=12)
    except Exception as e:
        print("relay /status skipped:", e, flush=True)
        return None
    s = st.get("session") or {}
    key = s.get("key")
    if key and ended_status(s.get("status")):
        print("relay finished session", key, s.get("type") or s.get("name"), s.get("status"), flush=True)
        return int(key)
    return None


def newest_finished():
    now = datetime.now(timezone.utc)
    rows = get("sessions", **{"date_start>": (now.replace(microsecond=0) - timedelta(days=10)).strftime("%Y-%m-%dT%H:%M:%S")})
    done = []
    for r in rows:
        if r.get("is_cancelled"):
            continue
        end = parse_iso(r.get("date_end"))
        if end and end + END_GRACE <= now:
            done.append(r)
    if not done:
        return None
    return max(done, key=lambda r: r["date_end"])


def resolve_session(session_key):
    if session_key:
        return get("sessions", session_key=session_key)[0]
    relay_key = relay_finished_key()
    if relay_key:
        try:
            return get("sessions", session_key=relay_key)[0]
        except Locked:
            raise
        except Exception as e:
            print("relay key lookup failed, falling back to OpenF1 date_end:", e, flush=True)
    sess = newest_finished()
    if not sess:
        raise SystemExit("no finished session in the last 10 days")
    return sess


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--session-key", type=int)
    ap.add_argument("--skip-pack", action="store_true", help="reuse the existing latest_<key>_pack.json (debug)")
    ap.add_argument("--force", action="store_true", help="rebuild even if the manifest already points at this session")
    a = ap.parse_args()
    try:
        sess = resolve_session(a.session_key)
    except Locked as e:
        print(e, flush=True)
        return EXIT_SKIP
    except urllib.error.HTTPError as e:
        print("OpenF1 HTTP", e.code, flush=True)
        return EXIT_SKIP if e.code in (401, 403, 429) else 1
    key, circuit = sess["session_key"], sess["circuit_key"]
    print("== latest session", key, sess["session_name"], sess["date_start"], flush=True)
    have = current_manifest_key()
    pack_path = DATA / f"latest_{key}_pack.json"
    if not a.force and have == key and pack_path.exists() and pack_path.stat().st_size > 1000:
        print("already packed; manifest points at", key, flush=True)
        return 0

    name = f"latest_{key}"
    run = lambda *c: subprocess.run([sys.executable, *map(str, c)], check=True, cwd=ROOT)
    if not a.skip_pack:
        tum = TUM.get(circuit) or (sess.get("circuit_short_name") or "Track").replace(" ", "")
        run("scripts/pack_session.py", "--session-key", key, "--tum-name", tum, "--out", pack_path)
    run("scripts/pack_weather.py", "--session-key", key, "--pack", pack_path, "--out", DATA / f"{name}_weather.json")

    pack = json.loads(pack_path.read_text())
    circuits = json.loads((DATA / "circuits.json").read_text()).get("circuits", {})
    reg = circuits.get(str(circuit)) or {}
    # pit-lane timings in a short session are noisy: use the circuit registry's pit loss when we have it
    if reg.get("pit"):
        p = reg["pit"]
        pack["pitLoss"].update({"green": p.get("green", pack["pitLoss"]["green"]), "sc": p.get("sc", pack["pitLoss"]["sc"]), "vsc": p.get("vsc", pack["pitLoss"]["vsc"])})
        pack_path.write_text(json.dumps(pack, separators=(",", ":")))

    photos = json.loads((DATA / "live_photos.json").read_text())
    rows = {int(r["driver_number"]): r for r in get("drivers", session_key=key)}
    drivers = {}
    for d in pack["drivers"]:
        r = rows.get(d["n"], {})
        photo = photos.get(d["tla"]) or ""
        drivers[str(d["n"])] = {"first": (r.get("first_name") or "").title(), "last": (r.get("last_name") or "").title(), "cc": r.get("country_code") or "", "photo": photo}
    laps = {}
    for l in pack.get("laps", []):
        if l.get("dur") is None or l.get("t") is None:
            continue
        laps.setdefault(str(l["n"]), []).append([l["lap"], int(l["t"] + l["dur"] * 1000), l["dur"], 1 if l.get("pit") else 0])
    for v in laps.values():
        v.sort()
    (DATA / f"{name}_meta.json").write_text(json.dumps({
        "source": "OpenF1 drivers endpoint (CC BY-NC-SA 4.0). Driver photos © Formula 1, stored locally for this unofficial non-commercial fan project.",
        "session": key, "drivers": drivers, "laps": laps}, separators=(",", ":")))

    meeting = pack["session"]["name"]
    man = {
        "v": 1, "key": key, "meetingKey": sess["meeting_key"], "circuitKey": circuit,
        "year": sess["year"], "meeting": meeting, "session": sess["session_name"], "type": sess["session_type"],
        "start": sess["date_start"], "end": sess["date_end"],
        "pack": f"./data/{name}_pack.json", "meta": f"./data/{name}_meta.json",
        "weather": f"./data/{name}_weather.json", "scenery": reg.get("scenery"),
        "builtAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "OpenF1 (CC BY-NC-SA 4.0)",
    }
    (DATA / "latest_session.json").write_text(json.dumps(man, indent=1) + "\n")
    for old in DATA.glob("latest_*_*.json"):  # drop the previous session's files
        if not old.name.startswith(name + "_"):
            old.unlink()
    print("wrote latest_session.json:", meeting, sess["session_name"], flush=True)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Locked as e:
        print(e, flush=True)
        sys.exit(EXIT_SKIP)
