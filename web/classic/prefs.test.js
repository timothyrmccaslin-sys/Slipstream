import { test } from "node:test";
import assert from "node:assert/strict";
import { loadStreamer, streamerOn, setStreamer, onStreamerChange, streamerActive, loadWireframe, wireframeOn, setWireframe, onWireframeChange, loadAutoLive, setAutoLive, autoLiveOn, shouldAutoEnter } from "./prefs.js";
import { layoutCarLabels, labelStyle, LABEL_SEL_SCALE } from "./carlabels.js";

test("wireframe cars default off and persist in localStorage", () => {
  const mem = {};
  globalThis.localStorage = {
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => { mem[k] = String(v); },
  };
  assert.equal(loadWireframe(), false);
  assert.equal(wireframeOn(), false);
  const seen = [];
  const off = onWireframeChange((v) => seen.push(v));
  assert.equal(setWireframe(true), true);
  assert.equal(mem["f1dash-wireframe-cars"], "1");
  assert.deepEqual(seen, [true]);
  assert.equal(setWireframe(true), true); // no-op, no extra event
  assert.deepEqual(seen, [true]);
  setWireframe(false);
  assert.equal(mem["f1dash-wireframe-cars"], "0");
  assert.deepEqual(seen, [true, false]);
  off();
  setWireframe(true);
  assert.deepEqual(seen, [true, false]);
  setWireframe(false);
});

test("selected label is 50% larger and bolder; placement stays fixed and fully opaque", () => {
  const dpr = 2;
  const sel = labelStyle(true, dpr);
  const reg = labelStyle(false, dpr);
  assert.equal(sel.size, Math.round(reg.size * LABEL_SEL_SCALE));
  assert.equal(sel.weight, 800);
  assert.equal(reg.weight, 700);
  const placed = layoutCarLabels([
    { text: "VER", x: 100, y: 100, sel: false },
    { text: "PER", x: 102, y: 100, sel: false },
    { text: "NOR", x: 100, y: 100, sel: true },
  ], { dpr });
  assert.deepEqual(placed.map((p) => p.text), ["VER", "PER", "NOR"]); // selected last
  for (const p of placed) {
    assert.equal(p.fade, 1);
    assert.equal(p.y, 100);
  }
  assert.equal(placed[0].x, 100);
  assert.equal(placed[1].x, 102);
});

test("auto-switch to live defaults on, persists, and can be turned off", () => {
  const mem = {};
  globalThis.localStorage = {
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => { mem[k] = String(v); },
  };
  assert.equal(loadAutoLive(), true);
  assert.equal(autoLiveOn(), true);
  assert.equal(setAutoLive(false), false);
  assert.equal(mem["f1dash-auto-live"], "0");
  assert.equal(loadAutoLive(), false);
  assert.equal(setAutoLive(true), true);
  assert.equal(mem["f1dash-auto-live"], "1");
  mem["f1dash-auto-live"] = "0";
  assert.equal(loadAutoLive(), false);
});

test("shouldAutoEnter switches into a new live session once, not after a manual dismiss", () => {
  assert.equal(shouldAutoEnter({ enabled: true, mode: "replay", available: true, sessionKey: 11436 }), true);
  assert.equal(shouldAutoEnter({ enabled: true, mode: "replay", available: true, sessionKey: 11436, dismissedKey: 11432 }), true);
  assert.equal(shouldAutoEnter({ enabled: true, mode: "replay", available: true, sessionKey: 11436, dismissedKey: 11436 }), false);
  assert.equal(shouldAutoEnter({ enabled: true, mode: "live", available: true, sessionKey: 11436 }), false);
  assert.equal(shouldAutoEnter({ enabled: false, mode: "replay", available: true, sessionKey: 11436 }), false);
  assert.equal(shouldAutoEnter({ enabled: true, mode: "replay", available: false, sessionKey: 11436 }), false);
  // off-air loop is also mode "replay"
  assert.equal(shouldAutoEnter({ enabled: true, mode: "replay", available: true, sessionKey: 11436, dismissedKey: null }), true);
});

test("streamer mode defaults off, persists, notifies, and needs a signed-in user", () => {
  const mem = {};
  globalThis.localStorage = {
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => { mem[k] = String(v); },
  };
  assert.equal(loadStreamer(), false);
  const seen = [];
  const off = onStreamerChange((v) => seen.push(v));
  assert.equal(setStreamer(true), true);
  assert.equal(mem["f1dash-streamer-mode"], "1");
  assert.equal(setStreamer(true), true); // no-op, no extra event
  assert.deepEqual(seen, [true]);
  assert.equal(loadStreamer(), true); // survives a reload
  assert.equal(streamerActive(streamerOn(), { id: "u1" }), true);
  assert.equal(streamerActive(streamerOn(), null), false); // signed out: never active
  setStreamer(false);
  assert.equal(mem["f1dash-streamer-mode"], "0");
  assert.deepEqual(seen, [true, false]);
  off();
});
