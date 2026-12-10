// Chat Race (Streamer Mode): the streamer opens a lobby, Twitch chat types !join to get a car, then a simulated race
// runs on a random circuit's map. Chat drives their cars with !push, !save and !pit. Client-side only; read-only chat.
//
//   !join  get a car (lobby only)        !push  push harder: faster, more tyre wear, more mistakes (press again = max)
//   !save  save the car: slower, less wear, fewer mistakes (steps back from push)      !pit  box at the line; the car
//   automatically gets the best tyre for the weather. Push/save stay set until changed or the car pits.
import { auth } from "./auth.js";
import { bridge } from "./bridge.js";
import { streamerOn, onStreamerChange, streamerActive } from "./prefs.js";
import { normalizeChannel, parseAnyCommand, RateLimiter } from "./twitch.js";
import { AutoMode, AUTO_RESULTS_S } from "./auto-mode.js";
import { sharedChat, refreshChannel, onTwitchStatus, onTwitchMessage } from "./twitch-hub.js";
import { RaceSim, SIM_SPEED, MAX_ENTRANTS, MIN_LAPS, MAX_LAPS, assignCar, circleLetters, typicalLapTime, assignHeats, qualiOrder, heatSizes, RACE_FIELD, HEAT_LAPS, advancersFromQuali, botFillTarget, botsToFill, defaultLaps, screenSeconds, TYRE_LABEL } from "./race-sim.js";
import { GameEngine } from "./game-engine.js";

export const DEFAULT_CHANNEL = "thir13n";
const K_CHANNEL = "f1dash-twitch-channel";
const K_COUNTDOWN = "f1dash-game-countdown";
const K_LAPS = "f1dash-game-laps";
const K_HOUSE = "f1dash-game-house";   // auto-join THIR13N (autopilot), on by default
const K_FILL = "f1dash-game-fill24";   // fill the field to 24 with bots at race start, on by default
const K_AUTO = "f1dash-game-auto";     // Auto mode: results -> fresh lobby -> countdown, off by default   // fill the field to 24 with bots at race start, on by default
const COUNTDOWN_DEFAULT = 60, COUNTDOWN_MIN = 15, COUNTDOWN_MAX = 300;
const BOT_NAMES = ["Ada", "Bolt", "Cruz", "Dash", "Echo", "Flux", "Gale", "Hawk"];
// Bot names: the eight names above, then Bot9, Bot10 ... so "Add bots" can fill a lobby up to the 480-driver safety ceiling.
const botName = (i) => (i < BOT_NAMES.length ? BOT_NAMES[i] : String(i + 1));

const store = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, String(v)); } catch {} },
};
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const raceClock = (s) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const onCar = (hex) => {
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.62 ? "#0b0c0e" : "#ffffff";
};

const G = {
  phase: "idle",         // idle | lobby | race | results
  panelOpen: false,
  tracks: null, entry: null, laps: 0, lapsManual: false, lapM: 0, lapTime: 0,
  countdown: Number(store.get(K_COUNTDOWN, COUNTDOWN_DEFAULT)) || COUNTDOWN_DEFAULT, endsAt: 0, cdRunning: false, stage: "race", heats: [], heatIdx: 0, qualiBest: new Map(), heatTimer: 0, heatLeft: 0,
  entrants: new Map(), // login -> { id, name, n, color, bot }
  sim: null, engine: null, evIdx: 0, timers: [], chatStatus: { state: "idle", text: "Not connected" },
  limiter: new RateLimiter(), chat: null, busy: false, notice: "",
  houseOn: store.get(K_HOUSE, "1") !== "0", fillOn: store.get(K_FILL, "1") !== "0", pendingCallouts: [],
  auto: new AutoMode({ enabled: store.get(K_AUTO, "0") === "1" }), autoTimer: 0, lastTrackId: null,
};
if (store.get(K_LAPS, "")) { G.laps = Number(store.get(K_LAPS)) || 0; G.lapsManual = G.laps > 0; }

// ---- UI --------------------------------------------------------------------
let btn, panel, hud, calls, results, help; // help = bare command list (upper left)

function build() {
  const anchor = $("streamer-btn");
  btn = document.createElement("button");
  btn.id = "game-btn"; btn.className = "streamer-btn game-btn"; btn.type = "button"; btn.hidden = true;
  btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-controls", "game-panel");
  btn.title = "Chat Race: viewers join from Twitch chat";
  btn.innerHTML = '<svg class="st-ico" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 14V2.5M3 3h8.5l-1.6 2.6L11.5 8H3"/></svg><span class="st-txt">Race</span>';
  anchor.after(btn);
  const stage = document.querySelector(".stage");
  panel = document.createElement("section");
  panel.id = "game-panel"; panel.className = "game-panel"; panel.hidden = true; panel.setAttribute("aria-label", "Chat Race");
  hud = document.createElement("div");
  hud.id = "game-hud"; hud.className = "game-hud"; hud.hidden = true;
  calls = document.createElement("div");
  calls.id = "game-callouts"; calls.className = "game-callouts"; calls.setAttribute("role", "status"); calls.setAttribute("aria-live", "polite");
  help = document.createElement("ul");
  help.id = "game-cmds"; help.className = "game-cmds"; help.hidden = true;
  help.setAttribute("aria-label", "Chat commands");
  help.innerHTML = ["!join", "!push", "!save", "!pit"].map((c) => `<li>${c}</li>`).join("");
  results = document.createElement("div");
  results.id = "game-results"; results.className = "game-results"; results.hidden = true;
  results.setAttribute("role", "dialog"); results.setAttribute("aria-modal", "false"); results.setAttribute("aria-labelledby", "gr-title");
  stage.append(panel, hud, calls, help, results);
  btn.addEventListener("click", () => { G.panelOpen = !G.panelOpen; if (G.panelOpen && G.phase === "idle") openLobby(); renderAll(); });
  panel.addEventListener("click", onPanelClick);
  panel.addEventListener("change", onPanelChange);
  panel.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target.id === "gm-channel") { ev.preventDefault(); connect(); } });
  results.addEventListener("click", (ev) => {
    const a = ev.target.closest("[data-act]")?.dataset.act;
    if (a === "again") newLobby();
    else if (a === "close") endGame();
    else if (a === "heatnext") nextFromHeatCard();
    else if (a === "autoskip") { if (G.auto.skipResults() === "newLobby") autoNextLobby(); }
  });
}

