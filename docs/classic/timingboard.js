// Practice and qualifying driver-list board.
// Pure helpers — no DOM. Used by the live and replay paths, and by tests.

export function parseLapStr(s) {
  if (s == null) return NaN;
  s = String(s).trim().replace(/^\+/, "");
  if (!s || /L|LAP/i.test(s)) return NaN;
  const p = s.split(":");
  return p.length === 2 ? Number(p[0]) * 60 + Number(p[1]) : Number(p[0]);
}

export function fmtLapTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return "—";
  const m = Math.floor(sec / 60);
  const s = (sec - m * 60).toFixed(3).padStart(6, "0");
  return `${m}:${s}`;
}

/** Live / replay SessionInfo: a Race or Sprint, but not qualifying / shootout. */
export function isRaceInfo(si) {
  const t = si?.Type || "";
  return /Race|Sprint/i.test(t) && !/Qualifying|Shootout/i.test(si?.Name || "");
}

/** "practice" | "quali" | "race".
 *  Official type / name / session of the session being shown win over a
 *  leftover title (e.g. a stale "Qualifying ended" heading while Type is Race). */
export function timingKind({ type = "", name = "", title = "", session = "", sceneRace } = {}) {
  const primary = `${type} ${name} ${session}`;
  const kindOf = (s) => {
    if (/qualifying|shootout/i.test(s)) return "quali";
    if (/practice|\bFP[123]\b/i.test(s)) return "practice";
    if (/\bsprint\b/i.test(s) || /\brace\b/i.test(s)) return "race";
    return "";
  };
  return kindOf(primary) || (sceneRace === true && "race") || kindOf(title)
    || (sceneRace === false ? "practice" : "race");
}

/** Read a F1 timing field that may be a string or `{ Value }`. */
export function timingValue(v) {
  if (v == null) return "";
  if (typeof v === "object") return String(v.Value ?? v.value ?? "");
  return String(v);
}

export function lapsDown(s) {
  const m = /^\+?(\d+)\s*L/i.exec(String(s || ""));
  return m ? Number(m[1]) : 0;
}

/** Race interval / gap-to-leader from live TimingData lines (F1 feed). */
export function raceGapsFromTiming(S) {
  const lines = S?.TimingData?.Lines || {};
  const rows = [];
  for (const [k, l] of Object.entries(lines)) {
    const n = Number(k);
    if (!Number.isFinite(n) || n <= 0) continue;
    const pos = Number(l?.Position) || 99;
    const gapStr = timingValue(l?.GapToLeader);
    const intStr = timingValue(l?.IntervalToPositionAhead);
    const down = lapsDown(gapStr);
    const gapS = pos === 1 ? 0 : parseLapStr(gapStr);
    const intS = pos === 1 ? 0 : parseLapStr(intStr);
    const out = !!(l?.Retired || l?.Stopped);
    const pit = !!(l?.InPit || l?.PitOut) || out;
    rows.push({
      n, pos, down,
      gapS: Number.isFinite(gapS) ? gapS : NaN,
      intS: Number.isFinite(intS) ? intS : NaN,
      pit, out,
      laps: Number(l?.NumberOfLaps) || 0,
    });
  }
  rows.sort((a, b) => (Number(a.out) - Number(b.out)) || (a.down - b.down) || (a.pos - b.pos));
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (Number.isFinite(r.intS) && r.intS >= 0) continue;
    if (r.pos === 1 && r.down === 0) { r.intS = 0; continue; }
    const prev = rows[i - 1];
    if (prev && r.down === 0 && prev.down === 0
        && Number.isFinite(r.gapS) && Number.isFinite(prev.gapS) && r.gapS >= prev.gapS) {
      r.intS = +(r.gapS - prev.gapS).toFixed(3);
    }
  }
  return { kind: "race", rows, byN: new Map(rows.map((r) => [r.n, r])) };
}

export function sessionPartOf(td) {
  const p = Number(td?.SessionPart);
  return p >= 1 && p <= 3 ? p : 0;
}

export function sessionFinished(S) {
  const st = String(S?.SessionStatus?.Status || "");
  return /finalis|^ends$|complet/i.test(st);
}

