#!/usr/bin/env python3
"""Build a simulated SignalR recording from the bundled 2024 British GP pack.

F1's static archive (/static/{year}/...jsonStream) now answers 401, so the
relay's simulator replays topic deltas re-created from our OpenF1-derived pack
in the same shape F1's live feed uses (TimingData, TimingAppData, LapCount,
TrackStatus, RaceControlMessages, WeatherData, DriverList, SessionInfo...).
Output: relay/sim/silverstone-2024.json  {meta, events:[[tMs, topic, delta], ...]}
"""
import argparse, json, os
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
ap = argparse.ArgumentParser()
ap.add_argument("--pack", default="web/classic/data/silverstone_2024_race.json")
ap.add_argument("--weather", default="web/classic/data/weather.json")
ap.add_argument("--meta", default="web/classic/data/drivers_meta.json")
ap.add_argument("--name", default="silverstone-2024")
ap.add_argument("--meeting", default="British Grand Prix")
ap.add_argument("--official", default="FORMULA 1 QATAR AIRWAYS BRITISH GRAND PRIX 2024")
ap.add_argument("--circuit-key", type=int, default=2)
ap.add_argument("--country", default="GBR,Great Britain,2")
ap.add_argument("--gmt", default="01:00:00")
ap.add_argument("--number", type=int, default=12)
A = ap.parse_args()
P = json.load(open(os.path.join(ROOT, A.pack)))
W = json.load(open(os.path.join(ROOT, A.weather)))
M = json.load(open(os.path.join(ROOT, A.meta)))
CC = A.country.split(",")
T0 = P["t0"]
ev = []

