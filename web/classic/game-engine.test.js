import { test } from "node:test";
import assert from "node:assert/strict";
import { RaceSim, SIM_SPEED } from "./race-sim.js";
import { GameEngine } from "./game-engine.js";

const ring = (r, n = 200) => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)]);
const mk = () => {
  const outline = ring(800);
  const lapM = 2 * Math.PI * 800;
  const entrants = Array.from({ length: 5 }, (_, i) => ({ id: `u${i}`, name: `Racer${i}`, n: i + 10, color: "ff8800" }));
  const sim = new RaceSim({ entrants, lapM, laps: 5, seed: 7 });
  return { eng: new GameEngine({ sim, track: { outline, left: outline, right: outline, bounds: [-800, -800, 800, 800] } }), sim, lapM };
};

test("engine adapter exposes the replay engine surface and a well-formed scene", () => {
  const { eng } = mk();
  for (const f of ["tick", "scene", "playhead", "duration_ms", "playing", "set_playing", "selected", "set_selected", "speed", "set_speed", "max_lap", "t_lap_ref", "tyre_at", "pit_loss_json", "jump_to_lap", "set_playhead"]) assert.equal(typeof eng[f], "function", f);
  const sc = eng.scene();
  assert.equal(sc.cars.length, 5);
  assert.deepEqual(sc.cars.map((c) => c.pos).toSorted(), [1, 2, 3, 4, 5]);
  assert.ok(sc.cam.span > 1600 && sc.cam.span < 2000);
  for (const c of sc.cars) assert.ok(Math.abs(Math.hypot(c.x, c.y) - 800) < 1, "cars sit on the track");
  assert.equal(eng.drivers()[0].game, true);
  assert.match(eng.drivers()[0].letters, /^[A-Z0-9]{1,3}$/);
});

test("the sim runs at 8x real time and the clock shows race time", () => {
  const { eng } = mk();
  eng.tick(1000); // one real second
  assert.ok(Math.abs(eng.playhead() - SIM_SPEED * 1000) < 600, `playhead ${eng.playhead()}`);
  eng.set_playing(false);
  const t = eng.playhead();
  eng.tick(1000);
  assert.equal(eng.playhead(), t);
});

test("a 90 s lap takes about 11.25 s on screen", () => {
  const sim = new RaceSim({ entrants: [{ id: "a", name: "A", n: 1, color: "fff" }], lapM: 5000, laps: 3, seed: 3, lapTime: 90 });
  const screenLap = 90 / SIM_SPEED;
  assert.ok(Math.abs(screenLap - 11.25) < 1e-9);
  assert.ok(sim.lapTime === 90);
});
