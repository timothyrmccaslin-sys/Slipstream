// Small persisted UI prefs that aren't Layers (those live in f1dash-layers-v1).
const WIRE_KEY = "f1dash-wireframe-cars";
const AUTO_LIVE_KEY = "f1dash-auto-live";
const STREAMER_KEY = "f1dash-streamer-mode";
const wireListeners = new Set();
const streamerListeners = new Set();
let streamer = false;
const autoListeners = new Set();
let wireframe = false;
// Default ON: missing key means auto-switch is enabled.
let autoLive = true;

export function loadWireframe() {
  try { wireframe = localStorage.getItem(WIRE_KEY) === "1"; } catch { wireframe = false; }
  return wireframe;
}

export function wireframeOn() {
  return wireframe;
}

export function setWireframe(on) {
  const next = !!on;
  if (next === wireframe) return wireframe;
  wireframe = next;
  try { localStorage.setItem(WIRE_KEY, wireframe ? "1" : "0"); } catch {}
  for (const fn of wireListeners) try { fn(wireframe); } catch {}
  return wireframe;
}

export function onWireframeChange(fn) {
  wireListeners.add(fn);
  return () => wireListeners.delete(fn);
}

export function loadAutoLive() {
  try {
    const v = localStorage.getItem(AUTO_LIVE_KEY);
    autoLive = v !== "0";
  } catch { autoLive = true; }
  return autoLive;
}

export function autoLiveOn() {
  return autoLive;
}

export function setAutoLive(on) {
  const next = !!on;
  if (next === autoLive) return autoLive;
  autoLive = next;
  try { localStorage.setItem(AUTO_LIVE_KEY, autoLive ? "1" : "0"); } catch {}
  for (const fn of autoListeners) try { fn(autoLive); } catch {}
  return autoLive;
}

export function onAutoLiveChange(fn) {
  autoListeners.add(fn);
  return () => autoListeners.delete(fn);
}

// Streamer Mode: hides account details and chat and trims the layout for screen capture. Default off.
export function loadStreamer() {
  try { streamer = localStorage.getItem(STREAMER_KEY) === "1"; } catch { streamer = false; }
  return streamer;
}

export function streamerOn() {
  return streamer;
}

export function setStreamer(on) {
  const next = !!on;
  if (next === streamer) return streamer;
  streamer = next;
  try { localStorage.setItem(STREAMER_KEY, streamer ? "1" : "0"); } catch {}
  for (const fn of streamerListeners) try { fn(streamer); } catch {}
  return streamer;
}

export function onStreamerChange(fn) {
  streamerListeners.add(fn);
  return () => streamerListeners.delete(fn);
}

/** Streamer Mode only applies to a signed-in user. */
export function streamerActive(pref, user) {
  return !!pref && !!user;
}

/** Should we jump from a replay / off-air loop into live for this session? */
export function shouldAutoEnter({ enabled, mode, available, sessionKey, dismissedKey } = {}) {
  if (!enabled || !available || mode === "live") return false;
  if (sessionKey != null && dismissedKey != null && sessionKey === dismissedKey) return false;
  return true;
}

loadStreamer(); // read once on import so identity-hiding code never flashes the real account before Streamer Mode loads
