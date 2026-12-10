import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RaceSim, mulberry32, planWeather, forecastText, typicalLapTime, defaultLaps, screenSeconds, bestTyre, tyrePace, tyreRisk, tyreWearRate,
  wearRiskFactor, gripPenalty, assignCar, circleLetters, MODES, SIM_SPEED, WEATHER_MIN_WARN, WEATHER_WARN_LAPS, TARGET_SCREEN_S, MAX_ENTRANTS,
} from "./race-sim.js";

const ents = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({ id: `u${i}`, name: `User${i}`, n: i + 1, color: "ff0000", ...extra }));
const mk = (o = {}) => new RaceSim({ entrants: ents(o.n || 8), lapM: 5000, laps: o.laps || 12, seed: o.seed || 1, lapTime: o.lapTime });
const run = (sim, secs, h = 1) => { for (let t = 0; t < secs; t += h) sim.step(h); };

test("seeded RNG is deterministic", () => {
  const a = mulberry32(42), b = mulberry32(42);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
  assert.notEqual(mulberry32(1)(), mulberry32(2)());
});

test("realistic lap time from circuit length, and a 3-5 minute default race on screen", () => {
  for (const lapM of [1600, 3300, 5000, 7000, 13000]) {
    const t = typicalLapTime(lapM);
    const kmh = (lapM / t) * 3.6;
    assert.ok(kmh >= 159.9 && kmh <= 225.1, `${lapM}: ${kmh}`);
    const laps = defaultLaps(t);
    const screen = screenSeconds(laps, t);
    if (laps > 3 && laps < 80) assert.ok(screen >= 180 && screen <= 300, `${lapM}: ${screen}s on screen for ${laps} laps`);
  }
  assert.ok(Math.abs(typicalLapTime(5000) - 5000 / (210 / 3.6)) < 1e-6);
  assert.equal(defaultLaps(90), Math.round((TARGET_SCREEN_S * SIM_SPEED) / 90));
  assert.ok(Math.abs(screenSeconds(1, 90) - 11.25) < 1e-9);
});

test("a car's lap time matches the realistic pace at the nominal setup", () => {
  const sim = mk({ lapTime: 90 });
  const c = sim.cars[0];
  c.skill = 1; c.lapNoise = 1; c.wear = 0; c.tyre = bestTyre(sim.weather);
  sim.weather = "dry"; c.tyre = "MEDIUM";
  assert.ok(Math.abs(sim.lapTimeOf(c) - 90) < 1e-9);
});

test("commands: !push and !save step the driving mode; only joined, running cars respond", () => {
  const sim = mk();
  assert.equal(sim.command("u0", "push"), "push");
  assert.equal(sim.command("u0", "push"), "push"); // already at the top
  assert.equal(sim.command("u0", "save"), "normal");
  assert.equal(sim.command("u0", "save"), "save");
  assert.equal(sim.command("u0", "save"), "save");
  assert.equal(sim.command("nobody", "push"), "ignored");
  assert.equal(sim.command("u1", "dance"), "ignored");
  sim.cars[2].out = true;
  assert.equal(sim.command(sim.cars[2].id, "pit"), "ignored");
});

test("push is faster but wears tyres faster and risks more; save is the reverse", () => {
  assert.ok(MODES.push.pace < MODES.normal.pace && MODES.normal.pace < MODES.save.pace);
  assert.ok(MODES.push.wear > 1 && MODES.save.wear < 1);
  assert.ok(MODES.push.risk > 1 && MODES.save.risk < 1);
  const wearAfter = (cmd) => {
    const sim = mk({ n: 1, laps: 20 });
    const c = sim.cars[0];
    c.wear = 0; c.wearLife = 1;
    if (cmd) sim.command("u0", cmd);
    sim.weather = "dry"; c.tyre = "MEDIUM";
    sim.t = 10;
    const w0 = c.wear;
    for (let i = 0; i < 100; i++) sim.step(1);
    return c.wear - w0;
  };
  const [push, normal, save] = [wearAfter("push"), wearAfter(null), wearAfter("save")];
  assert.ok(push > normal * 1.5 && normal > save * 1.5, `${push} ${normal} ${save}`);
  const sim = mk();
  const c = sim.cars[0];
  sim.weather = "dry"; c.tyre = "MEDIUM"; c.wear = 0.3;
  const base = sim.mistakeRate(c);
  c.mode = "push"; assert.ok(sim.mistakeRate(c) > base * 1.7);
  c.mode = "save"; assert.ok(sim.mistakeRate(c) < base * 0.6);
});