function renderAll() {
  const show = !!btn && !btn.hidden;
  btn.setAttribute("aria-expanded", String(G.panelOpen && G.phase !== "race"));
  btn.setAttribute("aria-pressed", String(G.phase !== "idle"));
  renderPanel();
  renderHud();
  help.hidden = !show || G.phase === "idle" || G.phase === "results" || G.phase === "heatcard";
  placeCmds();
}

function chatBlock() {
  const ch = store.get(K_CHANNEL, DEFAULT_CHANNEL);
  const st = G.chatStatus;
  const live = st.state === "connected" || st.state === "connecting" || st.state === "reconnecting";
  return `<div class="gm-row gm-chan"><label for="gm-channel">Twitch channel</label>
      <div class="gm-inline"><span class="gm-hash" aria-hidden="true">#</span><input id="gm-channel" type="text" value="${esc(ch)}" autocomplete="off" autocapitalize="none" spellcheck="false" inputmode="text" enterkeyhint="go" maxlength="40" />
      <button type="button" data-act="${live ? "disconnect" : "connect"}" class="gm-btn">${live ? "Disconnect" : "Connect"}</button></div>
      <p class="gm-status st-${st.state}" role="status" aria-live="polite"><span class="gm-dot" aria-hidden="true"></span>${esc(st.text)}</p>
      <p class="gm-fine">Read-only: the game only reads chat. It never posts.</p></div>`;
}

function renderPanel() {
  const visible = G.panelOpen && !btn.hidden && (G.phase === "idle" || G.phase === "lobby");
  panel.hidden = !visible;
  if (!visible) return;
  const keepFocus = document.activeElement?.id;
  const caret = document.activeElement?.id === "gm-channel" ? document.activeElement.selectionStart : null;
  let h = `<header class="gm-head"><h2>Chat Race</h2><button type="button" class="gm-x" data-act="hide" aria-label="Hide panel">×</button></header>`;
  h += chatBlock();
  if (G.phase === "idle") {
    h += `<div class="gm-row"><button type="button" class="gm-btn gm-primary" data-act="lobby">Open lobby</button></div>`;
  } else {
    const secs = Math.max(0, Math.ceil((G.endsAt - Date.now()) / 1000));
    const n = G.entrants.size;
    const botTarget = botFillTarget(n);
    h += `<div class="gm-row gm-track"><span class="gm-lbl">Track</span><strong id="gm-trackname">${esc(G.entry?.name || "Picking a track…")}</strong>
      <button type="button" class="gm-btn gm-small" data-act="reroll">New track</button></div>`;
    h += `<div class="gm-row gm-steppers">
      <div class="gm-step"><span class="gm-lbl" id="gm-lbl-laps">Laps</span><div class="gm-stepper" role="group" aria-labelledby="gm-lbl-laps"><button type="button" data-act="laps-" aria-label="Fewer laps">−</button><output id="gm-laps">${G.laps}</output><button type="button" data-act="laps+" aria-label="More laps">+</button></div><span class="gm-fine" id="gm-len">about ${mmss(screenSeconds(G.laps, G.lapTime || 90))} on screen</span></div>
      <div class="gm-step"><span class="gm-lbl" id="gm-lbl-cd">Countdown</span><div class="gm-stepper" role="group" aria-labelledby="gm-lbl-cd"><button type="button" data-act="cd-" aria-label="Shorter countdown">−</button><output id="gm-cd-set">${G.countdown}s</output><button type="button" data-act="cd+" aria-label="Longer countdown">+</button></div><span class="gm-fine">default ${COUNTDOWN_DEFAULT}s</span></div>
    </div>`;
    h += G.cdRunning
      ? `<div class="gm-row gm-count"><span class="gm-lbl">Race starts in</span><strong class="gm-clock" id="gm-clock">${mmss(secs)}</strong></div>`
      : `<div class="gm-row gm-count"><span class="gm-lbl">Countdown</span><strong class="gm-clock gm-clock-idle" id="gm-clock">Not started</strong></div>`;
    h += `<div class="gm-row"><span class="gm-lbl">Drivers <span id="gm-n">${n}</span>${n > RACE_FIELD ? ` · ${heatSizes(n).length} qualifying heats, top ${RACE_FIELD} race` : ""}</span><ul class="gm-chips" id="gm-chips" aria-label="Joined drivers">${[...G.entrants.values()].map((e) => `<li style="--car:#${e.color};--on-car:${onCar(e.color)}"${e.house ? ' class="is-house" title="House driver · autopilot"' : ""}><span class="gm-chip-c" aria-hidden="true">${esc(circleLetters(e.name))}</span>${esc(e.name)}${e.house ? '<span class="gm-house-badge" aria-label="House driver">⌂</span>' : ""}</li>`).join("") || '<li class="gm-none">Waiting for chat to type !join</li>'}</ul></div>`;
    h += `<div class="gm-row gm-toggles"><label class="gm-toggle"><input type="checkbox" id="gm-house" data-toggle="house" ${G.houseOn ? "checked" : ""}> Auto-join ${esc(houseName())} (autopilot)</label><label class="gm-toggle"><input type="checkbox" id="gm-fill" data-toggle="fill" ${G.fillOn ? "checked" : ""}> Fill to 24 with bots</label><label class="gm-toggle"><input type="checkbox" id="gm-auto" data-toggle="auto" ${G.auto.enabled ? "checked" : ""}> Auto mode</label>${G.auto.enabled ? '<span class="ga-auto" title="Auto mode is on">AUTO</span>' : ""}</div>`;
    if (G.notice) h += `<p class="gm-notice" role="status">${esc(G.notice)}</p>`;
    h += `<div class="gm-row gm-actions"><button type="button" class="gm-btn gm-primary" data-act="start" ${n < minToStart() ? "disabled" : ""}>Start race</button>${G.cdRunning ? '<button type="button" class="gm-btn" data-act="cdcancel">Cancel countdown</button>' : '<button type="button" class="gm-btn" data-act="cdstart">Start countdown</button>'}<button type="button" class="gm-btn" data-act="bots" ${botTarget > n ? `title="Fill the lobby with bots up to ${botTarget} drivers"` : 'disabled title="Lobby is at the 480-driver safety ceiling"'}>Add bots${botTarget > n ? ` (to ${botTarget})` : ""}</button><button type="button" class="gm-btn" data-act="cancel">Cancel</button></div>`;
  }
  panel.innerHTML = h;
  if (keepFocus) { const el = document.getElementById(keepFocus); if (el) { el.focus({ preventScroll: true }); if (caret != null) try { el.setSelectionRange(caret, caret); } catch {} } }
}

