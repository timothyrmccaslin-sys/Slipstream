import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  cornersFromMv, attachCorners, hash01, turnText, projectTurn,
  nearestOnPolyline, snapCorners, pointHeight,
} from "./turns.js";

const reg = JSON.parse(readFileSync(new URL("./data/circuits.json", import.meta.url), "utf8"));

function nearest(outline, x, y) {
  return nearestOnPolyline(outline, x, y).dist;
}

test("shipped circuits have every corner within a few track-widths of the centreline", () => {
  const expect = { 2: 18, 70: 16 };
  // Packed ribbons are ~14–16 m wide; a few widths is plenty for bake error.
  const maxDist = 40;
  for (const [key, count] of Object.entries(expect)) {
    const c = reg.circuits[key];
    assert.ok(c, key);
    assert.equal(c.corners.length, count, key);
    const nums = c.corners.map((x) => x.n);
    assert.deepEqual(nums, [...Array(count)].map((_, i) => i + 1), key);
    const snapped = snapCorners(c.track, c.corners);
    for (const corner of c.corners) {
      const d = nearest(c.track.outline, corner.x, corner.y);
      assert.ok(d < maxDist, `${key} T${corner.n} is ${d.toFixed(2)} m from the outline`);
      assert.equal(corner.l, undefined);
      assert.ok(Number.isFinite(corner.a));
    }
    for (const corner of snapped) {
      assert.ok(nearest(c.track.outline, corner.x, corner.y) < 1, `${key} snapped T${corner.n}`);
    }
  }
});

test("cornersFromMv scales MultiViewer centimetres into packed metres", () => {
  const mv = {
    corners: [
      { number: 2, letter: "A", angle: 90, trackPosition: { x: 100, y: 200 } },
      { number: 1, angle: 0, trackPosition: { x: 10, y: 20 } },
    ],
  };
  const c = cornersFromMv(mv);
  assert.deepEqual(c, [
    { n: 1, x: 1, y: 2, a: 0 },
    { n: 2, x: 10, y: 20, a: 90, l: "A" },
  ]);
  assert.equal(turnText(c[1]), "2A");
});

test("attachCorners is a no-op without data and does not mutate the source", () => {
  const track = { len: 1 };
  assert.equal(attachCorners(track, null), track);
  const src = [{ n: 1, x: 0, y: 0, a: 0 }];
  const next = attachCorners(track, src);
  assert.notEqual(next, track);
  assert.equal(track.corners, undefined);
  assert.equal(next.corners.length, 1);
  assert.equal(src[0].x, 0);
});

test("snapCorners projects a mark onto the drawn outline without mutating it", () => {
  const track = { outline: [[0, 0], [20, 0], [20, 10], [0, 10]] };
  const src = [{ n: 1, x: 5, y: 1.5, a: 90 }];
  const snapped = snapCorners(track, src);
  assert.equal(src[0].y, 1.5);
  assert.ok(Math.abs(snapped[0].x - 5) < 1e-9, snapped[0]);
  assert.ok(Math.abs(snapped[0].y) < 1e-9, snapped[0]);
  assert.equal(snapped[0].n, 1);
  assert.equal(snapped[0].a, 90);
  const attached = attachCorners(track, src);
  assert.ok(Math.abs(attached.corners[0].y) < 1e-9);
  assert.equal(track.corners, undefined);
});

test("label jitter is deterministic and the offset follows the corner angle", () => {
  assert.equal(hash01(7, 1), hash01(7, 1));
  assert.notEqual(hash01(7, 1), hash01(8, 1));
  const tv = {
    TRACK_RAISE: 0,
    T: { dpr: 2 },
    px(x, y) { return [x * 2, y * 2]; },
  };
  const p = projectTurn(tv, { n: 1, x: 0, y: 0, a: 0 }, { meters: 36, minCss: 20 });
  assert.ok(p.x > 15, p.x);
  assert.ok(Math.abs(p.y) < 3, p.y);
  const q = projectTurn(tv, { n: 1, x: 0, y: 0, a: 90 }, { meters: 36, minCss: 20 });
  assert.ok(q.y > 15, q.y);
  assert.deepEqual(p, projectTurn(tv, { n: 1, x: 0, y: 0, a: 0 }, { meters: 36, minCss: 20 }));
});

test("a label that would sit on the ribbon is flipped off it", () => {
  const tv = {
    TRACK_RAISE: 0,
    T: { dpr: 2 },
    px(x, y) { return [x * 2, y * 2]; },
    track: { outline: Array.from({ length: 21 }, (_, i) => [i - 10, 0]) },
  };
  // angle 0 runs along the track; the outline normal should win
  const p = projectTurn(tv, { n: 1, x: 0, y: 0, a: 0 }, { meters: 36, minCss: 20 });
  assert.ok(Math.abs(p.y) > 15, p);
  assert.ok(Math.abs(p.x) < 5, p);
});

test("labels use the terrain-draped ribbon height, not a flat raise", () => {
  // A 100 m exaggerated mound must move the mark up the screen (smaller y)
  // the same way the 3D ribbon and cars are projected.
  const tv = {
    TRACK_RAISE: 1.2,
    z: () => 100,
    T: { dpr: 2 },
    px(x, y, z = 0) { return [x * 2, 400 - z * 2]; },
  };
  assert.ok(pointHeight(tv, 0, 0) > 100);
  const p = projectTurn(tv, { n: 1, x: 0, y: 0, a: 90 }, { meters: 36, minCss: 20 });
  // z ≈ 101.8 m → device y ≈ 400 - 203.6 = 196.4 → css trackY ≈ 98.2
  assert.ok(p.trackY < 120, p);
  assert.ok(p.trackY > 80, p);
  const flat = {
    ...tv,
    z: undefined,
    TRACK_RAISE: 1.2,
  };
  const q = projectTurn(flat, { n: 1, x: 0, y: 0, a: 90 }, { meters: 36, minCss: 20 });
  // flat z ≈ 1.8 → css trackY ≈ 198
  assert.ok(q.trackY > 180, q);
  assert.ok(p.trackY < q.trackY - 50, { p, q });
});
