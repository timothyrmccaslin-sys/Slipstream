// Live mode: F1 live timing (SignalR Core) via the f1dash-live Cloudflare relay.
// The relay holds one upstream connection, merges F1's topic deltas and fans
// them out; this module keeps the same merged state client-side and exposes a
// LiveEngine with the same surface app.js uses on the WASM replay Engine.

import { isRaceInfo } from "./timingboard.js";

const qs = new URLSearchParams(location.search);
export const RELAY = (qs.get("relay") || "https://f1dash-live.timothymccaslin.workers.dev").replace(/\/$/, "");
export const SIM = qs.get("sim"); // e.g. ?sim=silverstone-2024&speed=4&lap=10 (simulated feed through the relay)

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const clone = (v) => (v && typeof v === "object" ? structuredClone(v) : v);
/** Same merge as relay/src/core.js: numeric-key objects update array slots. */
export function merge(target, src) {
  if (!isObj(src)) return src;
  if (Array.isArray(target)) {
    for (const [k, v] of Object.entries(src)) {
      const i = Number(k);
      if (!Number.isInteger(i) || i < 0) continue;
      target[i] = isObj(v) && (isObj(target[i]) || Array.isArray(target[i])) ? merge(target[i], v) : clone(v);
    }
    return target;
  }
  if (!isObj(target)) target = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === "_kf") continue;
    if (k === "_deleted" && Array.isArray(v)) { for (const d of v) delete target[d]; continue; }
    if (isObj(v) && (isObj(target[k]) || Array.isArray(target[k]))) target[k] = merge(target[k], v);
    else target[k] = clone(v);
  }
  return target;
}

// ---- relay connection -------------------------------------------------------
export class LiveFeed {
  constructor(handlers) { this.h = handlers; this.ws = null; this.retry = 0; this.closed = false; }
  async status() {
    const r = await fetch(`${RELAY}/status`, { cache: "no-store" });
    if (!r.ok) throw new Error(`relay status ${r.status}`);
    return r.json();
  }
  open() {
    this.closed = false;
    const u = new URL(`${RELAY.replace(/^http/, "ws")}/ws`);
    if (SIM) { u.searchParams.set("sim", SIM); for (const k of ["speed", "lap", "pos"]) if (qs.get(k)) u.searchParams.set(k, qs.get(k)); }
    const ws = new WebSocket(u);
    this.ws = ws;
    ws.onmessage = (ev) => {
      if (ev.data === "pong") return;
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      this.retry = 0;
      this.h.onMessage?.(m);
    };
    ws.onclose = () => {
      if (this.ws !== ws || this.closed) return;
      this.h.onDrop?.();
      const wait = Math.min(30000, 1000 * 2 ** this.retry++);
      setTimeout(() => { if (!this.closed) this.open(); }, wait);
    };
  }
  close() { this.closed = true; try { this.ws?.close(); } catch {} this.ws = null; }
}

