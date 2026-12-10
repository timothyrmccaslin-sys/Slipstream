// Right-side slide-out drawer that shows the live, read-only Twitch chat for the configured channel (default thir13n)
// for everyone, signed in or not, in Streamer Mode or not. It shares one connection with the Chat Race game
// (twitch-hub.js). The site's own chat (chat.js) is separate and is not shown here.
//
// A visible edge tab opens and closes the drawer (click, tap, Enter/Space). Escape closes it. The open/closed choice is
// remembered in localStorage; the first visit opens it on iPad/desktop and keeps it closed on phones, where it would
// cover most of the map.
import { parseCommand } from "./twitch.js";
import { onTwitchMessage, onTwitchStatus, savedChannel, unreadBadge, nextUnread } from "./twitch-hub.js";

export const K_DRAWER = "f1dash-chat-drawer";
export const PHONE = "(max-width: 600px), (max-width: 1100px) and (max-aspect-ratio: 3/5)";
const MAX_ROWS = 150;

/** First-visit default: open, except on phones. A saved "open"/"closed" wins. */
export function defaultOpen(saved, phone) {
  if (saved === "open") return true;
  if (saved === "closed") return false;
  return !phone;
}

/** Twitch's default name colours, used when a viewer never picked one (Twitch assigns one by name). */
const TWITCH_DEFAULTS = ["#FF0000", "#0000FF", "#008000", "#B22222", "#FF7F50", "#9ACD32", "#FF4500", "#2E8B57", "#DAA520", "#D2691E", "#5F9EA0", "#1E90FF", "#FF69B4", "#8A2BE2", "#00FF7F"];
export function nameColor(tags, login) {
  const c = String(tags?.color || "").trim();
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  let h = 0;
  for (const ch of String(login || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TWITCH_DEFAULTS[h % TWITCH_DEFAULTS.length];
}

/** Lighten a colour until it reads on the dark drawer (WCAG-ish luminance floor). Returns a CSS colour. */
export function readableOnDark(hex) {
  const n = parseInt(hex.slice(1), 16);
  let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  const lum = () => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  let mix = 0;
  while (lum() < 0.42 && mix < 0.85) { mix += 0.1; r = Math.round(r + (255 - r) * 0.1); g = Math.round(g + (255 - g) * 0.1); b = Math.round(b + (255 - b) * 0.1); }
  return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
}

/** Strip Twitch /me action framing (\x01ACTION text\x01). */
export function cleanText(text) {
  const s = String(text ?? "");
  const m = /^\x01ACTION ([\s\S]*?)\x01?$/.exec(s);
  return m ? m[1] : s;
}

const $ = (id) => document.getElementById(id);
let drawer, handle, panel, log, statusEl, titleCh, jump;
let open = false;
let stick = true;
let unread = 0;   // new messages while the open drawer is scrolled up ("N new messages" jump button)
let missed = 0;   // messages that arrived while the drawer was closed (badge on the edge tab)

function readSaved() { try { return localStorage.getItem(K_DRAWER); } catch { return null; } }
function save(v) { try { localStorage.setItem(K_DRAWER, v ? "open" : "closed"); } catch {} }
const isPhone = () => matchMedia(PHONE).matches;

function build() {
  const stage = document.querySelector(".stage");
  drawer = document.createElement("div");
  drawer.id = "chat-drawer";
  drawer.className = "chat-drawer";
  drawer.innerHTML = `
    <button type="button" id="chat-drawer-handle" class="cd-handle" aria-expanded="false" aria-controls="chat-drawer-panel" aria-label="Open Twitch chat">
      <svg class="cd-chev" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3 5 8l5 5"/></svg>
      <svg class="cd-tw" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M4 3h17v11l-5 5h-4l-3 3H7v-3H4V3zm5 4v6h2V7H9zm5 0v6h2V7h-2z"/></svg>
      <span class="cd-handle-txt">Chat</span>
      <span class="cd-unread" id="chat-drawer-unread" aria-hidden="true" hidden></span>
    </button>
    <aside id="chat-drawer-panel" class="cd-panel" aria-labelledby="cd-title">
      <header class="cd-head">
        <h2 id="cd-title" class="cd-title">Twitch chat</h2>
        <span id="cd-channel" class="cd-channel"></span>
        <button type="button" id="cd-close" class="cd-close" aria-label="Close Twitch chat">×</button>
      </header>
      <div id="cd-log" class="cd-log" role="log" aria-live="polite" aria-relevant="additions" aria-label="Twitch chat messages"></div>
      <button type="button" id="cd-jump" class="cd-jump" hidden>New messages</button>
      <p id="cd-status" class="cd-status" role="status"><span class="cd-dot" aria-hidden="true"></span><span class="cd-status-txt"></span></p>
      <p class="cd-fine">Read-only: F1Dash only reads chat here. It never posts.</p>
    </aside>`;
  stage.append(drawer);
  handle = $("chat-drawer-handle"); panel = $("chat-drawer-panel"); log = $("cd-log");
  statusEl = $("cd-status"); titleCh = $("cd-channel"); jump = $("cd-jump");
  handle.addEventListener("click", () => setOpen(!open, { user: true }));
  $("cd-close").addEventListener("click", () => setOpen(false, { user: true, focusHandle: true }));
  jump.addEventListener("click", () => { stick = true; scrollEnd(); });
  log.addEventListener("scroll", () => {
    stick = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
    if (stick) { unread = 0; jump.hidden = true; }
  }, { passive: true });
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape" || !open || ev.defaultPrevented) return;
    if (document.querySelector("dialog[open]")) return; // a modal dialog (Playlist) handles its own Escape
    ev.preventDefault();
    setOpen(false, { user: true, focusHandle: true });
  });
}

