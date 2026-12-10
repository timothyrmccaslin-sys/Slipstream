import init, { Engine } from "./wasm/f1dash_core.js";
import { TrackView } from "./trackview.js";
import { Doppler, lapPace } from "./doppler.js";
import { bridge } from "./bridge.js";
import { LiveFeed, LiveEngine, Geo, trackFromOutline, merge as mergeState, SIM, RELAY } from "./live.js";
import { timingKind, boardFromTiming, boardFromLaps, raceGapsFromTiming, fmtLapTime, parseLapStr } from "./timingboard.js";
import { primeStandings, champState, champFor, sessionKind, hasFastestLapPoint, fmtPts } from "./standings.js";
import { init as initChat, setOpen as setChatOpen } from "./chat.js";
import { setControls as setMusicControls, setVisualizer as setMusicVisualizer, setVizParts as setMusicVizParts, defaultViz, migrateViz, bindVizPanel, bindVizPanelUi, syncVizPanel } from "./music.js";
import { QualityGovernor, renderDpr, loadQualityMode, saveQualityMode, QUALITY_MODES } from "./quality.js";
import { loadManifest, onAir, fetchSchedule, nextAfter, describe as describeOffair } from "./offair.js";
import { attachCorners, cornersFromMv, hideTurnLabels } from "./turns.js";
import { PLAYLIST_URL, normalize as normalizePlaylist, packFromEntry, render as renderPlaylist } from "./playlist.js";
import * as Q from "./queue.js";
import { TRACKS_URL, normalize as normalizeTracks, filter as filterTracks, trackPack, render as renderTracks } from "./tracks.js";
import { loadWireframe, wireframeOn, onWireframeChange, loadAutoLive, autoLiveOn, shouldAutoEnter } from "./prefs.js";

const COMPACT_MQ = "(max-width: 600px), (max-width: 1100px) and (max-aspect-ratio: 3/5)";
const isCompact = () => window.matchMedia(COMPACT_MQ).matches;


const PACKS = [
  { id: "silverstone_2024_race", circuitKey: 2, label: "2024 British Grand Prix", url: "./data/silverstone_2024_race.json", scenery: "./data/silverstone_scenery.json",
    meta: "./data/drivers_meta.json", weather: "./data/weather.json" },
  // ?track=yas previews Yas Marina (2025 Abu Dhabi race replay) with the same scenery, 3D and overlays
  { id: "yas_marina_2025_race", alias: "yas", circuitKey: 70, label: "2025 Abu Dhabi Grand Prix", url: "./data/yas_marina_2025_race.json", scenery: "./data/yas_marina_scenery.json",
    meta: "./data/drivers_meta_yas_2025.json", weather: "./data/weather_yas_2025.json" },
];
const TRACK_PARAM = new URLSearchParams(location.search).get("track");
const CAMSPAN = Number(new URLSearchParams(location.search).get("camspan") || 0);
// ?look=x,y,span pins the camera to a world point (screenshot / debug).
const LOOK = (new URLSearchParams(location.search).get("look") || "").split(",").map(Number);

const SPEEDS = [0.25, 0.5, 1, 2, 4, 8, 16];

const $ = (id) => document.getElementById(id);

const state = {
  engine: null,
  drivers: [],
  driverByN: new Map(),
  track: null,
  scenery: null,
  trackView: null,
  tilt3d: true,
  laps: new Map(),
  inset: [0, 0],
  session: null,
  view: "track", // track | circle
  layers: { performance: false, doppler: false, chat: false, musicControls: false, visualizer: false, turns: true, viz: defaultViz() },
  circleHits: [],
  lastScene: null,
  raf: 0,
  lastTs: 0,
  frames: 0,
  fpsT: 0,
  fps: 0,
  perfT: 0,
  perfN: 0,
  perfWorst: 0,
  prevTs: 0,
};
// ?fps only exposes the debug hook (window.__f1dash); the FPS counter itself is the Performance layer
const DEBUG = new URLSearchParams(location.search).has("fps");
let doppler = null;

function contrastText(hex) {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return l > 0.62 ? "#111218" : "#ffffff";
}

function fmtGap(seconds, down, isLeader) {
  if (down > 0) return `+${down} LAP${down > 1 ? "S" : ""}`;
  if (isLeader) return "—";
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds >= 60) {
    const m = Math.floor(seconds / 60);
    const rem = (seconds - m * 60).toFixed(3).padStart(6, "0");
    return `+${m}:${rem}`;
  }
  return `+${seconds.toFixed(3)}`;
}

function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function drawCircle(ctx, canvas, scene) {
  const w = canvas.width, h = canvas.height;
  // fit the ring into the area to the right of the drivers column (same inset as the track view)
  const k = w / Math.max(1, canvas.getBoundingClientRect().width);
  const left = (state.inset[0] || 0) * k;
  const aw = Math.max(80, w - left), ah = Math.max(80, h - (state.inset[1] || 0) * k);
  const cx = left + aw / 2, cy = ah / 2 + 8;
  const R = Math.min(aw, ah) * 0.34;
  state.circleHits = [];
  const tlap = state.engine.t_lap_ref();
  const pit = JSON.parse(state.engine.pit_loss_json());

  // ring
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(42,49,66,1)";
  ctx.lineWidth = 22;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(197,204,216,0.35)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // S/F at 12 o'clock
  ctx.beginPath();
  ctx.moveTo(cx, cy - R - 18);
  ctx.lineTo(cx, cy - R + 18);
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = "rgba(230,234,240,0.85)";
  ctx.font = "700 11px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("S/F", cx, cy - R - 26);

  // sector marks if we want (optional ticks every 10s)
  const nTicks = Math.max(6, Math.round(tlap / 10));
  for (let i = 1; i < nTicks; i++) {
    const a = -Math.PI / 2 + (Math.PI * 2 * i) / nTicks;
    const x0 = cx + Math.cos(a) * (R - 14);
    const y0 = cy + Math.sin(a) * (R - 14);
    const x1 = cx + Math.cos(a) * (R + 14);
    const y1 = cy + Math.sin(a) * (R + 14);
    ctx.beginPath();
    ctx.moveTo(x0, y0); ctx.lineTo(x1, y1);
    ctx.strokeStyle = "rgba(255,255,255,0.18)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  const circ = scene.circle || {};
  const sel = state.engine.selected() || scene.cars.find((c) => c.pos === 1)?.n;
  // pit window arc (from win0 / selected angle back to win1)
  if (sel && Number.isFinite(circ.win0) && Number.isFinite(circ.win1)) {
    drawArc(ctx, cx, cy, R, circ.win0, circ.win1, "#5ee2a8", 8);
    // marks
    markAngle(ctx, cx, cy, R, circ.win1, "#5ee2a8", "PIT");
    markAngle(ctx, cx, cy, R, circ.vsc, "#f0d24a", "VSC");
    markAngle(ctx, cx, cy, R, circ.sc, "#f0d24a", "SC", true);
  }

  const inWin = new Set(circ.inWindow || []);
  const cars = (Array.isArray(scene.cars) ? scene.cars : [...scene.cars]).toSorted((a, b) => b.pos - a.pos);
  for (const c of cars) {
    const d = state.driverByN.get(c.n);
    if (!d) continue;
    const a = -Math.PI / 2 + (Math.PI * 2 * (c.tThru / tlap));
    const x = cx + Math.cos(a) * R;
    const y = cy + Math.sin(a) * R;
    const selected = c.n === sel;
    const r = selected ? 13 : 10;
    state.circleHits.push({ n: c.n, x: x / k, y: y / k, r: Math.max(r + 6, 16) });
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = `#${d.color}`;
    ctx.fill();
    if (selected) {
      ctx.lineWidth = 2.5; ctx.strokeStyle = "#fff"; ctx.stroke();
    } else if (inWin.has(c.n)) {
      ctx.lineWidth = 2.5; ctx.strokeStyle = "#5ee2a8"; ctx.stroke();
    }
    ctx.fillStyle = contrastText(d.color);
    ctx.font = `700 ${selected ? 10 : 9}px "Saira Condensed", "Arial Narrow", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(d.tla, x, y + 0.5);
    if (c.down > 0) {
      ctx.fillStyle = "rgba(200,205,215,0.9)";
      ctx.font = "600 9px sans-serif";
      ctx.fillText(`+${c.down}`, x, y - r - 7);
    }
  }

  // center readout
  const dsel = scene.cars.find((c) => c.n === sel);
  if (dsel) {
    const drv = state.driverByN.get(dsel.n);
    ctx.fillStyle = "#e9ecf3";
    ctx.font = '700 28px "Saira Condensed", "Arial Narrow", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(drv?.tla || "", cx, cy - 16);
    ctx.fillStyle = "#8b93a7";
    ctx.font = "12px sans-serif";
    ctx.fillText(`P${dsel.pos}  ·  lap ${dsel.lap}`, cx, cy + 10);
    const loss = `If they pit now: −${pit.green.toFixed(1)}s`;
    ctx.fillText(loss, cx, cy + 28);
  }
}

function drawArc(ctx, cx, cy, R, a0, a1, color, width) {
  ctx.beginPath();
  // window is behind the driver (clockwise or shorter backward)
  ctx.arc(cx, cy, R, a0, a1, true);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function markAngle(ctx, cx, cy, R, a, color, label, striped = false) {
  const x0 = cx + Math.cos(a) * (R - 16);
  const y0 = cy + Math.sin(a) * (R - 16);
  const x1 = cx + Math.cos(a) * (R + 20);
  const y1 = cy + Math.sin(a) * (R + 20);
  ctx.beginPath();
  ctx.moveTo(x0, y0); ctx.lineTo(x1, y1);
  if (striped) {
    ctx.setLineDash([4, 3]);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.setLineDash([]);
  const lx = cx + Math.cos(a) * (R + 30);
  const ly = cy + Math.sin(a) * (R + 30);
  ctx.fillStyle = color;
  ctx.font = "700 10px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(label, lx, ly);
}

function render() {
  const canvas = $("map");
  const scene = state.lastScene;
  const track = state.track;
  if (!scene || !track) return;
  const ctx = canvas.getContext("2d");
  const rect = canvas.getBoundingClientRect();
  const dpr = renderDpr({ native: window.devicePixelRatio, cssW: rect.width, cssH: rect.height, mode: quality.mode, scale: quality.gov.scale });
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.clearRect(0, 0, w, h);
  if (state.view === "circle") {
    syncMapStack(w, h, false);
    hideTurnLabels();
    drawCircle(ctx, canvas, scene);
  } else {
    if (!state.trackView) {
      state.trackView = new TrackView(track, state.scenery);
      updateInset();
      state.trackView.setTilted(state.tilt3d);
    }
    syncMapStack(w, h, !!state.trackView.gls);
    state.trackView.draw(ctx, canvas, scene, {
      driverByN: state.driverByN,
      selected: state.engine.selected(),
      contrastText,
      turns: state.layers.turns,
      view: state.view,
    });
  }
}

/** Keep the WebGL scene and car overlays the same backing size as the 2D map.
 *  Hidden in the circle view, or when WebGL is unavailable. */
function syncMapStack(w, h, on) {
  for (const id of ["map-gl", "map-labels"]) {
    const el = $(id);
    if (!el) continue;
    el.hidden = !on;
    if (on && (el.width !== w || el.height !== h)) { el.width = w; el.height = h; }
  }
  // The hologram canvas is only created/sized when wireframe cars are on,
  // so the default dots cost nothing extra on the GPU.
  const cars = $("map-cars");
  if (cars) {
    const carsOn = on && wireframeOn();
    cars.hidden = !carsOn;
    if (carsOn && (cars.width !== w || cars.height !== h)) { cars.width = w; cars.height = h; }
  }
}

const CARD_STRIDE = 36.4; // fallback px; measured after first layout (~2.27rem)

const tower = {
  ready: false,
  cards: new Map(),
  order: [],
  stride: CARD_STRIDE,
  lastT: 0,
  reduced: false,
};

function prefersReducedMotion() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

function ypos(slot) {
  return slot * tower.stride;
}

function currentY(el, fallback) {
  const tr = getComputedStyle(el).transform;
  if (!tr || tr === "none") return fallback;
  try {
    return new DOMMatrixReadOnly(tr).f;
  } catch {
    return fallback;
  }
}

function cancelAnims(el) {
  for (const a of el.getAnimations()) a.cancel();
}

function measureStride() {
  const li = $("standings")?.querySelector(".card");
  if (!li) return;
  const styles = getComputedStyle(document.documentElement);
  const gap = parseFloat(styles.fontSize) * 0.22 || 4;
  const h = li.getBoundingClientRect().height;
  if (h > 8) tower.stride = h + gap;
  $("standings").style.height = `${tower.cards.size * tower.stride + 6}px`;
}

const COUNTRY2 = { NED: "NL", USA: "US", AUS: "AU", GBR: "GB", FRA: "FR", MEX: "MX", ESP: "ES", MON: "MC", CAN: "CA", DEN: "DK", JPN: "JP", THA: "TH", CHN: "CN", GER: "DE", FIN: "FI", ITA: "IT", BRA: "BR", AUT: "AT", SUI: "CH", POL: "PL", NZL: "NZ", ARG: "AR", BEL: "BE", RUS: "RU", SWE: "SE", IND: "IN", IDN: "ID", UAE: "AE" };
const TEAM_SHORT = { "Red Bull Racing": "RBR", Mercedes: "MER", Ferrari: "FER", McLaren: "MCL", "Aston Martin": "AMR", Alpine: "ALP", Williams: "WIL", RB: "RB", "Kick Sauber": "SAU", "Haas F1 Team": "HAAS" };
let regionNames = null;
function countryOf(cc) {
  const a2 = COUNTRY2[cc];
  if (!a2) return { flag: "", name: cc || "" };
  const flag = String.fromCodePoint(...[...a2].map((ch) => 0x1f1a5 + ch.charCodeAt(0)));
  try {
    regionNames ||= new Intl.DisplayNames(["en"], { type: "region" });
    return { flag, name: regionNames.of(a2) || cc };
  } catch {
    return { flag, name: cc };
  }
}
/** Local headshot path from drivers_meta.json, or empty for the initials fallback. */
function photoUrl(d) {
  return d?.photo || "";
}
function initials(d) {
  return ((d.first?.[0] || "") + (d.last?.[0] || "")).toUpperCase() || d.tla.slice(0, 2);
}
/** Text colour that reads on a car-coloured fill (CSS contrast-color() upgrades this where supported). */
function onCarColor(hex) {
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.62 ? "#0b0c0e" : "#ffffff";
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function ensureCards() {
  if (tower.ready || !state.drivers.length) return;
  const ol = $("standings");
  const drivers = (Array.isArray(state.drivers) ? state.drivers : [...state.drivers]).toSorted((a, b) => a.n - b.n);
  const frag = document.createDocumentFragment();
  for (const d of drivers) {
    const li = document.createElement("li");
    li.className = "card";
    li.dataset.n = String(d.n);
    li.style.setProperty("--car", `#${d.color}`);
    li.style.setProperty("--on-car", onCarColor(d.color));
    if (d.game) li.classList.add("is-game");
    const src = photoUrl(d);
    li.innerHTML = `<div class="c-strip">
        <span class="tla">${esc(d.tla)}</span>${d.house ? '<span class="gm-house-badge" title="House driver · autopilot" aria-label="House driver">⌂</span>' : ""}
        <span class="c-lap">LAP <span class="lapn">–</span></span>
        <span class="tyre" hidden></span>
        <span class="badge" hidden></span>
        <span class="c-tab"><span class="pos">–</span></span>
      </div>
      <div class="c-body">
        <div class="c-time">
          <span class="c-lbl">Interval</span>
          <span class="intv">—</span>
          <span class="c-sub"><span class="c-sublbl">To leader</span> <span class="gap">—</span></span>
        </div>
        <div class="c-photo">${d.game
          ? `<span class="c-ini gm-circle" aria-hidden="true">${esc(d.letters)}</span>`
          : `<span class="c-ini">${esc(initials(d))}</span>${src ? `<img alt="" decoding="async" loading="lazy" src="${esc(src)}">` : ""}`}</div>
        <div class="c-id"><span class="num">${d.n}</span>${d.game ? '<span class="gm-line"></span>' : `<span class="team">${esc(d.team || "")}</span>`}</div>
      </div>`;
    const img = li.querySelector("img");
    if (img) img.addEventListener("error", () => img.remove());
    frag.append(li);
    tower.cards.set(d.n, { el: li, slot: -1, shownPos: 0 });
  }
  ol.replaceChildren(frag);
  tower.ready = true;
  tower.reduced = prefersReducedMotion();
  try {
    window.matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", (e) => {
      tower.reduced = e.matches;
    });
  } catch { /* older Safari */ }
  measureStride();
}