/** Q1 / Q2 / Q3 field sizes from TimingData.NoEntries, with 20-car defaults. */
export function qualiCutoffs(td, nDrivers) {
  const ne = td?.NoEntries;
  const read = (v) => Number(v) || 0;
  let q1 = 0, q2 = 0, q3 = 0;
  if (Array.isArray(ne)) {
    q1 = read(ne[1]); q2 = read(ne[2]); q3 = read(ne[3] ?? ne[2]);
  } else if (ne && typeof ne === "object") {
    q1 = read(ne[1] ?? ne["1"]);
    q2 = read(ne[2] ?? ne["2"]);
    q3 = read(ne[3] ?? ne["3"]);
  }
  const n = nDrivers || q1 || 20;
  if (!q3) q3 = Math.min(10, n);
  if (!q2) q2 = Math.min(15, n);
  if (!q1) q1 = n;
  return { q1, q2, q3 };
}

export function segmentTimes(line) {
  const segs = [NaN, NaN, NaN];
  const take = (v, i) => {
    if (i < 0 || i > 2) return;
    let sec = NaN;
    if (typeof v === "number") sec = v;
    else if (typeof v === "string") sec = parseLapStr(v);
    else if (v && typeof v === "object") sec = parseLapStr(v.Value ?? v.value ?? v.Time);
    if (Number.isFinite(sec) && sec > 0) segs[i] = sec;
  };
  const src = line?.BestLapTimes;
  if (Array.isArray(src)) src.forEach((v, i) => take(v, i));
  else if (src && typeof src === "object") {
    for (const [k, v] of Object.entries(src)) take(v, Number(k));
  }
  return segs;
}

/**
 * Qualifying display status for one TimingData line.
 * OUT is only shown when the driver has been knocked out, or the session is
 * finished and their grid position is outside the current part. A driver who
 * reached Q3 but set no time stays in Q3 (no OUT tag).
 */
export function qualifyStatus(line, { part = 0, cutoffs, finished = false, sprint = false } = {}) {
  const pos = Number(line?.Position) || 99;
  const knocked = !!(line?.KnockedOut || line?.Eliminated);
  const segs = segmentTimes(line);
  const prefix = sprint ? "SQ" : "Q";
  const c = cutoffs || { q1: 20, q2: 15, q3: 10 };
  let out = 0;
  if (knocked || finished) {
    if (pos > c.q2) out = 1;
    else if (pos > c.q3) out = 2;
  }
  if (knocked && !out) {
    if (part <= 1 || !Number.isFinite(segs[1])) out = 1;
    else out = 2;
  }
  if (!knocked && !finished) out = 0;

  let showPart = 1;
  if (out === 1) showPart = 1;
  else if (out === 2) showPart = 2;
  else if (finished || part >= 3) showPart = 3;
  else if (part >= 1) showPart = part;
  else if (Number.isFinite(segs[2])) showPart = 3;
  else if (Number.isFinite(segs[1])) showPart = 2;
  else showPart = 1;

  let bestS = segs[showPart - 1];
  if (!Number.isFinite(bestS) && out) bestS = segs[out - 1];
  if (!Number.isFinite(bestS) && showPart < 3 && !out) bestS = parseLapStr(line?.BestLapTime?.Value);

  return {
    segs,
    out,
    qOut: out ? `${prefix}${out}` : "",
    qLabel: `${prefix}${showPart}`,
    bestS: Number.isFinite(bestS) ? bestS : NaN,
    pos,
  };
}

function sortPractice(rows) {
  rows.sort((a, b) => {
    const aT = Number.isFinite(a.bestS), bT = Number.isFinite(b.bestS);
    if (aT !== bT) return aT ? -1 : 1;
    if (aT && Math.abs(a.bestS - b.bestS) > 1e-6) return a.bestS - b.bestS;
    return (a.pos || 99) - (b.pos || 99) || a.n - b.n;
  });
  const fastest = rows.find((r) => Number.isFinite(r.bestS));
  rows.forEach((r, i) => {
    r.pos = Number.isFinite(r.bestS) ? i + 1 : 0;
    r.bestStr = fmtLapTime(r.bestS);
    r.gapS = fastest && Number.isFinite(r.bestS) ? r.bestS - fastest.bestS : NaN;
    r.intS = NaN;
    const prev = rows[i - 1];
    if (prev && Number.isFinite(r.bestS) && Number.isFinite(prev.bestS)) r.intS = r.bestS - prev.bestS;
  });
}

