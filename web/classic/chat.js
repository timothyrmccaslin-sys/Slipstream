// Right-side chat overlay (Layers toggle). Reading is open; posting needs a signed-in
// session. Tickets are short-lived and single-use; the socket is the live room.
import { RELAY } from "./live.js";
import { auth } from "./auth.js";
import { streamerOn, onStreamerChange, streamerActive } from "./prefs.js";

const KEY = "f1dash-layers-v1"; // layers persist chat on/off via app.js; this file only talks to the socket
const PHONE = "(max-width: 600px), (max-width: 1100px) and (max-aspect-ratio: 3/5)";
const MAX = 280;

let root, logEl, form, input, sendBtn, signBtn, closeBtn, jumpBtn, statusEl, onlineEl, titleEl;
let ws = null, retry = 0, closed = false, open = false;
let me = null;          // { id, name, avatar, owner, canPost } | null
let room = "lobby";
let stick = true;       // auto-scroll unless the user has scrolled up
let reconnectTimer = 0;
let seen = new Set();

const $ = (id) => document.getElementById(id);
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const isPhone = () => matchMedia(PHONE).matches;

function setStatus(text, err = false) {
  if (!statusEl) return;
  statusEl.textContent = text || "";
  statusEl.classList.toggle("err", !!err);
  statusEl.hidden = !text;
}

function fmtTime(at) {
  try {
    return new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  } catch { return ""; }
}

function initial(name) {
  return (name || "?").trim().charAt(0).toUpperCase();
}

function avatarEl(name, url) {
  const wrap = document.createElement("span");
  wrap.className = "chat-av";
  wrap.textContent = initial(name);
  if (url) {
    const img = new Image();
    img.className = "chat-av";
    img.alt = "";
    img.width = img.height = 28;
    img.referrerPolicy = "no-referrer";
    img.decoding = "async";
    img.onload = () => wrap.replaceWith(img);
    img.src = url;
  }
  return wrap;
}

function addMsg(m, { history = false } = {}) {
  if (!logEl || !m?.id || seen.has(m.id)) return;
  seen.add(m.id);
  const row = document.createElement("article");
  row.className = "chat-msg";
  row.dataset.id = m.id;
  if (m.userId && me?.id === m.userId) row.classList.add("mine");

  const av = avatarEl(m.name, m.avatar);
  const body = document.createElement("div");
  body.className = "chat-msg-body";
  const meta = document.createElement("div");
  meta.className = "chat-msg-meta";
  const who = document.createElement("span");
  who.className = "chat-msg-name";
  who.textContent = m.name || "Fan";
  const time = document.createElement("time");
  time.dateTime = new Date(m.at).toISOString();
  time.textContent = fmtTime(m.at);
  meta.append(who, time);
  const text = document.createElement("p");
  text.className = "chat-msg-text";
  text.textContent = m.body; // never innerHTML
  body.append(meta, text);

  const actions = document.createElement("div");
  actions.className = "chat-msg-actions";
  const canDelete = me && (me.id === m.userId || me.owner);
  if (canDelete) {
    const del = document.createElement("button");
    del.type = "button";
    del.className = "chat-icon-btn";
    del.textContent = "Delete";
    del.addEventListener("click", () => send({ type: "delete", id: m.id }));
    actions.append(del);
  }
  if (me?.owner && m.userId && m.userId !== me.id) {
    const mute = document.createElement("button");
    mute.type = "button";
    mute.className = "chat-icon-btn";
    mute.textContent = "Mute";
    mute.addEventListener("click", () => send({ type: "mute", userId: m.userId }));
    actions.append(mute);
  }
  if (actions.childElementCount) body.append(actions);

  row.append(av, body);
  logEl.append(row);
  if (stick) scrollToEnd();
  else if (!history) showJump(true);
}

function removeMsg(id) {
  seen.delete(id);
  logEl?.querySelector(`.chat-msg[data-id="${CSS.escape(id)}"]`)?.remove();
}

function scrollToEnd() {
  if (!logEl) return;
  logEl.scrollTop = logEl.scrollHeight;
  showJump(false);
  stick = true;
}

function showJump(on) {
  if (jumpBtn) jumpBtn.hidden = !on;
}

function onLogScroll() {
  if (!logEl) return;
  const gap = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight;
  stick = gap < 48;
  if (stick) showJump(false);
}