function stableCars(scene) {
  return (Array.isArray(scene.cars) ? scene.cars : [...scene.cars]).toSorted((a, b) => {
    const da = a.sdown ?? a.down;
    const db = b.sdown ?? b.down;
    if (da !== db) return da - db;
    const pa = a.spos || a.pos;
    const pb = b.spos || b.pos;
    if (pa !== pb) return pa - pb;
    return a.n - b.n;
  });
}

function setText(el, s) {
  if (el && el.textContent !== s) el.textContent = s;
}

const GM_MODE = { push: "PUSH", save: "SAVE" };
/** One-line game status for a leaderboard row: push/save, tyre wear, pit stops. Only touches the DOM when it changes. */
function gameLineHtml(g) {
  if (!g) return "";
  if (g.out) return '<span class="gm-mode m-out">OUT</span>';
  const bits = [];
  if (g.pitting) bits.push('<span class="gm-mode m-pit">IN PIT</span>');
  else if (g.pitReq) bits.push('<span class="gm-mode m-pit">BOX</span>');
  else if (GM_MODE[g.mode]) bits.push(`<span class="gm-mode m-${g.mode}">${GM_MODE[g.mode]}</span>`);
  bits.push(`<span class="gm-wear w-${g.wear >= 80 ? "hi" : g.wear >= 55 ? "mid" : "lo"}" title="Tyre wear">${g.wear}%</span>`);
  bits.push(`<span class="gm-pits" title="Pit stops">${g.pits} PIT</span>`);
  return bits.join("");
}
function updateGameLine(el, g) {
  if (!el) return;
  const html = gameLineHtml(g);
  if (el._html !== html) { el._html = html; el.innerHTML = html; }
}
function updateCardContent(c) {
  const rec = tower.cards.get(c.n);
  if (!rec) return;
  const el = rec.el;
  const d = state.driverByN.get(c.n);
  const leader = (c.spos || c.pos) === 1 && (c.sdown || c.down) === 0;
  const selected = state.engine.selected() === c.n;
  el.classList.toggle("leader", leader);
  el.classList.toggle("on", selected);
  const tyre = state.engine.tyre_at(c.n);
  const tyreEl = el.querySelector(".tyre");
  if (tyreEl) {
    if (tyre) {
      tyreEl.hidden = false;
      tyreEl.textContent = tyre[0];
      tyreEl.className = `tyre ${tyre}`;
    } else {
      tyreEl.hidden = true;
    }
  }
  if (d?.game) updateGameLine(el.querySelector(".gm-line"), state.engine.info?.(c.n));
  const badge = el.querySelector(".badge");
  const kind0 = state.lastScene?.kind || displayKind(state.lastScene);
  const down = (kind0 === "practice" || kind0 === "quali") ? 0 : (c.sdown ?? c.down);
  if (badge) {
    if (c.qOut) {
      badge.hidden = false;
      badge.textContent = `OUT ${c.qOut}`;
      badge.classList.add("out");
    } else if (down > 0) {
      badge.hidden = false;
      badge.textContent = `+${down}`;
      badge.classList.remove("out");
    } else {
      badge.hidden = true;
      badge.textContent = "";
      badge.classList.remove("out");
    }
  }
  const intv = el.querySelector(".intv");
  const gap = el.querySelector(".gap");
  const lblI = el.querySelector(".c-lbl");
  const sub = el.querySelector(".c-sub");
  const subLbl = el.querySelector(".c-sublbl");
  const lapEl = el.querySelector(".lapn");
  const kind = state.lastScene?.kind || displayKind(state.lastScene);
  const board = kind === "practice" || kind === "quali";
  const perCar = board || (state.lastScene && state.lastScene.race === false);
  const lapNow = String((perCar ? c.lap : state.lastScene?.lap) || "–");
  if (lapEl && lapEl.textContent !== lapNow) lapEl.textContent = lapNow;
  if (board) {
    const best = c.bestStr || (Number.isFinite(c.bestS) ? fmtLapTime(c.bestS) : "—");
    setText(intv, best);
    intv?.classList.add("is-time");
    if (kind === "practice") {
      if (lblI) setText(lblI, leader ? "Fastest" : "Best lap");
      if (subLbl) setText(subLbl, "Gap to P1");
    } else {
      if (lblI) setText(lblI, leader ? "Pole" : (c.qLabel || "Best"));
      if (subLbl) setText(subLbl, "Gap to pole");
    }
    setText(gap, leader ? "" : fmtGap(c.dispGapS, 0, false));
    if (sub) sub.style.visibility = leader ? "hidden" : "";
  } else {
    intv?.classList.remove("is-time");
    setText(intv, leader ? "LEADER" : fmtGap(c.intS, 0, false));
    setText(gap, leader ? "" : fmtGap(c.gapS, down, false));
    if (lblI) setText(lblI, leader ? "Race lead" : "Interval");
    if (subLbl) setText(subLbl, "To leader");
    if (sub) sub.style.visibility = leader ? "hidden" : "";
  }
  if (!el.getAnimations().length) {
    rec.shownPos = c.spos || c.pos;
    const posEl = el.querySelector(".pos");
    if (posEl) posEl.textContent = rec.shownPos || "–";
  }
}

function animDuration(speed) {
  if (tower.reduced) return 0;
  const base = 600;
  return Math.max(150, Math.round(base / Math.sqrt(Math.max(1, speed))));
}

function snapOrder(cars) {
  tower.order = cars.map((c) => c.n);
  $("standings").style.height = `${cars.length * tower.stride + 6}px`;
  cars.forEach((c, i) => {
    const rec = tower.cards.get(c.n);
    if (!rec) return;
    cancelAnims(rec.el);
    rec.slot = i;
    rec.shownPos = c.spos || c.pos;
    rec.el.style.transform = `translate3d(0, ${ypos(i)}px, 0)`;
    rec.el.style.zIndex = 2;
    rec.el.classList.remove("pop", "bump", "drop", "fill", "flash");
    const posEl = rec.el.querySelector(".pos");
    if (posEl) posEl.textContent = rec.shownPos || "–";
  });
}

function classifyMoves(oldOrder, newOrder, byN) {
  const oldSlot = new Map(oldOrder.map((n, i) => [n, i]));
  const newSlot = new Map(newOrder.map((n, i) => [n, i]));
  const roles = new Map();
  const losers = [];
  const gainers = [];
  for (const n of newOrder) {
    const o = oldSlot.get(n);
    const v = newSlot.get(n);
    if (o == null || v == null || o === v) {
      roles.set(n, { role: "stay", old: v ?? 0, new: v ?? 0 });
      continue;
    }
    if (v < o) gainers.push({ n, o, v, gain: o - v });
    else losers.push({ n, o, v, drop: v - o });
  }
  const bigLosers = new Set();
  for (const L of losers) {
    const c = byN.get(L.n);
    if (L.drop >= 2 || c?.fall || c?.pit) {
      bigLosers.add(L.n);
      roles.set(L.n, { role: "drop", old: L.o, new: L.v });
    } else {
      roles.set(L.n, { role: "bump", old: L.o, new: L.v });
    }
  }
  for (const G of gainers) {
    const passed = oldOrder.slice(G.v, G.o);
    const fill = passed.length > 0 && passed.every((n) => {
      const c = byN.get(n);
      return bigLosers.has(n) || c?.fall || c?.pit;
    });
    roles.set(G.n, { role: fill ? "fill" : "overtake", old: G.o, new: G.v, passed });
  }
  return roles;
}