def utc(t):
    return datetime.fromtimestamp((T0 + t) / 1000, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

def lapstr(sec):
    m = int(sec // 60)
    return f"{m}:{sec - 60 * m:06.3f}"

def add(t, topic, d):
    ev.append([int(t), topic, d])

TOTAL = max(l["lap"] for l in P["laps"] if l["lap"])
start = min(l["t"] for l in P["laps"])
S = P["session"]
_h, _m = (int(x) for x in A.gmt.split(":")[:2])
LOCAL = datetime.fromtimestamp(datetime.fromisoformat(S["start"]).timestamp() + _h * 3600 + _m * 60, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")  # F1 StartDate is local time
add(-60000, "SessionInfo", {"Meeting": {"Key": S["meetingKey"], "Name": A.meeting, "OfficialName": A.official, "Location": S["location"], "Number": A.number,
    "Country": {"Key": int(CC[2]), "Code": CC[0], "Name": CC[1]}, "Circuit": {"Key": A.circuit_key, "ShortName": S["circuit"]}},
    "SessionStatus": "Inactive", "ArchiveStatus": {"Status": "Generating"}, "Key": S["key"], "Type": "Race", "Name": "Race",
    "StartDate": LOCAL, "EndDate": LOCAL, "GmtOffset": A.gmt, "Path": ""})
dl = {}
for i, d in enumerate(P["drivers"]):
    m = M["drivers"].get(str(d["n"]), {})
    dl[str(d["n"])] = {"RacingNumber": str(d["n"]), "BroadcastName": d["name"], "FullName": f'{m.get("first","")} {m.get("last","").upper()}'.strip(),
        "Tla": d["tla"], "Line": i + 1, "TeamName": d["team"], "TeamColour": d["color"], "FirstName": m.get("first", ""),
        "LastName": m.get("last", ""), "CountryCode": m.get("cc", ""), "HeadshotLocal": m.get("photo", "")}
add(-60000, "DriverList", dl)
add(-60000, "TrackStatus", {"Status": "1", "Message": "AllClear"})
add(-60000, "LapCount", {"CurrentLap": 1, "TotalLaps": TOTAL})
add(-60000, "SessionStatus", {"Status": "Inactive"})
add(-60000, "RaceControlMessages", {"Messages": []})
add(-60000, "TimingData", {"Lines": {str(d["n"]): {"RacingNumber": str(d["n"]), "Line": i + 1, "Position": str(i + 1), "NumberOfLaps": 0,
    "GapToLeader": "", "IntervalToPositionAhead": {"Value": "", "Catching": False}, "InPit": False, "PitOut": False, "Retired": False, "Stopped": False,
    "NumberOfPitStops": 0, "Sectors": [{"Value": ""}, {"Value": ""}, {"Value": ""}], "LastLapTime": {"Value": ""}, "BestLapTime": {"Value": ""}}
    for i, d in enumerate(P["drivers"])}})
add(start, "SessionStatus", {"Status": "Started"})

# stints
stints = {}
for s in sorted(P["stints"], key=lambda s: (s["n"], s["st"])):
    stints.setdefault(s["n"], []).append(s)
lapsby = {}
for l in P["laps"]:
    if l["lap"]: lapsby.setdefault(l["n"], []).append(l)
for n, ss in stints.items():
    s0 = ss[0]
    add(-60000, "TimingAppData", {"Lines": {str(n): {"RacingNumber": str(n), "Stints": [{"Compound": s0["comp"] or "UNKNOWN", "New": "true", "TotalLaps": 0, "StartLaps": 0, "LapNumber": 0}]}}})

# laps: sector times + line crossings + stint lap counts
fr = [P["sectors"][0] / P["tLapRef"], P["sectors"][1] / P["tLapRef"], 1.0]
leader_lap = 0
crosses = []
for n, ls in lapsby.items():
    ls.sort(key=lambda l: l["lap"])
    ss = stints.get(n, [])
    best = None
    for l in ls:
        if not l["dur"]: continue
        dur = l["dur"]; t = l["t"]
        prev = 0.0
        for k in range(3):
            secv = dur * (fr[k] - (fr[k - 1] if k else 0))
            add(t + dur * fr[k] * 1000, "TimingData", {"Lines": {str(n): {"Sectors": {str(k): {"Value": f"{secv:.3f}"}}}}})
        tend = t + dur * 1000
        best = dur if best is None or dur < best else best
        d = {"NumberOfLaps": l["lap"], "LastLapTime": {"Value": lapstr(dur)}, "BestLapTime": {"Value": lapstr(best)}}
        add(tend, "TimingData", {"Lines": {str(n): d}})
        add(tend + 1500, "TimingData", {"Lines": {str(n): {"Sectors": {"0": {"Value": ""}, "1": {"Value": ""}, "2": {"Value": ""}}}}})
        crosses.append((tend, l["lap"]))
        for si, s in enumerate(ss):
            if s["l0"] <= l["lap"] <= (s["l1"] or 999):
                add(tend, "TimingAppData", {"Lines": {str(n): {"Stints": {str(si): {"TotalLaps": l["lap"] - s["l0"] + 1 + s.get("tyre", 0)}}}}})
crosses.sort()
for t, lap in crosses:
    if lap + 1 > leader_lap and lap + 1 <= TOTAL:
        leader_lap = lap + 1
        add(t, "LapCount", {"CurrentLap": leader_lap})

# pits + new stints
for p in P["pits"]:
    n, t = p["n"], p["t"]
    lane = (p.get("lane") or 25) * 1000
    add(t, "TimingData", {"Lines": {str(n): {"InPit": True}}})
    add(t + lane, "TimingData", {"Lines": {str(n): {"InPit": False, "PitOut": True}}})
    add(t + lane + 8000, "TimingData", {"Lines": {str(n): {"PitOut": False}}})
    ss = stints.get(n, [])
    for si, s in enumerate(ss):
        if si and s["l0"] == (p["lap"] or 0) + 1:
            add(t + lane, "TimingAppData", {"Lines": {str(n): {"Stints": {str(si): {"Compound": s["comp"] or "UNKNOWN", "New": "true" if not s.get("tyre") else "false", "TotalLaps": s.get("tyre", 0), "StartLaps": s.get("tyre", 0), "LapNumber": p["lap"]}}}}})
pitcount = {}
for p in sorted(P["pits"], key=lambda p: p["t"]):
    pitcount[p["n"]] = pitcount.get(p["n"], 0) + 1
    add(p["t"], "TimingData", {"Lines": {str(p["n"]): {"NumberOfPitStops": pitcount[p["n"]]}}})

# gaps / positions (hold-last; at most one update per driver every 2 s, like mini-sector timing)
G = P["gaps"]
for ns, ser in G["byDrv"].items():
    last = {}
    lastT = -1e9
    hold = {"gap": None, "intv": None}
    for i, t in enumerate(G["t"]):
        for k in ("gap", "intv"):
            if ser[k][i] is not None: hold[k] = ser[k][i]
        pos, down = ser["pos"][i], ser["down"][i] or 0
        if pos is None: continue
        leader = pos == 1
        cur_lap = None
        if leader:
            g = iv = f"LAP {max(1, leader_lap)}"
        elif down:
            g = f"{down}L"; iv = f"+{hold['intv']/100:.3f}" if hold["intv"] is not None else ""
        else:
            g = f"+{hold['gap']/100:.3f}" if hold["gap"] is not None else ""
            iv = f"+{hold['intv']/100:.3f}" if hold["intv"] is not None else ""
        cur = {"Position": str(pos), "GapToLeader": g, "IntervalToPositionAhead": {"Value": iv}}
        if leader: cur["GapToLeader"] = "LAP"; cur["IntervalToPositionAhead"] = {"Value": "LAP"}
        if cur != last and (t - lastT >= 2000 or cur["Position"] != last.get("Position")):
            d = {k: v for k, v in cur.items() if last.get(k) != v}
            add(t, "TimingData", {"Lines": {ns: d}})
            last = cur; lastT = t

# leader shows "LAP n": patch with real lap numbers in a second pass
ev.sort(key=lambda e: e[0])
lap = 1
lead = None
extra = []
for e in ev:
    if e[1] == "LapCount" and "CurrentLap" in e[2]:
        lap = e[2]["CurrentLap"]
        if lead: extra.append([e[0], "TimingData", {"Lines": {lead: {"GapToLeader": f"LAP {lap}", "IntervalToPositionAhead": {"Value": f"LAP {lap}"}}}}])
    if e[1] == "TimingData":
        for n, v in e[2].get("Lines", {}).items():
            if v.get("Position") == "1": lead = n
            if v.get("GapToLeader") == "LAP": v["GapToLeader"] = f"LAP {lap}"; v["IntervalToPositionAhead"] = {"Value": f"LAP {lap}"}
ev += extra

# retirements
for r in P["results"]:
    if r["dnf"]:
        ls = lapsby.get(r["n"], [])
        if ls:
            t = max(l["t"] + (l["dur"] or 90) * 1000 for l in ls) + 30000
            add(t, "TimingData", {"Lines": {str(r["n"]): {"Retired": True, "Stopped": True, "InPit": True}}})

# race control + track status
msgs = 0
for m in P["raceControl"]:
    add(m["t"], "RaceControlMessages", {"Messages": {str(msgs): {k: v for k, v in {"Utc": utc(m["t"])[:-5], "Lap": m.get("lap"), "Category": m.get("cat") or "Other",
        "Flag": m.get("flag"), "Scope": m.get("scope"), "Message": m.get("msg")}.items() if v is not None}}})
    msgs += 1
    f = (m.get("flag") or ""); msg = (m.get("msg") or "").upper()
    if "VIRTUAL SAFETY CAR DEPLOYED" in msg: add(m["t"], "TrackStatus", {"Status": "6", "Message": "VSCDeployed"})
    elif "VIRTUAL SAFETY CAR ENDING" in msg: add(m["t"], "TrackStatus", {"Status": "7", "Message": "VSCEnding"})
    elif "SAFETY CAR DEPLOYED" in msg: add(m["t"], "TrackStatus", {"Status": "4", "Message": "SCDeployed"})
    elif f == "RED": add(m["t"], "TrackStatus", {"Status": "5", "Message": "Red"})
    elif f in ("YELLOW", "DOUBLE YELLOW"): add(m["t"], "TrackStatus", {"Status": "2", "Message": "Yellow"})
    elif f in ("CLEAR", "GREEN"): add(m["t"], "TrackStatus", {"Status": "1", "Message": "AllClear"})

# weather (cols: tMs rain humidity windDir windSpeed air track pressure)
for s in W["samples"]:
    add(s[0], "WeatherData", {"AirTemp": f"{s[5]:.1f}", "Humidity": f"{s[2]:.1f}", "Pressure": f"{s[7]:.1f}", "Rainfall": str(int(s[1])),
        "TrackTemp": f"{s[6]:.1f}", "WindDirection": str(int(s[3])), "WindSpeed": f"{s[4]:.1f}"})
end = P["durationMs"]
add(end - 60000, "SessionStatus", {"Status": "Finished"})
for t in range(0, end, 30000):
    add(t, "Heartbeat", {"Utc": utc(t)})
ev.sort(key=lambda e: e[0])
meta = {"name": A.name, "label": f'{S["year"]} {A.meeting} · Race (simulated feed)', "circuitKey": A.circuit_key, "circuit": S["circuit"], "meeting": A.meeting, "sessionKey": S["key"], "t0": T0, "start": start, "end": end,
        "source": "Re-created from the F1Dash OpenF1 pack (CC BY-NC-SA 4.0) in F1 live-timing topic shape"}
out = os.path.join(ROOT, f"relay/sim/{A.name}.json")
json.dump({"meta": meta, "events": ev}, open(out, "w"), separators=(",", ":"))
print(out, len(ev), os.path.getsize(out))
