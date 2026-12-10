#!/usr/bin/env python3
"""Build web/classic/data/weather.json: OpenF1 /v1/weather samples for a session,
re-timed to milliseconds since the race pack's t0 so the replay clock can
look them up directly.

Source: OpenF1 /v1/weather (CC BY-NC-SA 4.0).
Sample row: [tMs, rainfall(0/1), humidity %, wind_direction deg (from),
             wind_speed m/s, air_temp C, track_temp C, pressure mbar]

Usage:
  python3 scripts/pack_weather.py --session-key 9558 \\
      --pack web/classic/data/silverstone_2024_race.json --out web/classic/data/weather.json
"""
import argparse, json, urllib.request
from datetime import datetime

UA = "F1Dash/0.1 (unofficial fan project; +https://github.com/timothyrmccaslin-sys/F1Dash)"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--session-key", type=int, required=True)
    ap.add_argument("--pack", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    pack = json.load(open(a.pack))
    t0, dur = pack["t0"], pack["durationMs"]
    req = urllib.request.Request(f"https://api.openf1.org/v1/weather?session_key={a.session_key}", headers={"User-Agent": UA})
    rows = json.load(urllib.request.urlopen(req, timeout=30))
    out = []
    for r in rows:
        ms = int(datetime.fromisoformat(r["date"]).timestamp() * 1000) - t0
        if ms < -180_000 or ms > dur + 180_000:
            continue
        out.append([ms, int(r.get("rainfall") or 0), r.get("humidity"), r.get("wind_direction"),
                    r.get("wind_speed"), r.get("air_temperature"), r.get("track_temperature"), r.get("pressure")])
    out.sort()
    doc = {"source": "OpenF1 weather endpoint (CC BY-NC-SA 4.0)", "session": a.session_key,
           "cols": ["tMs", "rain", "humidity", "windDir", "windSpd", "airC", "trackC", "pressure"], "samples": out}
    with open(a.out, "w") as f:
        json.dump(doc, f, separators=(",", ":"))
    rain = [s for s in out if s[1]]
    print(f"wrote {a.out}: {len(out)} samples, {len(rain)} with rainfall=1")


if __name__ == "__main__":
    main()