function tickPos(rec, oldPos, newPos, anim, dur) {
  if (oldPos === newPos) return;
  const t0 = performance.now();
  const step = () => {
    if (anim.playState !== "running" && anim.playState !== "pending") return;
    const p = Math.min(1, (performance.now() - t0) / dur);
    const eased = p < 0.18 ? 0 : Math.min(1, (p - 0.18) / 0.7);
    const shown = Math.round(oldPos + (newPos - oldPos) * eased);
    rec.shownPos = shown;
    const posEl = rec.el.querySelector(".pos");
    if (posEl) posEl.textContent = shown || "–";
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function animateOvertake(rec, fromY, toY, oldPos, newPos, dur) {
  const el = rec.el;
  el.classList.add("pop");
  el.style.zIndex = 40;
  const peak = toY - 5;
  const anim = el.animate(
    [
      { offset: 0, transform: `translate3d(0, ${fromY}px, 0) scale(1) rotate(0deg)` },
      { offset: 0.15, transform: `translate3d(6px, ${fromY}px, 0) scale(1.08) rotate(-1.7deg)` },
      { offset: 0.7, transform: `translate3d(5px, ${peak}px, 0) scale(1.07) rotate(-0.5deg)` },
      { offset: 0.86, transform: `translate3d(0, ${toY + 4}px, 0) scale(1.02) rotate(0.5deg)` },
      { offset: 1, transform: `translate3d(0, ${toY}px, 0) scale(1) rotate(0deg)` },
    ],
    { duration: dur, easing: "linear", fill: "forwards" }
  );
  tickPos(rec, oldPos, newPos, anim, dur);
  anim.finished.then(() => {
    el.style.transform = `translate3d(0, ${toY}px, 0)`;
    el.style.zIndex = 2;
    el.classList.remove("pop");
    el.classList.add("flash");
    rec.shownPos = newPos;
    const posEl = el.querySelector(".pos");
    if (posEl) posEl.textContent = newPos || "–";
    setTimeout(() => el.classList.remove("flash"), 320);
  }).catch(() => {});
}

function animateShift(rec, fromY, toY, oldPos, newPos, dur, kind, knock) {
  const el = rec.el;
  el.classList.add(kind);
  const frames = knock
    ? [
        { offset: 0, transform: `translate3d(0, ${fromY}px, 0) scale(1)` },
        { offset: 0.14, transform: `translate3d(4px, ${fromY + (toY - fromY) * 0.1}px, 0) scale(0.985)` },
        { offset: 1, transform: `translate3d(0, ${toY}px, 0) scale(1)` },
      ]
    : [
        { offset: 0, transform: `translate3d(0, ${fromY}px, 0) scale(${kind === "fill" ? 1.03 : 1})` },
        { offset: 1, transform: `translate3d(0, ${toY}px, 0) scale(1)` },
      ];
  const anim = el.animate(frames, {
    duration: dur,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    fill: "forwards",
  });
  tickPos(rec, oldPos, newPos, anim, dur);
  anim.finished.then(() => {
    el.style.transform = `translate3d(0, ${toY}px, 0)`;
    el.style.zIndex = 2;
    el.classList.remove("bump", "drop", "fill");
    rec.shownPos = newPos;
    const posEl = el.querySelector(".pos");
    if (posEl) posEl.textContent = newPos || "–";
  }).catch(() => {});
}

function playOrder(cars, roles, duration) {
  tower.order = cars.map((c) => c.n);
  $("standings").style.height = `${cars.length * tower.stride + 6}px`;
  let knockN = null;
  let bestGain = 0;
  for (const [n, r] of roles) {
    if (r.role === "overtake" && r.gain == null) r.gain = r.old - r.new;
    if (r.role === "overtake" && (r.old - r.new) >= bestGain) {
      bestGain = r.old - r.new;
      // the card now immediately behind the mover is the one just overtaken
      const behind = cars[r.new + 1];
      knockN = behind ? behind.n : (r.passed && r.passed[0]) || null;
    }
  }
  cars.forEach((c, i) => {
    const rec = tower.cards.get(c.n);
    if (!rec) return;
    const r = roles.get(c.n) || { role: "stay", old: rec.slot < 0 ? i : rec.slot, new: i };
    const fromY = currentY(rec.el, ypos(rec.slot < 0 ? i : rec.slot));
    const toY = ypos(i);
    const oldPos = rec.shownPos || c.spos || c.pos;
    const newPos = c.spos || c.pos;
    rec.slot = i;
    cancelAnims(rec.el);
    rec.el.classList.remove("pop", "bump", "drop", "fill", "flash");
    if (duration <= 0 || Math.abs(fromY - toY) < 0.75) {
      rec.el.style.transform = `translate3d(0, ${toY}px, 0)`;
      rec.el.style.zIndex = 2;
      rec.shownPos = newPos;
      const posEl = rec.el.querySelector(".pos");
      if (posEl) posEl.textContent = newPos || "–";
      return;
    }
    if (r.role === "overtake") {
      animateOvertake(rec, fromY, toY, oldPos, newPos, duration);
    } else if (r.role === "fill") {
      rec.el.style.zIndex = 8;
      animateShift(rec, fromY, toY, oldPos, newPos, duration * 0.85, "fill", false);
    } else if (r.role === "bump") {
      rec.el.style.zIndex = 3;
      animateShift(rec, fromY, toY, oldPos, newPos, duration * 0.9, "bump", c.n === knockN);
    } else if (r.role === "drop") {
      rec.el.style.zIndex = 4;
      animateShift(rec, fromY, toY, oldPos, newPos, Math.round(duration * 1.05), "drop", false);
    } else {
      rec.el.style.zIndex = 2;
      rec.el.style.transform = `translate3d(0, ${toY}px, 0)`;
    }
  });
}

function displayKind(scene) {
  // Always classify the session actually on screen: live TimingData, the
  // off-air pack, or the historical pack — never a leftover latest-session type.
  if (live.mode === "live") {
    const si = live.engine?.S?.SessionInfo || live.lastSnap?.SessionInfo || {};
    return timingKind({ type: si.Type, name: si.Name, sceneRace: scene?.race });
  }
  const s = state.session || {};
  return timingKind({
    type: s.type, name: s.session, session: s.session,
    title: $("session-title")?.textContent || "",
    sceneRace: scene?.race,
  });
}

function enrichScene(scene) {
  if (!scene) return scene;
  const kind = scene.gameQuali ? "quali" : displayKind(scene); // Chat Race qualifying heats use the quali-style board
  scene.kind = kind;
  if (kind !== "practice" && kind !== "quali") {
    for (const c of scene.cars || []) {
      c.bestS = undefined;
      c.bestStr = undefined;
      c.qOut = "";
      c.qLabel = "";
      c.dispGapS = undefined;
    }
    // Live race: prefer F1 TimingData interval / gap (and +n LAP) over estimates.
    if (kind === "race" && live.mode === "live" && live.engine?.S) {
      const board = raceGapsFromTiming(live.engine.S);
      for (const c of scene.cars || []) {
        const b = board.byN.get(c.n);
        if (!b) continue;
        c.spos = b.pos;
        c.sdown = b.down;
        if (Number.isFinite(b.gapS)) c.gapS = b.gapS;
        if (Number.isFinite(b.intS)) c.intS = b.intS;
      }
    }
    return scene;
  }
  if (scene.gameQuali) {
    // best lap and gap to the fastest are already on each car (set by GameEngine)
    for (const c of scene.cars || []) { c.spos = c.pos; c.sdown = 0; c.qOut = ""; c.qLabel = "Best"; }
    return scene;
  }
  let board;
  if (live.mode === "live" && live.engine?.S) board = boardFromTiming(live.engine.S);
  else board = boardFromLaps(state.laps, scene.t, state.drivers, kind);
  for (const c of scene.cars || []) {
    const b = board.byN.get(c.n);
    if (!b) {
      c.spos = 0;
      c.sdown = 0;
      c.bestS = NaN;
      c.bestStr = "—";
      c.qOut = "";
      c.qLabel = "";
      c.dispGapS = NaN;
      continue;
    }
    c.spos = b.pos;
    c.sdown = 0;
    c.bestS = b.bestS;
    c.bestStr = b.bestStr;
    c.qOut = b.qOut || "";
    c.qLabel = b.qLabel || "";
    c.dispGapS = b.gapS;
  }
  return scene;
}

function renderTower(scene) {
  ensureCards();
  if (!tower.ready) return;
  const cars = stableCars(scene);
  for (const c of scene.cars) updateCardContent(c);

  const sig = cars.map((c) => c.n).join(",");
  const t = scene.t;
  const playing = state.engine.playing();
  const speed = state.engine.speed();
  const jumped = !playing || t < tower.lastT - 80 || t - tower.lastT > 900 * Math.max(1, speed);
  const changed = sig !== tower.order.join(",");
  if (!tower.order.length || jumped || tower.reduced) {
    snapOrder(cars);
  } else if (changed) {
    const byN = new Map(cars.map((c) => [c.n, c]));
    const roles = classifyMoves(tower.order, cars.map((c) => c.n), byN);
    playOrder(cars, roles, animDuration(speed));
  }
  tower.lastT = t;
}

// ---- selected-driver card ------------------------------------------------
const spot = { n: 0, shown: "", el: null, q: {}, dismissed: false, sel: 0 };

/** Selection model: the engine's selected driver is the highlight; the card is a separate open/closed flag.
 *  Returns true if the card ends up open. */
function tapDriver(n) {
  const eng = state.engine;
  if (eng.selected() !== n) {            // new driver: select + open
    eng.set_selected(n);
    spot.dismissed = false;
    return true;
  }
  if (spot.dismissed) {                  // same driver, card was closed: reopen
    spot.dismissed = false;
    return true;
  }
  clearSelection();                      // same driver with card open: deselect
  return false;
}
function clearSelection() {
  if (state.engine.selected()) state.engine.set_selected(0);
  spot.dismissed = false;
}
function lastLapOf(n, tMs) {
  const arr = state.laps.get(n);
  if (!arr) return null;
  let best = null;
  for (const l of arr) {
    if (l[1] <= tMs) best = l; else break;
  }
  return best;
}
function splitGap(s) {
  const i = s.lastIndexOf(".");
  return i > 0 ? [s.slice(0, i), s.slice(i)] : [s, ""];
}
function ensureSpot() {
  if (spot.el) return spot.el;
  const el = $("spot");
  el.innerHTML = `<button class="spot-x" type="button" aria-label="Close driver card">×</button>
    <div class="spot-hero">
      <span class="spot-ini"></span>
      <img class="spot-img" alt="" decoding="async" hidden>
      <span class="spot-helm-slot"></span>
      <span class="spot-pos"></span>
      <span class="spot-num"></span>
    </div>
    <div class="spot-times">
      <span class="s-lbl s-biglbl">Gap to leader</span>
      <div class="s-big"><span class="s-int">—</span><span class="s-ms"></span></div>
      <div class="s-row"><span class="s-lbl s-intlbl">Interval</span><span class="s-v s-intv">—</span></div>
      <div class="s-row"><span class="s-lbl">Last lap</span><span class="s-v s-last">—</span></div>
      <div class="s-row s-telrow" hidden><span class="s-lbl">Speed</span><span class="s-v s-tel">—</span></div>
    </div>
    <section class="spot-champ" hidden>
      <h3 class="s-lbl s-champ-lbl">Championship</h3>
      <div class="s-champ-main">
        <span class="s-champ-p">—</span>
        <span class="s-champ-pts"></span>
        <span class="s-champ-delta" hidden></span>
      </div>
      <div class="s-champ-proj" hidden>
        <span class="s-champ-proj-lbl">If ended now</span>
        <span class="s-champ-proj-v"></span>
      </div>
      <div class="s-champ-gaps" hidden>
        <span class="s-champ-ahead"></span>
        <span class="s-champ-behind"></span>
      </div>
    </section>
    <div class="spot-id">
      <div class="s-name"><span class="s-first"></span><span class="s-last-name"></span></div>
      <div class="s-team"><span class="s-emblem"></span><span class="s-teamname"></span><div class="s-ctor" hidden><span class="s-ctor-line"></span><span class="s-ctor-proj" hidden></span></div></div>
      <div class="s-ctry"><span class="s-flag"></span><span class="s-cname"></span></div>
    </div>`;
  const img = el.querySelector(".spot-img");
  img.addEventListener("error", () => { img.hidden = true; });
  img.addEventListener("load", () => { img.hidden = false; });
  el.querySelector(".spot-x").addEventListener("click", () => { spot.dismissed = true; });
  spot.el = el;
  return el;
}
function renderSpot(scene) {
  const el = ensureSpot();
  const n = state.engine.selected();
  const c = n ? scene.cars.find((x) => x.n === n) : null;
  const d = c ? state.driverByN.get(n) : null;
  if (n !== spot.sel) { spot.sel = n; if (!n) spot.dismissed = false; }
  if (!c || !d || spot.dismissed) {
    if (spot.n) {
      spot.n = 0;
      el.classList.remove("open");
      el.setAttribute("aria-hidden", "true");
    }
    return;
  }
  if (spot.n !== n) {
    spot.n = n;
    spot.q = {};
    el.style.setProperty("--car", `#${d.color}`);
    el.style.setProperty("--on-car", onCarColor(d.color));
    el.classList.toggle("is-game", !!d.game);
    el.querySelector(".spot-ini").textContent = d.game ? "" : initials(d);
    const img = el.querySelector(".spot-img");
    const src = d.game ? "" : photoUrl(d);
    img.hidden = true;
    if (src) img.src = src; else img.removeAttribute("src");
    // Chat Race drivers get a racing helmet in their colour instead of a portrait.
    const slot = el.querySelector(".spot-helm-slot");
    slot.replaceChildren();
    if (d.game) {
      const helm = document.getElementById("helmet-tpl")?.content.firstElementChild.cloneNode(true);
      if (helm) {
        helm.style.setProperty("--helmet", `#${d.color}`);
        helm.style.setProperty("--helmet-ink", onCarColor(d.color));
        helm.querySelector(".h-letters").textContent = d.letters;
        slot.append(helm);
      }
    }
    el.querySelector(".spot-num").textContent = d.n;
    el.querySelector(".s-first").textContent = (d.first || d.name.split(" ")[0] || "").toUpperCase();
    el.querySelector(".s-last-name").textContent = (d.last || d.name.split(" ").slice(1).join(" ")).toUpperCase();
    el.querySelector(".s-emblem").textContent = TEAM_SHORT[d.team] || (d.team || "").slice(0, 3).toUpperCase();
    el.querySelector(".s-teamname").textContent = d.team || "";
    const ct = countryOf(d.cc);
    el.querySelector(".s-flag").textContent = d.game ? "" : ct.flag;
    el.querySelector(".s-cname").textContent = d.game ? "" : ct.name;
    if (d.game) el.querySelector(".s-emblem").textContent = d.letters;
    el.classList.add("open");
    el.setAttribute("aria-hidden", "false");
  }
  const down = c.sdown ?? c.down;
  const leader = (c.spos || c.pos) === 1 && down === 0;
  const q = spot.q;
  const set = (k, sel, s) => {
    if (q[k] === s) return;
    q[k] = s;
    el.querySelector(sel).textContent = s;
  };
  set("pos", ".spot-pos", `P${c.spos || c.pos}`);
  const kind = scene.kind || displayKind(scene);
  if (kind === "practice" || kind === "quali") {
    const best = c.bestStr || (Number.isFinite(c.bestS) ? fmtLapTime(c.bestS) : "—");
    const [ba, bms] = splitGap(best);
    set("int", ".s-int", ba);
    set("ms", ".s-ms", bms);
    set("blbl", ".s-biglbl", kind === "practice" ? "Best lap" : (leader ? "Pole" : (c.qLabel ? `${c.qLabel} time` : "Best lap")));
    set("ilbl", ".s-intlbl", kind === "practice" ? "Gap to P1" : "Gap to pole");
    if (leader) set("intv", ".s-intv", kind === "quali" ? "POLE" : "FASTEST");
    else set("intv", ".s-intv", c.qOut ? `OUT ${c.qOut}` : fmtGap(c.dispGapS, 0, false));
  } else {
    set("blbl", ".s-biglbl", "Gap to leader");
    set("ilbl", ".s-intlbl", "Interval");
    if (leader) {
      set("int", ".s-int", "LEADER");
      set("ms", ".s-ms", "");
      set("intv", ".s-intv", "—");
    } else {
      const [a, ms] = splitGap(fmtGap(c.gapS, down, false));
      set("int", ".s-int", a);
      set("ms", ".s-ms", ms);
      set("intv", ".s-intv", fmtGap(c.intS, 0, false));
    }
  }
  if (d.game) {
    const g = state.engine.info?.(n);
    const line = g ? `${g.out ? "OUT" : g.pitting ? "IN PIT" : g.mode === "normal" ? "STEADY" : g.mode.toUpperCase()} · TYRES ${g.tyre === "MEDIUM" ? "SLICK" : g.tyre === "INTERMEDIATE" ? "INTER" : "WET"} ${g.wear}% · ${g.pits} PIT${g.pits === 1 ? "" : "S"}` : "";
    set("gm", ".s-cname", line);
  }
  const ll = lastLapOf(n, scene.t);
  set("last", ".s-last", ll ? fmtLapTime(ll[2]) + (ll[3] ? " · PIT" : "") : "—");
  // live car data (OpenF1): speed and gear when the relay is sending it
  const tel = c.tel ? `${Math.round(c.tel[0])} km/h · ${c.tel[1] ? `G${c.tel[1]}` : "N"}` : "";
  if (q.tel !== tel) {
    q.tel = tel;
    el.querySelector(".s-telrow").hidden = !tel;
    el.querySelector(".s-tel").textContent = tel;
  }
  renderChamp(el, d, scene);
}

function standingsCtx() {
  if (live.mode === "live") {
    const si = live.engine?.S?.SessionInfo || live.lastSnap?.SessionInfo || {};
    const st = live.status || {};
    const start = si.StartDate || st.session?.start || "";
    const year = Number(String(start).slice(0, 4)) || Number(String(st.next?.start || "").slice(0, 4)) || new Date().getFullYear();
    return {
      year,
      name: si.Meeting?.Name || st.session?.meeting || st.next?.event || "",
      circuit: si.Meeting?.Circuit?.ShortName || st.session?.circuit || st.next?.circuit || "",
      location: si.Meeting?.Location || si.Meeting?.Circuit?.ShortName || st.session?.circuit || "",
      session: si.Name || si.Type || st.session?.name || "",
      start,
      roundHint: st.next?.round || st.session?.round,
      title: $("session-title")?.textContent || "",
    };
  }
  const s = state.session || {};
  return {
    year: s.year, name: s.name, circuit: s.circuit, location: s.location,
    session: s.session, start: s.start, title: $("session-title")?.textContent || "",
  };
}
function refreshStandings() {
  const ctx = standingsCtx();
  if (!ctx.year) return;
  primeStandings(ctx, { relay: RELAY }).then(() => { if (spot.q) spot.q.champ = ""; });
}
function gapLine(g, dir) {
  if (!g) return "";
  const sign = dir === "ahead" ? "−" : "+";
  return `P${g.pos} ${g.tla} ${sign}${fmtPts(g.gap)}`;
}
function deltaText(n) {
  if (!n) return { t: "=", cls: "even" };
  return n > 0 ? { t: `↑${n}`, cls: "up" } : { t: `↓${-n}`, cls: "down" };
}
function renderChamp(el, d, scene) {
  const box = el.querySelector(".spot-champ");
  const ctorEl = el.querySelector(".s-ctor");
  if (!box || !ctorEl) return;
  if (d?.game) { box.hidden = true; ctorEl.hidden = true; return; } // no championship for chat drivers
  const inc = champState().incoming;
  if (!inc || !d) {
    box.hidden = true;
    ctorEl.hidden = true;
    return;
  }
  const ctx = standingsCtx();
  const kind = sessionKind({ session: ctx.session, title: ctx.title || "", sceneRace: !!scene?.race });
  const year = Number(ctx.year) || inc.season;
  let flN;
  if (kind === "race" && hasFastestLapPoint(year)) {
    const best = live.mode === "live" ? liveSessionBest() : sessionBestAt(scene.t);
    if (best?.n) flN = best.n;
  }
  const info = champFor(inc, state.drivers, d, scene.cars, { kind, year, flN });
  const sig = info ? `${info.pos}|${info.pts}|${info.kind}|${info.proj?.pos}|${info.proj?.pts}|${info.proj?.delta}|${info.ahead?.tla}|${info.ahead?.gap}|${info.behind?.tla}|${info.behind?.gap}|${info.ctor?.pos}|${info.ctor?.pts}|${info.ctor?.proj?.pos}|${info.ctor?.proj?.pts}|${info.ctor?.proj?.delta}` : "";
  if (spot.q.champ === sig) return;
  spot.q.champ = sig;
  if (!info) { box.hidden = true; ctorEl.hidden = true; return; }

  box.hidden = false;
  const p = info.pos ? `P${info.pos}` : "—";
  box.querySelector(".s-champ-p").textContent = p;
  box.querySelector(".s-champ-pts").textContent = `${fmtPts(info.pts)} PTS`;
  const dEl = box.querySelector(".s-champ-delta");
  const proj = box.querySelector(".s-champ-proj");
  if (info.proj) {
    const del = deltaText(info.proj.delta);
    dEl.hidden = !info.proj.delta;
    dEl.textContent = info.proj.delta ? del.t : "";
    dEl.className = `s-champ-delta${info.proj.delta ? " " + del.cls : ""}`;
    proj.hidden = false;
    const session = info.proj.session ? `  +${fmtPts(info.proj.session)}` : "";
    proj.querySelector(".s-champ-proj-v").textContent = `${info.proj.pos ? `P${info.proj.pos}` : "—"} · ${fmtPts(info.proj.pts)} PTS${session}`;
  } else {
    dEl.hidden = true;
    dEl.textContent = "";
    dEl.className = "s-champ-delta";
    proj.hidden = true;
  }
  const gaps = box.querySelector(".s-champ-gaps");
  const ahead = gapLine(info.ahead, "ahead");
  const behind = gapLine(info.behind, "behind");
  if (ahead || behind) {
    gaps.hidden = false;
    gaps.querySelector(".s-champ-ahead").textContent = ahead;
    gaps.querySelector(".s-champ-behind").textContent = behind;
  } else {
    gaps.hidden = true;
  }

  if (info.ctor) {
    ctorEl.hidden = false;
    const line = info.ctor.pos ? `P${info.ctor.pos} · ${fmtPts(info.ctor.pts)} PTS` : `${fmtPts(info.ctor.pts)} PTS`;
    ctorEl.querySelector(".s-ctor-line").textContent = line;
    const cp = ctorEl.querySelector(".s-ctor-proj");
    if (info.ctor.proj) {
      const del = deltaText(info.ctor.proj.delta);
      cp.hidden = false;
      cp.replaceChildren();
      const a = document.createElement("span");
      a.textContent = `${info.ctor.proj.pos ? `P${info.ctor.proj.pos}` : "—"} · ${fmtPts(info.ctor.proj.pts)} PTS`;
      cp.append(a);
      if (info.ctor.proj.delta) {
        const b = document.createElement("span");
        b.className = del.cls;
        b.textContent = ` ${del.t}`;
        cp.append(b);
      }
    } else {
      cp.hidden = true;
      cp.textContent = "";
    }
  } else {
    ctorEl.hidden = true;
  }
}

/** Left fit-padding so the full-track view sits to the right of the drivers column.
 *  Chat and the selected-driver card are ignored, so opening them never moves the map.
 *  On phone the list is a drawer, so there is no left inset. */
const INSET_GAP = 16; // px margin between the column and the fitted track
function mapLeftInset() {
  if (typeof isCompact === "function" && isCompact()) return 0;
  const t = $("tower");
  const w = t ? t.getBoundingClientRect().width : 0;
  return w ? w + INSET_GAP : 0;
}
function updateInset() {
  const left = mapLeftInset();
  const i = state.inset;
  if (i[0] === left && i[1] === 0) {
    if (state.trackView) state.trackView.inset = [i[0], i[1]];
    return;
  }
  i[0] = left;
  i[1] = 0;
  if (state.trackView) state.trackView.inset = [i[0], i[1]];
}


const FLAGDEMO = new URLSearchParams(location.search).get("flagdemo");
const FLAG_EVENT_MS = { fastest: 7000, chequered: 8000 };
const FLAG_TITLES = {
  yellow: "YELLOW FLAG",
  dyellow: "DOUBLE YELLOW",
  sc: "SAFETY CAR",
  scending: "SAFETY CAR",
  vsc: "VIRTUAL SAFETY CAR",
  vscending: "VSC ENDING",
  red: "RED FLAG",
  fastest: "FASTEST LAP",
  chequered: "CHEQUERED FLAG",
};
const flagMem = { seeded: false, bestKey: "", lastT: 0, event: null, eventUntil: 0, openedFor: "", cheqKey: "" };

function tidyFlagMsg(msg) {
  if (!msg) return "";
  let s = String(msg).replace(/\s+/g, " ").trim();
  s = s.replace(/^(YELLOW FLAG|DOUBLE YELLOW(?: FLAGS?)?|RED FLAG|SAFETY CAR|VIRTUAL SAFETY CAR|VSC|CHEQUERED FLAG|FASTEST LAP)\s*[-:—]*\s*/i, "");
  return s.toUpperCase();
}
function flagSector(msg) {
  const m = /SECTOR\s+(\d+)/i.exec(msg || "");
  return m ? `SECTOR ${m[1]}` : "";
}
function totalLaps() {
  try {
    const eng = state.engine;
    if (!eng || typeof eng.max_lap !== "function") return 0;
    return Number(eng.max_lap()) || 0;
  } catch { return 0; }
}
function isRaceSession(scene) {
  if (scene?.race) return true;
  const title = ($("session-title")?.textContent || "");
  return /\b(Race|Sprint)\b/i.test(title) && !/Shootout|Qualifying|Practice/i.test(title);
}
function flagLapLine(scene) {
  if (!isRaceSession(scene)) return "";
  const tot = totalLaps();
  const lap = scene.lap > 0 ? scene.lap : 1;
  return tot > 1 ? `LAP ${lap}/${tot}` : `LAP ${lap}`;
}
function sessionBestAt(tMs) {
  let best = null;
  if (!state.laps) return null;
  for (const [n, arr] of state.laps) {
    if (!arr) continue;
    for (const l of arr) {
      if (l[1] <= tMs && l[2] > 0 && (!best || l[2] < best.sec - 1e-6)) best = { n: Number(n), sec: l[2], at: l[1], lap: l[0] };
    }
  }
  return best;
}
function liveSessionBest() {
  if (live.mode !== "live" || !live.engine) return null;
  const lines = live.engine.S?.TimingData?.Lines || {};
  let best = null;
  for (const [k, l] of Object.entries(lines)) {
    const sec = parseLapStr(l?.BestLapTime?.Value);
    if (Number.isFinite(sec) && sec > 0 && (!best || sec < best.sec - 1e-6)) best = { n: Number(k), sec };
  }
  return best;
}
function driverTla(n) {
  return state.driverByN?.get(n)?.tla || "";
}
function recentRc() {
  if (live.mode !== "live" || !live.engine?.rc?.length) return [];
  return live.engine.rc;
}
function lastRcMatch(pred) {
  const rc = recentRc();
  for (let i = rc.length - 1; i >= 0; i--) {
    const m = rc[i];
    if (m && pred(m)) return m;
  }
  return null;
}

function cautionKind(scene) {
  const demo = (FLAGDEMO || "").toLowerCase();
  if (demo && demo !== "green") {
    if (demo === "scending") return "scending";
    if (FLAG_TITLES[demo]) return demo;
  }
  const msg = scene.msg || "";
  let ts = "";
  if (live.mode === "live" && live.engine) ts = String(live.engine.S?.TrackStatus?.Status || "");
  const st = (scene.status || "GREEN").toUpperCase();
  const flagOf = (m) => String(m?.Flag || "").toUpperCase();
  const textOf = (m) => `${m?.Message || ""} ${m?.Flag || ""}`.toUpperCase();
  const lastFlag = lastRcMatch((m) => flagOf(m) && flagOf(m) !== "BLUE" && flagOf(m) !== "GREEN" && flagOf(m) !== "CLEAR")
    || { Message: msg, Flag: "" };

  if (ts === "7" || (st === "VSC" && /VSC ENDING|ENDING/i.test(msg))) return "vscending";
  if (ts === "6" || st === "VSC") return "vsc";
  if (ts === "5" || st === "RED") return "red";
  if (ts === "4" || st === "SC") {
    const ending = lastRcMatch((m) => /SAFETY CAR/.test(textOf(m)) && /IN THIS LAP|ENDING/.test(textOf(m)));
    if (ending || /IN THIS LAP|ENDING/i.test(msg)) return "scending";
    return "sc";
  }
  if (ts === "2" || ts === "3" || st === "YELLOW") {
    const dy = lastRcMatch((m) => flagOf(m) === "DOUBLE YELLOW" || /DOUBLE YELLOW/.test(textOf(m)));
    if (dy || /DOUBLE YELLOW/i.test(msg)) return "dyellow";
    return "yellow";
  }
  return null;
}

function pickEvent(scene, caution) {
  const demo = (FLAGDEMO || "").toLowerCase();
  if (demo === "fastest" || demo === "chequered") {
    if (demo === "fastest") {
      return { kind: "fastest", sub: "RUSSELL", detail: "+0.959", lap: flagLapLine(scene) };
    }
    return { kind: "chequered", sub: isRaceSession(scene) ? "RACE FINISHED" : "SESSION COMPLETE", detail: "", lap: flagLapLine(scene) };
  }
  const now = performance.now();
  if (flagMem.event && now < flagMem.eventUntil && !caution) return flagMem.event;

  const msg = scene.msg || "";
  const cheqRc = lastRcMatch((m) => String(m.Flag || "").toUpperCase() === "CHEQUERED" || /CHEQUERED/i.test(m.Message || ""));
  const cheq = cheqRc || (/CHEQUERED/i.test(msg) ? { Message: msg, Flag: "CHEQUERED" } : null);
  if (cheq && !caution) {
    const key = `${cheq.Message || "CHEQUERED"}|${cheq.Lap || scene.lap || ""}`;
    if (flagMem.cheqKey !== key) {
      flagMem.cheqKey = key;
      const ev = { kind: "chequered", sub: isRaceSession(scene) ? "RACE FINISHED" : "SESSION COMPLETE", detail: "", lap: flagLapLine(scene) };
      flagMem.event = ev;
      flagMem.eventUntil = now + FLAG_EVENT_MS.chequered;
      return ev;
    }
  } else if (!cheq) {
    flagMem.cheqKey = "";
  }

  const t = scene.t || 0;
  const rewound = flagMem.seeded && t + 250 < flagMem.lastT;
  flagMem.lastT = t;
  let best = live.mode === "live" ? liveSessionBest() : sessionBestAt(t);
  const flRc = lastRcMatch((m) => /FASTEST LAP/i.test(`${m.Category || ""} ${m.Message || ""} ${m.Flag || ""}`));
  if (!best && flRc) {
    const tla = /\b([A-Z]{3})\b/.exec((flRc.Message || "").toUpperCase().replace("LAP", ""));
    const sec = parseLapStr((flRc.Message || "").match(/(\d+:\d{2}\.\d+)/)?.[1]);
    const n = Number(flRc.RacingNumber || flRc.Scope || 0);
    best = { n, sec: Number.isFinite(sec) ? sec : 0, tla: tla ? tla[1] : "" };
  }
  if (best) {
    const key = `${best.n}:${best.sec.toFixed(3)}`;
    if (!flagMem.seeded || rewound) {
      flagMem.seeded = true;
      flagMem.bestKey = key;
    } else if (key !== flagMem.bestKey && !caution) {
      const prevSec = Number((flagMem.bestKey.split(":")[1]) || 0);
      flagMem.bestKey = key;
      const d = state.driverByN?.get(best.n);
      const tla = d?.tla || best.tla || "";
      let detail = best.sec ? fmtLapTime(best.sec) : "";
      let delta = "";
      if (prevSec > 0 && best.sec && best.sec < prevSec) {
        delta = `-${(prevSec - best.sec).toFixed(3)}`;
      }
      const ev = { kind: "fastest", sub: tla, detail: delta || detail, lap: detail && delta ? detail : flagLapLine(scene) };
      flagMem.event = ev;
      flagMem.eventUntil = now + FLAG_EVENT_MS.fastest;
      return ev;
    }
  }
  if (flagMem.event && now < flagMem.eventUntil && !caution) return flagMem.event;
  if (now >= flagMem.eventUntil) flagMem.event = null;
  return null;
}

function flagCopy(kind, scene) {
  const msg = scene.msg || lastRcMatch(() => true)?.Message || "";
  const tidy = tidyFlagMsg(msg);
  const sector = flagSector(msg) || flagSector(tidy);
  const lap = flagLapLine(scene);
  const title = FLAG_TITLES[kind] || kind.toUpperCase();
  if (kind === "yellow") return { title, sub: sector || (tidy && tidy !== title ? tidy : "TRACK HAZARD"), detail: "", lap };
  if (kind === "dyellow") return { title, sub: sector || (tidy && !/DOUBLE YELLOW/.test(tidy) ? tidy : "DOUBLE YELLOW FLAGS"), detail: "", lap };
  if (kind === "sc") return { title, sub: tidy && !/^SAFETY CAR$/.test(tidy) ? tidy : "DEPLOYED", detail: "", lap };
  if (kind === "scending") return { title, sub: /IN THIS LAP/i.test(msg) ? "IN THIS LAP" : (tidy || "ENDING"), detail: "", lap };
  if (kind === "vsc") return { title, sub: tidy && !/VIRTUAL SAFETY CAR|VSC/.test(tidy) ? tidy : "DEPLOYED", detail: "", lap };
  if (kind === "vscending") return { title, sub: tidy && !/ENDING|VSC/.test(tidy) ? tidy : "ENDING", detail: "", lap };
  if (kind === "red") return { title, sub: tidy && tidy !== "RED FLAG" ? tidy : "SESSION SUSPENDED", detail: "", lap };
  return { title, sub: "", detail: "", lap };
}

function openPhoneTower() {
  const t = $("tower");
  if (!t || !isCompact()) return;
  if (t.classList.contains("open")) return;
  t.classList.add("open");
  t.inert = false;
  $("btn-tower")?.setAttribute("aria-expanded", "true");
}

function renderFlagCard(scene) {
  const card = $("flag-card");
  const pill = $("status-pill");
  if (pill) pill.hidden = true;
  if (!card) return;
  const caution = cautionKind(scene);
  const ev = pickEvent(scene, caution);
  const kind = caution || ev?.kind || null;
  const btn = $("btn-tower");
  if (btn) {
    for (const c of [...btn.classList]) if (c === "caution" || c.startsWith("caution-")) btn.classList.remove(c);
    if (kind) btn.classList.add("caution", `caution-${kind}`);
  }
  if (!kind) {
    if (!card.hidden) card.hidden = true;
    card.dataset.kind = "";
    flagMem.openedFor = "";
    return;
  }
  const copy = ev && ev.kind === kind ? { title: FLAG_TITLES[kind], sub: ev.sub, detail: ev.detail, lap: ev.lap } : flagCopy(kind, scene);
  if (FLAGDEMO === "fastest" && ev) Object.assign(copy, { title: FLAG_TITLES.fastest, sub: ev.sub, detail: ev.detail, lap: ev.lap });
  card.querySelector(".flag-title").textContent = copy.title;
  card.querySelector(".flag-sub").textContent = copy.sub || "";
  card.querySelector(".flag-detail").textContent = copy.detail || "";
  card.querySelector(".flag-lap").textContent = copy.lap || "";
  const fia = card.querySelector(".flag-fia");
  if (fia) fia.hidden = !["sc", "scending", "vsc", "vscending", "red"].includes(kind);
  if (card.dataset.kind !== kind) card.dataset.kind = kind;
  if (card.hidden) card.hidden = false;
  if (caution && caution !== flagMem.openedFor) {
    flagMem.openedFor = caution;
    openPhoneTower();
  }
}

function renderChrome(scene) {
  const pill = $("status-pill");
  if (pill) pill.hidden = true;
  const hint = $("tower")?.querySelector(".th-hint");
  if (hint) {
    const kind = scene?.kind || displayKind(scene);
    const next = kind === "practice" ? "Best lap · gap to P1"
      : kind === "quali" ? "Grid · gap to pole"
      : "Interval · to leader";
    if (hint.textContent !== next) hint.textContent = next;
  }
  renderFlagCard(scene);
  const tot = live.mode === "live" ? state.engine.max_lap() : 0;
  $("clock").textContent = live.mode === "live" ? `${fmtClock(scene.t)} · LAP ${scene.lap || 1}${tot > 1 ? ` / ${tot}` : ""}` : fmtClock(scene.t);
  $("scrub").value = String(Math.round(scene.t));
  $("lap").value = String(scene.lap || 1);
  const sl = $("scrub-lap");
  if (sl && !sl.hidden) {
    const sc = $("scrub");
    sl.style.setProperty("--p", `${(100 * Number(sc.value)) / Math.max(1, Number(sc.max))}%`);
    const t = `LAP ${scene.lap || 1}${state.engine.max_lap?.() > 1 ? ` / ${state.engine.max_lap()}` : ""}`;
    if (sl.textContent !== t) sl.textContent = t;
  }
  if ((state.pqTick = (state.pqTick || 0) + 1) % 30 === 0) pqTransport();
  $("btn-play").textContent = state.engine.playing() ? "❚❚" : "▶";
  $("pit-legend").classList.toggle("hidden", state.view !== "circle");
}

/** Performance layer: rolling FPS + frame time, coloured like a game HUD */
function updatePerf(ts) {
  const el = $("perf");
  if (state.prevTs) state.perfWorst = Math.max(state.perfWorst, ts - state.prevTs);
  state.prevTs = ts;
  state.perfN++;
  if (!state.perfT) state.perfT = ts;
  const span = ts - state.perfT;
  if (span < 500) return;
  const fps = (state.perfN * 1000) / span;
  state.fps = fps;
  el.querySelector(".pf-fps").textContent = String(Math.round(fps));
  const mc = $("map"), mr = mc.getBoundingClientRect();
  const res = mr.width ? ` · ${(mc.width / mr.width).toFixed(1)}x` : "";
  el.querySelector(".pf-ms").textContent = `${(1000 / fps).toFixed(1)} ms · max ${state.perfWorst.toFixed(0)}${res}`;
  el.classList.toggle("warn", fps < 55 && fps >= 30);
  el.classList.toggle("bad", fps < 30);
  state.perfN = 0; state.perfT = ts; state.perfWorst = 0;
}

/** keep the Doppler panel clear of the driver card (beside it, or above the phone sheet) */
const dopPos = { r: -1, b: -1 };
function placeDoppler() {
  const dop = $("doppler"), stage = document.querySelector(".stage");
  const margin = 14;
  let r = margin, b = margin;
  if (spot.n) {
    const s = $("spot");
    const dh = dop.offsetHeight, sh = stage.clientHeight;
    if (s.offsetWidth > stage.clientWidth * 0.7) b = sh - s.offsetTop + 8;
    else if (s.offsetTop + s.offsetHeight + 10 + dh > sh - margin) r = stage.clientWidth - s.offsetLeft + 12;
  }
  r = Math.round(r); b = Math.round(b);
  if (r !== dopPos.r) { dopPos.r = r; dop.style.setProperty("--dop-r", `${r}px`); }
  if (b !== dopPos.b) { dopPos.b = b; dop.style.setProperty("--dop-b", `${b}px`); }
}

// ---- layers dropdown -----------------------------------------------------
const LAYERS_KEY = "f1dash-layers-v1";
function loadLayers() {
  try {
    const v = JSON.parse(localStorage.getItem(LAYERS_KEY) || "null");
    if (v) {
      state.layers.performance = !!v.performance; state.layers.doppler = !!v.doppler; state.layers.chat = !!v.chat;
      // v54–v56 stored a single `music` flag. If the new keys are missing, both
      // start on when that flag was on so existing users keep what they had.
      if ("musicControls" in v || "visualizer" in v) {
        state.layers.musicControls = !!v.musicControls;
        state.layers.visualizer = !!v.visualizer;
      } else {
        state.layers.musicControls = !!v.music;
        state.layers.visualizer = !!v.music;
      }
      // v60 stored glow/pulse/jump as booleans; migrateViz turns those into
      // sliders (true → 1, false → 0) and fills in new keys such as jitter.
      state.layers.viz = migrateViz(v.viz);
      if ("turns" in v) state.layers.turns = !!v.turns;
    }
  } catch {}
  if (new URLSearchParams(location.search).has("perf")) state.layers.performance = true;
}
function applyLayers() {
  const L = state.layers;
  $("perf").hidden = !L.performance;
  if (!L.performance) { state.perfT = 0; state.perfN = 0; state.prevTs = 0; state.perfWorst = 0; }
  if (doppler) doppler.setVisible(L.doppler);
  else $("doppler").hidden = !L.doppler;
  $("layer-performance").checked = L.performance;
  $("layer-doppler").checked = L.doppler;
  $("layer-chat").checked = L.chat;
  $("layer-music-controls").checked = L.musicControls;
  $("layer-visualizer").checked = L.visualizer;
  $("layer-turns").checked = L.turns;
  $("layers").classList.toggle("has-on", L.performance || L.doppler || L.chat || L.musicControls || L.visualizer);
  setChatOpen(L.chat);
  setMusicControls(L.musicControls);
  setMusicVisualizer(L.visualizer);
  setMusicVizParts(L.viz);
  syncVizPanel(L.viz);
}
function bindLayers() {
  const btn = $("layers-btn"), menu = $("layers-menu");
  // Popover is Baseline Newly available (Safari iOS 18.3+). Keep the existing
  // click-outside / Escape toggle as a fallback; pin the menu with CSS Anchor
  // Positioning when present, otherwise measure the trigger.
  const hasPopover = Object.hasOwn(HTMLElement.prototype, "popover");
  const hasAnchor = typeof CSS !== "undefined" && CSS.supports("position-area: block-end");
  const placeMenu = () => {
    if (!hasPopover || hasAnchor) return;
    const r = btn.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.4;
    menu.style.top = `${Math.round(r.bottom + gap)}px`;
    menu.style.right = `${Math.round(document.documentElement.clientWidth - r.right)}px`;
    menu.style.left = "auto";
  };
  if (hasPopover) {
    menu.removeAttribute("hidden");
    menu.addEventListener("toggle", (ev) => {
      const on = ev.newState === "open";
      btn.setAttribute("aria-expanded", String(on));
      if (on) placeMenu();
    });
    window.addEventListener("resize", () => { if (menu.matches(":popover-open")) placeMenu(); });
  } else {
    menu.removeAttribute("popover");
    btn.removeAttribute("popovertarget");
    menu.hidden = true;
    const open = (v) => { menu.hidden = !v; btn.setAttribute("aria-expanded", String(v)); };
    btn.addEventListener("click", (ev) => { ev.stopPropagation(); open(menu.hidden); });
    menu.addEventListener("click", (ev) => ev.stopPropagation());
    document.addEventListener("click", () => open(false));
    window.addEventListener("keydown", (ev) => { if (ev.key === "Escape") open(false); });
  }
  const saveLayers = () => { try { localStorage.setItem(LAYERS_KEY, JSON.stringify(state.layers)); } catch {} };
  for (const k of ["performance", "doppler", "chat", "music-controls", "visualizer", "turns"]) {
    const key = k === "music-controls" ? "musicControls" : k;
    $(`layer-${k}`).addEventListener("change", (ev) => {
      state.layers[key] = ev.target.checked;
      saveLayers();
      applyLayers();
    });
  }
  bindVizPanel((id, value) => {
    state.layers.viz[id] = value;
    saveLayers();
    setMusicVizParts(state.layers.viz);
  });
  bindVizPanelUi();
  loadLayers();
  try { localStorage.setItem(LAYERS_KEY, JSON.stringify(state.layers)); } catch {}
  applyLayers();
}

function loop(ts) {
  const eng = state.engine;
  if (!eng) return;
  const dt = state.lastTs ? Math.min(50, ts - state.lastTs) : 16.6;
  state.lastTs = ts;
  const wasPlaying = live.mode !== "live" && typeof eng.playing === "function" && eng.playing();
  eng.tick(dt);
  loopReplay(eng, ts, wasPlaying);
  let scene;
  try {
    scene = eng.scene ? eng.scene() : JSON.parse(eng.scene_json());
  } catch (e) {
    console.error(e);
    state.raf = requestAnimationFrame(loop);
    return;
  }
  if (LOOK.length >= 2 && Number.isFinite(LOOK[0]) && Number.isFinite(LOOK[1]) && scene.cam) {
    scene.cam = { cx: LOOK[0], cy: LOOK[1], span: (LOOK[2] > 0 && Number.isFinite(LOOK[2])) ? LOOK[2] : (CAMSPAN || 220) };
  } else if (CAMSPAN > 0 && scene.cam && scene.cars) {
    const cars = scene.cars.filter((c) => !c.out && !c.pit && !(c.down > 0));
    if (cars.length) {
      const byPos = cars.toSorted((a, b) => a.pos - b.pos);
      let cx = byPos[0].x, cy = byPos[0].y, best = Infinity;
      for (let i = 1; i < byPos.length; i++) {
        const a = byPos[i - 1], b = byPos[i];
        const d = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
        if (d < best) { best = d; cx = (a.x + b.x) / 2; cy = (a.y + b.y) / 2; }
      }
      scene.cam = { cx, cy, span: CAMSPAN };
    }
  }
  enrichScene(scene);
  state.lastScene = scene;
  adaptQuality(ts);
  renderSpot(scene);
  render();
  renderTower(scene);
  renderChrome(scene);
  if (live.mode === "live") {
    showRaceControl();
    if (doppler && doppler.weather !== live.engine.weather && live.engine.weather.samples.length) doppler.setWeather(live.engine.weather);
  }
  if (state.layers.performance) updatePerf(ts);
  if (state.layers.doppler && doppler) {
    placeDoppler();
    doppler.update(ts, scene.t, lapPace(state.laps, scene.t, state.engine.t_lap_ref()));
  }
  state.raf = requestAnimationFrame(loop);
}

// Map resolution. Auto renders at the screen's native pixel density (capped at
// 2x) and only steps down after frames are missed for several seconds in a row,
// then climbs back (see quality.js). High and Max start sharper, but now also
// fall back when fps stays under ~30 for several seconds, then recover.
const quality = { mode: loadQualityMode(), gov: new QualityGovernor() };
function adaptQuality(ts) {
  if (document.hidden) { quality.gov.reset(); return; }
  quality.gov.frame(ts, window.devicePixelRatio || 1, { hold: quality.mode !== "auto" });
}

function bindQuality() {
  const seg = document.querySelector(".quality-seg");
  if (!seg) return;
  const sync = () => seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.q === quality.mode)));
  seg.addEventListener("click", (ev) => {
    const b = ev.target.closest("button[data-q]");
    if (!b || !QUALITY_MODES.includes(b.dataset.q)) return;
    quality.mode = b.dataset.q;
    quality.gov = new QualityGovernor();
    saveQualityMode(quality.mode);
    sync();
  });
  sync();
}