function fillGaps(rows, kind) {
  rows.sort((a, b) => (a.pos || 99) - (b.pos || 99) || a.n - b.n);
  const lead = rows.find((r) => r.pos === 1 && Number.isFinite(r.bestS))
    || rows.find((r) => Number.isFinite(r.bestS));
  rows.forEach((r, i) => {
    r.bestStr = fmtLapTime(r.bestS);
    r.gapS = lead && Number.isFinite(r.bestS) && Number.isFinite(lead.bestS) ? r.bestS - lead.bestS : NaN;
    r.intS = NaN;
    const prev = rows[i - 1];
    if (prev && Number.isFinite(r.bestS) && Number.isFinite(prev.bestS) && (kind !== "quali" || r.qLabel === prev.qLabel)) {
      r.intS = r.bestS - prev.bestS;
    }
  });
}

export function boardFromTiming(S) {
  const si = S?.SessionInfo || {};
  const kind = timingKind({ type: si.Type, name: si.Name });
  const td = S?.TimingData || {};
  const lines = td.Lines || {};
  const part = sessionPartOf(td);
  const finished = sessionFinished(S);
  const sprint = /sprint/i.test(`${si.Type || ""} ${si.Name || ""}`);
  const nDrivers = Object.keys(lines).length;
  const cutoffs = qualiCutoffs(td, nDrivers);
  const rows = [];
  for (const [k, l] of Object.entries(lines)) {
    const n = Number(k);
    if (!Number.isFinite(n) || n <= 0) continue;
    if (kind === "quali") {
      const q = qualifyStatus(l, { part, cutoffs, finished, sprint });
      rows.push({ n, pos: q.pos, bestS: q.bestS, qOut: q.qOut, qLabel: q.qLabel, segs: q.segs });
    } else {
      rows.push({
        n,
        pos: Number(l?.Position) || 99,
        bestS: parseLapStr(l?.BestLapTime?.Value),
        qOut: "",
        qLabel: "",
        laps: Number(l?.NumberOfLaps) || 0,
      });
    }
  }
  if (kind === "practice") sortPractice(rows);
  else if (kind === "quali") fillGaps(rows, "quali");
  return { kind, part, finished, rows, byN: new Map(rows.map((r) => [r.n, r])) };
}

function lapsOf(laps, n) {
  if (!laps) return [];
  if (typeof laps.get === "function") return laps.get(n) || [];
  return laps[n] || laps[String(n)] || [];
}

/** Personal-best board from replay laps at playhead tMs. Qualifying has no OUT tags here. */
export function boardFromLaps(laps, tMs, drivers, kind = "practice") {
  const list = Array.isArray(drivers) && drivers.length
    ? drivers.map((d) => d.n ?? d)
    : [...(typeof laps?.keys === "function" ? laps.keys() : Object.keys(laps || {}))].map(Number);
  const rows = [];
  for (const n of list) {
    let bestS = NaN;
    for (const l of lapsOf(laps, n)) {
      const t = l[1], dur = l[2], pit = l[3];
      if (t != null && t > tMs) continue;
      if (pit) continue;
      if (dur > 0 && (!Number.isFinite(bestS) || dur < bestS - 1e-6)) bestS = dur;
    }
    rows.push({ n, pos: 99, bestS, qOut: "", qLabel: kind === "quali" ? "Q" : "" });
  }
  if (kind === "practice" || kind === "quali") sortPractice(rows);
  if (kind === "quali") {
    for (const r of rows) if (r.pos) r.qLabel = "Q";
  }
  return { kind, part: 0, finished: false, rows, byN: new Map(rows.map((r) => [r.n, r])) };
}
