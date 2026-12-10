// Chat Race: a client-side race simulation. Pure logic (no DOM) so it can be unit tested with a seeded RNG.
// Everything is in race time (seconds of the simulated race). The game engine runs it at SIM_SPEED x real time,
// so pit loss, mistake losses, weather timing and the gaps shown on the leaderboard all stay realistic race time.

export const SIM_SPEED = 8;           // race seconds per real second (was 16x; halved at the user's request)
export const MAX_ENTRANTS = 480;   // safety ceiling only (memory / DOM size): 20 full heats of 24; otherwise no gameplay limit on joins
export const RACE_FIELD = 24;      // more than this many joined: qualifying heats decide who races
export const HEAT_LAPS = 5;    // laps per qualifying heat
export const TARGET_SCREEN_S = 240;   // default race length: about 4 minutes on screen
export const MIN_LAPS = 3;
export const MAX_LAPS = 80;
export const WEATHER_WARN_LAPS = 3;   // the forecast appears this many leader laps ahead (never fewer than WEATHER_MIN_WARN)
export const WEATHER_MIN_WARN = 2;    // hard minimum: two full leader laps between the first notice and the change
export const WEATHER_STATES = ["dry", "damp", "wet"];

// Hidden commands.
export const BOOST_SPEED = 1.5;          // pace multiplier while boosting
export const BOOST_REAL_S = 2;           // boost lasts this many seconds on screen ...
export const BOOST_RACE_S = BOOST_REAL_S * SIM_SPEED; // ... = 16 race seconds at 8x
export const OVERTAKE_SPEED = 1.3;       // pace multiplier while going for the overtake
export const HIDDEN_WEAR = 1.3;          // slightly higher tyre wear while a boost or overtake is active
export const HIDDEN_RISK = 1.2;          // slightly higher mistake risk while one is active

// Tyres. Viewers never choose: a pit stop fits the best tyre for the weather at that moment.
export const TYRES = ["MEDIUM", "INTERMEDIATE", "WET"]; // MEDIUM is the one dry slick
export const TYRE_LABEL = { MEDIUM: "slicks", INTERMEDIATE: "inters", WET: "wets" };
export const bestTyre = (weather) => (weather === "wet" ? "WET" : weather === "damp" ? "INTERMEDIATE" : "MEDIUM");
// Lap time multiplier (lower is faster), by tyre then weather [dry, damp, wet].
const PACE = { MEDIUM: [1.0, 1.05, 1.14], INTERMEDIATE: [1.05, 1.0, 1.04], WET: [1.1, 1.03, 1.0] };
// Mistake risk multiplier for a tyre/weather mismatch.
const RISK = { MEDIUM: [1, 2.2, 4.5], INTERMEDIATE: [1.6, 1, 1.6], WET: [2.2, 1.3, 1] };
// Wear-rate multiplier: inters and wets melt on a dry track.
const WEAR = { MEDIUM: [1, 1.3, 1.3], INTERMEDIATE: [2.4, 1, 1.2], WET: [3.2, 1.5, 1] };
const wi = (w) => Math.max(0, WEATHER_STATES.indexOf(w));
export const tyrePace = (tyre, weather) => PACE[tyre][wi(weather)];
export const tyreRisk = (tyre, weather) => RISK[tyre][wi(weather)];
export const tyreWearRate = (tyre, weather) => WEAR[tyre][wi(weather)];

// Driving modes: !push steps up, !save steps down: save <-> normal <-> push. A pit stop resets to normal.
export const MODES = { save: { pace: 1.01, wear: 0.55, risk: 0.5 }, normal: { pace: 1, wear: 1, risk: 1 }, push: { pace: 0.992, wear: 1.7, risk: 1.8 } };
const MODE_ORDER = ["save", "normal", "push"];

export const BASE_MISTAKE_PER_S = 0.00018; // per car per race second at normal pace on the right tyre
export const WET_TRACK_RISK = [1, 1.2, 1.5];
export const wearRiskFactor = (wear) => 1 + 12 * Math.max(0, wear - 0.7); // x4.6 at 100% worn
export const gripPenalty = (wear) => 1 + 0.14 * Math.pow(Math.min(1.2, wear), 1.6); // lap time multiplier from worn grip

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Typical race lap for a circuit from its length: average speed 160-225 km/h, so a 5 km lap is about 90 s. */
export function typicalLapTime(lapM) {
  const km = lapM / 1000;
  const kmh = Math.min(225, Math.max(160, 150 + 12 * km));
  return lapM / (kmh / 3.6);
}