function bind() {
  $("btn-play").addEventListener("click", () => {
    const e = state.engine;
    cancelReplayLoop();
    if (e.playhead() >= e.duration_ms() - 1) e.set_playhead(0);
    e.set_playing(!e.playing());
  });
  // lap readout bubble while the scrub thumb is held (touch or mouse)
  const showLap = (on) => { const sl = $("scrub-lap"); if (sl) sl.hidden = !on; };
  $("scrub").addEventListener("pointerdown", () => showLap(true));
  for (const ev of ["pointerup", "pointercancel", "change", "blur"]) $("scrub").addEventListener(ev, () => setTimeout(() => showLap(false), 600));
  $("scrub").addEventListener("input", (ev) => {
    showLap(true);
    cancelReplayLoop();
    state.engine.set_playing(false);
    state.engine.set_playhead(Number(ev.target.value));
  });
  $("lap").addEventListener("change", (ev) => {
    cancelReplayLoop();
    state.engine.jump_to_lap(Number(ev.target.value) || 1);
  });
  try {
    const v = localStorage.getItem("f1dash-3d-v11");
    state.tilt3d = v == null ? true : v !== "0";
  } catch {}
  $("tog-3d").checked = state.tilt3d;
  $("tog-3d").addEventListener("change", (ev) => {
    state.tilt3d = ev.target.checked;
    state.trackView?.setTilted(state.tilt3d);
    try { localStorage.setItem("f1dash-3d-v11", state.tilt3d ? "1" : "0"); } catch {}
  });
  // tap a car dot on the map to select that driver
  $("map").addEventListener("click", (ev) => {
    const r = $("map").getBoundingClientRect();
    if (state.view === "circle") {
      const x = ev.clientX - r.left, y = ev.clientY - r.top;
      let best = null, bd = Infinity;
      for (const h of state.circleHits) {
        const d = Math.hypot(h.x - x, h.y - y);
        if (d <= h.r && d < bd) { best = h; bd = d; }
      }
      if (best) tapDriver(best.n); else clearSelection(); // tap empty circle = deselect
      return;
    }
    if (state.view !== "track" || !state.trackView) return;
    const n = state.trackView.carAt(ev.clientX - r.left, ev.clientY - r.top);
    if (n == null) clearSelection(); // tap empty track = deselect
    else tapDriver(n);
  });
  $("view-track").addEventListener("click", () => setView("track"));
  $("view-circle").addEventListener("click", () => setView("circle"));
  const syncTowerInert = () => {
    const t = $("tower"), compact = isCompact();
    const open = t.classList.contains("open");
    t.inert = compact && !open;
    $("btn-tower").setAttribute("aria-expanded", String(compact && open));
  };
  $("btn-tower").addEventListener("click", () => { $("tower").classList.toggle("open"); syncTowerInert(); });
  window.matchMedia(COMPACT_MQ).addEventListener("change", syncTowerInert);
  syncTowerInert();
  $("standings").addEventListener("click", (ev) => {
    const li = ev.target.closest("li[data-n]");
    if (!li) return;
    const n = Number(li.dataset.n);
    const opened = tapDriver(n);
    if (opened && isCompact()) { $("tower").classList.remove("open"); $("tower").inert = true; $("btn-tower").setAttribute("aria-expanded", "false"); }
  });
  initChat();
  bindLayers();
  bindQuality();
  const speeds = $("speeds");
  for (const s of SPEEDS) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = s === 1 ? "1×" : `${s}×`;
    b.dataset.s = String(s);
    if (s === 4) b.classList.add("on");
    b.addEventListener("click", () => {
      state.engine.set_speed(s);
      speeds.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    });
    speeds.appendChild(b);
  }
  window.addEventListener("resize", () => { if (tower.ready) measureStride(); updateInset(); });
  window.addEventListener("orientationchange", updateInset);
  window.matchMedia(COMPACT_MQ).addEventListener("change", updateInset);
  window.addEventListener("keydown", (ev) => {
    if (ev.target.matches("input, select, textarea")) return;
    if (ev.code === "Space") {
      ev.preventDefault();
      $("btn-play").click();
    }
  });
}