function setComposer() {
  const signed = !!(auth.token && auth.user);
  if (form) form.hidden = !signed;
  if (signBtn) signBtn.hidden = signed;
  if (input) {
    input.disabled = !signed;
    input.placeholder = signed ? "Message the grid…" : "Sign in to chat";
  }
  if (sendBtn) sendBtn.disabled = !signed;
}

function setOnline(n) {
  if (!onlineEl) return;
  const count = Number(n) || 0;
  onlineEl.textContent = count ? `${count} online` : "";
}

function applyPhoneModal(on) {
  const phone = isPhone();
  const app = $("app");
  if (!root || !app) return;
  if (phone && on) {
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    for (const el of app.children) {
      if (el !== root && !el.classList.contains("top")) el.inert = true;
    }
  } else {
    root.setAttribute("role", "complementary");
    root.removeAttribute("aria-modal");
    for (const el of app.children) el.inert = false;
  }
}

function focusOnOpen() {
  if (isPhone()) (closeBtn || input)?.focus({ preventScroll: true });
}

let wantOpen = false;   // what the Chat layer asks for; Streamer Mode overrides it while on
const hiddenByStreamer = () => streamerActive(streamerOn(), auth.user);

export function setOpen(v) {
  wantOpen = !!v;
  open = wantOpen && !hiddenByStreamer();
  if (!open && wantOpen) logEl?.replaceChildren(); // Streamer Mode: no other users' names left in the page
  const app = $("app");
  if (root) root.hidden = !open;
  if (app) app.classList.toggle("is-chat", open);
  applyPhoneModal(open);
  if (open) {
    focusOnOpen();
    connect();
    requestAnimationFrame(() => { if (stick) scrollToEnd(); });
  } else {
    disconnect();
    if (isPhone() && !wantOpen) $("layers-btn")?.focus();
  }
}

export function isOpen() { return open; }

function qaRoom() {
  // Isolated test rooms only (weekend:test-…), never the live weekend or lobby.
  const r = new URLSearchParams(location.search).get("chatroom") || "";
  return /^weekend:test-[A-Za-z0-9_-]{1,32}$/.test(r) ? r : "";
}

async function currentRoom() {
  if (qaRoom()) return qaRoom();
  try {
    const r = await fetch(`${RELAY}/chat`, { cache: "no-store" });
    if (r.ok) {
      const j = await r.json();
      if (j.room) return j.room;
    }
  } catch {}
  try {
    const r = await fetch(`${RELAY}/status`, { cache: "no-store" });
    if (r.ok) {
      const j = await r.json();
      if (j.chatRoom) return j.chatRoom;
    }
  } catch {}
  return "lobby";
}

