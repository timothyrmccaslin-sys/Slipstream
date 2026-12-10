// One shared, anonymous, read-only Twitch chat connection for the whole site. The right-side chat drawer and the
// Chat Race game both use it, so the page never opens two sockets to the same channel.
//
// Always on: the hub connects on page load and stays connected whether or not the chat drawer is open. Backoff lives
// in TwitchChat. Battery: while the page is hidden and Streamer Mode is off and no race game is active, the socket is
// paused (closed, no reconnects); it reconnects when the page is shown again. With Streamer Mode on or a race active it
// stays connected while hidden, so OBS / background capture keeps working.
import { TwitchChat, normalizeChannel } from "./twitch.js";
import { streamerOn, onStreamerChange } from "./prefs.js";

/** Should the socket be paused? Only when the page is hidden and neither Streamer Mode nor a race game is active. */
export function shouldPause({ hidden, streamer, gameActive }) {
  return !!hidden && !streamer && !gameActive;
}

/** Unread badge text: "" for 0, the number up to 99, then "99+". */
export function unreadBadge(n) {
  if (!(n > 0)) return "";
  return n > 99 ? "99+" : String(n);
}

export const DEFAULT_CHANNEL = "thir13n";
export const K_CHANNEL = "f1dash-twitch-channel";

const wants = new Set();          // who needs chat: "drawer", "game", ...
const msgSubs = new Set();
const statusSubs = new Set();
let client = null;
let paused = false;
let status = { state: "idle", channel: "", text: "Not connected" };

export function savedChannel() {
  let v = "";
  try { v = localStorage.getItem(K_CHANNEL) || ""; } catch {}
  return normalizeChannel(v) || DEFAULT_CHANNEL;
}

function getClient() {
  if (client) return client;
  client = new TwitchChat({
    onStatus: (s) => { status = s; for (const f of statusSubs) f(s); },
    onMessage: (m) => { for (const f of msgSubs) f(m); },
  });
  return client;
}

let alwaysOn = false;

function sync() {
  const c = getClient();
  const ch = savedChannel();
  if (!wants.size && !alwaysOn) { if (c.want) c.disconnect(); return; }
  if (paused) { c.pause(); return; }
  if (c.want && c.channel === ch && !c.paused) return;   // already on the right channel
  c.connect(ch);
}

/** Ask for (on = true) or release (on = false) the shared connection on behalf of `who`. */
export function wantChat(who, on) {
  if (on) wants.add(who); else wants.delete(who);
  sync();
}

/** Re-check after the saved channel changed. */
export function refreshChannel() { sync(); }

export function onTwitchMessage(fn) { msgSubs.add(fn); return () => msgSubs.delete(fn); }
export function onTwitchStatus(fn) { statusSubs.add(fn); fn(status); return () => statusSubs.delete(fn); }
export function twitchStatus() { return status; }
export function chatWanted() { return wants.size > 0; }

/** A TwitchChat-shaped view for code that used to own its own client (the game). */
export function sharedChat(who) {
  return {
    connect(channel) {
      const ch = normalizeChannel(channel);
      if (ch) { try { localStorage.setItem(K_CHANNEL, ch); } catch {} }
      wants.add(who);
      sync();
      return !!ch;
    },
    disconnect() { wants.delete(who); sync(); },
    get channel() { return client?.channel || ""; },
  };
}

/** Connect on page load and keep the connection regardless of the drawer. */
export function startAlwaysOn() {
  alwaysOn = true;
  sync();
}

let hidden = false;
function updatePause() {
  const gameActive = typeof document !== "undefined" && document.body.classList.contains("game-on");
  setPaused(shouldPause({ hidden, streamer: streamerOn(), gameActive }));
}
function setPaused(p) {
  if (p === paused) return;
  paused = p;
  sync();
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => { hidden = document.visibilityState === "hidden"; updatePause(); });
  addEventListener("pagehide", () => { hidden = true; updatePause(); });
  addEventListener("pageshow", () => { hidden = document.visibilityState === "hidden"; updatePause(); });
  onStreamerChange(() => updatePause());
  // the game marks itself with body.game-on
  new MutationObserver(() => updatePause()).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  hidden = document.visibilityState === "hidden";
  updatePause();
  startAlwaysOn();
}

/** Unread counter for the edge-tab badge: messages while the drawer is closed; opening the drawer resets it. */
export function nextUnread(count, { drawerOpen, message = false }) {
  if (drawerOpen) return 0;
  return message ? count + 1 : count;
}