// light updates without rebuilding the panel (keeps focus and caret)
function tickLobby() {
  if (G.phase !== "lobby" || !G.cdRunning) return;
  const secs = Math.max(0, Math.ceil((G.endsAt - Date.now()) / 1000));
  const c = $("gm-clock"); if (c) c.textContent = mmss(secs);
  if (secs <= 0) countdownDone();
}

function renderHud() {
  const show = G.phase === "race" && G.sim;
  hud.hidden = !show;
  if (!show) return;
  const s = G.sim;
  const fc = s.forecast();
  const wx = s.weather;
  const fcTxt = fc ? `${fc.to === "dry" ? "Drying" : fc.to === "wet" ? "Heavy rain" : wx === "wet" ? "Easing" : "Rain"} ${fc.laps <= 1 ? "next lap" : `in ${fc.laps} laps`}` : "";
  const stage = G.stage === "quali" ? `Qualifying Heat ${G.heatIdx + 1} of ${G.heats.length}` : (G.heats.length > 1 ? "Race" : "");
  const key = `${s.leaderLap}|${wx}|${fcTxt}|${stage}|${G.auto.enabled}`;
  const tEl = hud.querySelector(".gh-time");
  if (tEl) tEl.textContent = raceClock(s.t);
  if (hud._key === key) return;
  hud._key = key;
  hud.innerHTML = `${G.auto.enabled ? '<span class="ga-auto gh-auto" title="Auto mode is on">AUTO</span>' : ""}${stage ? `<div class="gh-stage${G.stage === "quali" ? " is-quali" : ""}">${esc(stage)}${G.stage === "quali" ? '<small>Commands off</small>' : ""}</div>` : ""}<div class="gh-lap"><span class="gh-k">LAP</span><strong>${Math.min(s.leaderLap, s.laps)}</strong><span class="gh-of">/ ${s.laps}</span></div>
    <div class="gh-track">${esc(G.entry?.name || "")}</div>
    <div class="gh-wx wx-${wx}" role="img" aria-label="Track is ${wx}${fcTxt ? `. Forecast: ${esc(fcTxt)}` : ""}"><span class="gh-wxi" aria-hidden="true"></span><span class="gh-wxn">${wx.toUpperCase()}</span>${fc ? `<span class="gh-fc fc-${fc.to}"><span aria-hidden="true">→</span> ${fc.to.toUpperCase()} · ${fc.laps <= 1 ? "NEXT LAP" : `${fc.laps} LAPS`}</span>` : ""}</div>
    <div class="gh-time">${raceClock(s.t)}</div>
    <button type="button" class="gm-btn gm-small gh-end" data-act="endrace">End race</button>`;
  placeCmds();
}

