import { test } from "node:test";
import assert from "node:assert/strict";
import { AutoMode, AUTO_RESULTS_S } from "./auto-mode.js";

test("auto mode: off by default", () => {
  const a = new AutoMode();
  assert.equal(a.enabled, false);
  assert.equal(a.state, "off");
  a.onResults();
  assert.equal(a.pending, false);
  assert.equal(a.tickResults(), null);
});

test("auto mode: results -> 15 s -> new lobby", () => {
  const a = new AutoMode({ enabled: true });
  assert.equal(AUTO_RESULTS_S, 15);
  a.onResults();
  assert.equal(a.state, "results");
  for (let i = 0; i < 14; i++) assert.equal(a.tickResults(), null);
  assert.equal(a.left, 1);
  assert.equal(a.tickResults(), "newLobby");
  assert.equal(a.state, "lobby");
});

test("auto mode: skip on the results screen", () => {
  const a = new AutoMode({ enabled: true });
  a.onResults();
  a.tickResults();
  assert.equal(a.skipResults(), "newLobby");
  assert.equal(a.skipResults(), null);
});

test("auto mode: turning it on in an idle lobby starts the countdown; on results starts the 15 s", () => {
  const a = new AutoMode();
  assert.equal(a.setEnabled(true, { phase: "lobby", cdRunning: false }), "startCountdown");
  const b = new AutoMode();
  assert.equal(b.setEnabled(true, { phase: "lobby", cdRunning: true }), null);
  const c = new AutoMode();
  assert.equal(c.setEnabled(true, { phase: "results" }), null);
  assert.equal(c.state, "results");
  assert.equal(c.left, 15);
  const d = new AutoMode();
  assert.equal(d.setEnabled(true, { phase: "race" }), null);
  assert.equal(d.state, "idle");
});

test("auto mode: turning it off stops the pending advance", () => {
  const a = new AutoMode({ enabled: true });
  a.onResults();
  a.setEnabled(false);
  assert.equal(a.state, "off");
  assert.equal(a.tickResults(), null);
  assert.equal(a.skipResults(), null);
  a.onResults();
  assert.equal(a.pending, false);
});