function setView(v) {
  state.view = v;
  $("view-track").classList.toggle("on", v === "track");
  $("view-circle").classList.toggle("on", v === "circle");
  $("view-track").setAttribute("aria-selected", String(v === "track"));
  $("view-circle").setAttribute("aria-selected", String(v === "circle"));
}


// ---- live mode ------------------------------------------------------------
// LIVE pill in the header. When F1's live timing is streaming (relay /status),
// the app swaps the replay Engine for a LiveEngine fed by the f1dash-live
// relay; everything downstream (tower, cards, track, circle, Doppler) is shared.
const live = {
  feed: null, engine: null, status: null, mode: "replay", replay: null, available: false,
  wantLive: true, autoDismissed: null, rcSeen: 0, rcTimer: 0, pollTimer: 0, circuitKey: 0, photos: {}, building: false, board: false,
};
function fmtNext(n) {
  if (!n) return "";
  const d = new Date(n.start);
  const when = d.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  return `${(n.event || "").replace("Grand Prix", "GP")} · ${n.session} · ${when}`;
}
/** Time remaining until `endMs`, using Temporal when present and Intl.DurationFormat when present. */
function remainingDuration(endMs) {
  if (typeof Temporal !== "undefined") {
    try {
      const now = Temporal.Now.zonedDateTimeISO();
      const end = Temporal.Instant.fromEpochMilliseconds(endMs).toZonedDateTimeISO(now.timeZoneId);
      const d = now.until(end, { largestUnit: "hour", smallestUnit: "minute" });
      return d.sign > 0 ? d : null;
    } catch { /* fall through to Date */ }
  }
  const ms = endMs - Date.now();
  if (ms <= 0) return null;
  return { hours: Math.floor(ms / 3600e3), minutes: Math.max(0, Math.floor((ms % 3600e3) / 60e3)), sign: 1 };
}
function fmtRemain(endMs) {
  const d = remainingDuration(endMs);
  if (!d) return "";
  if (typeof Intl !== "undefined" && Intl.DurationFormat) {
    try {
      const parts = d.hours ? { hours: d.hours, minutes: d.minutes } : { minutes: Math.max(1, d.minutes) };
      return new Intl.DurationFormat(undefined, { style: "narrow" }).format(parts);
    } catch { /* fall through */ }
  }
  return d.hours ? `${d.hours}h ${d.minutes}m` : `${Math.max(1, d.minutes)}m`;
}
function nextPollMs() {
  if (live.available) return 60_000;
  const start = nextAfter(Date.now(), live.status, live.offair?.schedule)?.start;
  if (!Number.isFinite(start)) return 5 * 60_000;
  const dt = start - Date.now();
  if (dt < 20 * 60_000) return 15_000;  // warmup and just after the scheduled start
  if (dt < 6 * 3600e3) return 60_000;
  return 5 * 60_000;
}
/** The next session after now, in the relay's /status `next` shape (its own entry goes stale once that session has started). */
function upcoming() {
  const n = nextAfter(Date.now(), live.status, live.offair?.schedule);
  return n ? { event: n.event || n.location || "", session: n.session, start: new Date(n.start).toISOString() } : null;
}
/** Off-air note: what is replaying, when the next session starts, and a countdown. */
function renderOffair(note, b) {
  const d = describeOffair(live.offair.man, { status: live.status, schedule: live.offair.schedule });
  b.title = d.plain;
  const span = (cls, text) => { const e = document.createElement("span"); e.className = cls; e.textContent = text; return e; };
  const nodes = [span("oa-what", [d.head, d.stale].filter(Boolean).join(" · "))];
  if (d.nextText) {
    const nx = span("oa-next", d.nextText);
    if (d.nextMs > Date.now()) {
      const t = document.createElement("time");
      t.dateTime = new Date(d.nextMs).toISOString();
      t.textContent = ` · in ${fmtRemain(d.nextMs) || "under a minute"}`;
      nx.append(t);
    }
    nodes.push(span("oa-sep", " · "), nx);
  }
  note.replaceChildren(...nodes);
  note.classList.add("offair");
  note.hidden = false;
  document.body.classList.remove("is-live");
  clearTimeout(live.uiTimer);
  if (!document.hidden) live.uiTimer = setTimeout(liveUi, d.nextMs - Date.now() < 3600e3 ? 15_000 : 30_000);
}
function liveUi() {
  const b = $("live-btn"), note = $("live-note");
  const on = live.mode === "live";
  const off = !on && !live.available && !!live.offair?.active;
  if (!off) note.classList.remove("offair");
  b.classList.toggle("avail", live.available);
  b.classList.toggle("armed", off);
  b.classList.toggle("on", on);
  b.querySelector(".lv-txt").textContent = SIM ? "SIM" : "LIVE";
  b.setAttribute("aria-pressed", String(on || off));
  if (off) { renderOffair(note, b); return; }
  let msg = "";
  if (on) msg = (SIM ? "Simulated live feed through the relay" : "Live timing from F1") + (live.gps && live.engine?.posLive() ? " · car positions from OpenF1" : "");
  else if (live.available) msg = "A session is live: tap LIVE to follow it";
  // Historical pack replay: don't describe an ended live/off-air session
  // (that leaked "Qualifying ended. Up next: Race" onto a race replay).
  else msg = "";
  b.title = msg;
  // Keep a machine-readable <time> for the next session start (local countdown is the visible text)
  const nxt = !on && live.status && upcoming(), startMs = nxt ? Date.parse(nxt.start) : NaN;
  if (nxt && Number.isFinite(startMs) && startMs > Date.now()) {
    const label = document.createTextNode(msg.replace(/\. Up next:.*$/, ". Up next: "));
    const time = document.createElement("time");
    time.dateTime = new Date(startMs).toISOString();
    time.textContent = `${nxt.session} in ${fmtRemain(startMs)}`;
    note.replaceChildren(label, time);
  } else note.textContent = msg;
  note.hidden = on || !msg;
  document.body.classList.toggle("is-live", on);
  clearTimeout(live.uiTimer);
  if (!on && nxt && Number.isFinite(startMs) && startMs > Date.now() && !document.hidden) {
    live.uiTimer = setTimeout(liveUi, startMs - Date.now() < 3600e3 ? 15_000 : 30_000);
  }
}
async function pollStatus() {
  clearTimeout(live.pollTimer);
  if (!SIM) {
    try {
      live.status = await live.feed.status();
      live.available = onAir(live.status);
    } catch { live.status = null; live.available = false; }
    if (!live.board && (live.available || live.status?.connect) && !live.feed.ws && (live.wantLive || autoLiveOn())) live.feed.open();
    if (!live.available && live.mode === "live" && !live.board) exitLive();
    else maybeAutoLive();
  }
  liveUi();
  live.pollTimer = setTimeout(pollStatus, nextPollMs());
}
function swapIn(b) {
  state.engine = b.engine;
  state.drivers = b.drivers;
  state.driverByN = new Map(b.drivers.map((d) => [d.n, d]));
  state.track = b.track;
  state.scenery = b.scenery;
  state.trackView = null;
  state.laps = b.laps;
  if (b.session) state.session = b.session;
  for (const rec of tower.cards.values()) rec.el.remove();
  tower.cards.clear(); tower.order = []; tower.ready = false; tower.lastT = 0;
  spot.n = 0; spot.sel = 0; spot.dismissed = false;
  $("spot").classList.remove("open");
  if (doppler) { doppler.setTrack(b.track.outline); doppler.setWeather(b.weather); }
  $("session-title").textContent = b.title;
  const note = $("dop-note"); if (note) note.textContent = b.dopNote;
  document.body.classList.toggle("track-only", !!b.pack?.trackOnly);
  document.body.classList.toggle("game-on", !!b.game);
  const tm = $("tm-note");
  if (tm) tm.textContent = b.pack?.trackOnly ? [`Track map · ${b.pack.years || ""}`, b.pack.layout, b.pack.kind === "race" ? "races in the Race Playlist" : "no race data"].filter(Boolean).join(" · ") : "";
  if (b.isReplay) { $("scrub").max = String(Math.floor(b.engine.duration_ms())); $("lap").max = String(b.engine.max_lap()); }
  refreshStandings();
}
let circuitReg = null;
async function liveTrackFor(si) {
  const key = si?.Meeting?.Circuit?.Key;
  const year = Number((si?.StartDate || "").slice(0, 4)) || new Date().getFullYear();
  // circuits we ship a full treatment for (outline, ribbon, reference lap, pit loss and scenery),
  // in the same F1 coordinate frame the live feed uses (Silverstone, Yas Marina)
  try {
    circuitReg ||= await fetch("./data/circuits.json").then((r) => r.json());
    const c = circuitReg.circuits?.[key];
    if (c) {
      const scenery = c.scenery ? await fetch(c.scenery).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null;
      return { track: attachCorners(c.track, c.corners), scenery, pit: c.pit, sectors: c.sectors };
    }
  } catch { /* fall through to the generic outline */ }
  try {
    const r = await fetch(`https://api.multiviewer.app/api/v1/circuits/${key}/${year}`);
    const c = await r.json();
    const tr = attachCorners(trackFromOutline(c.x, c.y, 90), cornersFromMv(c));
    const pl = c.pitLoss || {};
    const pit = { green: Number(pl.normal) || 21, sc: Number(pl.sc) || 12, vsc: Number(pl.vsc) || 14 };
    return { track: tr, scenery: null, pit, sectors: null };
  } catch {
    return null;
  }
}
async function enterLive(snapState) {
  if (live.building) return;
  live.building = true;
  try {
    const si = snapState?.SessionInfo;
    const key = si?.Meeting?.Circuit?.Key || 0;
    if (!live.engine || live.circuitKey !== key) {
      const t = await liveTrackFor(si);
      if (!t) { live.building = false; return; }
      const meta = {};
      for (const d of live.replay.drivers) meta[d.n] = d;
      live.engine = new LiveEngine({ track: t.track, geo: new Geo(t.track), pitLoss: t.pit, sectors: t.sectors, localPhotos: live.photos, meta });
      live.engine.scenery = t.scenery;
      live.circuitKey = key;
    }
    live.engine.snapshot(snapState, live.snapClock);
    live.rcSeen = 0;
    live.engine.rc = [];
    const title = `${si?.Meeting?.Name || "Live session"} · ${si?.Name || si?.Type || ""}${SIM ? " · simulated" : ""}`;
    if (live.offair) live.offair.active = false; // real data takes over from the off-air replay
    swapIn({ engine: live.engine, drivers: live.engine.drivers(), track: live.engine.track, scenery: live.engine.scenery,
      laps: live.engine.laps, weather: live.engine.weather, session: sessionFromInfo(si), title,
      dopNote: "Live track weather (radar cells are stylized)" });
    live.mode = "live";
    syncLiveTitle();
  } finally { live.building = false; }
  liveUi();
}
function exitLive() {
  if (live.mode !== "live") return;
  live.mode = "replay";
  swapIn(live.replay);
  if (live.wantLive && live.offair?.man) startOffair(); // the session is over: back to the off-air replay
  liveUi();
}
function onLiveMessage(m) {
  if (m.type === "hello") {
    live.status = m.status; live.available = m.mode === "sim" || (m.mode === "live" && onAir(m.status));
    if (!live.available && live.mode === "live" && !SIM && !live.board) exitLive();
    else maybeAutoLive();
    liveUi();
  } else if (m.type === "status") {
    live.status = m.status; live.available = SIM ? !!m.status?.live : onAir(m.status);
    if (!live.available && live.mode === "live" && !SIM && !live.board) exitLive();
    else maybeAutoLive();
    liveUi();
  } else if (m.type === "snap") {
    live.snapClock = m.clock;
    live.lastSnap = m.state;
    if (live.mode === "live" && live.engine) {
      live.engine.snapshot(m.state, m.clock);
      syncLiveTitle();
    } else if (live.wantLive && live.available) enterLive(m.state);
    else maybeAutoLive();
  } else if (m.type === "d" && live.engine) {
    live.engine.delta(m.items, m.clock);
    if (m.items.some((i) => i[0] === "DriverList") && live.mode === "live") {
      const ds = live.engine.drivers();
      if (ds.map((d) => d.n).join() !== state.drivers.map((d) => d.n).join()) swapIn({ ...live.replayLike(), drivers: ds });
    }
  } else if (m.type === "pos") {
    live.engine?.positions(m);
    if (!live.gps) { live.gps = true; liveUi(); }
  } else if (m.type === "end" && SIM) {
    // the relay's simulated feed has finished: restart it after the same brief pause as a pack replay
    loopSim();
  } else if (m.type === "d" && live.lastSnap) {
    for (const [t, d, rep] of m.items) live.lastSnap[t] = rep ? d : mergeState(live.lastSnap[t] ?? {}, d); // keep a usable snapshot until we switch in
  }
}
live.replayLike = () => ({ engine: live.engine, drivers: live.engine.drivers(), track: live.engine.track, scenery: live.engine.scenery,
  laps: live.engine.laps, weather: live.engine.weather, session: state.session, title: $("session-title").textContent, dopNote: $("dop-note")?.textContent || "" });