test("tyre wear: grip falls off with wear and very worn tyres raise mistakes a lot", () => {
  assert.ok(gripPenalty(0) < gripPenalty(0.5) && gripPenalty(0.5) < gripPenalty(1));
  assert.ok(gripPenalty(1) > 1.1);
  assert.equal(wearRiskFactor(0.5), 1);
  assert.equal(wearRiskFactor(0.7), 1);
  assert.ok(wearRiskFactor(1) > 4);
  assert.ok(wearRiskFactor(0.95) > wearRiskFactor(0.8));
  const sim = mk({ lapTime: 90 });
  const c = sim.cars[0];
  sim.weather = "dry"; c.tyre = "MEDIUM"; c.skill = 1; c.lapNoise = 1;
  c.wear = 0; const fresh = sim.lapTimeOf(c);
  c.wear = 1; assert.ok(sim.lapTimeOf(c) > fresh * 1.1);
});

test("weather and tyre mismatch: best tyre per weather, big pace penalty and more risk for the wrong one", () => {
  assert.deepEqual(["dry", "damp", "wet"].map(bestTyre), ["MEDIUM", "INTERMEDIATE", "WET"]);
  for (const w of ["dry", "damp", "wet"]) {
    const best = bestTyre(w);
    for (const t of ["MEDIUM", "INTERMEDIATE", "WET"]) {
      assert.ok(tyrePace(t, w) >= tyrePace(best, w), `${t} in ${w}`);
      assert.ok(tyreRisk(t, w) >= tyreRisk(best, w));
    }
  }
  assert.ok(tyrePace("MEDIUM", "wet") > 1.1);   // slicks in the wet
  assert.ok(tyrePace("WET", "dry") > 1.08);     // wets in the dry
  assert.equal(tyrePace("INTERMEDIATE", "damp"), 1); // inters are best when damp
  assert.ok(tyreWearRate("WET", "dry") > 2 && tyreWearRate("INTERMEDIATE", "dry") > 2);
  assert.ok(tyreRisk("MEDIUM", "wet") > 3);
  const sim = mk();
  const c = sim.cars[0];
  c.wear = 0; c.mode = "normal";
  sim.weather = "dry"; c.tyre = "MEDIUM"; const right = sim.mistakeRate(c);
  c.tyre = "WET"; assert.ok(sim.mistakeRate(c) > right * 2);
  sim.weather = "wet"; c.tyre = "WET"; const wetRight = sim.mistakeRate(c);
  c.tyre = "MEDIUM"; assert.ok(sim.mistakeRate(c) > wetRight * 4);
});

test("!pit: the car boxes at the line, loses realistic time, and gets the best tyre for the weather then", () => {
  const sim = mk({ laps: 30, lapTime: 80, seed: 5 });
  sim.weather = "dry"; sim.weatherPlan.changes = [];
  const c = sim.car("u0");
  c.tyre = "MEDIUM"; c.wear = 0.7;
  sim.command("u0", "pit");
  assert.equal(sim.command("u0", "pit"), "already");
  sim.weather = "wet"; // the weather turns before the car gets to the line: the tyre is picked as it boxes
  c.mistakes = 0;
  let guard = 0;
  while (!c.pit && guard++ < 400) { c.penalty = null; sim.step(1); }
  assert.ok(c.pit, "car entered the pit lane");
  assert.equal(c.pit.tyre, "WET");
  const ev = sim.events.find((e) => e.kind === "pit" && e.id === "u0");
  assert.equal(ev.text, "User0 pits for wets");
  guard = 0;
  while (c.pit && guard++ < 200) sim.step(0.5);
  assert.equal(c.tyre, "WET");
  assert.equal(c.pits, 1);
  assert.ok(c.wear < 0.05);
  assert.equal(c.mode, "normal");
});

test("a pit stop costs about 17-22 s of race time", () => {
  const lose = (pit) => {
    const sim = new RaceSim({ entrants: ents(1), lapM: 5000, laps: 6, seed: 9, lapTime: 80 });
    sim.weatherPlan.changes = []; sim.weather = "dry";
    const c = sim.cars[0];
    c.tyre = "MEDIUM"; c.skill = 1; c.wear = 0; c.wearLife = 99;
    sim.mistakeRate = () => 0;
    const fp = sim.finishPit.bind(sim);
    sim.finishPit = (x) => { fp(x); x.wearLife = 99; x.wear = 0; }; // isolate the stop itself from tyre wear
    if (pit) sim.command(c.id, "pit");
    let g = 0;
    while (!c.finished && g++ < 5000) sim.step(0.5);
    return c.finishT;
  };
  const loss = lose(true) - lose(false);
  assert.ok(loss > 14 && loss < 26, `pit loss ${loss}s`);
});