/** Default lap count: about TARGET_SCREEN_S seconds on screen at SIM_SPEED. */
export function defaultLaps(lapTimeS) {
  return Math.max(MIN_LAPS, Math.min(MAX_LAPS, Math.round((TARGET_SCREEN_S * SIM_SPEED) / lapTimeS)));
}

/** On-screen length of an `laps`-lap race, seconds. */
export const screenSeconds = (laps, lapTimeS) => (laps * lapTimeS) / SIM_SPEED;

/**
 * Weather plan: leader-lap numbers at which the track changes. Each change moves one step (dry<->damp<->wet),
 * is announced at least WEATHER_MIN_WARN full leader laps ahead, and is never scheduled too near the start or finish.
 * Returns { start, changes: [{ lap, to, announceLap }] }.
 */
export function planWeather(rng, laps) {
  const first = WEATHER_WARN_LAPS + 2;  // earliest change lap (the forecast is up by lap 2, never on the grid)
  const last = laps - 2;                // and at least two laps from the flag
  const r = rng();
  let state = r < 0.62 ? 0 : r < 0.88 ? 1 : 2;
  const plan = { start: WEATHER_STATES[state], changes: [] };
  if (last < first) return plan;
  let lap = first + Math.floor(rng() * Math.max(1, Math.floor((last - first) / 2) + 1));
  const want = rng() < 0.75 ? (rng() < 0.45 ? 2 : 1) : 0; // most races see some change
  while (plan.changes.length < want && lap <= last) {
    let to;
    if (state === 0) to = 1;
    else if (state === 2) to = 1;
    else to = rng() < 0.55 ? 2 : 0;
    plan.changes.push({ lap, to: WEATHER_STATES[to], announceLap: lap - WEATHER_WARN_LAPS });
    state = to;
    lap += 4 + Math.floor(rng() * 5); // leave room for the next forecast
  }
  return plan;
}

/** "Rain in 3 laps" / "Rain next lap" style text for a forecast `lapsAhead` leader laps before the change. */
export function forecastText(from, to, lapsAhead) {
  const what = to === "wet" ? "Heavy rain" : to === "damp" ? (from === "wet" ? "Track easing" : "Rain") : "Track drying";
  return lapsAhead <= 1 ? `${what} next lap` : `${what} in ${lapsAhead} laps`;
}

// 50 distinct car colours: the original 20, then 30 more picked to be as far as possible from every colour already chosen,
// keeping at least 3.3:1 contrast against the dark map.
const PALETTE = ["e10600", "ff8700", "ffd800", "39d353", "00d2be", "27a7ff", "3671c6", "9146ff", "ff4fa3", "b6ff3b", "ff5c33", "7ee8fa", "c084fc", "f5f5f5", "ff9ec4", "00a67d", "d4a017", "5a8dee", "e63946", "8ecae6",
  "ff05ff", "6b7029", "009900", "ffff8f", "05ff05", "80ff91", "72d600", "c70092", "ccaf75", "24ffff", "9e49ab", "b24b06", "5bb9a6", "85b450", "207944",
  "0558ff", "05ff7a", "b307df", "ff52f3", "c1ffbd", "b47150", "ffff42", "39f9ac", "44a305", "8f9900", "ff8370", "ff0569", "6cf939", "ff05bc", "9386cb"];
const fixedName = (s) => String(s || "").toUpperCase();

export function circleLetters(name) {
  return fixedName(name).replace(/\s+/g, "").slice(0, 3);
}

/** Pick a car colour and a unique number (1-99) for a new entrant. */
export function assignCar(rng, taken) {
  const usedN = new Set(taken.map((t) => t.n));
  const usedC = new Set(taken.map((t) => t.color));
  let n;
  do n = 1 + Math.floor(rng() * 999); while (usedN.has(n));
  const free = PALETTE.filter((c) => !usedC.has(c));
  if (free.length) return { n, color: free[Math.floor(rng() * free.length)] };
  // Past the palette (more than 50 joined): golden-angle hues give further distinct colours.
  let color;
  for (let k = 0; k < 40; k++) {
    const h = ((taken.length + k) * 0.618033988749895) % 1;
    const l = 0.55 + 0.12 * ((taken.length + k) % 3) / 2;
    color = hslHex(h, 0.8, l);
    if (!usedC.has(color)) break;
  }
  return { n, color };
}