const CALL_KINDS = new Set(["spin", "dnf", "wide", "lockup", "pit", "forecast", "weather", "winner", "boost", "overtake", "passed", "stage"]);
function callout(ev) {
  if (!CALL_KINDS.has(ev.kind)) return;
  const li = document.createElement("p");
  li.className = `gc gc-${ev.kind}`;
  li.textContent = ev.text;
  calls.append(li);
  while (calls.children.length > 4) calls.firstElementChild.remove();
  const life = ev.kind === "forecast" || ev.kind === "weather" || ev.kind === "winner" ? 6500 : ev.kind === "stage" ? 8000 : 3600;
  setTimeout(() => li.remove(), life);
}

// ---- results ---------------------------------------------------------------
function showResults() {
  const r = G.sim.results();
  const podium = r.slice(0, 3);
  const order = [podium[1], podium[0], podium[2]].filter(Boolean); // 2nd, 1st, 3rd
  const winner = podium[0];
  const down = (x) => `+${G.sim.laps - x.laps} LAP${G.sim.laps - x.laps === 1 ? "" : "S"}`;
  const fmt = (x) => (x.out ? "OUT" : x.laps < G.sim.laps ? down(x) : x.finished ? raceClock(x.time) : "RUNNING");
  results.innerHTML = `<div class="gr-card">
    <p class="gr-kicker">${esc(G.entry?.name || "")} · ${G.sim.laps} laps</p>
    <h2 id="gr-title" class="gr-title">${winner ? "Winner" : "Race over"}</h2>
    ${winner ? `<div class="gr-win" style="--car:#${winner.color};--on-car:${onCar(winner.color)}"><span class="gr-circle" aria-hidden="true">${esc(circleLetters(winner.name))}</span><strong class="gr-name">${esc(winner.name)}</strong><span class="gr-time">${fmt(winner)}</span></div>` : ""}
    <ol class="gr-podium" aria-label="Podium">${order.map((x) => `<li class="p${x.pos}" style="--car:#${x.color};--on-car:${onCar(x.color)}"><span class="gr-circle sm" aria-hidden="true">${esc(circleLetters(x.name))}</span><span class="gr-pn">${esc(x.name)}</span><span class="gr-block"><b>${x.pos}</b></span></li>`).join("")}</ol>
    <ol class="gr-rest" aria-label="Rest of the field">${r.slice(3).map((x) => `<li><span class="gr-n">${x.pos}</span><span class="gr-who">${esc(x.name)}</span><span class="gr-t">${fmt(x)}</span></li>`).join("")}</ol>
    <div class="gr-actions"><button type="button" class="gm-btn gm-primary" data-act="again">New lobby</button><button type="button" class="gm-btn" data-act="close">Close</button></div>
    ${autoResultsHtml()}
  </div>`;
  results.hidden = false;
  results.querySelector('[data-act="again"]')?.focus({ preventScroll: true });
}

// ---- chat ------------------------------------------------------------------
function onChat(m) {
  const cmd = parseAnyCommand(m.text);
  if (!cmd) return;
  if (isHouseLogin(m.login) && G.entrants.get(houseId())?.house) return; // THIR13N is driven by the autopilot
  if (cmd === "boost" || cmd === "overtake") {
    // Hidden commands: only during a race, only for joined drivers. The boost cooldown (once a minute) is only
    // spent when the boost actually fires.
    if (G.phase !== "race" || !G.sim) return;
    if (cmd === "boost" && !G.limiter.ready(m.login, "boost", Date.now())) return;
    const r = G.sim.command(m.login, cmd);
    if (cmd === "boost" && r === "boost") G.limiter.allow(m.login, "boost", Date.now());
    return;
  }
  if (!G.limiter.allow(m.login, cmd, Date.now())) return;
  if (cmd === "join") return join(m.login, m.name);
  if (G.phase === "race" && G.sim) G.sim.command(m.login, cmd);
}
function join(login, name, bot = false) {
  if (G.phase !== "lobby" || G.entrants.has(login) || G.entrants.size >= MAX_ENTRANTS) return false; // safety ceiling only
  const taken = [...G.entrants.values()];
  const car = assignCar(Math.random, taken);
  G.entrants.set(login, { id: login, name: name || login, n: car.n, color: car.color, bot });
  if (isHouseLogin(login)) syncHouse();
  if (G.panelOpen) renderPanel();
  return true;
}
function connect() {
  const v = ($("gm-channel")?.value ?? store.get(K_CHANNEL, DEFAULT_CHANNEL));
  const ch = normalizeChannel(v);
  if (!ch) { G.chatStatus = { state: "error", text: "Enter a Twitch channel name" }; renderPanel(); return; }
  store.set(K_CHANNEL, ch);
  chat().connect(ch);
}
function chat() {
  G.chat ||= sharedChat("game"); // shared with the chat drawer: one socket for the site
  return G.chat;
}
onTwitchStatus((s) => { G.chatStatus = s; if (G.panelOpen) renderPanel(); });
onTwitchMessage((m) => onChat(m));

