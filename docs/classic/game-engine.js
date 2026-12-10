// Adapts a RaceSim to the engine interface the dashboard drives (the same calls it makes on the wasm replay
// Engine: tick, scene, playhead, selected, ...), so the Chat Race reuses the existing map, car dots,
// leaderboard and driver cards unchanged. Time shown is race time; the sim runs at SIM_SPEED x real time.
import { SIM_SPEED, circleLetters } from "./race-sim.js";

export class GameEngine {
  /** @param {{sim: import("./race-sim.js").RaceSim, track: object}} o  track = the loaded map ({outline, bounds, ...}). */
  constructor({ sim, track }) {
    this.sim = sim;
    this.track = track;
    const o = track.outline;
    this.s = [0];
    for (let i = 1; i < o.length; i++) this.s.push(this.s[i - 1] + Math.hypot(o[i][0] - o[i - 1][0], o[i][1] - o[i - 1][1]));
    this.len = this.s[this.s.length - 1] + Math.hypot(o[0][0] - o[o.length - 1][0], o[0][1] - o[o.length - 1][1]);
    this.k = sim.lapM / this.len; // sim metres per outline unit (they match for shipped tracks; this keeps it safe if not)
    const b = track.bounds || [0, 0, 1, 1];
    this.cam = { cx: (b[0] + b[2]) / 2, cy: (b[1] + b[3]) / 2, span: Math.max(b[2] - b[0], b[3] - b[1]) * 1.18 };
    this._playing = true;
    this._speed = 1;
    this._sel = 0;
    this.gps = false;
    this.battle = false;
  }

  /** Point and heading on the outline at distance `d` sim metres (wraps around the lap). */
  at(d) {
    const o = this.track.outline;
    let u = ((d / this.k) % this.len + this.len) % this.len;
    let lo = 0, hi = this.s.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (this.s[m] <= u) lo = m; else hi = m; }
    const a = o[lo], b = o[(lo + 1) % o.length];
    const seg = (lo + 1 < this.s.length ? this.s[lo + 1] : this.len) - this.s[lo] || 1;
    const f = Math.min(1, Math.max(0, (u - this.s[lo]) / seg));
    return { x: a[0] + (b[0] - a[0]) * f, y: a[1] + (b[1] - a[1]) * f, hdg: Math.atan2(b[1] - a[1], b[0] - a[0]), s: u };
  }

  // ---- the Engine surface the app uses ----
  tick(dtMs) {
    if (this._playing && !this.sim.over) this.sim.step((dtMs / 1000) * SIM_SPEED * this._speed);
  }
  playing() { return this._playing; }
  set_playing(p) { this._playing = !!p; }
  playhead() { return this.sim.t * 1000; }
  set_playhead() {}
  duration_ms() { return 1e12; }
  speed() { return this._speed; }
  set_speed(v) { this._speed = Math.max(0.25, Math.min(16, Number(v) || 1)); }
  selected() { return this._sel; }
  set_selected(n) { this._sel = n | 0; }
  gps_mode() { return this.gps; }
  set_gps_mode(g) { this.gps = !!g; }
  battle_zoom() { return this.battle; }
  set_battle_zoom(b) { this.battle = !!b; }
  jump_to_lap() {}
  max_lap() { return this.sim.laps; }
  current_lap() { return this.sim.leaderLap; }
  t_lap_ref() { return this.sim.lapTime; }
  pit_loss_json() { return JSON.stringify({ green: 20, vsc: 14, sc: 12 }); }
  track_status() { return "GREEN"; }
  tyre_at(n) { const c = this.sim.car(this.idOf(n)); return c ? (c.pit?.phase ? c.tyre : c.tyre) : ""; }

  idOf(n) {
    if (!this._ids) this._ids = new Map(this.sim.cars.map((c) => [c.n, c.id]));
    return this._ids.get(n);
  }

  drivers() {
    return this.sim.cars.map((c) => ({ n: c.n, tla: String(c.name).toUpperCase().slice(0, 14), name: c.name, team: "Chat Racing", color: c.color, first: c.name, last: "", cc: "", photo: "", game: true, house: !!c.house, letters: circleLetters(c.name) }));
  }

  /** Per-car game details for the leaderboard rows and the driver card. */
  info(n) {
    const c = this.sim.car(this.idOf(n));
    if (!c) return null;
    return { tyre: c.tyre, wear: Math.min(100, Math.round(c.wear * 100)), mode: c.mode, pits: c.pits, pitting: !!c.pit, pitReq: c.pitReq, out: c.out, finished: c.finished, mistake: c.lastMistake };
  }

  scene() {
    const sim = this.sim;
    let st = sim.standings();
    const quali = !!sim.qualifying;
    if (quali) {
      // Qualifying: the leaderboard is ordered by best lap (no time yet = last, in track order).
      const timed = st.filter((r) => r.car.bestLapT > 0).sort((a, b) => a.car.bestLapT - b.car.bestLapT);
      st = [...timed, ...st.filter((r) => !(r.car.bestLapT > 0))];
    }
    const pole = quali && st.length && st[0].car.bestLapT > 0 ? st[0].car.bestLapT : 0;
    const cars = st.map(({ car: c, pos, gapS, intS, down }, i) => {
      const p = this.at(c.d);
      const q = quali ? { bestS: c.bestLapT > 0 ? c.bestLapT : NaN, dispGapS: c.bestLapT > 0 && pole ? c.bestLapT - pole : NaN, qPos: i + 1 } : {};
      return {
        n: c.n, x: p.x, y: p.y, hdg: p.hdg, pos: quali ? i + 1 : pos, gapCs: Math.round(gapS * 100), intCs: Math.round(intS * 100), gapS, intS, down, ...q,
        lap: Math.min(sim.laps, Math.max(1, c.lap)), pit: !!c.pit || c.out, tThru: (p.s / this.len) * sim.lapTime, s: p.s, spos: pos, sdown: down, fall: 0, out: c.out,
      };
    });
    return {
      t: sim.t * 1000, lap: sim.leaderLap, status: "GREEN", msg: "", cam: { ...this.cam }, cars, ticks: [], race: true,
      circle: { win0: 0, win1: 0, sc: 0, vsc: 0, inWindow: [] },
      ...(quali ? { kind: "quali", gameQuali: true } : {}),
    };
  }
  scene_json() { return JSON.stringify(this.scene()); }
}