/**
 * Split `n` joined drivers into the fewest qualifying heats with at most RACE_FIELD per heat, sized as equally as
 * possible: 25 -> 13+12, 30 -> 15+15, 50 -> 17+17+16, 100 -> 5 heats of 20. Returns the heat sizes (largest first).
 */
export function heatSizes(n, field = RACE_FIELD) {
  if (n <= field) return n > 0 ? [n] : [];
  const heats = Math.ceil(n / field);
  const base = Math.floor(n / heats), extra = n % heats;
  return Array.from({ length: heats }, (_, i) => base + (i < extra ? 1 : 0));
}

/** Randomly assign drivers to heats of the given sizes (Fisher-Yates with the supplied RNG). */
export function assignHeats(drivers, rng = Math.random, field = RACE_FIELD) {
  const pool = [...drivers];
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const out = [];
  let k = 0;
  for (const size of heatSizes(pool.length, field)) { out.push(pool.slice(k, k + size)); k += size; }
  return out;
}

/**
 * Overall qualifying order from finished heats: each driver's best single lap. Drivers with no complete lap
 * (DNF or never crossed the line) are unranked and go last. Ties keep input order.
 * entries: [{ id, best }] best = seconds or null.
 */
export function qualiOrder(entries) {
  const ranked = entries.filter((e) => Number.isFinite(e.best) && e.best > 0).sort((a, b) => a.best - b.best);
  const unranked = entries.filter((e) => !(Number.isFinite(e.best) && e.best > 0));
  return [...ranked.map((e) => ({ ...e, ranked: true })), ...unranked.map((e) => ({ ...e, ranked: false }))];
}