// ---- lobby / race flow -----------------------------------------------------
async function pickTrack() {
  G.tracks ||= (await bridge.loadTracks?.()) || [];
  if (!G.tracks.length) return null;
  let e;
  const avoid = G.entry?.id ?? G.lastTrackId;
  do e = G.tracks[Math.floor(Math.random() * G.tracks.length)]; while (G.tracks.length > 1 && e.id === avoid);
  return e;
}
async function showTrack() {
  const e = await pickTrack();
  if (!e || G.phase !== "lobby") return;
  G.entry = e;
  await bridge.showTrack(e);
  const cur = bridge.current();
  const outline = cur.track?.outline || [];
  let len = 0;
  for (let i = 0; i < outline.length; i++) { const a = outline[i], b = outline[(i + 1) % outline.length]; len += Math.hypot(b[0] - a[0], b[1] - a[1]); }
  G.lapM = len || cur.track?.len || 5000;
  G.lapTime = typicalLapTime(G.lapM);
  if (!G.lapsManual) G.laps = defaultLaps(G.lapTime);
  renderPanel();
}

// ---- THIR13N house driver + fill-to-24 ---------------------------------------
/** The house driver's login: the configured Twitch channel (lower case). */
function houseId() { return normalizeChannel(store.get(K_CHANNEL, DEFAULT_CHANNEL)) || DEFAULT_CHANNEL; }
function isHouseLogin(login) { return String(login || "").toLowerCase() === houseId(); }
/** Display name: THIR13N for the default channel, otherwise the channel in capitals. */
function houseName() { return houseId().toUpperCase(); }

function syncHouse() {
  if (G.phase !== "lobby") return;
  const id = houseId();
  // drop a stale house entry (toggle off, or the channel changed)
  for (const [k, e] of G.entrants) if (e.house && (!G.houseOn || k !== id)) G.entrants.delete(k);
  if (!G.houseOn || G.entrants.get(id)?.house) return;
  const existing = G.entrants.get(id);
  if (existing) { existing.house = true; return; } // a viewer with the channel's login already joined: make it the house driver
  if (G.entrants.size >= MAX_ENTRANTS) return;
  const car = assignCar(Math.random, [...G.entrants.values()]);
  // the house driver goes first in the lobby list
  const rest = [...G.entrants];
  G.entrants.clear();
  G.entrants.set(id, { id, name: houseName(), n: car.n, color: car.color, bot: false, house: true });
  for (const [k, e] of rest) G.entrants.set(k, e);
}

/** Add bots until the lobby has RACE_FIELD (24) drivers. Returns how many were added. */
function fillToField() {
  const before = G.entrants.size;
  const need = botsToFill(G.entrants.size);
  for (let i = 0, added = 0; added < need && G.entrants.size < MAX_ENTRANTS && i < 400; i++) {
    const n = botName(i);
    const id = `bot-${n.toLowerCase()}`;
    if (!G.entrants.has(id) && join(id, `Bot${n}`, true)) added++;
  }
  return G.entrants.size - before;
}
function minToStart() { return G.fillOn ? 0 : 2; }

function openLobby() {
  if (G.phase === "race") return;
  G.phase = "lobby";
  G.entrants.clear();
  G.notice = "";
  G.cdRunning = false; // manual: viewers can !join as long as the streamer likes
  G.endsAt = 0;
  G.limiter.reset();
  results.hidden = true;
  syncHouse();
  if (!G.chat || G.chatStatus.state === "idle" || G.chatStatus.state === "error") connect();
  clearInterval(G.tick); G.tick = setInterval(tickLobby, 250);
  renderAll();
  showTrack();
}
function startCountdown() {
  if (G.phase !== "lobby" || G.cdRunning) return;
  G.cdRunning = true;
  G.endsAt = Date.now() + G.countdown * 1000;
  G.notice = "";
  renderPanel();
}
function cancelCountdown() {
  if (!G.cdRunning) return;
  G.cdRunning = false;
  G.endsAt = 0;
  G.notice = "Countdown cancelled. Viewers can keep joining.";
  renderPanel();
}
function countdownDone() {
  if (G.entrants.size >= minToStart()) startRace();
  else { G.cdRunning = false; G.endsAt = 0; G.notice = "Countdown ended, but fewer than 2 drivers joined. The lobby stays open."; renderPanel(); }
}
function startRace() {
  if (G.phase !== "lobby" || G.entrants.size < minToStart() || !G.entry || !G.lapM) return;
  const cur = bridge.current();
  if (!cur.track?.outline || cur.id !== G.entry.id) { G.notice = "The map changed. Pick the track again."; G.entry = null; showTrack(); return; }
  clearInterval(G.tick);
  G.pendingCallouts = [];
  if (G.fillOn && G.entrants.size < RACE_FIELD) {
    const added = fillToField();
    if (added > 0) G.pendingCallouts.push({ kind: "stage", text: `${added} bot${added === 1 ? "" : "s"} join${added === 1 ? "s" : ""} the grid` });
  }
  const entrants = [...G.entrants.values()];
  if (entrants.length > RACE_FIELD) { startQualifying(entrants); return; }
  G.stage = "race";
  const seed = (Math.random() * 2 ** 32) >>> 0;
  G.sim = new RaceSim({ entrants, lapM: G.lapM, laps: G.laps, seed, lapTime: G.lapTime });
  G.engine = new GameEngine({ sim: G.sim, track: cur.track });
  if (!bridge.start(G.engine, G.entry.name)) { G.sim = G.engine = null; return; }
  G.engine.set_playing(true);
  G.phase = "race"; G.evIdx = 0; G.panelOpen = false; G.notice = "";
  clearInterval(G.tick);
  G.tick = setInterval(raceTick, 200);
  renderAll();
  flushPendingCallouts();
}
function flushPendingCallouts() {
  for (const ev of G.pendingCallouts.splice(0)) callout(ev);
}
// ---- qualifying heats (more than 24 joined) ---------------------------------
const HEAT_CARD_S = 10; // auto-advance between heats