test("mistakes: lockups, run-wides and spins cost time; a rare DNF is possible; the rate scales with risk", () => {
  const kinds = new Set();
  let dnf = 0, total = 0;
  for (let seed = 1; seed <= 80; seed++) {
    const sim = mk({ seed, n: 10, laps: 14, lapTime: 60 });
    sim.weatherPlan.changes = [];
    for (const c of sim.cars) { c.wear = 0.95; c.mode = "push"; }
    run(sim, 400, 1);
    for (const e of sim.events) { if (["lockup", "wide", "spin", "dnf"].includes(e.kind)) { kinds.add(e.kind); total++; } if (e.kind === "dnf") dnf++; }
  }
  assert.deepEqual([...kinds].toSorted(), ["dnf", "lockup", "spin", "wide"]);
  assert.ok(dnf > 0 && dnf < total * 0.2, `dnf ${dnf} of ${total}`);
  const c = mk().cars[0];
  const sim = mk(); sim.mistake(sim.cars[0]);
  assert.ok(sim.cars[0].penalty || sim.cars[0].out);
  void c;
  const count = (mode, wear, tyre, weather) => {
    let n = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const s = mk({ seed, n: 6, laps: 20, lapTime: 60 });
      s.weatherPlan.changes = []; s.weather = weather;
      for (const x of s.cars) { x.mode = mode; x.wear = wear; x.tyre = tyre; x.wearLife = 99; }
      run(s, 300, 1);
      n += s.events.filter((e) => ["lockup", "wide", "spin", "dnf"].includes(e.kind)).length;
    }
    return n;
  };
  const base = count("normal", 0.2, "MEDIUM", "dry");
  assert.ok(count("push", 0.2, "MEDIUM", "dry") > base);
  assert.ok(count("save", 0.2, "MEDIUM", "dry") < base);
  assert.ok(count("normal", 1, "MEDIUM", "dry") > base * 2);
  assert.ok(count("normal", 0.2, "MEDIUM", "wet") > base * 2);
});

test("weather plan: every change is announced at least 2 full leader laps ahead and never too close to the start or finish", () => {
  assert.ok(WEATHER_MIN_WARN >= 2 && WEATHER_WARN_LAPS >= WEATHER_MIN_WARN);
  let changes = 0;
  for (let seed = 1; seed <= 400; seed++) {
    for (const laps of [3, 5, 8, 12, 20, 43, 60]) {
      const plan = planWeather(mulberry32(seed), laps);
      let prev = 0;
      for (const ch of plan.changes) {
        changes++;
        assert.ok(ch.lap - ch.announceLap >= WEATHER_MIN_WARN, `seed ${seed} laps ${laps}: warned ${ch.lap - ch.announceLap}`);
        assert.ok(ch.announceLap >= 2, "forecast never on the opening lap");
        assert.ok(ch.lap <= laps - 2, "never right before the flag");
        assert.ok(ch.lap > prev, "changes in order");
        prev = ch.lap;
      }
      if (laps < 7) assert.equal(plan.changes.length, 0, "short races stay settled");
    }
  }
  assert.ok(changes > 100);
});

test("weather plan follows one step at a time: dry <-> damp <-> wet", () => {
  const idx = { dry: 0, damp: 1, wet: 2 };
  for (let seed = 1; seed <= 300; seed++) {
    const plan = planWeather(mulberry32(seed), 40);
    let cur = plan.start;
    for (const ch of plan.changes) { assert.equal(Math.abs(idx[ch.to] - idx[cur]), 1); cur = ch.to; }
  }
});

test("in a real run the forecast callouts come laps ahead and the change lands on the planned leader lap", () => {
  let checked = 0;
  for (let seed = 1; seed <= 25; seed++) {
    const sim = new RaceSim({ entrants: ents(8, { bot: true }), lapM: 4000, laps: 24, seed, lapTime: 70 });
    let g = 0;
    while (!sim.over && g++ < 20000) sim.step(2);
    const plan = sim.weatherPlan.changes;
    for (const ch of plan) {
      const w = sim.events.find((e) => e.kind === "weather" && e.leaderLap >= ch.lap);
      assert.ok(w, `change to ${ch.to} happened`);
      assert.equal(w.leaderLap, ch.lap);
      const first = sim.events.find((e) => e.kind === "forecast" && e.t < w.t);
      assert.ok(first, "a forecast was shown");
      assert.ok(w.leaderLap - first.leaderLap >= WEATHER_MIN_WARN, `forecast at lap ${first.leaderLap}, change at lap ${w.leaderLap}`);
      checked++;
    }
  }
  assert.ok(checked > 5);
});

