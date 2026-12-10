// Read-only Twitch chat over anonymous IRC-over-WebSocket. No login, no OAuth, no keys: the connection uses a
// random `justinfan<digits>` nickname, which Twitch treats as an anonymous viewer that can read chat but not write.
export const IRC_URL = "wss://irc-ws.chat.twitch.tv:443";

/** Normalise what a streamer typed ("#Channel", "twitch.tv/channel", a full URL) to a channel login, or "". */
export function normalizeChannel(raw) {
  let s = String(raw || "").trim().toLowerCase();
  s = s.replace(/^https?:\/\//, "").replace(/^(www\.|m\.)?twitch\.tv\//, "").replace(/^#/, "").split(/[/?#]/)[0].trim();
  return /^[a-z0-9_]{3,25}$/.test(s) ? s : "";
}

export function anonNick(rng = Math.random) {
  return `justinfan${10000 + Math.floor(rng() * 89999)}`;
}

/** Parse one IRC line. Returns { type: "ping"|"privmsg"|"join"|"notice"|"other", ... } or null for a blank line. */
export function parseIrc(line) {
  let s = String(line || "").replace(/\r?\n$/, "");
  if (!s) return null;
  const tags = {};
  if (s[0] === "@") {
    const i = s.indexOf(" ");
    for (const kv of s.slice(1, i).split(";")) {
      const eq = kv.indexOf("=");
      tags[eq < 0 ? kv : kv.slice(0, eq)] = eq < 0 ? "" : kv.slice(eq + 1).replace(/\\s/g, " ").replace(/\\:/g, ";").replace(/\\\\/g, "\\");
    }
    s = s.slice(i + 1);
  }
  let prefix = "";
  if (s[0] === ":") {
    const i = s.indexOf(" ");
    prefix = s.slice(1, i);
    s = s.slice(i + 1);
  }
  const sp = s.indexOf(" ");
  const cmd = sp < 0 ? s : s.slice(0, sp);
  let rest = sp < 0 ? "" : s.slice(sp + 1);
  if (cmd === "PING") return { type: "ping", payload: rest.replace(/^:/, "") };
  if (cmd === "PRIVMSG") {
    const m = /^(#\S+) :(.*)$/s.exec(rest);
    if (!m) return { type: "other", cmd };
    const login = prefix.split("!")[0].toLowerCase();
    const display = (tags["display-name"] || "").trim();
    return { type: "privmsg", channel: m[1], login, name: display || login, text: m[2], tags, id: tags.id || "" };
  }
  if (cmd === "JOIN") return { type: "join", login: prefix.split("!")[0].toLowerCase(), channel: rest };
  if (cmd === "NOTICE") return { type: "notice", text: rest.replace(/^\S+ :/, ""), tags };
  if (cmd === "RECONNECT") return { type: "reconnect" };
  return { type: "other", cmd };
}

export const CHAT_COMMANDS = ["join", "push", "save", "pit"];
// Hidden commands: they work in a race but are never listed in the help panel and never highlighted in the chat drawer.
export const HIDDEN_COMMANDS = ["boost", "overtake"];

/**
 * A chat message as a game command: "!join", "!push", "!save", "!pit" (case-insensitive). Anything after the
 * command word is ignored, so "!pit soft" is just "!pit". Returns the command name or "".
 */
export function parseCommand(text) {
  const m = /^\s*!([a-z]+)(?:\s|$)/i.exec(String(text || ""));
  const cmd = m ? m[1].toLowerCase() : "";
  return CHAT_COMMANDS.includes(cmd) ? cmd : "";
}

/** Like parseCommand, but also recognises the hidden commands (!boost, !overtake). Game logic only; never for display. */
export function parseAnyCommand(text) {
  const pub = parseCommand(text);
  if (pub) return pub;
  const m = /^\s*!([a-z]+)(?:\s|$)/i.exec(String(text || ""));
  const cmd = m ? m[1].toLowerCase() : "";
  return HIDDEN_COMMANDS.includes(cmd) ? cmd : "";
}

/** Per-user, per-command cooldowns in real seconds. Check and record in one call. */
export const COOLDOWN_S = { join: 2, push: 3, save: 3, pit: 12, boost: 60 }; // boost: once a minute per driver (real seconds)
export class RateLimiter {
  constructor(cooldowns = COOLDOWN_S) {
    this.cd = cooldowns;
    this.last = new Map();
  }
  /** true if `user` may run `cmd` at time `nowMs`; records the use when allowed. */
  allow(user, cmd, nowMs) {
    const key = `${user}\n${cmd}`;
    const prev = this.last.get(key);
    if (prev !== undefined && nowMs - prev < (this.cd[cmd] ?? 1) * 1000) return false;
    this.last.set(key, nowMs);
    return true;
  }
  /** Like allow(), but does not record the use. */
  ready(user, cmd, nowMs) {
    const prev = this.last.get(`${user}\n${cmd}`);
    return prev === undefined || nowMs - prev >= (this.cd[cmd] ?? 1) * 1000;
  }
  reset() { this.last.clear(); }
}

/** Reconnect delay: 1, 2, 4, 8, 16, then 30 s, with up to 20% jitter. */
export function backoffMs(attempt, rng = Math.random) {
  const base = Math.min(30, 2 ** Math.max(0, attempt)) * 1000;
  return Math.round(base * (1 + rng() * 0.2));
}

/**
 * Anonymous, read-only chat client with automatic reconnect.
 * onStatus({ state: "idle"|"connecting"|"connected"|"reconnecting"|"error", channel, retryInMs?, text }), onMessage(msg).
 */
export class TwitchChat {
  constructor({ onStatus = () => {}, onMessage = () => {}, WS = globalThis.WebSocket, rng = Math.random, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id) } = {}) {
    Object.assign(this, { onStatus, onMessage, WS, rng, setTimer, clearTimer });
    this.channel = "";
    this.ws = null;
    this.attempt = 0;
    this.timer = 0;
    this.want = false;
    this.paused = false;
  }

  /** Battery saver: close the socket but remember that we still want chat. resume() reconnects. */
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.clearTimer(this.timer);
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(); } catch {}
    if (this.want) this.status("reconnecting", { paused: true, text: "Chat paused while the page is in the background" });
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    if (this.want) { this.attempt = 0; this.open(); }
  }

  status(state, extra = {}) {
    const text = { idle: "Not connected", connecting: `Connecting to #${this.channel}…`, connected: `Listening to #${this.channel}`, reconnecting: `Reconnecting to #${this.channel}…`, error: "Couldn't reach Twitch chat" }[state];
    this.onStatus({ state, channel: this.channel, text, ...extra });
  }

  connect(channel) {
    const ch = normalizeChannel(channel);
    if (!ch) { this.status("error", { text: "Enter a Twitch channel name" }); return false; }
    this.disconnect(true);
    this.channel = ch;
    this.want = true;
    this.paused = false;
    this.attempt = 0;
    this.open();
    return true;
  }

  open() {
    if (!this.want) return;
    this.status(this.attempt ? "reconnecting" : "connecting");
    let ws;
    try { ws = new this.WS(IRC_URL); } catch { this.retry(); return; }
    this.ws = ws;
    ws.onopen = () => {
      if (ws !== this.ws) return;
      ws.send("CAP REQ :twitch.tv/tags twitch.tv/commands");
      ws.send(`NICK ${anonNick(this.rng)}`);
      ws.send(`JOIN #${this.channel}`);
    };
    ws.onmessage = (ev) => {
      if (ws !== this.ws) return;
      for (const line of String(ev.data).split("\r\n")) {
        const m = parseIrc(line);
        if (!m) continue;
        if (m.type === "ping") ws.send(`PONG :${m.payload}`);
        else if (m.type === "join" && m.login.startsWith("justinfan")) { this.attempt = 0; this.status("connected"); }
        else if (m.type === "reconnect") { try { ws.close(); } catch {} }
        else if (m.type === "privmsg") this.onMessage(m);
      }
    };
    ws.onclose = () => { if (ws === this.ws) { this.ws = null; this.retry(); } };
    ws.onerror = () => { try { ws.close(); } catch {} };
  }

  retry() {
    if (!this.want || this.paused) return;
    const wait = backoffMs(this.attempt++, this.rng);
    this.status("reconnecting", { retryInMs: wait });
    this.clearTimer(this.timer);
    this.timer = this.setTimer(() => this.open(), wait);
  }

  disconnect(quiet = false) {
    this.want = false;
    this.paused = false;
    this.clearTimer(this.timer);
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(); } catch {}
    if (!quiet) this.status("idle");
  }
}
