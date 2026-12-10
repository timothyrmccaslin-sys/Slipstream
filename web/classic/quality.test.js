import { test } from "node:test";
import assert from "node:assert/strict";
import { QualityGovernor, renderDpr } from "./quality.js";

// feed a governor a steady frame rate for `seconds`
function run(g, fps, seconds, t0, native = 2) {
  let t = t0;
  const end = t0 + seconds * 1000;
  while (t < end) { g.frame(t, native); t += 1000 / fps; }
  return t;
}

test("an iPad at native DPR 2 stays at full resolution at 60, 120 and Low Power 30 fps", () => {
  for (const fps of [60, 120, 30]) {
    const g = new QualityGovernor();
    run(g, fps, 60, 1000);
    assert.equal(g.scale, 1, `${fps} fps`);
  }
});

test("a short dip does not drop resolution, a sustained one does, and it recovers", () => {
  const g = new QualityGovernor();
  let t = run(g, 60, 10, 1000);
  t = run(g, 15, 4, t);               // 4 s dip
  assert.equal(g.scale, 1);
  t = run(g, 60, 10, t);
  t = run(g, 15, 7.5, t);             // sustained
  assert.equal(g.scale, 0.75);
  t = run(g, 15, 30, t);
  assert.equal(g.scale, 0.5);         // floor is 1x CSS pixel
  t = run(g, 15, 30, t);
  assert.equal(g.scale, 0.5);
  t = run(g, 60, 60, t);
  assert.equal(g.scale, 1);
});

test("a stalled window is ignored", () => {
  const g = new QualityGovernor();
  let t = run(g, 60, 10, 1000);
  t += 30000; // tab hidden
  for (let i = 0; i < 6; i++) { g.frame(t, 2); t += 16; }
  run(g, 60, 10, t);
  assert.equal(g.scale, 1);
});

test("renderDpr: native, capped at 2, floor 1, max supersamples within a pixel budget", () => {
  assert.equal(renderDpr({ native: 2, cssW: 1180, cssH: 663 }), 2);
  assert.equal(renderDpr({ native: 3, cssW: 400, cssH: 800 }), 2);
  assert.equal(renderDpr({ native: 1, cssW: 1200, cssH: 700 }), 1);
  assert.equal(renderDpr({ native: 2, cssW: 1180, cssH: 663, scale: 0.5 }), 1);
  assert.equal(renderDpr({ native: 2, cssW: 1180, cssH: 663, scale: 0.75 }), 1.5);
  assert.equal(renderDpr({ native: 2, cssW: 1180, cssH: 663, mode: "high", scale: 0.5 }), 1);
  assert.equal(renderDpr({ native: 2, cssW: 800, cssH: 600, mode: "max", scale: 0.5 }), 1.5);
  assert.equal(renderDpr({ native: 2, cssW: 800, cssH: 600, mode: "max" }), 3);
  const big = renderDpr({ native: 2, cssW: 1366, cssH: 900, mode: "max" });
  assert.ok(big > 2 && big < 3 && 1366 * 900 * big * big <= 9e6 + 1);
});

test("High/Max hold policy: only a sustained crawl steps down, then it recovers", () => {
  const g = new QualityGovernor();
  let t = run(g, 60, 10, 1000);
  t = run(g, 36, 8, t); // above the 30 fps hold floor
  const opt = { hold: true };
  // re-run with hold by driving frame() ourselves
  const h = new QualityGovernor();
  const drive = (fps, seconds, t0) => {
    let t = t0, end = t0 + seconds * 1000;
    while (t < end) { h.frame(t, 2, { hold: true }); t += 1000 / fps; }
    return t;
  };
  t = drive(60, 10, 1000);
  t = drive(36, 8, t);
  assert.equal(h.scale, 1, "36 fps is not a crawl");
  t = drive(22, 4, t);
  assert.equal(h.scale, 1, "a short crawl does not drop");
  t = drive(22, 7.5, t);
  assert.equal(h.scale, 0.75);
  t = drive(50, 60, t);
  assert.equal(h.scale, 1);
});