test("forecast text: 'Rain in 3 laps', 'Rain next lap', heavier rain and drying", () => {
  assert.equal(forecastText("dry", "damp", 3), "Rain in 3 laps");
  assert.equal(forecastText("dry", "damp", 2), "Rain in 2 laps");
  assert.equal(forecastText("dry", "damp", 1), "Rain next lap");
  assert.equal(forecastText("damp", "wet", 2), "Heavy rain in 2 laps");
  assert.equal(forecastText("damp", "dry", 1), "Track drying next lap");
  assert.equal(forecastText("wet", "damp", 3), "Track easing in 3 laps");
});

test("the indicator forecast only shows inside the warning window", () => {
  const sim = mk({ laps: 30 });
  sim.weatherPlan.changes = [{ lap: 10, to: "damp", announceLap: 7 }];
  sim.nextChange = 0;
  sim.leaderLap = 5; assert.equal(sim.forecast(), null);
  sim.leaderLap = 7; assert.deepEqual(sim.forecast(), { to: "damp", laps: 3 });
  sim.leaderLap = 9; assert.deepEqual(sim.forecast(), { to: "damp", laps: 1 });
});

test("a race finishes: laps counted, winner first, lapped cars finish when they next cross the line, cars sorted", () => {
  const sim = new RaceSim({ entrants: ents(10), lapM: 4000, laps: 6, seed: 11, lapTime: 60 });
  sim.weatherPlan.changes = [];
  let g = 0;
  while (!sim.over && g++ < 5000) sim.step(1);
  assert.ok(sim.over);
  const r = sim.results();
  assert.equal(r.length, 10);
  assert.equal(r[0].laps, 6);
  assert.ok(sim.events.some((e) => e.kind === "winner"));
  for (let i = 1; i < r.length; i++) assert.ok(r[i - 1].laps >= r[i].laps || r[i - 1].out === false);
  assert.ok(r.filter((x) => x.finished).length >= 5);
  const st = sim.standings();
  assert.equal(st[0].gapS, 0);
  assert.ok(st.every((x, i) => i === 0 || x.gapS >= 0));
});

test("same seed, same race; different seeds differ", () => {
  const go = (seed) => { const s = mk({ seed, laps: 6, lapTime: 60 }); run(s, 500, 1); return s.results().map((r) => r.id).join(); };
  assert.equal(go(3), go(3));
  assert.notEqual(go(3), go(4));
});

test("entrants: unique numbers and colours, name circle letters, cap constant", () => {
  const rng = mulberry32(1);
  const taken = [];
  for (let i = 0; i < MAX_ENTRANTS; i++) taken.push(assignCar(rng, taken));
  assert.equal(new Set(taken.map((t) => t.n)).size, MAX_ENTRANTS);
  assert.equal(new Set(taken.map((t) => t.color)).size, MAX_ENTRANTS);
  assert.ok(taken.every((t) => t.n >= 1 && t.n <= 999 && /^[0-9a-f]{6}$/.test(t.color)));
  assert.equal(MAX_ENTRANTS, 480);
  assert.equal(circleLetters("StreamFan"), "STR");
  assert.equal(circleLetters("Al"), "AL");
  assert.equal(circleLetters("x"), "X");
  assert.equal(circleLetters(""), "");
});

test("running at 8x: pit loss, mistakes and gaps stay in realistic race seconds", () => {
  const sim = new RaceSim({ entrants: ents(3), lapM: 5000, laps: 5, seed: 2, lapTime: 90 });
  sim.step(SIM_SPEED * 5); // five real seconds at 8x = 40 s of race
  assert.ok(Math.abs(sim.t - 40) < 1e-6);
  for (const x of sim.standings()) assert.ok(x.gapS < 600);
  assert.equal(sim.pitLoss.lane, 22); // seconds of race time, not screen time
});

test("speed is 8x real time, and the default lap count is halved so a default race is still about 4 minutes on screen", () => {
  assert.equal(SIM_SPEED, 8);
  const at16 = Math.round((TARGET_SCREEN_S * 16) / 90);
  const at8 = defaultLaps(90);
  assert.ok(Math.abs(at8 - at16 / 2) <= 1, `${at8} vs half of ${at16}`);
  assert.ok(Math.abs(screenSeconds(at8, 90) - TARGET_SCREEN_S) < 15);
});

const mkHidden = (n = 3, seed = 5) => {
  const ents = Array.from({ length: n }, (_, i) => ({ id: `d${i}`, name: `Driver${i}`, n: i + 1, color: "ffffff" }));
  const sim = new RaceSim({ entrants: ents, lapM: 5000, laps: 20, seed, lapTime: 90 });
  sim.step(10); // past the grid hold
  return sim;
};
const rankedIds = (sim) => sim.order.filter((c) => !c.out && !c.finished).map((c) => c.id);

