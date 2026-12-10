import test from "node:test";
import assert from "node:assert/strict";
import * as Q from "./queue.js";

const q3 = (index = 0, loop = "off") => ({ ids: ["a", "b", "c"], index, loop });

test("add, remove and persistence", () => {
  let q = Q.add(Q.add(Q.emptyQueue(), "a"), "b");
  assert.deepEqual(q.ids, ["a", "b"]);
  q = { ...q, index: 1 };
  assert.deepEqual(Q.removeAt(q, 0), { ids: ["b"], index: 0, loop: "off" });
  assert.equal(Q.removeAt(q, 1).index, -1);
  const back = Q.loadQueue(Q.saveQueue({ ids: ["a", "gone", "b"], index: 2, loop: "one" }), ["a", "b"]);
  assert.deepEqual(back, { ids: ["a", "b"], index: 1, loop: "one" });
  assert.deepEqual(Q.loadQueue("not json"), Q.emptyQueue());
});

test("move keeps the playing race", () => {
  assert.deepEqual(Q.move(q3(0), 0, 2), { ids: ["b", "c", "a"], index: 2, loop: "off" });
  assert.deepEqual(Q.move(q3(1), 2, 0), { ids: ["c", "a", "b"], index: 2, loop: "off" });
  assert.deepEqual(Q.move(q3(1), 0, 2).index, 0);
  assert.equal(Q.move(q3(1), 0, 9).ids.at(-1), "a");
});

test("loop modes cycle off -> all -> one -> off", () => {
  let q = q3();
  q = Q.cycleLoop(q); assert.equal(q.loop, "all");
  q = Q.cycleLoop(q); assert.equal(q.loop, "one");
  q = Q.cycleLoop(q); assert.equal(q.loop, "off");
});

test("auto-advance at the end of a race", () => {
  assert.deepEqual(Q.onEnded(q3(0)), { index: 1, restart: false });
  assert.equal(Q.onEnded(q3(2)), null);
  assert.deepEqual(Q.onEnded(q3(2, "all")), { index: 0, restart: false });
  assert.deepEqual(Q.onEnded(q3(1, "one")), { index: 1, restart: true });
  assert.deepEqual(Q.onEnded({ ids: ["a"], index: 0, loop: "all" }), { index: 0, restart: true });
});

test("skip and back", () => {
  assert.deepEqual(Q.skip(q3(1)), { index: 2, restart: false });
  assert.equal(Q.skip(q3(2)), null);
  assert.deepEqual(Q.skip(q3(2, "one")), { index: 0, restart: false });
  assert.deepEqual(Q.back(q3(1), 60000), { index: 1, restart: true });
  assert.deepEqual(Q.back(q3(1), 1000), { index: 0, restart: false });
  assert.deepEqual(Q.back(q3(0), 1000), { index: 0, restart: true });
  assert.deepEqual(Q.back(q3(0, "all"), 1000), { index: 2, restart: false });
});

test("lap readout", () => {
  assert.equal(Q.lapAt([0, 90000, 180000], 0), 1);
  assert.equal(Q.lapAt([0, 90000, 180000], 95000), 2);
  assert.equal(Q.lapAt([0, 90000, 180000], 1e9), 3);
  assert.equal(Q.lapAt([], 5), 1);
});