// ---- track geometry helpers --------------------------------------------------
function cum(pts) { const o = [0]; for (let i = 1; i < pts.length; i++) o.push(o[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])); return o; }
export class Geo {
  constructor(track) {
    this.o = track.outline;
    this.c = cum(this.o);
    const n = this.o.length;
    this.len = this.c[n - 1] + Math.hypot(this.o[0][0] - this.o[n - 1][0], this.o[0][1] - this.o[n - 1][1]);
    this.refT = track.refT; this.refS = track.refS;
    this.refLen = this.refS[this.refS.length - 1] || this.len;
    this.refEnd = this.refT[this.refT.length - 1] || 1;
  }
  /** fraction of a reference lap (time) -> metres along the outline */
  sAtFrac(f) {
    f = ((f % 1) + 1) % 1;
    const t = f * this.refEnd, T = this.refT, S = this.refS;
    let lo = 0, hi = T.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m] <= t) lo = m; else hi = m; }
    const k = T[hi] > T[lo] ? (t - T[lo]) / (T[hi] - T[lo]) : 0;
    return ((S[lo] + (S[hi] - S[lo]) * k) / this.refLen) * this.len;
  }
  fracAtS(s) {
    const r = (((s % this.len) + this.len) % this.len) / this.len * this.refLen, T = this.refT, S = this.refS;
    let lo = 0, hi = S.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m] <= r) lo = m; else hi = m; }
    const k = S[hi] > S[lo] ? (r - S[lo]) / (S[hi] - S[lo]) : 0;
    return (T[lo] + (T[hi] - T[lo]) * k) / this.refEnd;
  }
  at(s) {
    const o = this.o, c = this.c, n = o.length;
    s = ((s % this.len) + this.len) % this.len;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] <= s) lo = m; else hi = m; }
    let a = lo, b = (lo + 1) % n, segS = c[lo], segL = (b === 0 ? this.len : c[b]) - c[lo];
    if (s >= c[n - 1]) { a = n - 1; b = 0; segS = c[n - 1]; segL = this.len - c[n - 1]; }
    const k = segL > 0 ? (s - segS) / segL : 0;
    const dx = o[b][0] - o[a][0], dy = o[b][1] - o[a][1];
    return [o[a][0] + dx * k, o[a][1] + dy * k, Math.atan2(dy, dx)];
  }
  /** nearest outline distance s for an x,y (coarse: nearest vertex + neighbour projection) */
  project(x, y) {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < this.o.length; i++) { const d = (this.o[i][0] - x) ** 2 + (this.o[i][1] - y) ** 2; if (d < bd) { bd = d; bi = i; } }
    return { s: this.c[bi], off: Math.sqrt(bd) };
  }
  /** project onto the two outline segments either side of the nearest vertex (sub-metre s) */
  projectFine(x, y) {
    const o = this.o, n = o.length;
    let bi = 0, bd = Infinity;
    for (let i = 0; i < n; i++) { const d = (o[i][0] - x) ** 2 + (o[i][1] - y) ** 2; if (d < bd) { bd = d; bi = i; } }
    let best = { s: this.c[bi], off: Math.sqrt(bd) };
    for (const a of [(bi - 1 + n) % n, bi]) {
      const b = (a + 1) % n, dx = o[b][0] - o[a][0], dy = o[b][1] - o[a][1], l2 = dx * dx + dy * dy || 1e-9;
      const k = Math.max(0, Math.min(1, ((x - o[a][0]) * dx + (y - o[a][1]) * dy) / l2));
      const off = Math.hypot(x - o[a][0] - dx * k, y - o[a][1] - dy * k);
      if (off < best.off) best = { s: this.c[a] + Math.sqrt(l2) * k, off };
    }
    return best;
  }
}

/** Build an app track object (same shape as Engine.track_json) from a MultiViewer outline (F1 units, dm). */
export function trackFromOutline(xs, ys, tLapRef = 90) {
  let pts = xs.map((x, i) => [x / 10, ys[i] / 10]);
  // resample to ~10 m spacing
  const c = cum(pts), L = c[c.length - 1];
  const N = Math.max(120, Math.min(700, Math.round(L / 10)));
  const out = [];
  let j = 0;
  for (let i = 0; i < N; i++) {
    const s = (i / N) * L;
    while (j < c.length - 2 && c[j + 1] < s) j++;
    const k = c[j + 1] > c[j] ? (s - c[j]) / (c[j + 1] - c[j]) : 0;
    out.push([pts[j][0] + (pts[j + 1][0] - pts[j][0]) * k, pts[j][1] + (pts[j + 1][1] - pts[j][1]) * k]);
  }
  pts = out;
  const n = pts.length, half = 7;
  const left = [], right = [];
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n];
    let tx = b[0] - a[0], ty = b[1] - a[1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
    left.push([pts[i][0] - ty * half, pts[i][1] + tx * half]);
    right.push([pts[i][0] + ty * half, pts[i][1] - tx * half]);
  }
  // reference lap from curvature: v = sqrt(a_lat * R), clamped, scaled to tLapRef
  const cs = cum(pts); const len = cs[n - 1] + Math.hypot(pts[0][0] - pts[n - 1][0], pts[0][1] - pts[n - 1][1]);
  const v = [];
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 3 + n) % n], b = pts[i], d = pts[(i + 3) % n];
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bd = Math.hypot(d[0] - b[0], d[1] - b[1]), ad = Math.hypot(d[0] - a[0], d[1] - a[1]);
    const area2 = Math.abs((b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]));
    const R = area2 > 1e-6 ? (ab * bd * ad) / (2 * area2) : 1e5;
    v.push(Math.max(22, Math.min(92, Math.sqrt(38 * R))));
  }
  const vs = v.map((_, i) => { let acc = 0; for (let k = -4; k <= 4; k++) acc += v[(i + k + n) % n]; return acc / 9; });
  const refT = [0], refS = [0];
  for (let i = 1; i <= n; i++) {
    const ds = (i < n ? cs[i] : len) - cs[i - 1];
    refT.push(refT[i - 1] + (ds / ((vs[i - 1] + vs[i % n]) / 2)) * 1000);
    refS.push(i < n ? cs[i] : len);
  }
  const k = (tLapRef * 1000) / refT[n];
  for (let i = 0; i < refT.length; i++) refT[i] *= k;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of [...left, ...right]) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  return { outline: pts, left, right, raceline: pts, bounds: [x0, y0, x1, y1], len, tLapRef, refT, refS };
}