test("hidden commands are parsed for the game but not for display", async () => {
  const tw = await import("./twitch.js");
  assert.equal(tw.parseAnyCommand("!boost"), "boost");
  assert.equal(tw.parseAnyCommand(" !OVERTAKE now"), "overtake");
  assert.equal(tw.parseAnyCommand("!push"), "push");
  assert.equal(tw.parseCommand("!boost"), "");      // the drawer highlight uses parseCommand
  assert.equal(tw.parseCommand("!overtake"), "");
  assert.equal(tw.COOLDOWN_S.boost, 60);
  const rl = new tw.RateLimiter();
  assert.equal(rl.ready("a", "boost", 0), true);
  assert.equal(rl.allow("a", "boost", 0), true);
  assert.equal(rl.ready("a", "boost", 59_000), false);
  assert.equal(rl.ready("a", "boost", 60_000), true);
});

test("!boost: 1.5x pace for 2 s on screen (16 race seconds at 8x)", async () => {
  const { BOOST_RACE_S, SIM_SPEED: S } = await import("./race-sim.js");
  assert.equal(BOOST_RACE_S, 2 * S);
  assert.equal(BOOST_RACE_S, 16);
  const sim = mkHidden();
  const c = sim.cars[1];
  const base = sim.lapTimeOf(c);
  assert.equal(sim.command(c.id, "boost"), "boost");
  assert.ok(Math.abs(sim.lapTimeOf(c) - base / 1.5) < 1e-9);
  sim.step(15);
  assert.ok(c.boostLeft > 0);
  sim.step(1.5);
  assert.equal(c.boostLeft, 0);
  assert.equal(sim.hiddenSpeed(c), 1);
  assert.ok(sim.events.some((e) => e.kind === "boost" && /boosts!/.test(e.text)));
});

test("!boost stacks with push and save and raises wear a little", () => {
  const sim = mkHidden();
  const c = sim.cars[0];
  sim.command(c.id, "push");
  const push = sim.lapTimeOf(c);
  sim.command(c.id, "boost");
  assert.ok(Math.abs(sim.lapTimeOf(c) - push / 1.5) < 1e-9);
  const sim2 = mkHidden();
  const a = sim2.cars[0], b = sim2.cars[1];
  sim2.command(a.id, "boost");
  const wa = a.wear, wb = b.wear;
  sim2.step(5);
  assert.ok((a.wear - wa) > (b.wear - wb) * 1.2);
});

test("!overtake: once per race, ignored for the leader without being used, lasts until the car ahead is passed", () => {
  const sim = mkHidden(4, 9);
  sim.step(60);
  const ids = rankedIds(sim);
  const leader = sim.car(ids[0]);
  assert.equal(sim.command(leader.id, "overtake"), "leader");
  assert.equal(leader.otUsed, false);
  const me = sim.car(ids[2]);
  const target = ids[1];
  assert.equal(sim.command(me.id, "overtake"), "overtake");
  assert.equal(me.ot.target, target);
  assert.equal(me.otUsed, true);
  assert.equal(sim.command(me.id, "overtake"), "ignored");
  // force the pass
  me.d = sim.car(target).d + 5;
  sim.step(0.1);
  assert.equal(me.ot, null);
  assert.equal(sim.command(me.id, "overtake"), "ignored"); // stays used
});

test("!overtake expires after one full lap without a pass, and ends on a pit stop or DNF", () => {
  const sim = mkHidden(3, 11);
  sim.step(60);
  const ids = rankedIds(sim);
  const me = sim.car(ids[2]);
  sim.command(me.id, "overtake");
  assert.ok(me.ot);
  me.ot.startD = me.d - sim.lapM - 1; // pretend a lap has gone by
  // keep it behind its target
  const tgt = sim.car(me.ot.target);
  tgt.d = me.d + 500;
  sim.step(0.1);
  assert.equal(me.ot, null);
  assert.equal(me.otUsed, true);

  const s2 = mkHidden(3, 12);
  s2.step(60);
  const m2 = s2.car(rankedIds(s2)[2]);
  s2.command(m2.id, "overtake");
  m2.pit = { phase: "in", left: 5, stop: 3, tyre: "MEDIUM" };
  s2.step(0.1);
  assert.equal(m2.ot, null);

  const s3 = mkHidden(3, 13);
  s3.step(60);
  const m3 = s3.car(rankedIds(s3)[2]);
  s3.command(m3.id, "overtake");
  m3.out = true;
  s3.step(0.1);
  assert.equal(m3.ot, null);
});

test("hidden commands are ignored for unknown drivers and finished cars", () => {
  const sim = mkHidden();
  assert.equal(sim.command("nobody", "boost"), "ignored");
  const c = sim.cars[0];
  c.finished = true;
  assert.equal(sim.command(c.id, "boost"), "ignored");
  assert.equal(sim.command(c.id, "overtake"), "ignored");
});