export function setOpen(v, { user = false, focusHandle = false } = {}) {
  open = !!v;
  if (user) save(open);
  drawer.dataset.open = String(open);
  handle.setAttribute("aria-expanded", String(open));
  panel.inert = !open;
  $("app")?.classList.toggle("drawer-open", open && !isPhone());
  // The shared hub stays connected whether or not the drawer is open; messages keep filling the 150-row buffer.
  missed = nextUnread(missed, { drawerOpen: open });
  if (open) { stick = true; requestAnimationFrame(scrollEnd); }
  renderBadge();
  log.setAttribute("aria-live", open ? "polite" : "off"); // no announcements for messages missed while closed
  if (focusHandle) handle.focus({ preventScroll: true });
}

function scrollEnd() {
  if (!log) return;
  log.scrollTop = log.scrollHeight;
  unread = 0; jump.hidden = true;
}

function renderBadge() {
  const b = $("chat-drawer-unread");
  if (!b || !handle) return;
  const txt = open ? "" : unreadBadge(missed);
  b.textContent = txt;
  b.hidden = !txt;
  handle.setAttribute("aria-label", open ? "Close Twitch chat" : txt ? `Open Twitch chat, ${missed} unread message${missed === 1 ? "" : "s"}` : "Open Twitch chat");
}

function addMessage(m) {
  missed = nextUnread(missed, { drawerOpen: open, message: true });
  if (!open) renderBadge();
  const cmd = parseCommand(m.text);
  const row = document.createElement("p");
  row.className = "cd-msg" + (cmd ? ` cd-cmd cd-cmd-${cmd}` : "");
  const who = document.createElement("span");
  who.className = "cd-name";
  who.textContent = m.name || m.login || "?";
  who.style.color = readableOnDark(nameColor(m.tags, m.login));
  const sep = document.createElement("span");
  sep.className = "cd-sep"; sep.textContent = ": ";
  const text = document.createElement("span");
  text.className = "cd-text";
  text.textContent = cleanText(m.text); // text only, never innerHTML
  row.append(who, sep, text);
  if (cmd) {
    const tag = document.createElement("span");
    tag.className = "cd-tag"; tag.textContent = `!${cmd}`;
    row.append(tag);
  }
  log.append(row);
  while (log.childElementCount > MAX_ROWS) log.firstElementChild.remove();
  if (stick) scrollEnd();
  else { unread++; jump.textContent = `${unread} new message${unread === 1 ? "" : "s"}`; jump.hidden = false; }
}

function showStatus(s) {
  if (!statusEl) return;
  statusEl.dataset.state = s.state;
  statusEl.querySelector(".cd-status-txt").textContent = s.text || "";
  titleCh.textContent = `#${s.channel || savedChannel()}`;
}

function init() {
  if (!document.querySelector(".stage")) return;
  build();
  onTwitchMessage(addMessage);
  onTwitchStatus(showStatus);
  setOpen(defaultOpen(readSaved(), isPhone()));
  matchMedia(PHONE).addEventListener("change", () => {
    $("app")?.classList.toggle("drawer-open", open && !isPhone());
  });
}
if (typeof document !== "undefined") init();