function sessionFromInfo(si) {
  if (!si) return null;
  return {
    year: Number(String(si.StartDate || "").slice(0, 4)) || undefined,
    name: si.Meeting?.Name || "",
    session: si.Name || si.Type || "",
    type: si.Type || "",
    location: si.Meeting?.Location || "",
    circuit: si.Meeting?.Circuit?.ShortName || si.Meeting?.Circuit?.Key || "",
  };
}
function syncLiveTitle() {
  if (live.mode !== "live") return;
  const si = live.engine?.S?.SessionInfo || live.lastSnap?.SessionInfo || {};
  const sess = sessionFromInfo(si);
  if (sess && (sess.session || sess.type)) state.session = sess;
  const title = `${si.Meeting?.Name || "Live session"} · ${si.Name || si.Type || ""}${SIM ? " · simulated" : ""}`;
  const el = $("session-title");
  if (el && title && el.textContent !== title) el.textContent = title;
}
function showRaceControl() {
  if (live.mode !== "live" || !live.engine) return;
  const rc = live.engine.rc;
  if (rc.length <= live.rcSeen) return;
  live.rcSeen = rc.length;
  const m = rc.findLast((x) => x.Flag !== "BLUE"); // blue flags are constant noise in a race
  if (!m) return;
  const el = $("rc-toast");
  el.querySelector(".rc-msg").textContent = m.Message;
  el.querySelector(".rc-lap").textContent = m.Lap ? `LAP ${m.Lap}` : "RACE CONTROL";
  el.dataset.flag = (m.Flag || m.Category || "").toLowerCase().replace(/\s+/g, "-");
  el.hidden = false;
  el.classList.remove("show"); void el.offsetWidth; el.classList.add("show");
  clearTimeout(live.rcTimer);
  live.rcTimer = setTimeout(() => { el.classList.remove("show"); }, 9000);
}
function applyLivePhotos() {
  if (!live.photos || !Object.keys(live.photos).length) return;
  if (live.engine) live.engine.setLocalPhotos(live.photos);
  if (live.mode !== "live" || !live.engine) return;
  const ds = live.engine.drivers();
  state.drivers = ds;
  state.driverByN = new Map(ds.map((d) => [d.n, d]));
  for (const d of ds) {
    const rec = tower.cards.get(d.n);
    if (!rec || !d.photo) continue;
    const box = rec.el.querySelector(".c-photo");
    if (!box) continue;
    let img = box.querySelector("img");
    if (!img) {
      img = document.createElement("img");
      img.alt = "";
      img.decoding = "async";
      img.loading = "lazy";
      img.addEventListener("error", () => img.remove());
      box.append(img);
    }
    if (img.getAttribute("src") !== d.photo) img.src = d.photo;
  }
  if (spot.el && spot.n) {
    const d = state.driverByN.get(spot.n);
    const img = spot.el.querySelector(".spot-img");
    if (d?.photo && img && img.getAttribute("src") !== d.photo) { img.hidden = true; img.src = d.photo; }
  }
}
function timingBoardClock(snap) {
  const si = snap?.SessionInfo || {};
  const off = /^(-)?(\d+):(\d+)/.exec(si.GmtOffset || "0:0");
  const offMs = off ? (off[1] ? -1 : 1) * (Number(off[2]) * 3600e3 + Number(off[3]) * 60e3) : 0;
  const t0 = si.StartDate ? Date.parse(si.StartDate + "Z") - offMs : NaN;
  return (Number.isFinite(t0) ? t0 : Date.now()) + 60 * 60e3;
}
const BOARD_PARAM = new URLSearchParams(location.search).get("board");
const BOARD_FILES = {
  "yas-2025-fp3": "./data/yas_2025_fp3_board.json",
  "yas_2025_fp3": "./data/yas_2025_fp3_board.json",
  "fp3": "./data/yas_2025_fp3_board.json",
  "yas-2025-qualifying": "./data/yas_2025_qualifying_board.json",
  "yas_2025_qualifying": "./data/yas_2025_qualifying_board.json",
  "qualifying": "./data/yas_2025_qualifying_board.json",
  "quali": "./data/yas_2025_qualifying_board.json",
};
async function loadTimingBoard() {
  if (!BOARD_PARAM) return;
  const url = BOARD_FILES[BOARD_PARAM] || (BOARD_PARAM.startsWith("./") || BOARD_PARAM.startsWith("data/")
    ? BOARD_PARAM
    : `./data/${BOARD_PARAM.replace(/[^a-z0-9_-]/gi, "")}_board.json`);
  try {
    const snap = await fetch(url).then((r) => { if (!r.ok) throw new Error(`${r.status}`); return r.json(); });
    live.board = true;
    live.wantLive = true;
    live.available = true;
    live.lastSnap = snap;
    live.snapClock = timingBoardClock(snap);
    await enterLive(snap);
    const p1 = boardFromTiming(snap).rows.find((r) => r.pos === 1);
    if (p1 && live.engine) { live.engine.set_selected(p1.n); spot.dismissed = false; }
  } catch (e) {
    console.warn("timing board failed to load", e);
  }
}