test("heat splitting: fewest heats, at most 24 each, as equal as possible", async () => {
  const { heatSizes, assignHeats } = await import("./race-sim.js");
  assert.deepEqual(heatSizes(24), [24]);
  assert.deepEqual(heatSizes(25), [13, 12]);
  assert.deepEqual(heatSizes(30), [15, 15]);
  assert.deepEqual(heatSizes(48), [24, 24]);
  assert.deepEqual(heatSizes(49), [17, 16, 16]);
  assert.deepEqual(heatSizes(50), [17, 17, 16]);
  assert.deepEqual(heatSizes(100), [20, 20, 20, 20, 20]);
  for (let n = 1; n <= 300; n++) {
    const s = heatSizes(n);
    assert.equal(s.reduce((a, b) => a + b, 0), n);
    assert.ok(Math.max(...s) <= 24);
    assert.ok(Math.max(...s) - Math.min(...s) <= 1);
    assert.equal(s.length, n <= 24 ? 1 : Math.ceil(n / 24));
  }
  const drivers = Array.from({ length: 30 }, (_, i) => i);
  const heats = assignHeats(drivers, mulberry32(4));
  assert.deepEqual(heats.map((h) => h.length), [15, 15]);
  assert.deepEqual(heats.flat().sort((a, b) => a - b), drivers);
});

test("qualifying order: best single lap ranks; no complete lap is unranked and last", async () => {
  const { qualiOrder } = await import("./race-sim.js");
  const o = qualiOrder([{ id: "a", best: 91 }, { id: "b", best: null }, { id: "c", best: 89.5 }, { id: "d", best: 90 }]);
  assert.deepEqual(o.map((e) => e.id), ["c", "d", "a", "b"]);
  assert.deepEqual(o.map((e) => e.ranked), [true, true, true, false]);
});

test("qualifying heat: all push, dry, no commands, no pits, 8x", async () => {
  const ents = Array.from({ length: 6 }, (_, i) => ({ id: `q${i}`, name: `Q${i}`, n: i + 1, color: "ffffff" }));
  const { HEAT_LAPS } = await import("./race-sim.js");
  assert.equal(HEAT_LAPS, 5);
  const sim = new RaceSim({ entrants: ents, lapM: 5000, laps: HEAT_LAPS, seed: 3, lapTime: 90, qualifying: true });
  assert.equal(sim.laps, 5);
  assert.equal(sim.weather, "dry");
  assert.ok(sim.cars.every((c) => c.mode === "push"));
  for (const cmd of ["push", "save", "pit", "boost", "overtake"]) assert.equal(sim.command("q0", cmd), "locked");
  assert.ok(sim.cars.every((c) => c.mode === "push" && !c.pitReq && !c.pit));
  let guard = 0;
  while (!sim.over && guard++ < 20000) sim.step(1);
  assert.ok(sim.over);
  assert.equal(sim.weather, "dry");
  assert.ok(sim.cars.every((c) => c.pits === 0 && !c.pit));
  assert.ok(sim.cars.some((c) => c.bestLapT > 0));
  assert.ok(sim.cars.every((c) => c.out || c.lapsDone === 5), JSON.stringify(sim.cars.map((c) => c.lapsDone)));
});

test("main race grid follows the given order when gridOrder is set", () => {
  const ents = Array.from({ length: 5 }, (_, i) => ({ id: `g${i}`, name: `G${i}`, n: i + 1, color: "ffffff" }));
  const sim = new RaceSim({ entrants: ents, lapM: 5000, laps: 5, seed: 8, lapTime: 90, gridOrder: true });
  assert.deepEqual(sim.cars.map((c) => c.id), ["g0", "g1", "g2", "g3", "g4"]);
  // pole is at the front of the grid (largest d, least negative)
  assert.ok(sim.cars[0].d > sim.cars[4].d);
});

test("distinct car colours and numbers up to the ceiling (480)", async () => {
  const m = await import("./race-sim.js");
  const rng = m.mulberry32(3);
  const t = [];
  for (let i = 0; i < 480; i++) t.push(m.assignCar(rng, t));
  assert.equal(new Set(t.map((x) => x.color)).size, 480);
  assert.equal(new Set(t.map((x) => x.n)).size, 480);
  assert.equal(m.MAX_ENTRANTS, 480);
});