// ---- value parsing -----------------------------------------------------------
function parseTime(s) {
  if (s == null) return NaN;
  s = String(s).trim().replace(/^\+/, "");
  if (!s || /L|LAP/i.test(s)) return NaN;
  const p = s.split(":");
  return p.length === 2 ? Number(p[0]) * 60 + Number(p[1]) : Number(p[0]);
}
function lapsDown(s) { const m = /^\+?(\d+)\s*L/i.exec(String(s || "")); return m ? Number(m[1]) : 0; }
const STATUS = { 1: "GREEN", 2: "YELLOW", 4: "SC", 5: "RED", 6: "VSC", 7: "VSC" };
const COUNTRY_BY_TLA = { NOR: "GBR", VER: "NED", BOR: "BRA", HAD: "FRA", GAS: "FRA", PER: "MEX", ANT: "ITA", ALO: "ESP", LEC: "MON", STR: "CAN", ALB: "THA",
  HUL: "GER", LAW: "NZL", LIN: "GBR", COL: "ARG", HAM: "GBR", CAM: "BRA", SAI: "ESP", RUS: "GBR", BOT: "FIN", PIA: "AUS", BEA: "GBR", OCO: "FRA", TSU: "JPN",
  DOO: "AUS", SAR: "USA", ZHO: "CHN", MAG: "DEN", RIC: "AUS", CRA: "USA", VAN: "BEL", IWA: "JPN", VES: "DEN" };
const wrap = (t, T) => ((t % T) + T) % T;
const wdiff = (a, b, T) => { let d = a - b; while (d > T / 2) d -= T; while (d < -T / 2) d += T; return d; };

/**
 * LiveEngine: the subset of the WASM Engine API that app.js calls, driven by
 * merged live-timing state. Cars are placed by time gap to the leader, the same
 * idea as the replay: the leader's lap progress comes from its own line and
 * sector crossings; everyone else sits gapToLeader seconds behind on the
 * reference lap. Real car locations win when present: OpenF1 "pos" batches
 * (~3.7 Hz per car, played back a little behind the newest sample and
 * interpolated), then F1 TV-gated Position data; estimates fill any gaps.
 */