async function ticket() {
  if (!auth.token) return "";
  const r = await fetch(`${RELAY}/auth/ws-ticket`, {
    method: "POST",
    cache: "no-store",
    headers: { Authorization: `Bearer ${auth.token}`, "Content-Type": "application/json" },
    body: "{}",
  });
  if (r.status === 401) return "";
  if (!r.ok) throw new Error("ticket");
  const j = await r.json();
  return j.ticket || "";
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

async function connect() {
  if (!open || closed) return;
  disconnect(false);
  setStatus(navigator.onLine ? "Connecting…" : "You're offline. Messages will appear when you're back.");
  if (!navigator.onLine) { scheduleReconnect(); return; }
  try {
    room = await currentRoom();
    if (titleEl) titleEl.textContent = room === "lobby" ? "Chat" : "Chat";
    const t = await ticket();
    const u = new URL(`${RELAY.replace(/^http/, "ws")}/chat/ws`);
    u.searchParams.set("room", room);
    if (t) u.searchParams.set("ticket", t);
    const sock = new WebSocket(u);
    ws = sock;
    sock.onopen = () => { retry = 0; setStatus(""); };
    sock.onmessage = (ev) => {
      if (sock !== ws) return;
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      onMessage(m);
    };
    sock.onclose = () => {
      if (sock !== ws) return;
      ws = null;
      if (!open || closed) return;
      setStatus("Disconnected. Reconnecting…", false);
      scheduleReconnect();
    };
    sock.onerror = () => { try { sock.close(); } catch {} };
  } catch {
    setStatus("Couldn't reach chat. Retrying…", true);
    scheduleReconnect();
  }
}

function onMessage(m) {
  if (m.type === "hello") {
    me = m.you || null;
    room = m.room || room;
    setOnline(m.online);
    seen.clear();
    if (logEl) logEl.replaceChildren();
    stick = true;
    for (const msg of m.history || []) addMsg(msg, { history: true });
    scrollToEnd();
    setComposer();
    setStatus("");
    return;
  }
  if (m.type === "msg") addMsg(m);
  else if (m.type === "delete") removeMsg(m.id);
  else if (m.type === "online") setOnline(m.n);
  else if (m.type === "muted") {
    if (me && m.userId === me.id) setStatus("You've been muted in this room.", true);
  }
  else if (m.type === "error") {
    const err = {
      rate_limited: "Easy — wait a couple of seconds.",
      duplicate: "That's the same as your last message.",
      muted: "You've been muted in this room.",
      auth: "Sign in to chat.",
      empty: "Type a message first.",
      forbidden: "You can't do that.",
      not_found: "That message is already gone.",
    }[m.error] || "Something went wrong. Try again.";
    setStatus(err, true);
  }
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  if (!open || closed) return;
  const wait = Math.min(30_000, 1000 * 2 ** retry++);
  reconnectTimer = setTimeout(() => connect(), wait);
}

function disconnect(clear = true) {
  clearTimeout(reconnectTimer);
  const sock = ws;
  ws = null;
  try { sock?.close(); } catch {}
  if (clear) { me = null; seen.clear(); }
}

function submit(ev) {
  ev?.preventDefault();
  if (!auth.token) { auth.openSignIn?.(); return; }
  const body = (input?.value || "").replace(/\s+/g, " ").trim();
  if (!body) return;
  send({ type: "post", body: body.slice(0, MAX) });
  if (input) input.value = "";
  stick = true;
  setStatus("");
}

function onKeydown(ev) {
  if (ev.key !== "Enter") return;
  ev.preventDefault(); // no newline; form would also submit
  if (ev.shiftKey) return;
  if (ev.isComposing || ev.keyCode === 229) return;
  form?.requestSubmit();
}

function closeFromUi() {
  const box = $("layer-chat");
  if (box) { box.checked = false; box.dispatchEvent(new Event("change", { bubbles: true })); }
  else setOpen(false);
}

function onEscape(ev) {
  if (ev.key === "Escape" && open && isPhone()) {
    ev.preventDefault();
    closeFromUi();
  }
}

export function init() {
  root = $("chat");
  if (!root) return;
  logEl = $("chat-log");
  form = $("chat-form");
  input = $("chat-input");
  sendBtn = $("chat-send");
  signBtn = $("chat-signin");
  closeBtn = $("chat-close");
  jumpBtn = $("chat-jump");
  statusEl = $("chat-status");
  onlineEl = $("chat-online");
  titleEl = $("chat-title");

  form?.addEventListener("submit", submit);
  input?.addEventListener("keydown", onKeydown);
  signBtn?.addEventListener("click", () => auth.openSignIn?.());
  closeBtn?.addEventListener("click", closeFromUi);
  jumpBtn?.addEventListener("click", scrollToEnd);
  logEl?.addEventListener("scroll", onLogScroll, { passive: true });
  document.addEventListener("keydown", onEscape);
  window.addEventListener("online", () => { if (open) { setStatus("Back online. Reconnecting…"); retry = 0; connect(); } });
  window.addEventListener("offline", () => { if (open) setStatus("You're offline. Messages will appear when you're back.", true); });
  document.addEventListener("visibilitychange", () => {
    if (!open) return;
    if (document.visibilityState === "visible") {
      if (!ws || ws.readyState !== WebSocket.OPEN) { retry = 0; connect(); }
      else send({ type: "ping" });
    }
  });
  window.addEventListener("pageshow", () => {
    if (open && (!ws || ws.readyState !== WebSocket.OPEN)) { retry = 0; connect(); }
  });
  matchMedia(PHONE).addEventListener("change", () => { if (open) applyPhoneModal(true); });
  onStreamerChange(() => setOpen(wantOpen));
  auth.onChange(() => {
    setComposer();
    if (open) connect(); // reconnect with (or without) a ticket
  });
  setComposer();
}

void KEY; // reserved: toggle state is stored by app.js with the other layers
void reduced;