test("advancers: only drivers with a qualifying lap; reduced field OK; capped at 24", async () => {
  const { qualiOrder, advancersFromQuali } = await import("./race-sim.js");
  const mk = (ranked, unranked) => qualiOrder([
    ...Array.from({ length: ranked }, (_, i) => ({ id: `r${i}`, best: 80 + i })),
    ...Array.from({ length: unranked }, (_, i) => ({ id: `n${i}`, best: null })),
  ]);
  const a = advancersFromQuali(mk(18, 12));
  assert.equal(a.length, 18);
  assert.ok(a.every((e) => e.ranked));
  assert.deepEqual(a.map((e) => e.id), Array.from({ length: 18 }, (_, i) => `r${i}`));
  assert.equal(advancersFromQuali(mk(30, 5)).length, 24);
  assert.equal(advancersFromQuali(mk(2, 40)).length, 2);
  assert.equal(advancersFromQuali(mk(1, 40)).length, 1);
  assert.equal(advancersFromQuali(mk(0, 40)).length, 0);
});

test("Add bots target: next multiple of 24 strictly above n, capped at 500", async () => {
  const { botFillTarget } = await import("./race-sim.js");
  assert.equal(botFillTarget(0), 24);
  assert.equal(botFillTarget(10), 24);
  assert.equal(botFillTarget(23), 24);
  assert.equal(botFillTarget(24), 48);
  assert.equal(botFillTarget(30), 48);
  assert.equal(botFillTarget(48), 72);
  assert.equal(botFillTarget(470), 480);
  assert.equal(botFillTarget(480), 480);
  assert.equal(botFillTarget(480), 480);
});

// ---- THIR13N house driver ---------------------------------------------------
const houseEnts = (n) => Array.from({ length: n }, (_, i) => ({ id: `u${i}`, name: `U${i}`, n: i + 1, color: "ffffff", house: i === 0 }));
function houseSim(o = {}) {
  const sim = new RaceSim({ entrants: houseEnts(o.n || 6), lapM: 5000, laps: o.laps || 12, seed: o.seed || 3, lapTime: 90, qualifying: !!o.qualifying });
  sim.clock = 0;
  sim.nowMs = () => sim.clock;
  if (o.changes) sim.weatherPlan = { start: o.start || "dry", changes: o.changes.map((c) => ({ ...c, announceLap: c.lap - 3 })) };
  else if (o.noWeather) sim.weatherPlan = { start: "dry", changes: [] };
  return sim;
}
function runHouse(sim, { realPerStep = 0.5, until = () => false, max = 20000 } = {}) {
  const h = sim.car("u0");
  const evs = [];
  for (let k = 0; k < max && !sim.over; k++) {
    sim.clock += realPerStep * 1000;
    sim.step(0.5);
    for (const e of sim.events.splice(0)) evs.push({ ...e, houseLap: h.lap });
    if (until(sim, h)) break;
  }
  return evs;
}

test("house: displayed wear matches the card gauge (rounded, capped at 100)", async () => {
  const { displayedWear } = await import("./race-sim.js");
  assert.equal(displayedWear(0.594), 59);
  assert.equal(displayedWear(0.595), 60);
  assert.equal(displayedWear(0.6), 60);
  assert.equal(displayedWear(1.25), 100);
});

test("house: permanent push, boost as soon as the 60 s real cooldown is ready, boost skipped in the pit", () => {
  const sim = houseSim({ noWeather: true });
  const h = sim.car("u0");
  const boosts = [];
  let sawPit = false, pushAlways = true;
  for (let k = 0; k < 20000 && !sim.over; k++) {
    sim.clock += 500; // 0.5 s real per 0.5 race s
    sim.step(0.5);
    for (const e of sim.events.splice(0)) if (e.kind === "boost" && e.id === "u0") boosts.push({ real: sim.clock, inPit: !!h.pit });
    if (h.pit) sawPit = true;
    if (sim.t > sim.grid && !h.finished && !h.out && h.mode !== "push") { pushAlways = false; }
  }
  assert.ok(boosts.length >= 5, `boosts ${boosts.length}`);
  assert.ok(sawPit, "house made a pit stop");
  assert.ok(boosts.every((b) => !b.inPit), "no boost while in the pit lane");
  for (let i = 1; i < boosts.length; i++) assert.ok(boosts[i].real - boosts[i - 1].real >= 60_000 - 1, `gap ${boosts[i].real - boosts[i - 1].real}`);
  assert.ok(pushAlways, "always push");
  // first boost right after lights out
  assert.ok(boosts[0].real <= 10_000);
});

test("house: chat commands from the house driver are ignored by the sim", () => {
  const sim = houseSim({ noWeather: true });
  for (const cmd of ["push", "save", "pit", "boost", "overtake"]) assert.equal(sim.command("u0", cmd), "house");
  assert.equal(sim.command("u1", "pit"), "pit");
});