export class LiveEngine {
  constructor({ track, geo, pitLoss, sectors, localPhotos, meta }) {
    this.track = track; this.geo = geo;
    this.pit = pitLoss || { green: 21, vsc: 14, sc: 12 };
    this.tLap = track.tLapRef || 90;
    this.secFr = sectors ? [sectors[0] / this.tLap, sectors[1] / this.tLap] : [1 / 3, 2 / 3];
    this.localPhotos = localPhotos || {};
    this.meta = meta || {};
    this.S = {};
    this.clock0 = 0; this.recvAt = 0; // server clock (epoch ms) at recvAt (performance.now())
    this.sel = 0;
    this.trk = new Map();   // per car progress anchors
    this.disp = new Map();  // smoothed tThru per car
    this.laps = new Map();  // n -> [[lap, tScene, sec, pit]]
    this.weather = { samples: [] };
    this.rc = [];           // new race-control messages for the toast
    this.startClock = 0;
    this.driversSig = "";
    this.lastSceneT = 0;
    this.pb = new Map();    // n -> [[t, x, y, z], ...] OpenF1 location samples (feed clock, metres)
    this.ph = new Map();    // n -> last heading from real positions
    this.tel = new Map();   // n -> [speed, gear, rpm, throttle, brake, drs, t]
    this.pclk = null;       // playback clock for the samples
  }
  // --- feed
  now() { return this.clock0 + (performance.now() - this.recvAt); }
  setClock(c) { if (Number.isFinite(c)) { this.clock0 = c; this.recvAt = performance.now(); } }
  snapshot(state, clock) {
    this.setClock(clock);
    this.S = {};
    for (const [k, v] of Object.entries(state || {})) this.S[k] = clone(v);
    this.seedFromSnapshot();
  }
  delta(items, clock) {
    this.setClock(clock);
    for (const [topic, data, replace] of items) {
      if (topic === "TimingData") this.observeTiming(data);
      if (topic === "RaceControlMessages") {
        const m = data?.Messages;
        const list = Array.isArray(m) ? m : m ? Object.values(m) : [];
        for (const x of list) if (x?.Message) this.rc.push(x);
      }
      if (topic === "SessionStatus" && data?.Status === "Started" && !this.startClock) this.startClock = this.now();
      this.S[topic] = replace ? data : merge(this.S[topic] ?? {}, data);
      if (topic === "Position") this.markPositions();
      if (topic === "DriverList") this._drv = null;
      if (topic === "WeatherData") this.pushWeather();
    }
  }
  sessionStartClock() {
    if (this.startClock) return this.startClock;
    const si = this.S.SessionInfo;
    if (si?.StartDate) {
      const off = /^(-)?(\d+):(\d+)/.exec(si.GmtOffset || "0:0");
      const offMs = off ? (off[1] ? -1 : 1) * (Number(off[2]) * 3600e3 + Number(off[3]) * 60e3) : 0;
      return Date.parse(si.StartDate + "Z") - offMs;
    }
    return this.now();
  }
  sceneT() { return Math.max(0, this.now() - this.sessionStartClock()); }
  pushWeather() {
    const w = this.S.WeatherData || {};
    const s = [this.sceneT(), Number(w.Rainfall) > 0 ? 1 : 0, Number(w.Humidity), Number(w.WindDirection), Number(w.WindSpeed), Number(w.AirTemp), Number(w.TrackTemp), Number(w.Pressure)];
    const arr = this.weather.samples;
    if (arr.length && s[0] - arr[arr.length - 1][0] < 1000) arr[arr.length - 1] = s; else arr.push(s);
  }
  seedFromSnapshot() {
    const lines = this.S.TimingData?.Lines || {};
    const now = this.now();
    for (const [n, l] of Object.entries(lines)) {
      const secs = Array.isArray(l.Sectors) ? l.Sectors : Object.values(l.Sectors || {});
      const done = secs.filter((s) => s && s.Value).length;
      const base = done >= 2 ? this.secFr[1] : done === 1 ? this.secFr[0] : 0;
      const nextB = done >= 2 ? 1 : done === 1 ? this.secFr[1] : this.secFr[0];
      this.trk.set(Number(n), { t: now, thru: (base + (nextB - base) * 0.4) * this.tLap, laps: Number(l.NumberOfLaps) || 0, pace: parseTime(l.LastLapTime?.Value) || this.tLap, guess: true });
    }
    if (this.S.WeatherData) this.pushWeather();
  }
  observeTiming(d) {
    const now = this.now();
    for (const [ns, l] of Object.entries(d?.Lines || {})) {
      const n = Number(ns);
      const tr = this.trk.get(n) || { t: now, thru: 0, laps: 0, pace: this.tLap, guess: true };
      if (l.NumberOfLaps != null && Number(l.NumberOfLaps) > tr.laps) {
        tr.laps = Number(l.NumberOfLaps); tr.t = now; tr.thru = 0; tr.guess = false;
        const cur = this.S.TimingData?.Lines?.[ns];
        const lt = parseTime(l.LastLapTime?.Value ?? cur?.LastLapTime?.Value);
        if (lt > 30 && lt < 300) tr.pace = lt;
        const arr = this.laps.get(n) || [];
        if (lt > 0) arr.push([tr.laps, this.sceneT(), lt, cur?.InPit || cur?.PitOut ? 1 : 0]);
        this.laps.set(n, arr);
      }
      const sec = l.Sectors;
      if (sec && typeof sec === "object") {
        for (const [k, v] of Object.entries(sec)) {
          const i = Number(k);
          if ((i === 0 || i === 1) && v && v.Value) { tr.t = now; tr.thru = this.secFr[i] * this.tLap; tr.guess = false; }
        }
      }
      this.trk.set(n, tr);
    }
  }
  // --- Engine-like API
  tick() {}
  playing() { return true; }
  set_playing() {}
  speed() { return 1; }
  set_speed() {}
  playhead() { return this.sceneT(); }
  set_playhead() {}
  duration_ms() { return Math.max(1, this.sceneT()); }
  jump_to_lap() {}
  max_lap() { return Number(this.S.LapCount?.TotalLaps) || 1; }
  selected() { return this.sel; }
  set_selected(n) { this.sel = n || 0; }
  t_lap_ref() { return this.tLap; }
  pit_loss_json() { return JSON.stringify(this.pit); }
  tyre_at(n) {
    const st = this.S.TimingAppData?.Lines?.[n]?.Stints;
    const arr = Array.isArray(st) ? st : st ? Object.values(st) : [];
    const last = arr.filter(Boolean).pop();
    const c = (last?.Compound || "").toUpperCase();
    return ["SOFT", "MEDIUM", "HARD", "INTERMEDIATE", "WET"].includes(c) ? c : "";
  }
  isRace() { return isRaceInfo(this.S.SessionInfo); }
  drivers() {
    if (this._dl === this.S.DriverList && this._drv) return this._drv;
    this._dl = this.S.DriverList;
    this._drv = this.buildDrivers();
    return this._drv;
  }
  setLocalPhotos(photos) {
    this.localPhotos = photos || {};
    this._drv = null;
    this._dl = null;
  }
  photoFor(d, rp) {
    const p = this.localPhotos || {};
    return d.HeadshotLocal || (d.Reference && p[d.Reference]) || (d.Tla && p[d.Tla]) || rp?.photo || d.HeadshotUrl || "";
  }
  metaFor(n, tla) {
    const byN = this.meta[n];
    if (byN && (!tla || byN.tla === tla)) return byN;
    if (!tla) return null;
    for (const m of Object.values(this.meta)) if (m && m.tla === tla) return m;
    return null;
  }
  buildDrivers() {
    const out = [];
    for (const [k, d] of Object.entries(this.S.DriverList || {})) {
      if (!isObj(d) || !d.Tla) continue;
      const n = Number(k);
      const rp = this.metaFor(n, d.Tla);
      out.push({ n, tla: d.Tla, name: d.BroadcastName || d.FullName || d.Tla, team: d.TeamName || "", color: (d.TeamColour || "888888").replace("#", ""),
        first: d.FirstName || rp?.first || "", last: d.LastName || rp?.last || "", cc: d.CountryCode || rp?.cc || COUNTRY_BY_TLA[d.Tla] || "", photo: this.photoFor(d, rp) });
    }
    return out.toSorted((a, b) => a.n - b.n);
  }
  status() { return STATUS[String(this.S.TrackStatus?.Status || "1")] || "GREEN"; }
  lap() {
    const lc = this.S.LapCount;
    if (lc?.CurrentLap) return Number(lc.CurrentLap);
    let m = 0; for (const t of this.trk.values()) m = Math.max(m, t.laps + 1);
    return m || 1;
  }
  progress(n, now) {
    const tr = this.trk.get(n);
    if (!tr) return 0;
    const pace = tr.pace > 30 ? tr.pace : this.tLap;
    let thru = tr.thru + ((now - tr.t) / 1000) * (this.tLap / pace);
    // don't run past the next timing line before F1 reports the crossing
    const bounds = [this.secFr[0] * this.tLap, this.secFr[1] * this.tLap, this.tLap];
    const next = bounds.find((b) => b > tr.thru + 0.5) ?? this.tLap;
    thru = Math.min(thru, next + 1.2);
    return wrap(thru, this.tLap);
  }
  scene_json() { return JSON.stringify(this.scene()); }
  scene() {
    const now = this.now();
    const T = this.tLap;
    const lines = this.S.TimingData?.Lines || {};
    const race = this.isRace();
    const pos = this.S.Position;
    const posFresh = pos && pos.Cars && Date.now() - (this._posAt || 0) < 5000;
    const pt = this.posTime();
    const cars = [];
    for (const d of this.drivers()) {
      const l = lines[d.n] || {};
      const p = Number(l.Position) || 99;
      const gapStr = race ? l.GapToLeader : l.TimeDiffToFastest ?? l.Stats?.[0]?.TimeDiffToFastest ?? l.GapToLeader;
      const intStr = race ? l.IntervalToPositionAhead?.Value : l.TimeDiffToPositionAhead ?? l.IntervalToPositionAhead?.Value;
      const down = race ? lapsDown(gapStr) : 0;
      let gapS = p === 1 ? 0 : parseTime(gapStr);
      let intS = p === 1 ? 0 : parseTime(intStr);
      const out = !!(l.Retired || l.Stopped);
      const pit = !!(l.InPit || l.PitOut) || out;
      cars.push({ n: d.n, pos: p, gapS: Number.isFinite(gapS) ? gapS : -1, intS: Number.isFinite(intS) ? intS : -1, down,
        lap: Math.min(Number(this.S.LapCount?.TotalLaps) || 999, (Number(l.NumberOfLaps) || 0) + 1), pit: pit ? 1 : 0, out, tThru: this.progress(d.n, now) });
    }
    const leader = cars.find((c) => c.pos === 1);
    for (const c of cars) {
      let target = c.tThru;
      if (race && leader && c !== leader && !c.pit && c.down === 0 && c.gapS >= 0 && c.gapS < T * 0.95) target = wrap(leader.tThru - c.gapS, T);
      if (posFresh && pos.Cars[c.n] && this.geo) {
        const [x, y] = pos.Cars[c.n];
        const pr = this.geo.project(x, y);
        if (pr.off < 40) target = this.geo.fracAtS(pr.s) * T;
      }
      const rp = pt != null && this.geo ? this.realAt(c.n, pt) : null;
      let x, y, h, s;
      if (rp) {
        // real location: draw it as-is (pit lane included); lap progress from its spot on the outline
        [x, y] = rp;
        const pr = this.geo.projectFine(x, y);
        s = pr.s;
        c.tThru = this.geo.fracAtS(s) * T;
        this.disp.set(c.n, c.tThru);
        const [, , hh] = this.geo.at(s);
        h = rp[2] ?? hh;
        c.real = 1;
        c.tel = this.telemetry(c.n, pt);
      } else {
        const prev = this.disp.get(c.n);
        const v = prev == null ? target : wrap(prev + wdiff(target, prev, T) * 0.12, T);
        this.disp.set(c.n, v);
        c.tThru = v;
        s = this.geo.sAtFrac(v / T);
        [x, y, h] = this.geo.at(s);
        c.real = 0;
      }
      Object.assign(c, { x, y, hdg: h, s, gapCs: Math.round(c.gapS * 100), intCs: Math.round(c.intS * 100), spos: c.pos, sdown: c.down, fall: 0 });
    }
    cars.sort((a, b) => (a.out - b.out) || (a.pos - b.pos));
    const b = this.track.bounds;
    const t = this.sceneT();
    this.lastSceneT = t;
    return { t, lap: this.lap(), race: this.isRace(), status: this.status(), msg: this.rc.length ? this.rc[this.rc.length - 1].Message : "",
      cam: { cx: (b[0] + b[2]) / 2, cy: (b[1] + b[3]) / 2, span: Math.max(b[2] - b[0], b[3] - b[1]) * 1.18 },
      cars, ticks: [], circle: this.circle(cars) };
  }
  circle(cars) {
    const T = this.tLap;
    const d = cars.find((c) => c.n === this.sel) || cars.find((c) => c.pos === 1);
    if (!d) return { win0: 0, win1: 0, sc: 0, vsc: 0, inWindow: [] };
    const ang = (t) => -Math.PI / 2 + Math.PI * 2 * (wrap(t, T) / T);
    const inWindow = cars.filter((c) => c.n !== d.n && Math.abs(wdiff(wrap(c.tThru - this.pit.green, T), d.tThru, T)) <= 2).map((c) => c.n);
    return { win0: ang(d.tThru), win1: ang(d.tThru - this.pit.green), sc: ang(d.tThru - this.pit.sc), vsc: ang(d.tThru - this.pit.vsc), inWindow };
  }
  markPositions() { this._posAt = Date.now(); }