function sessionKeyOf(st = live.status) {
  return st?.session?.key ?? live.lastSnap?.SessionInfo?.Key ?? null;
}
function dismissAutoLive() {
  live.autoDismissed = sessionKeyOf();
}
function maybeAutoLive() {
  if (live.board || SIM) return;
  if (!shouldAutoEnter({
    enabled: autoLiveOn(),
    mode: live.mode,
    available: live.available,
    sessionKey: sessionKeyOf(),
    dismissedKey: live.autoDismissed,
  })) return;
  live.wantLive = true;
  if (live.lastSnap) enterLive(live.lastSnap);
  else if (!live.feed?.ws) live.feed?.open();
}

function bindLive() {
  live.feed = new LiveFeed({ onMessage: onLiveMessage, onDrop: () => { if (!SIM) pollStatus(); } });
  fetch("./data/live_photos.json").then((r) => (r.ok ? r.json() : {})).then((p) => { live.photos = p || {}; applyLivePhotos(); }).catch(() => {});
  $("live-btn").addEventListener("click", () => {
    if (live.mode === "live") { live.wantLive = false; dismissAutoLive(); exitLive(); return; }
    if (live.offair?.active && !live.available) { live.wantLive = false; stopOffair(); return; }
    live.wantLive = true;
    live.autoDismissed = null;
    if (!live.available && live.offair?.man) { startOffair(); return; }
    if (!live.available) {
      liveUi();
      const el = $("rc-toast");
      el.querySelector(".rc-lap").textContent = "LIVE";
      el.querySelector(".rc-msg").textContent = $("live-note").textContent;
      el.dataset.flag = "";
      el.hidden = false;
      el.classList.remove("show"); void el.offsetWidth; el.classList.add("show");
      clearTimeout(live.rcTimer);
      live.rcTimer = setTimeout(() => el.classList.remove("show"), 6000);
      return;
    }
    if (live.lastSnap) enterLive(live.lastSnap);
    else if (!live.feed.ws) live.feed.open();
  });
  if (SIM) live.feed.open();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(live.uiTimer);
    else { liveUi(); if (!SIM) pollStatus(); }
  });
  pollStatus();
  refreshSchedule();
}

// ---- off-air replay -----------------------------------------------------------
// Live selected and nothing running: loop a replay of the latest session we have packed
// (data/latest_session.json) with a note saying what it is and when the next session starts.
// enterLive() takes over as soon as the relay reports a session live.
async function refreshSchedule() {
  const o = live.offair;
  if (!o || Date.now() - (o.scheduleAt || 0) < 10 * 60_000) return;
  o.scheduleAt = Date.now();
  const sched = await fetchSchedule();
  if (sched) { o.schedule = sched; liveUi(); } else o.scheduleAt = Date.now() - 8 * 60_000; // retry in ~2 min
}
function offairPack(man) {
  return { id: `latest-${man.key}`, offair: true, circuitKey: man.circuitKey, label: `${man.meeting} ${man.session}`, url: man.pack, scenery: man.scenery, meta: man.meta, weather: man.weather };
}
/** Load `pack` into the replay engine and show it (not while live data is on screen). */
async function showReplay(pack) {
  const tok = (live.replayTok = (live.replayTok || 0) + 1);
  let text = pack.text;
  if (text == null) {
    const res = await fetch(pack.url, { cache: "force-cache" });
    if (!res.ok) throw new Error(`pack ${res.status}`);
    text = await res.text();
  }
  if (tok !== live.replayTok) return false;
  const b = await prepareReplay(live.replay.engine, pack, text);
  if (tok !== live.replayTok || live.mode === "live") return false;
  b.dopNote = live.replay.dopNote;
  live.replay = b;
  swapIn(b);
  b.engine.set_playing(!pack.trackOnly); // a track map has no cars: nothing to play
  return true;
}
async function startOffair() {
  const o = live.offair;
  if (!o?.man || live.mode === "live") return;
  o.active = true;
  liveUi();
  refreshSchedule();
  if (live.replay.pack?.id !== offairPack(o.man).id) {
    try { if (!(await showReplay(offairPack(o.man)))) return; } catch { o.active = false; liveUi(); return; }
  } else live.replay.engine.set_playing(true);
  liveUi();
}
async function stopOffair() {
  const o = live.offair;
  if (!o) return;
  o.active = false;
  liveUi();
  if (live.replay.pack?.offair) { try { await showReplay(PACKS[0]); } catch { /* keep what's on screen */ } }
}
/** Auto-loop any historical replay (off-air, Silverstone, ?track=, packs) when playback
 *  runs off the end on its own. A user pause, scrub, or lap jump cancels it. Live timing
 *  is not looped; ?sim= restarts from the "end" message via loopSim(). */
const replayLoop = { endT: 0, armed: false };
function cancelReplayLoop() {
  replayLoop.armed = false;
  replayLoop.endT = 0;
  clearTimeout(live.simLoopTimer);
}
function loopReplay(eng, ts, wasPlaying) {
  if (live.mode === "live" || typeof eng.duration_ms !== "function") return;
  const d = eng.duration_ms();
  const atEnd = d > 0 && eng.playhead() >= d - 1 && !eng.playing();
  if (atEnd && wasPlaying) replayLoop.armed = true;
  if (!atEnd || !replayLoop.armed) { if (!atEnd) cancelReplayLoop(); return; }
  replayLoop.endT ||= ts;
  if (ts - replayLoop.endT < 2500) return;
  replayLoop.endT = 0;
  replayLoop.armed = false;
  if (pqEnded()) return; // the Race Playlist queue decides what plays next
  eng.set_playhead(0);
  eng.set_playing(true); // speed and selected driver stay as they are
}
/** Reopen the simulated live feed so it starts again from the beginning (or ?lap=). */
function loopSim() {
  if (!SIM || !live.wantLive) return;
  clearTimeout(live.simLoopTimer);
  live.simLoopTimer = setTimeout(() => {
    if (!SIM || !live.wantLive || live.mode !== "live") return;
    live.feed?.close();
    live.feed?.open();
  }, 2500);
}

/** Race Playlist: a music-style queue of processed races (data/packs/index.json).
 *  Tapping a race adds it to the queue (persisted in localStorage); the transport's back / skip /
 *  loop buttons and auto-advance work on the queue while one of its races is on screen.
 *  Live, auto-switch-to-live and the off-air loop take over as before; the queue just stops driving. */
const pq = { q: Q.emptyQueue(), races: null, active: false, busy: false };
function pqSave() { try { localStorage.setItem(Q.QUEUE_KEY, Q.saveQueue(pq.q)); } catch {} }
function pqEntry(id) { return pq.races?.find((r) => r.id === id) || null; }
/** Is the race on screen the queue's current race (and not Live / off-air)? */
function queueDriving() {
  return pq.active && live.mode !== "live" && !live.offair?.active && !!Q.currentId(pq.q) && live.replay?.pack?.id === Q.currentId(pq.q);
}
async function pqLoadRaces() {
  if (pq.races) return pq.races;
  try { pq.races = normalizePlaylist(await fetch(PLAYLIST_URL, { cache: "no-cache" }).then((r) => r.json())); }
  catch { pq.races = null; return []; }
  let raw = null;
  try { raw = localStorage.getItem(Q.QUEUE_KEY); } catch {}
  pq.q = Q.loadQueue(raw, pq.races.map((r) => r.id));
  return pq.races;
}
/** Play queue item `index` (restart = same race from lap 1). Leaves Live. */
async function pqPlay(index, restart) {
  const id = pq.q.ids[index];
  const e = pqEntry(id);
  if (!e) return;
  pq.q = { ...pq.q, index };
  pq.active = true;
  pqSave();
  cancelReplayLoop();
  live.wantLive = false;
  if (live.mode === "live") { dismissAutoLive(); exitLive(); }
  if (live.offair) live.offair.active = false;
  if (restart && live.replay?.pack?.id === id) {
    live.replay.engine.set_playhead(0);
    live.replay.engine.set_playing(true);
  } else {
    pq.busy = true;
    try { await showReplay(packFromEntry(e)); } catch { /* keep what's on screen */ }
    pq.busy = false;
  }
  liveUi();
  pqRender();
}
/** End of a race on its own while the queue is driving: next / repeat / stop. Returns true if handled. */
function pqEnded() {
  if (!queueDriving() || pq.busy) return false;
  const go = Q.onEnded(pq.q);
  if (go) pqPlay(go.index, go.restart);
  else { pq.active = false; pqRender(); } // end of queue, loop off: stay on the finished race
  return true;
}
function pqTransport() {
  const driving = queueDriving();
  const n = pq.q.ids.length;
  const skip = $("q-skip"), loopB = $("q-loop"), now = $("q-now");
  if (skip) skip.disabled = !(driving ? Q.skip(pq.q) : n > 0);
  if (loopB) {
    const label = { off: "Loop: off", all: "Loop: repeat queue", one: "Loop: repeat this race" }[pq.q.loop];
    loopB.dataset.loop = pq.q.loop;
    loopB.setAttribute("aria-label", label);
    loopB.title = label;
  }
  if (now) {
    const e = driving ? pqEntry(Q.currentId(pq.q)) : null;
    now.hidden = !e;
    if (e) now.innerHTML = `<b>${pq.q.index + 1}/${n}</b> `, now.append(document.createTextNode(e.gp.replace(/ Grand Prix$/, " GP")));
  }
}
function pqRender() {
  pqTransport();
  const list = $("pq-list");
  if (!list) return;
  const driving = queueDriving();
  list.replaceChildren();
  pq.q.ids.forEach((id, i) => {
    const e = pqEntry(id);
    const li = document.createElement("li");
    li.className = "pq-item";
    li.dataset.i = String(i);
    if (driving && i === pq.q.index) li.setAttribute("aria-current", "true");
    li.innerHTML = `<button type="button" class="pq-handle" aria-label="Reorder (drag, or use arrow keys)">≡</button>
      <button type="button" class="pq-play"><span class="pq-n"></span><span class="pq-t"></span></button>
      <button type="button" class="pq-rm">×</button>`;
    const title = e ? `${e.year} ${e.gp}` : id;
    li.querySelector(".pq-n").textContent = driving && i === pq.q.index ? "▶" : String(i + 1);
    li.querySelector(".pq-t").textContent = title;
    li.querySelector(".pq-play").setAttribute("aria-label", `Play ${title}`);
    li.querySelector(".pq-rm").setAttribute("aria-label", `Remove ${title} from the queue`);
    list.append(li);
  });
  $("pq-empty").hidden = pq.q.ids.length > 0;
  $("pq-clear").hidden = !pq.q.ids.length;
  $("pq-count").textContent = pq.q.ids.length ? `· ${pq.q.ids.length}` : "";
  const lib = $("playlist-list");
  if (lib && pq.races && $("playlist").open) {
    const counts = {};
    for (const id of pq.q.ids) counts[id] = (counts[id] || 0) + 1;
    renderPlaylist(lib, pq.races, live.replay?.pack?.id, pqAddFromLibrary, (id) => counts[id] || 0);
  }
}
function pqAnnounce(msg) { const s = $("pq-status"); if (s) { s.textContent = ""; requestAnimationFrame(() => { s.textContent = msg; }); } }
function pqAddFromLibrary(e) {
  const wasDriving = queueDriving();
  pq.q = Q.add(pq.q, e.id);
  pqSave();
  pqAnnounce(`${e.year} ${e.gp} added to the queue`);
  // nothing from the queue is playing yet: start with the race just picked
  if (!wasDriving) { $("playlist").close(); pqPlay(pq.q.ids.length - 1, false); }
  else pqRender();
}
/** Drag-to-reorder with a handle (pointer events, one pointer, Escape cancels); arrow keys on the handle too. */
function pqBindReorder(list) {
  let drag = null;
  const items = () => [...list.children];
  const finish = (commit) => {
    if (!drag) return;
    const { li, from } = drag;
    li.classList.remove("dragging");
    li.style.translate = "";
    document.documentElement.classList.remove("pq-grabbing");
    const to = commit ? drag.to : from;
    drag = null;
    if (commit && to !== from) {
      pq.q = Q.move(pq.q, from, to);
      pqSave();
      pqAnnounce(`Moved to position ${to + 1}`);
    }
    pqRender();
  };
  list.addEventListener("pointerdown", (ev) => {
    const h = ev.target.closest(".pq-handle");
    if (!h || drag || ev.button !== 0) return;
    const li = h.closest(".pq-item");
    ev.preventDefault();
    h.setPointerCapture(ev.pointerId);
    drag = { li, h, id: ev.pointerId, y0: ev.clientY, from: Number(li.dataset.i), to: Number(li.dataset.i) };
    li.classList.add("dragging");
    document.documentElement.classList.add("pq-grabbing");
  });
  list.addEventListener("pointermove", (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const dy = ev.clientY - drag.y0;
    drag.li.style.translate = `0 ${dy}px`;
    // destination from layout midpoints of the other rows
    const mid = drag.li.offsetTop + drag.li.offsetHeight / 2 + dy;
    let to = 0;
    for (const el of items()) {
      if (el === drag.li) continue;
      if (el.offsetTop + el.offsetHeight / 2 < mid) to++;
    }
    drag.to = to;
    // keep the list scrolling while dragging near its edges
    const r = list.getBoundingClientRect();
    if (ev.clientY < r.top + 24) list.scrollTop -= 8; else if (ev.clientY > r.bottom - 24) list.scrollTop += 8;
  });
  list.addEventListener("pointerup", (ev) => { if (drag && ev.pointerId === drag.id) finish(true); });
  list.addEventListener("pointercancel", (ev) => { if (drag && ev.pointerId === drag.id) finish(false); });
  list.addEventListener("lostpointercapture", (ev) => { if (drag && ev.pointerId === drag.id) finish(true); });
  list.addEventListener("keydown", (ev) => {
    if (drag && ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); finish(false); return; }
    const h = ev.target.closest(".pq-handle");
    if (!h || (ev.key !== "ArrowUp" && ev.key !== "ArrowDown")) return;
    ev.preventDefault();
    const from = Number(h.closest(".pq-item").dataset.i);
    const to = from + (ev.key === "ArrowUp" ? -1 : 1);
    if (to < 0 || to >= pq.q.ids.length) return;
    pq.q = Q.move(pq.q, from, to);
    pqSave();
    pqRender();
    list.children[to]?.querySelector(".pq-handle")?.focus();
    pqAnnounce(`Moved to position ${to + 1}`);
  });
  list.addEventListener("click", (ev) => {
    const li = ev.target.closest(".pq-item");
    if (!li) return;
    const i = Number(li.dataset.i);
    if (ev.target.closest(".pq-rm")) {
      const t = li.querySelector(".pq-t").textContent;
      pq.q = Q.removeAt(pq.q, i);
      if (pq.q.index < 0) pq.active = false;
      pqSave();
      pqRender();
      pqAnnounce(`${t} removed`);
      (list.children[Math.min(i, list.children.length - 1)]?.querySelector(".pq-rm") || $("pq-clear"))?.focus?.();
    } else if (ev.target.closest(".pq-play")) {
      $("playlist").close();
      pqPlay(i, live.replay?.pack?.id === pq.q.ids[i]);
    }
  });
}
/** Tracks browser (Tracks tab of the library dialog): every circuit as a map only, from data/tracks/index.json.
 *  Showing a map leaves Live / off-air like playing a race does, but never touches the Race Playlist queue. */