function launchSim(entrants, { laps, qualifying = false, gridOrder = false }) {
  const cur = bridge.current();
  const seed = (Math.random() * 2 ** 32) >>> 0;
  G.sim = new RaceSim({ entrants, lapM: G.lapM, laps, seed, lapTime: G.lapTime, qualifying, gridOrder });
  G.engine = new GameEngine({ sim: G.sim, track: cur.track });
  if (!bridge.start(G.engine, G.entry.name)) { G.sim = G.engine = null; return false; }
  G.engine.set_playing(true);
  G.evIdx = 0;
  G.overSeen = 0;
  clearInterval(G.tick);
  G.tick = setInterval(raceTick, 200);
  return true;
}

function startQualifying(entrants) {
  G.heats = assignHeats(entrants, Math.random);
  G.heatIdx = 0;
  G.qualiBest = new Map();
  G.stage = "quali";
  startHeat();
}

function startHeat() {
  results.hidden = true;
  clearInterval(G.heatTimer);
  G.stage = "quali";
  if (G.engine) bridge.stop(G.engine);
  if (!launchSim(G.heats[G.heatIdx], { laps: HEAT_LAPS, qualifying: true })) return;
  G.phase = "race"; G.panelOpen = false; G.notice = "";
  hud._key = "";
  renderAll();
  callout({ kind: "stage", text: `Qualifying Heat ${G.heatIdx + 1} of ${G.heats.length} · chat commands are off` });
  flushPendingCallouts();
}

function recordHeat() {
  for (const c of G.sim.cars) {
    const prev = G.qualiBest.get(c.id);
    const best = c.bestLapT > 0 && c.lapTimes.length ? c.bestLapT : null;
    if (best && (!prev || best < prev)) G.qualiBest.set(c.id, best);
    else if (!G.qualiBest.has(c.id)) G.qualiBest.set(c.id, null);
  }
}

/** Provisional / final overall qualifying table: [{ id, name, color, letters, best, ranked, pos }]. */
function qualiTable() {
  const all = [...G.entrants.values()].map((e) => ({ id: e.id, name: e.name, color: e.color, best: G.qualiBest.has(e.id) ? G.qualiBest.get(e.id) : null, ran: G.qualiBest.has(e.id) }));
  const done = all.filter((e) => e.ran);
  const pending = all.filter((e) => !e.ran);
  return [...qualiOrder(done), ...pending.map((e) => ({ ...e, ranked: false, pending: true }))].map((e, i) => ({ ...e, pos: i + 1 }));
}