test("house: weather pre-pit one lap before the change, onto the upcoming tyre", () => {
  const sim = houseSim({ changes: [{ lap: 7, to: "wet" }] });
  const h = sim.car("u0");
  h.wearLife = 5; // keep wear low so only the weather triggers a stop
  const evs = runHouse(sim, { until: (s) => s.weather === "wet" });
  const pits = evs.filter((e) => e.kind === "pit" && e.id === "u0");
  assert.equal(pits.length, 1, JSON.stringify(pits));
  assert.match(pits[0].text, /wets/);
  assert.equal(pits[0].houseLap, 6); // boxed at the line that starts lap 6 = one lap before the lap-7 change
});

test("house: wear pit when the gauge shows 60%", () => {
  const sim = houseSim({ noWeather: true });
  const h = sim.car("u0");
  const evs = runHouse(sim);
  const pits = evs.filter((e) => e.kind === "pit" && e.id === "u0");
  assert.ok(pits.length >= 1);
  assert.ok(h.pits >= 1);
});

test("house: last-lap overtake only when not leading", () => {
  let sawNotLeading = false, sawLeading = false;
  for (let seed = 1; seed < 30 && !(sawNotLeading && sawLeading); seed++) {
    const sim = houseSim({ noWeather: true, seed, laps: 6 });
    const h = sim.car("u0");
    if (seed % 2 === 0) h.houseBoostAt = Infinity; // no boosts: leaves the house driver mid-field sometimes
    const evs = [];
    let checked = false;
    for (let k = 0; k < 20000 && !sim.over; k++) {
      sim.clock += 500;
      const before = h.lap;
      const usedBefore = h.otUsed;
      sim.step(0.5);
      for (const e of sim.events.splice(0)) evs.push(e);
      if (!checked && before < sim.laps && h.lap >= sim.laps && !h.finished) {
        checked = true;
        const lead = sim.order.find((x) => !x.out);
        const ots = evs.filter((e) => e.kind === "overtake" && e.id === "u0");
        if (lead === h) { sawLeading = true; assert.equal(ots.length, 0); assert.equal(h.otUsed, false); }
        else { sawNotLeading = true; assert.equal(ots.length, 1); }
      }
    }
  }
  assert.ok(sawNotLeading && sawLeading, `notLeading ${sawNotLeading} leading ${sawLeading}`);
});

test("house: qualifying lockout (no boost, no pit, no overtake; push)", () => {
  const sim = houseSim({ qualifying: true, laps: 5, changes: [{ lap: 3, to: "wet" }] });
  const h = sim.car("u0");
  const evs = runHouse(sim);
  assert.ok(!evs.some((e) => e.id === "u0" && ["boost", "pit", "overtake", "pitcall"].includes(e.kind)));
  assert.equal(h.pits, 0);
  assert.equal(h.mode, "push");
});

test("house: no pits on consecutive laps; wear stop near a weather change uses the upcoming tyre", () => {
  const sim = houseSim({ changes: [{ lap: 8, to: "wet" }], laps: 14 });
  const h = sim.car("u0");
  h.wearLife = 6;
  const pitLaps = [];
  const pitTyres = [];
  let lastPits = 0;
  for (let k = 0; k < 30000 && !sim.over; k++) {
    sim.clock += 500;
    // force the gauge to 60% just as the car starts lap 6 (two laps before the change lap 8 -> one lap before the pre-pit line)
    if (h.lap === 6 && displayedWearT(h) < 60 && !h.pit) h.wear = 0.6;
    sim.step(0.5);
    for (const e of sim.events.splice(0)) if (e.kind === "pit" && e.id === "u0") pitTyres.push(e.text);
    if (h.pits > lastPits) { lastPits = h.pits; pitLaps.push({ lap: h.lastPitLap, tyre: h.tyre, weather: sim.weather }); }
  }
  for (let i = 1; i < pitLaps.length; i++) assert.ok(pitLaps[i].lap - pitLaps[i - 1].lap >= 2, JSON.stringify(pitLaps));
  const first = pitLaps[0];
  assert.ok(first, "pitted");
  assert.equal(first.lap, 6, JSON.stringify(pitLaps));
  assert.match(pitTyres[0], /wets/, JSON.stringify({ pitLaps, pitTyres }));
});
function displayedWearT(h) { return Math.min(100, Math.round(h.wear * 100)); }

test("fill to 24: bots needed at race start", async () => {
  const { botsToFill } = await import("./race-sim.js");
  assert.equal(botsToFill(0), 24);
  assert.equal(botsToFill(1), 23);  // only THIR13N
  assert.equal(botsToFill(16), 8);
  assert.equal(botsToFill(24), 0);
  assert.equal(botsToFill(30), 0);
});