const tk = { list: null, circuits: null, q: "" };
async function tkLoad() {
  if (tk.list) return tk.list;
  try { tk.list = normalizeTracks(await fetch(TRACKS_URL, { cache: "no-cache" }).then((r) => r.json())); }
  catch { tk.list = null; return []; }
  return tk.list;
}
function tkRender() {
  const el = $("tracks-list");
  if (!el || !tk.list) return;
  const shown = filterTracks(tk.list, tk.q);
  renderTracks(el, shown, live.replay?.pack?.trackOnly ? live.replay.pack.id : null, showTrackMap);
  $("tk-count").textContent = tk.q.trim() ? `${shown.length} of ${tk.list.length}` : `${tk.list.length} circuits`;
  $("tk-empty").hidden = shown.length > 0;
}
async function showTrackMap(t) {
  $("playlist").close();
  if (t.kind === "race") {
    try { circuitReg ||= await fetch("./data/circuits.json").then((r) => r.json()); } catch { return; }
  }
  const pack = trackPack(t, circuitReg);
  if (!pack) return;
  pack.kind = t.kind;
  pack.layout = t.layout || "";
  pack.years = t.first ? `F1 ${t.first === t.last ? t.first : `${t.first}–${t.last}`}` : "";
  cancelReplayLoop();
  live.wantLive = false;
  if (live.mode === "live") { dismissAutoLive(); exitLive(); }
  if (live.offair) live.offair.active = false;
  pq.active = false; // the queue stays as it is; it just stops driving
  if (state.view !== "track") setView("track");
  try { await showReplay(pack); } catch { /* keep what's on screen */ }
  liveUi();
  pqTransport();
}
/** Hooks for the Chat Race (game.js): it shows a map, then runs its own engine on the same renderer. */
bridge.showTrack = showTrackMap;
bridge.loadTracks = tkLoad;
bridge.current = () => ({ track: state.track, scenery: live.replay?.scenery || state.scenery, trackOnly: !!live.replay?.pack?.trackOnly, id: live.replay?.pack?.id || "" });
bridge.active = (engine) => state.engine === engine;
bridge.start = (engine, title) => {
  const base = live.replay;
  if (!base?.track) return false;
  cancelReplayLoop();
  live.wantLive = false;
  if (live.mode === "live") { dismissAutoLive(); exitLive(); }
  if (live.offair) live.offair.active = false;
  pq.active = false;
  if (state.view !== "track") setView("track");
  swapIn({
    engine, drivers: engine.drivers(), track: base.track, scenery: base.scenery || state.scenery, laps: new Map(), weather: null, game: true,
    session: { key: 0, year: 0, name: title, session: "Race", location: "", circuit: title, country: "" }, title, dopNote: "", pack: { id: "chat-race" }, isReplay: false,
  });
  liveUi();
  pqTransport();
  return true;
};
/** Leave the race and put the lobby's map back (if the game still owns the screen). */
bridge.stop = (engine) => {
  if (state.engine !== engine || !live.replay?.engine) return;
  live.replay.engine.set_playing(false);
  swapIn(live.replay);
};
function setLibraryTab(which, focus) {
  const tabs = [$("tab-races"), $("tab-tracks")];
  for (const t of tabs) {
    const on = t.id === `tab-${which}`;
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
    $(t.getAttribute("aria-controls")).hidden = !on;
    if (on && focus) t.focus();
  }
  $("playlist-title").textContent = which === "tracks" ? "Tracks" : "Race Playlist";
  if (which === "tracks") tkLoad().then(tkRender);
}
function bindLibraryTabs() {
  const list = document.querySelector(".pl-tabs");
  if (!list) return;
  const order = ["races", "tracks"];
  list.addEventListener("click", (e) => { const t = e.target.closest("[role=tab]"); if (t) setLibraryTab(t.id.slice(4)); });
  list.addEventListener("keydown", (e) => {
    const cur = order.indexOf(document.activeElement?.id?.slice(4));
    if (cur < 0) return;
    let to = null;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") to = (cur + 1) % order.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") to = (cur + order.length - 1) % order.length;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = order.length - 1;
    if (to == null) return;
    e.preventDefault();
    setLibraryTab(order[to], true); // selection follows focus
  });
  $("tk-q").addEventListener("input", (e) => { tk.q = e.target.value; tkRender(); });
}
function bindPlaylist() {
  const btn = $("playlist-btn"), dlg = $("playlist");
  if (!btn || !dlg) return;
  btn.addEventListener("click", async () => {
    await pqLoadRaces();
    if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", "");
    pqRender();
    if (!$("panel-tracks").hidden) tkRender();
  });
  // closedby="any" fallback for browsers without it: tap the backdrop to close
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  bindLibraryTabs();
  $("pq-clear").addEventListener("click", () => { pq.q = Q.clear(pq.q); pq.active = false; pqSave(); pqRender(); pqAnnounce("Queue cleared"); });
  pqBindReorder($("pq-list"));
  $("q-loop").addEventListener("click", () => { pq.q = Q.cycleLoop(pq.q); pqSave(); pqTransport(); });
  $("q-skip").addEventListener("click", async () => {
    await pqLoadRaces();
    const go = queueDriving() ? Q.skip(pq.q) : (pq.q.ids.length ? { index: Math.max(0, pq.q.index), restart: false } : null);
    if (go) pqPlay(go.index, go.restart);
  });
  $("q-back").addEventListener("click", async () => {
    const eng = state.engine;
    if (!queueDriving()) { // no queue on screen: back just restarts the race
      if (live.mode === "live" || !eng) return;
      cancelReplayLoop(); eng.set_playhead(0); eng.set_playing(true); return;
    }
    const go = Q.back(pq.q, eng.playhead());
    if (go) pqPlay(go.index, go.restart);
  });
  // restore the saved queue (and its loop mode) quietly; it starts driving only when the user plays from it
  pqLoadRaces().then(() => pqTransport());
}

async function loadFirstAvailablePack(first) {
  const title = $("session-title");
  const want = TRACK_PARAM ? PACKS.filter((p) => p.alias === TRACK_PARAM || p.id === TRACK_PARAM) : [];
  for (const p of [...(first ? [first] : []), ...want, ...PACKS]) {
    try {
      const res = await fetch(p.url, { cache: "force-cache" });
      if (!res.ok) continue;
      title.textContent = `Loading ${p.label}…`;
      const text = await res.text();
      return { pack: p, text };
    } catch {
      /* try next */
    }
  }
  throw new Error("No race pack found. Run scripts/pack_session.py first.");
}

/** Load a replay pack into the WASM engine and gather what the UI needs (drivers, laps, track, scenery, weather). */
async function prepareReplay(engine, pack, text) {
  // scenery (terrain, buildings, roads) is optional: start it now, don't block on it
  const sceneryP = pack.scenery
    ? fetch(pack.scenery, { cache: "force-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    : Promise.resolve(null);
  $("session-title").textContent = `Parsing ${pack.label}…`;
  if (globalThis.scheduler?.yield) await scheduler.yield();
  const weatherP = pack.weather ? fetch(pack.weather).then((r) => (r.ok ? r.json() : null)).catch(() => null) : Promise.resolve(null);
  const metaP = pack.meta ? fetch(pack.meta).then((r) => (r.ok ? r.json() : null)).catch(() => null) : Promise.resolve(null);
  engine.load_pack(text);
  engine.set_speed(4);
  engine.set_battle_zoom(new URLSearchParams(location.search).has("battle"));
  engine.set_gps_mode(false);
  const session = JSON.parse(engine.session_json());
  const drivers = JSON.parse(engine.drivers_json());
  const meta = await metaP;
  for (const d of drivers) {
    const m = meta?.drivers?.[d.n];
    if (m) Object.assign(d, { first: m.first, last: m.last, cc: m.cc, photo: m.photo });
  }
  const laps = new Map();
  for (const [n, arr] of Object.entries(meta?.laps || {})) laps.set(Number(n), arr);
  const b = {
    engine, pack, session, drivers, laps, isReplay: true, track: JSON.parse(engine.track_json()), scenery: null,
    weather: await weatherP, title: pack.title || `${session.year} ${session.name} · ${session.session}`, dopNote: "",
  };
  const ck = pack.circuitKey;
  if (pack.corners?.length) b.track = attachCorners(b.track, pack.corners);
  else if (ck) {
    try {
      circuitReg ||= await fetch("./data/circuits.json").then((r) => r.json());
      b.track = attachCorners(b.track, circuitReg.circuits?.[ck]?.corners);
    } catch { /* labels stay off if the registry is missing */ }
  }
  // Scenery is optional and must not block the first paint, but a cached pack often
  // resolves in the same turn. If we ignore it until later, main() / swapIn() start
  // a TrackView with no terrain and the then-callback can miss because state.track
  // is not this pack yet — that is how the off-air replay lost the 3D basemap.
  const applyScenery = (sc) => {
    b.scenery = sc;
    if (live.mode === "live" || state.engine !== engine) return;
    if (state.track === b.track) {
      state.scenery = sc;
      state.trackView = null; // rebuilt with scenery on next frame
    }
  };
  let settled = false;
  const pending = sceneryP.then((sc) => { settled = true; applyScenery(sc); });
  if (!settled) await Promise.resolve(); // one microtask: a fulfilled fetch applies now
  if (!settled) pending.catch(() => {});
  return b;
}

async function main() {
  loadWireframe();
  loadAutoLive();
  onWireframeChange((on) => {
    if (!on) state.trackView?.dropHolo();
    // The next frame's syncMapStack / drawCars picks up the new mode.
  });
  bind();
  $("session-title").textContent = "Starting engine…";
  await init();
  const engine = new Engine();
  state.engine = engine;
  // Live is selected by default: with nothing on air, start on the latest session replay (not with ?sim / ?track previews)
  const man = SIM || TRACK_PARAM || BOARD_PARAM ? null : await loadManifest();
  const { pack, text } = await loadFirstAvailablePack(man && offairPack(man));
  const rb = await prepareReplay(engine, pack, text);
  state.session = rb.session;
  state.drivers = rb.drivers;
  state.laps = rb.laps;
  state.driverByN = new Map(state.drivers.map((d) => [d.n, d]));
  state.track = rb.track;
  state.scenery = rb.scenery;
  $("session-title").textContent = rb.title;
  refreshStandings();
  $("scrub").max = String(Math.floor(engine.duration_ms()));
  $("lap").max = String(engine.max_lap());

  // the theme picker is gone: always F1Dash red (clear any saved pick)
  try { localStorage.removeItem("f1dash-theme"); } catch {}

  doppler = new Doppler({
    root: $("doppler"), canvas: $("dop-canvas"), moist: $("dop-moist"), rain: $("dop-rain"),
    rainLbl: $("dop-rain-lbl"), rainSub: $("dop-rain-sub"), note: $("dop-note"),
  });
  doppler.setTrack(state.track.outline);
  doppler.setWeather(rb.weather);
  doppler.setVisible(state.layers.doppler);

  rb.dopNote = $("dop-note")?.textContent || "";
  live.replay = rb;
  if (man) live.offair = { man, active: !!pack.offair, schedule: null, scheduleAt: 0, endT: 0 };
  engine.set_playing(true);
  requestAnimationFrame(loop);
  bindLive();
  bindPlaylist();
  loadTimingBoard();
  if (DEBUG) {
    window.__f1dash = { engine, getState: () => state, tower };
  }

  bindRefresh();
}

/** In-app refresh for installed / standalone PWAs (iPad Safari has no reload button).
 *  Checks for a waiting service worker, activates it on tap, then reloads.
 *  Never reloads on its own, so a live session is not interrupted. */
function bindRefresh() {
  const btn = $("refresh-btn");
  const menuBtn = $("refresh-menu-btn");
  const buttons = [btn, menuBtn].filter(Boolean);
  if (!buttons.length) return;
  const hint = "Update available, tap to refresh";
  const setBusy = (on) => { for (const b of buttons) { b.classList.toggle("busy", on); b.disabled = on; } };
  const markUpdate = (on) => {
    for (const b of buttons) {
      b.classList.toggle("has-update", on);
      if (b === btn) { b.title = on ? hint : "Refresh"; b.setAttribute("aria-label", on ? hint : "Refresh app"); }
      const sub = b.querySelector("small");
      if (sub) sub.textContent = on ? hint : "Check for a new version";
    }
  };
  let armed = false; // only reload after a user tap, never on a background controllerchange
  const applyAndReload = async (reg) => {
    armed = true;
    const waiting = reg?.waiting;
    if (waiting) {
      const done = new Promise((res) => {
        navigator.serviceWorker.addEventListener("controllerchange", res, { once: true });
        setTimeout(res, 1500);
      });
      waiting.postMessage({ type: "SKIP_WAITING" });
      await done;
    }
    location.reload();
  };
  const watch = (reg) => {
    if (!reg) return;
    const onState = (sw) => {
      if (sw && sw.state === "installed" && navigator.serviceWorker.controller) markUpdate(true);
    };
    if (reg.waiting) markUpdate(true);
    if (reg.installing) {
      const inst = reg.installing;
      inst.addEventListener("statechange", () => onState(inst));
    }
    reg.addEventListener("updatefound", () => {
      const inst = reg.installing;
      if (inst) inst.addEventListener("statechange", () => onState(inst));
    });
  };
  const onRefresh = async () => {
    setBusy(true);
    try {
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) {
          try { await reg.update(); } catch { /* offline or iOS cache; still reload */ }
          await applyAndReload(reg);
          return;
        }
      }
    } catch { /* fall through to a plain reload */ }
    location.reload();
  };
  for (const b of buttons) b.addEventListener("click", onRefresh);
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).then((reg) => {
    watch(reg);
    const check = () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); };
    document.addEventListener("visibilitychange", check);
  }).catch(() => {});
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (armed) location.reload();
  });
}

main().catch((err) => {
  console.error(err);
  $("session-title").textContent = err.message || String(err);
});