function fmtLap(s) {
  if (!Number.isFinite(s) || s <= 0) return "—";
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(3).padStart(6, "0")}`;
}

function showHeatCard() {
  const last = G.heatIdx >= G.heats.length - 1;
  const table = qualiTable().filter((e) => e.ran);
  const rows = table.slice(0, RACE_FIELD + 6);
  const nAdv = Math.min(RACE_FIELD, table.filter((e) => e.ranked).length);
  const lastTitle = nAdv >= 2 ? `Top ${nAdv} advance!` : nAdv === 1 ? "Only 1 qualifier" : "No qualifiers";
  const nextLabel = last ? (nAdv >= 2 ? "Start race" : "Continue") : "Next heat";
  G.heatLeft = HEAT_CARD_S;
  results.innerHTML = `<div class="gr-card gq-card">
    <p class="gr-kicker">${esc(G.entry?.name || "")} · Qualifying</p>
    <h2 id="gr-title" class="gq-title">${last ? lastTitle : `Heat ${G.heatIdx + 1} of ${G.heats.length} complete`}</h2>
    <p class="gq-sub">${last ? (nAdv >= 2 ? `The main race grid is in qualifying order${nAdv < RACE_FIELD ? ` · reduced field of ${nAdv}` : ""}.` : "A race needs at least 2 drivers with a qualifying lap.") : `Provisional top ${RACE_FIELD} overall (best lap)`}</p>
    <ol class="gq-list" aria-label="Qualifying order">${rows.map((e) => `<li class="${e.pos <= RACE_FIELD ? "adv" : "out"}${e.pos === RACE_FIELD ? " cut" : ""}" style="--car:#${e.color};--on-car:${onCar(e.color)}"><span class="gr-n">${e.pos}</span><span class="gq-dot" aria-hidden="true">${esc(circleLetters(e.name))}</span><span class="gr-who">${esc(e.name)}</span><span class="gr-t">${e.ranked ? fmtLap(e.best) : "No time"}</span></li>`).join("")}</ol>
    <div class="gr-actions"><button type="button" class="gm-btn gm-primary" data-act="heatnext">${nextLabel} <span id="gq-count">(${HEAT_CARD_S})</span></button></div>
  </div>`;
  results.hidden = false;
  clearInterval(G.heatTimer);
  G.heatTimer = setInterval(() => {
    G.heatLeft -= 1;
    const c = document.getElementById("gq-count");
    if (c) c.textContent = `(${Math.max(0, G.heatLeft)})`;
    if (G.heatLeft <= 0) nextFromHeatCard();
  }, 1000);
}

function showNoRace(advancers) {
  clearInterval(G.heatTimer);
  clearInterval(G.tick);
  if (G.engine) bridge.stop(G.engine);
  G.sim = G.engine = null;
  G.stage = "race";
  G.phase = "results";
  hud.hidden = true;
  const one = advancers[0];
  results.innerHTML = `<div class="gr-card">
    <p class="gr-kicker">${esc(G.entry?.name || "")} · Qualifying</p>
    <h2 id="gr-title" class="gr-title">${one ? "Sole qualifier" : "No race"}</h2>
    ${one ? `<div class="gr-win" style="--car:#${one.color};--on-car:${onCar(one.color)}"><span class="gr-circle" aria-hidden="true">${esc(circleLetters(one.name))}</span><strong class="gr-name">${esc(one.name)}</strong><span class="gr-time">${fmtLap(one.best)}</span></div>` : ""}
    <p class="gq-sub">${one ? `${esc(one.name)} is the only driver to set a qualifying lap. A race needs at least 2, so there is no race today.` : "No driver set a qualifying lap, so there is no race today."}</p>
    <div class="gr-actions"><button type="button" class="gm-btn gm-primary" data-act="again">New lobby</button><button type="button" class="gm-btn" data-act="close">Close</button></div>
    ${autoResultsHtml()}
  </div>`;
  results.hidden = false;
  renderAll();
  results.querySelector('[data-act="again"]')?.focus({ preventScroll: true });
}

function nextFromHeatCard() {
  clearInterval(G.heatTimer);
  results.hidden = true;
  if (G.heatIdx < G.heats.length - 1) { G.heatIdx += 1; startHeat(); return; }
  startMainRace();
}

function startMainRace() {
  const table = qualiTable();
  const advancers = advancersFromQuali(table);
  // Only drivers with a qualifying lap advance: a reduced field is fine. Fewer than 2: no race.
  if (advancers.length < 2) { autoOnResults(); showNoRace(advancers); return; }
  const entrants = advancers.map((e) => G.entrants.get(e.id)).filter(Boolean);
  if (G.engine) bridge.stop(G.engine);
  G.stage = "race";
  if (!launchSim(entrants, { laps: G.laps, gridOrder: true })) return;
  G.phase = "race"; G.panelOpen = false;
  hud._key = "";
  renderAll();
  callout({ kind: "stage", text: `Top ${entrants.length} advance! The race is on` });
}

function raceTick() {
  if (G.phase !== "race" || !G.sim) return;
  if (!bridge.active(G.engine)) { endGame(true); return; } // something else (Live, the Playlist, Tracks) took the screen
  while (G.evIdx < G.sim.events.length) callout(G.sim.events[G.evIdx++]);
  renderHud();
  if (G.sim.over && !G.overSeen) {
    G.overSeen = performance.now();
  }
  if (G.overSeen && performance.now() - G.overSeen > 2500) {
    G.overSeen = 0;
    if (G.stage === "quali") {
      recordHeat();
      clearInterval(G.tick);
      G.engine.set_playing(false);
      hud.hidden = true;
      G.phase = "heatcard";
      renderAll();
      showHeatCard();
      return;
    }
    G.phase = "results";
    clearInterval(G.tick);
    G.engine.set_playing(false);
    hud.hidden = true;
    renderAll();
    autoOnResults();
    showResults();
  }
}

// ---- Auto mode ---------------------------------------------------------------
function autoResultsHtml() {
  if (!G.auto.pending) return "";
  return `<div class="ga-next" role="status"><span class="ga-auto">AUTO</span><span id="ga-next-txt">Next race in ${Math.max(0, G.auto.left)}s</span><button type="button" class="gm-btn gm-small" data-act="autoskip">Skip</button></div>`;
}
function stopAutoTimer() { clearInterval(G.autoTimer); G.autoTimer = 0; }
/** Called when a results screen (winner or no-race notice) is shown. */
function autoOnResults() {
  stopAutoTimer();
  G.auto.onResults();
  if (!G.auto.pending) return;
  G.autoTimer = setInterval(() => {
    const act = G.auto.tickResults();
    const txt = document.getElementById("ga-next-txt");
    if (txt) txt.textContent = `Next race in ${Math.max(0, G.auto.left)}s`;
    if (act === "newLobby") autoNextLobby();
  }, 1000);
}
function autoNextLobby() {
  stopAutoTimer();
  if (!G.auto.enabled) return;
  newLobby();            // fresh lobby: clears entrants, THIR13N auto-joins if on, picks a new track (not the last one)
  startCountdown();      // the configured countdown starts by itself
}

function newLobby() {
  stopAutoTimer();
  G.auto.reset();
  clearInterval(G.heatTimer);
  if (G.engine) bridge.stop(G.engine);
  G.sim = G.engine = null;
  G.phase = "idle";
  calls.replaceChildren();
  G.panelOpen = true;
  openLobby();
}
function endGame(external = false) {
  stopAutoTimer();
  G.auto.reset();
  clearInterval(G.tick);
  clearInterval(G.heatTimer);
  if (G.engine && !external) bridge.stop(G.engine);
  G.sim = G.engine = null; if (G.entry) G.lastTrackId = G.entry.id; G.entry = null; G.overSeen = 0;
  G.phase = "idle"; G.panelOpen = false; G.notice = "";
  results.hidden = true;
  calls.replaceChildren();
  hud._key = "";
  renderAll();
}
function shutdown() {
  endGame();
  G.chat?.disconnect();
  G.chatStatus = { state: "idle", text: "Not connected" };
}

function onPanelClick(ev) {
  const a = ev.target.closest("[data-act]")?.dataset.act;
  if (!a) return;
  if (a === "hide") { G.panelOpen = false; renderAll(); }
  else if (a === "connect") connect();
  else if (a === "disconnect") chat().disconnect();
  else if (a === "lobby") openLobby();
  else if (a === "reroll") { G.entry = null; renderPanel(); showTrack(); }
  else if (a === "laps-" || a === "laps+") { G.laps = Math.max(MIN_LAPS, Math.min(MAX_LAPS, G.laps + (a === "laps+" ? 1 : -1) * (G.laps >= 20 ? 2 : 1))); G.lapsManual = true; store.set(K_LAPS, G.laps); renderPanel(); }
  else if (a === "cd-" || a === "cd+") {
    G.countdown = Math.max(COUNTDOWN_MIN, Math.min(COUNTDOWN_MAX, G.countdown + (a === "cd+" ? 15 : -15)));
    store.set(K_COUNTDOWN, G.countdown);
    renderPanel();
  }
  else if (a === "start") startRace();
  else if (a === "cdstart") startCountdown();
  else if (a === "cdcancel") cancelCountdown();
  else if (a === "bots") { const target = botFillTarget(G.entrants.size); for (let i = 0; G.entrants.size < target && i < MAX_ENTRANTS; i++) { const n = botName(i); if (![...G.entrants.keys()].includes(`bot-${n.toLowerCase()}`)) join(`bot-${n.toLowerCase()}`, `Bot${n}`, true); } renderPanel(); }
  else if (a === "cancel") endGame();
}
function onPanelChange(ev) {
  if (ev.target.id === "gm-channel") { const ch = normalizeChannel(ev.target.value); if (ch) { store.set(K_CHANNEL, ch); refreshChannel(); syncHouse(); renderPanel(); } }
  const t = ev.target.dataset?.toggle;
  if (t === "house") { G.houseOn = ev.target.checked; store.set(K_HOUSE, G.houseOn ? "1" : "0"); syncHouse(); renderPanel(); }
  else if (t === "fill") { G.fillOn = ev.target.checked; store.set(K_FILL, G.fillOn ? "1" : "0"); renderPanel(); }
  else if (t === "auto") {
    G.auto.setEnabled(ev.target.checked, { phase: G.phase, cdRunning: G.cdRunning });
    store.set(K_AUTO, G.auto.enabled ? "1" : "0");
    if (!G.auto.enabled) stopAutoTimer();
    else if (G.phase === "lobby" && !G.cdRunning) startCountdown();
    else if (G.phase === "results" && G.auto.pending) { autoOnResults(); if (!results.querySelector(".ga-next")) results.querySelector(".gr-card")?.insertAdjacentHTML("beforeend", autoResultsHtml()); }
    else if (!G.auto.enabled) results.querySelector(".ga-next")?.remove();
    renderAll();
  }
}

/** Keep the bare command list just under the upper-left 3D toggle, and under the HUD if the HUD reaches over it. */
function placeCmds() {
  if (!help || help.hidden) return;
  const stage = help.parentElement.getBoundingClientRect();
  let top = 0;
  const tog = document.querySelector(".map-overlay .toggles");
  if (tog && tog.getClientRects().length) top = Math.max(top, tog.getBoundingClientRect().bottom - stage.top + 6);
  help.style.top = `${Math.round(top)}px`;
  if (!hud.hidden && hud.getClientRects().length) {
    const r = help.getBoundingClientRect(), h = hud.getBoundingClientRect();
    if (r.left < h.right && r.right > h.left && r.top < h.bottom + 6) help.style.top = `${Math.round(h.bottom - stage.top + 6)}px`;
  }
}

// ---- wiring ----------------------------------------------------------------
function sync() {
  const on = streamerActive(streamerOn(), auth.user);
  btn.hidden = !on;
  if (!on && G.phase !== "idle") shutdown();
  else if (!on) { G.chat?.disconnect(); G.panelOpen = false; }
  renderAll();
}
build();
hud.addEventListener("click", (ev) => { if (ev.target.closest('[data-act="endrace"]')) endGame(); });
onStreamerChange(sync);
auth.onChange(sync);
sync();

// test hook: ?gametest=1 exposes a mock chat feed and the sim (never active in normal use)
if (new URLSearchParams(location.search).has("gametest")) {
  globalThis.__f1game = {
    say: (login, text, name) => onChat({ login, name: name || login, text }),
    state: () => ({ phase: G.phase, stage: G.stage, heatIdx: G.heatIdx, heats: G.heats.map((h) => h.length), entrants: [...G.entrants.keys()], laps: G.laps, track: G.entry?.name, chat: G.chatStatus, cars: G.sim ? G.sim.cars.length : 0, grid: G.sim ? G.sim.cars.map((c) => c.id) : [] }),
    sim: () => G.sim, engine: () => G.engine, G,
    setSpeed: (v) => G.engine?.set_speed(v), showHeatCard: () => showHeatCard(),
    setAutoResultsS: (v) => { G.auto.resultsS = v; },
    startNow: () => startRace(),
    SIM_SPEED, TYRE_LABEL,
  };
}