  // --- real positions (OpenF1 location through the relay)
  positions(m) {
    const wall = performance.now(), rate = m.rate || 1;
    let head = -Infinity;
    for (const [n, arr] of Object.entries(m.cars || {})) {
      let b = this.pb.get(n);
      if (!b) this.pb.set(n, (b = []));
      for (const smp of arr) if (!b.length || smp[0] > b[b.length - 1][0]) b.push(smp);
      if (!b.length) continue;
      head = Math.max(head, b[b.length - 1][0]);
      const cut = b[b.length - 1][0] - 20_000 * rate;
      let k = 0;
      while (k < b.length - 2 && b[k][0] < cut) k++;
      if (k) b.splice(0, k);
    }
    for (const [n, v] of Object.entries(m.car || {})) this.tel.set(n, v);
    const P = (this.pclk ||= { lag: null, t: null, last: 0 });
    Object.assign(P, { clock: m.now, wall, rate, at: wall });
    if (Number.isFinite(head)) { const l = m.now - head; P.lag = P.lag == null ? l : P.lag + (l - P.lag) * 0.1; }
  }
  /** feed-clock time the cars are drawn at: trails the newest sample so there is always one ahead to interpolate to */
  posTime() {
    const P = this.pclk, wall = performance.now();
    if (!P || P.lag == null || wall - P.at > 5000) return null; // feed silent: fall back to estimates
    // batches land every 0.5 s with samples every ~0.27 s: stay ~1 s behind the newest so one is always ahead
    const target = P.clock + (wall - P.wall) * P.rate - P.lag - 1000 * P.rate;
    if (P.t == null || Math.abs(target - P.t) > 3000 * P.rate) P.t = target;
    else { P.t += (wall - P.last) * P.rate; P.t += (target - P.t) * 0.05; }
    P.last = wall;
    return P.t;
  }
  posLive() { return this.posTime() != null; }
  /** interpolated [x, y, heading] for car n at feed time t, or null when its samples are missing/stale */
  realAt(n, t) {
    const b = this.pb.get(String(n)), rate = this.pclk?.rate || 1;
    if (!b?.length || t - b[b.length - 1][0] > 3000 * rate || b[0][0] - t > 1500 * rate) return null;
    let lo = 0, hi = b.length - 1;
    if (t >= b[hi][0]) lo = hi;
    else if (t > b[0][0]) { while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (b[mid][0] <= t) lo = mid; else hi = mid; } }
    else hi = lo;
    const a = b[lo], c = b[Math.min(hi, b.length - 1)];
    const k = c[0] > a[0] ? Math.max(0, Math.min(1, (t - a[0]) / (c[0] - a[0]))) : 0;
    let x = a[1] + (c[1] - a[1]) * k, y = a[2] + (c[2] - a[2]) * k;
    // sample timestamps jitter, so straight interpolation surges and stalls: follow it with a ~0.12 s
    // critically-damped-ish filter (snap on big jumps, e.g. pit-lane teleports or a resync)
    const wall = performance.now(), sm = (this.psm ||= new Map()).get(n);
    if (sm && wall - sm[2] < 500 && Math.hypot(x - sm[0], y - sm[1]) < 60) {
      const f = 1 - Math.exp(-(wall - sm[2]) / 120);
      x = sm[0] + (x - sm[0]) * f; y = sm[1] + (y - sm[1]) * f;
    }
    this.psm.set(n, [x, y, wall]);
    // heading: direction of travel over the surrounding samples; hold the last one when stationary
    const p0 = b[Math.max(0, lo - 1)], p1 = b[Math.min(b.length - 1, lo + 1)];
    let h = this.ph.get(n);
    if (Math.hypot(p1[1] - p0[1], p1[2] - p0[2]) > 1) { h = Math.atan2(p1[2] - p0[2], p1[1] - p0[1]); this.ph.set(n, h); }
    return [x, y, h];
  }
  telemetry(n, t) {
    const v = this.tel.get(String(n));
    return v && t != null && Math.abs(t - v[6]) < 5000 * (this.pclk?.rate || 1) ? v : null;
  }
}