function hslHex(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = (k) => { const t = (k + h * 12) % 12; const c = l - a * Math.max(-1, Math.min(t - 3, 9 - t, 1)); return Math.round(255 * c).toString(16).padStart(2, "0"); };
  return f(0) + f(8) + f(4);
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export class RaceSim {
  /**
   * @param {object} o { entrants:[{id,name,n,color}], lapM, laps, seed, lapTime? }
   * Cars start on a staggered grid behind the line (distance < 0). The line is distance 0 / lapM.
   */
  constructor({ entrants, lapM, laps, seed = 1, lapTime, qualifying = false, gridOrder = false }) {
    this.qualifying = !!qualifying;
    this.rng = mulberry32(seed);
    this.lapM = lapM;
    this.laps = clamp(Math.round(laps), 1, 200);
    this.lapTime = lapTime || typicalLapTime(lapM);
    this.t = 0;
    this.events = [];       // { t, kind, id?, text, leaderLap }
    this.weatherPlan = this.qualifying ? { start: "dry", changes: [] } : planWeather(this.rng, this.laps);
    this.weather = this.weatherPlan.start;
    this.nextChange = 0;    // index into weatherPlan.changes
    this.announced = new Set();
    this.leaderLap = 1;
    this.finishOrder = [];
    this.over = false;
    this.overAt = 0;
    const order = gridOrder ? [...entrants] : entrants.map((e, i) => ({ e, k: this.rng() + i * 1e-9 })).sort((a, b) => a.k - b.k).map((x) => x.e); // gridOrder: entrants are already in grid order (after qualifying)
    this.cars = order.map((e, i) => {
      const skill = 1 + (this.rng() - 0.5) * 0.024;
      return {
        id: e.id, name: e.name, n: e.n, color: e.color, bot: !!e.bot,
        d: -(8 + i * 8),            // metres; grid slots 8 m apart
        v: 0,                       // current speed m/s
        skill, lapNoise: 1, lapStart: 0, lap: 1, lastLapT: 0, bestLapT: 0, lapTimes: [],
        tyre: bestTyre(this.weatherPlan.start), wear: 0.02 * this.rng(), wearLife: 0.85 + this.rng() * 0.2, // fraction of the race a set lasts
        mode: this.qualifying ? "push" : "normal", pits: 0, pitReq: false, pit: null, // pit = { phase, left, stop }
        penalty: null,              // { left, mult }
        out: false, finished: false, finishT: 0, pos: i + 1,
        mistakes: 0, lastMistake: "",
        boostLeft: 0,                          // race seconds of boost remaining
        ot: null, otUsed: false,               // !overtake: { target, startD } while active; used once per race
        house: !!e.house,                      // THIR13N house driver: autopilot
        pitTyre: null,                         // house weather pre-pit: tyre for the upcoming condition
        lastPitLap: -9,                        // lap (of this car) on which it last entered the pit
        houseBoostAt: -Infinity,               // real ms of the house driver's last boost
      };
    });
    this.byId = new Map(this.cars.map((c) => [c.id, c]));
    this.pitLoss = { lane: 22, laneSpeed: 0.35, stopMin: 2.2, stopMax: 4.2 }; // ~17-21 s lost per stop
    this.grid = 3; // seconds of race time held at the start before lights out
    this.rank();
  }

  emit(kind, text, id) {
    const ev = { t: this.t, kind, text, id: id || "", leaderLap: this.leaderLap };
    this.events.push(ev);
    return ev;
  }

  car(id) { return this.byId.get(id) || null; }

  /** Chat command from a joined driver. Returns a short status string (for logs/tests). */
  command(id, cmd) {
    const c = this.car(id);
    if (!c || c.out || c.finished || this.over) return "ignored";
    if (this.qualifying) return "locked"; // qualifying heats: no chat commands at all
    if (c.house && !c.autopilotCall) return "house"; // THIR13N is driven by the autopilot; its own chat commands are ignored
    if (cmd === "push" || cmd === "save") {
      const i = MODE_ORDER.indexOf(c.mode) + (cmd === "push" ? 1 : -1);
      c.mode = MODE_ORDER[clamp(i, 0, 2)];
      return c.mode;
    }
    if (cmd === "boost") return this.boost(c);
    if (cmd === "overtake") return this.overtake(c);
    if (cmd === "pit") {
      if (c.pitReq || c.pit) return "already";
      c.pitReq = true;
      this.emit("pitcall", `${c.name} is boxing`, id);
      return "pit";
    }
    return "ignored";
  }

  /** Hidden !boost: 1.5x pace for 2 s on screen. The once-a-minute limit is enforced by the chat rate limiter. */
  boost(c) {
    if (c.pit) return "ignored";
    c.boostLeft = BOOST_RACE_S;
    this.emit("boost", `⚡ ${circleLetters(c.name)} boosts!`, c.id);
    return "boost";
  }

  /** Hidden !overtake: 1.3x pace until this car passes the car directly ahead. Once per race. */
  overtake(c) {
    if (c.otUsed || c.ot || c.pit) return "ignored";
    const ahead = this.carAhead(c);
    if (!ahead) return "leader"; // leading: nothing happens and it isn't used up
    c.ot = { target: ahead.id, startD: c.d };
    c.otUsed = true;
    this.emit("overtake", `${circleLetters(c.name)} goes for the overtake!`, c.id);
    return "overtake";
  }

  /** The running car directly ahead of `c` on track (null if `c` leads). */
  carAhead(c) {
    const ranked = this.order.filter((x) => !x.out && !x.finished);
    const i = ranked.indexOf(c);
    return i > 0 ? ranked[i - 1] : null;
  }

  endOvertake(c) { c.ot = null; }

  setWeather(w) {
    if (w === this.weather) return;
    this.weather = w;
    this.emit("weather", w === "wet" ? "It's raining hard, the track is wet" : w === "damp" ? "The track is damp" : "The track is dry", "");
  }

  /** Cars ranked: finishers by finish order, then the rest by distance; retired cars last. */
  rank() {
    const live = this.cars.filter((c) => !c.out);
    live.sort((a, b) => b.d - a.d || (a.finished ? a.finishT : Infinity) - (b.finished ? b.finishT : Infinity) || a.n - b.n);
    const out = this.cars.filter((c) => c.out).sort((a, b) => b.d - a.d);
    [...live, ...out].forEach((c, i) => { c.pos = i + 1; });
    this.order = [...live, ...out];
    const lead = this.order.find((c) => !c.out);
    return lead || null;
  }

  /** Speed multiplier from the hidden commands (stacks multiplicatively with push/save). */
  hiddenSpeed(c) {
    return (c.boostLeft > 0 ? BOOST_SPEED : 1) * (c.ot ? OVERTAKE_SPEED : 1);
  }

  lapTimeOf(c) {
    const pace = (tyrePace(c.tyre, this.weather) * gripPenalty(c.wear) * MODES[c.mode].pace * c.skill * c.lapNoise) / this.hiddenSpeed(c);
    return this.lapTime * pace;
  }

  mistakeRate(c) {
    const m = BASE_MISTAKE_PER_S * (this.hiddenSpeed(c) > 1 ? HIDDEN_RISK : 1) * MODES[c.mode].risk * wearRiskFactor(c.wear) * tyreRisk(c.tyre, this.weather) * WET_TRACK_RISK[wi(this.weather)];
    return m;
  }

  /** Advance the race by `dt` race seconds (any size; split into steps of at most 0.5 s). */
  step(dt) {
    let left = dt;
    while (left > 1e-9) {
      const h = Math.min(0.5, left);
      this.sub(h);
      left -= h;
    }
  }

  sub(h) {
    this.t += h;
    if (this.t < this.grid) { this.housePush(); return; } // lights out after the grid hold
    const rng = this.rng;
    const racing = this.cars.filter((c) => !c.out);
    for (const c of racing) {
      // wear (per race second): a set lasts wearLife of the race at normal pace on the right tyre
      if (!c.finished) {
        const perS = 1 / (c.wearLife * this.laps * this.lapTime);
        c.wear = Math.min(1.25, c.wear + perS * h * MODES[c.mode].wear * tyreWearRate(c.tyre, this.weather) * (c.pit ? 0 : 1) * (this.hiddenSpeed(c) > 1 ? HIDDEN_WEAR : 1));
      }
      // hidden boost timer
      if (c.boostLeft > 0) c.boostLeft = Math.max(0, c.boostLeft - h);
      // mistakes
      if (!c.finished && !c.pit && !c.penalty && c.d > 20 && rng() < this.mistakeRate(c) * h) this.mistake(c);
      // pit stop phases
      let mult = 1;
      if (c.pit) {
        const p = c.pit;
        p.left -= h;
        if (p.phase === "in") { mult = this.pitLoss.laneSpeed; if (p.left <= 0) { p.phase = "stop"; p.left = p.stop; } }
        else if (p.phase === "stop") { mult = 0; if (p.left <= 0) this.finishPit(c); }
      } else if (c.penalty) {
        c.penalty.left -= h;
        mult = c.penalty.mult;
        if (c.penalty.left <= 0) c.penalty = null;
      }
      // target speed: nominal lap speed for this lap's effective pace
      const target = (this.lapM / this.lapTimeOf(c)) * mult;
      // ease toward the target (cars launch from the grid and recover after a spin)
      c.v += (target - c.v) * Math.min(1, h * 1.2);
      c._target = target;
    }
    // overtaking: a car catching one ahead either gets by (probability by speed advantage) or follows
    const ranked = this.order.filter((c) => !c.out && !c.finished);
    for (let i = ranked.length - 1; i >= 1; i--) {
      const me = ranked[i], ahead = ranked[i - 1];
      const gap = ahead.d - me.d;
      if (gap < 18 && gap > -2 && me.v > ahead.v && !me.pit && !ahead.pit) {
        const edge = (me.v - ahead.v) / Math.max(1, ahead.v);
        if (rng() < Math.min(0.9, 4 + edge * 120) * h * 0.25) { me.d = ahead.d + 1.5; continue; } // gets through
        me.v = Math.min(me.v, ahead.v * 0.999);
      }
    }
    for (const c of racing) {
      if (c.pit && c.pit.phase === "stop") continue;
      const wasLap = Math.floor(c.d / this.lapM);
      if (c.finished) continue;
      c.d += c.v * h;
      const nowLap = Math.floor(c.d / this.lapM);
      if (nowLap > wasLap && nowLap >= 1) {
        this.crossLine(c, Math.min(nowLap, this.laps));
        // the flag falls on the winner; everyone else finishes as they next cross the line
        if (nowLap >= this.laps || this.finishOrder.length) this.finish(c, Math.min(nowLap, this.laps));
      }
    }
    const lead = this.rank();
    this.updateLeaderLap(lead);
    this.checkOvertakes();
    this.houseContinuous();
    // race ends when every running car has finished (or 120 s of race time after the winner, then the rest are classified)
    if (!this.over && this.finishOrder.length) {
      const running = this.cars.filter((c) => !c.out && !c.finished);
      if (!running.length || this.t - this.cars.find((c) => c.id === this.finishOrder[0]).finishT > 120) {
        this.over = true;
        this.overAt = this.t;
        this.emit("end", "Chequered flag", "");
      }
    }
    if (!racing.length && !this.over) { this.over = true; this.overAt = this.t; }
  }

  /** Hidden !overtake ends when the car passes its target, after one full lap, or on a pit stop / DNF / finish. */
  checkOvertakes() {
    for (const c of this.cars) {
      if (!c.ot) continue;
      const target = this.car(c.ot.target);
      if (c.out || c.finished || c.pit) { this.endOvertake(c); continue; }
      if (!target || target.out || c.d > target.d) {
        this.endOvertake(c);
        if (target && !target.out) this.emit("passed", `${circleLetters(c.name)} completes the overtake!`, c.id);
        continue;
      }
      if (c.d - c.ot.startD >= this.lapM) this.endOvertake(c); // one lap without a pass: expires, stays used
    }
  }

  crossLine(c, lapsDone) {
    c.lapTimes.push({ lap: lapsDone, t: this.t, dur: this.t - c.lapStart });
    const dur = this.t - c.lapStart;
    if (!c.bestLapT || dur < c.bestLapT) c.bestLapT = dur;
    c.lastLapT = dur;
    c.lapStart = this.t;
    c.lap = lapsDone + 1;
    c.lapNoise = 1 + (this.rng() - 0.5) * 0.008; // per-lap variance, +-0.4%
    if (c.bot && !c.house && !c.finished) this.autopilot(c);
    c._crossLap = lapsDone; // laps completed at this line (for the house driver's no-consecutive-pits rule)
    if (c.house) this.houseLapDecisions(c);
    if (c.pitReq && !c.finished) this.enterPit(c);
  }

  /** Bots (added with the Add bots button) drive themselves: pit for worn or wrong tyres, push or save now and then. */
  autopilot(c) {
    if (this.qualifying) return; // heats: everyone stays on push, no pits
    const best = bestTyre(this.weather);
    const remaining = this.laps - c.lap + 1;
    if (!c.pitReq && remaining > 2 && (c.tyre !== best || c.wear > 0.8)) { this.command(c.id, "pit"); return; }
    const r = this.rng();
    if (r < 0.12) this.command(c.id, "push");
    else if (r < 0.24) this.command(c.id, "save");
  }

  enterPit(c) {
    c.pitReq = false;
    c.ot = null; c.boostLeft = 0; // a pit stop ends the hidden boosts
    const tyre = c.pitTyre || bestTyre(this.weather); // chosen when the car boxes (house weather pre-pit: upcoming condition)
    c.pitTyre = null;
    c.lastPitLap = c._crossLap ?? Math.floor(Math.max(0, c.d) / this.lapM); // laps completed when it entered the pit
    c.pit = { phase: "in", left: this.pitLoss.lane, stop: this.pitLoss.stopMin + this.rng() * (this.pitLoss.stopMax - this.pitLoss.stopMin) + (this.rng() < 0.05 ? 4 : 0), tyre };
    this.emit("pit", `${c.name} pits for ${TYRE_LABEL[tyre]}`, c.id);
  }

  finishPit(c) {
    c.tyre = c.pit.tyre;
    c.wear = 0.01 * this.rng();
    c.wearLife = 0.85 + this.rng() * 0.2;
    c.mode = this.qualifying || c.house ? "push" : "normal";
    c.pits += 1;
    c.pit = null;
  }

  mistake(c) {
    const r = this.rng();
    c.mistakes += 1;
    const wet = this.weather !== "dry";
    const spin = 0.15 + (wet ? 0.07 : 0) + (c.wear > 0.9 ? 0.1 : 0);
    if (r < spin) {
      // spin: heavy loss, small chance to be out (marginally more in the wet or on dead tyres)
      if (this.rng() < 0.05 + (wet ? 0.03 : 0) + (c.wear > 1 ? 0.04 : 0)) {
        c.out = true; c.v = 0; c.mode = "normal"; c.ot = null; c.boostLeft = 0;
        this.emit("dnf", `${c.name} is out of the race!`, c.id);
        c.lastMistake = "out";
        return;
      }
      c.penalty = { left: 8 / 0.9, mult: 0.1 };
      c.lastMistake = "spin";
      this.emit("spin", `${c.name} spins!`, c.id);
    } else if (r < 0.52) {
      c.penalty = { left: 3 / 0.4, mult: 0.6 };
      c.lastMistake = "wide";
      this.emit("wide", `${c.name} runs wide`, c.id);
    } else {
      c.penalty = { left: 1.2 / 0.2, mult: 0.8 };
      c.wear = Math.min(1.25, c.wear + 0.04); // flat-spotted
      c.lastMistake = "lockup";
      this.emit("lockup", `${c.name} locks up`, c.id);
    }
  }

  finish(c, lapsDone) {
    c.finished = true;
    c.finishT = this.t;
    c.lapsDone = lapsDone;
    c.d = lapsDone * this.lapM; // frozen at the line
    this.finishOrder.push(c.id);
    if (!c.house) c.mode = "normal";
    c.pitReq = false;
    if (this.finishOrder.length === 1) this.emit("winner", `${c.name} wins!`, c.id);
  }

  updateLeaderLap(lead) {
    if (!lead) return;
    const lap = Math.min(this.laps, Math.floor(Math.max(0, lead.d) / this.lapM) + 1);
    if (lap === this.leaderLap && this.t > this.grid) { this.maybeForecast(); return; }
    if (lap > this.leaderLap) {
      this.leaderLap = lap;
      this.maybeForecast();
      // the change itself happens as the leader starts the planned lap
      const ch = this.weatherPlan.changes[this.nextChange];
      if (ch && lap >= ch.lap) { this.nextChange++; this.setWeather(ch.to); }
    }
  }

  /** Forecast callouts on leader-lap boundaries: "Rain in 3 laps", "in 2 laps", "next lap". */
  maybeForecast() {
    const ch = this.weatherPlan.changes[this.nextChange];
    if (!ch) return;
    const ahead = ch.lap - this.leaderLap;
    if (ahead >= 1 && ahead <= WEATHER_WARN_LAPS) {
      const key = `${this.nextChange}:${ahead}`;
      if (!this.announced.has(key)) {
        this.announced.add(key);
        this.emit("forecast", forecastText(this.weather, ch.to, ahead), "");
      }
    }
  }

  /** The pending forecast, for the weather indicator: { to, laps } or null. */
  forecast() {
    const ch = this.weatherPlan.changes[this.nextChange];
    if (!ch) return null;
    const laps = ch.lap - this.leaderLap;
    return laps >= 1 && laps <= WEATHER_WARN_LAPS ? { to: ch.to, laps } : null;
  }

  /** Gap to the leader and interval to the car ahead in race seconds, laps down. */
  standings() {
    const lead = this.order.find((c) => !c.out);
    const nominal = this.lapM / this.lapTime;
    return this.order.map((c, i) => {
      const ahead = i > 0 ? this.order[i - 1] : null;
      const lapsDown = lead && !c.out ? Math.max(0, Math.floor((lead.d - c.d) / this.lapM + 1e-9)) : 0;
      const sameLaps = (a, b) => a.finished && b.finished && a.lapsDone === b.lapsDone;
      const gapS = !lead || c === lead ? 0 : sameLaps(c, lead) ? Math.max(0, c.finishT - lead.finishT) : Math.max(0, ((lead.d - c.d) % this.lapM) / nominal);
      const intS = !ahead || c === lead ? 0 : sameLaps(c, ahead) ? Math.max(0, c.finishT - ahead.finishT) : Math.max(0, (ahead.d - c.d) / nominal);
      return { car: c, pos: i + 1, gapS, intS, down: lapsDown };
    });
  }

  results() {
    return this.order.map((c, i) => ({ id: c.id, name: c.name, n: c.n, color: c.color, pos: i + 1, out: c.out, finished: c.finished, time: c.finished ? c.finishT - this.grid : null, laps: c.finished ? c.lapsDone : Math.min(this.laps, Math.floor(Math.max(0, c.d) / this.lapM)), pits: c.pits, best: c.bestLapT || null }));
  }
}

/**
 * Main-race field after qualifying: only drivers with a qualifying lap (ranked), in qualifying order,
 * at most `field`. A reduced field is fine; fewer than 2 means no race (the game shows a notice instead).
 */
export function advancersFromQuali(table, field = RACE_FIELD) {
  return table.filter((e) => e.ranked).slice(0, field);
}

/**
 * "Add bots" target: the next multiple of 24 strictly above n (an exact multiple, including 0, gets a full extra 24),
 * capped at the safety ceiling. 0 -> 24, 10 -> 24, 24 -> 48, 30 -> 48.
 */
export function botFillTarget(n, field = RACE_FIELD, ceiling = MAX_ENTRANTS) {
  const next = (Math.floor(Math.max(0, n) / field) + 1) * field;
  return Math.min(next, ceiling);
}

// ---- THIR13N house driver (autopilot) ---------------------------------------
export const HOUSE_WEAR_PIT_PCT = 60;     // pit when the tyre gauge on the card shows 60% (the gauge shows wear, not life left)
export const HOUSE_BOOST_COOLDOWN_MS = 60_000; // same once-a-minute limit as the chat !boost (real ms)
/** The wear percentage exactly as the driver card shows it (rounded, capped at 100). */
export const displayedWear = (wear) => Math.min(100, Math.round(wear * 100));

RaceSim.prototype.houseCall = function (c, cmd) {
  c.autopilotCall = true;
  try { return this.command(c.id, cmd); } finally { c.autopilotCall = false; }
};

/**
 * Lap-line decisions for the THIR13N house driver, run when it crosses the line (after c.lap is advanced, before it
 * may enter the pit). `lapsDone` = laps completed. Pits happen at the line, so a decision here means boxing now.
 *  - Weather pre-pit: when the next planned change starts on the leader's next lap, box now, onto the tyre for the
 *    upcoming condition.
 *  - Wear pit: when the card's tyre gauge (wear %) shows 60% or more, box now. If a weather change is 1-2 laps away,
 *    take the upcoming-condition tyre so one stop covers both.
 *  - Never on consecutive laps, never in qualifying, never after it has finished, never on the final lap.
 *  - Last-lap overtake: at the start of the final lap, if not leading and not used.
 */
RaceSim.prototype.houseLapDecisions = function (c) {
  if (this.qualifying || c.out || c.finished || this.over) return;
  const lapsDone = c._crossLap ?? 0;
  // last-lap overtake at the start of the final lap
  if (c.lap === this.laps && !c.otUsed && !c.ot && !c.pit) {
    const lead = this.order.find((x) => !x.out);
    if (lead && lead !== c) this.houseCall(c, "overtake");
  }
  if (c.pit || c.pitReq) return;
  if (lapsDone >= this.laps - 1) return;               // entering the final lap or later: no pit
  if (lapsDone <= c.lastPitLap + 1) return;            // no pits on consecutive laps
  const ch = this.weatherPlan.changes[this.nextChange];
  // Laps until the change, counted in this car's own laps: the change lands when the leader starts lap ch.lap.
  const toChange = ch ? ch.lap - c.lap : Infinity;
  const weatherPit = toChange === 1;                     // starting the lap before the change lap: box now
  const wearPit = displayedWear(c.wear) >= HOUSE_WEAR_PIT_PCT;
  if (!weatherPit && !wearPit) return;
  // one stop for both: a wear stop at the weather pre-pit line, or one lap earlier, takes the upcoming-condition tyre
  if (ch && toChange >= 1 && toChange <= 2) c.pitTyre = bestTyre(ch.to);
  this.houseCall(c, "pit");
};

/** The house driver is permanently on push (also on the grid before lights out). */
RaceSim.prototype.housePush = function () {
  for (const c of this.cars) if (c.house && !c.out && c.mode !== "push") c.mode = "push";
};

/** Continuous house-driver checks (every sim step): permanent push, boost as soon as the 60 s cooldown is ready. */
RaceSim.prototype.houseContinuous = function () {
  if (this.qualifying || this.over) return;
  const now = this.nowMs ? this.nowMs() : Date.now();
  for (const c of this.cars) {
    if (!c.house || c.out || c.finished) continue;
    if (c.mode !== "push") c.mode = "push";
    if (c.pit || this.t < this.grid) continue;
    if (now - c.houseBoostAt >= HOUSE_BOOST_COOLDOWN_MS) {
      if (this.houseCall(c, "boost") === "boost") c.houseBoostAt = now;
    }
  }
};

/** Bots needed at race start to fill the field to `field` (24). 0 when the lobby already has `field` or more. */
export function botsToFill(n, field = RACE_FIELD) {
  return Math.max(0, field - n);
}
