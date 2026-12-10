// Music layer: Audius playlist player, bottom visualizer, and the bass value
// that lifts the track glow. Audio comes straight from Audius (CORS `*` on
// every redirect hop), so an <audio crossorigin="anonymous"> element can feed
// a Web Audio AnalyserNode. No API key needed; Audius asks for `app_name`.
import { glowFx, carFx } from "./fx.js";
import { wireframeOn, onWireframeChange } from "./prefs.js";

const API = "https://api.audius.co/v1";
const APP = "F1Dash";
const KEY = "f1dash-music-v1";
const $ = (id) => document.getElementById(id);
const mmReduce = matchMedia("(prefers-reduced-motion: reduce)");
const mmCoarse = matchMedia("(pointer: coarse)");

const prefs = { shuffle: false, loop: "off", volume: 0.8, idx: 0 };
try { Object.assign(prefs, JSON.parse(localStorage.getItem(KEY) || "{}")); } catch {}
if (!["off", "list", "one"].includes(prefs.loop)) prefs.loop = "off";
prefs.volume = Number.isFinite(+prefs.volume) ? Math.min(1, Math.max(0, +prefs.volume)) : 0.8;
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch {} };

let tracks = [];
let order = [];          // play order (indices into tracks)
let pos = 0;             // position in `order`
let showCtrl = false, showViz = false;
// Visualizer effects, rendered into the Visualizer popup from this list so
// new ones are easy to add. Bottom-strip parts also need the Visualizer
// layer on; track effects run whenever music is playing, even if that layer
// is off. Reflection rides with bars; the waveform halo rides with waves.
// Tilt shift (Camera) is a view effect and works with or without music.
// Track sliders: 0 = off, 1 = the original intensity, 2 = 2×.
export const VIZ_GROUPS = [
  { id: "strip", label: "Bottom strip" },
  { id: "track", label: "Track" },
  { id: "camera", label: "Camera" },
  { id: "cars", label: "Cars" },
];
export const VIZ_FX = [
  { id: "bars", group: "strip", type: "toggle", label: "Bars", hint: "Spectrum and reflection", def: true },
  { id: "waves", group: "strip", type: "toggle", label: "Waves", hint: "Waveform and halo", def: true },
  { id: "particles", group: "strip", type: "toggle", label: "Particles", hint: "Floating motes", def: true },
  { id: "glow", group: "track", type: "slider", label: "Bass glow", hint: "Track brightness", min: 0, max: 2, step: 0.05, def: 1 },
  { id: "pulse", group: "track", type: "slider", label: "Track pulse", hint: "Width swell and ripple", min: 0, max: 2, step: 0.05, def: 1 },
  { id: "jump", group: "track", type: "slider", label: "Track jump", hint: "Hop on the beat", min: 0, max: 2, step: 0.05, def: 1 },
  { id: "jitter", group: "track", type: "slider", label: "Rail jitter", hint: "Rails shake to the music", min: 0, max: 2, step: 0.05, def: 0.5 },
  // Not audio-driven: blurs the map toward the top and bottom, track in focus.
  { id: "tilt", group: "camera", type: "slider", label: "Tilt shift", hint: "Miniature-style blur, track in focus", min: 0, max: 2, step: 0.05, def: 0.6 },
  // Not audio-driven: how much the selected driver's hologram car grows.
  { id: "selsize", group: "cars", type: "choice", label: "Selected car size", hint: "Grows the selected driver's car", options: [1.5, 2, 4], def: 2 },
  { id: "spill", group: "track", type: "slider", label: "Glow light spill", hint: "Glow lights buildings and terrain it touches", min: 0, max: 2, step: 0.05, def: 1 },
];
export function defaultViz() {
  return Object.fromEntries(VIZ_FX.map((fx) => [fx.id, fx.def]));
}
export function migrateViz(raw) {
  const next = defaultViz();
  if (!raw || typeof raw !== "object") return next;
  for (const fx of VIZ_FX) {
    if (!(fx.id in raw)) continue;
    const v = raw[fx.id];
    if (fx.type === "toggle") next[fx.id] = !!v;
    else if (fx.type === "choice") next[fx.id] = fx.options.includes(+v) ? +v : fx.def;
    else if (typeof v === "boolean") next[fx.id] = v ? fx.def : 0;
    else {
      const n = +v;
      next[fx.id] = Number.isFinite(n) ? Math.min(fx.max, Math.max(fx.min, n)) : fx.def;
    }
  }
  return next;
}
export function fmtVizSlider(v) {
  const n = +v;
  if (!Number.isFinite(n) || n < 0.001) return "Off";
  let s = n.toFixed(2);
  if (s.endsWith("0")) s = s.slice(0, -1);
  if (s.endsWith(".0")) s = s.slice(0, -2);
  return `${s}×`;
}

const vizParts = defaultViz();
const amt = (k) => Math.max(0, +vizParts[k] || 0);
const canvasWanted = () => showViz && (vizParts.bars || vizParts.waves || vizParts.particles);
const wantsVizAn = () => canvasWanted() && (vizParts.bars || vizParts.waves);
const wantsBassAn = () => amt("glow") || amt("pulse") || amt("jump") || amt("jitter") || (canvasWanted() && vizParts.particles);
const wantsAnyAn = () => wantsVizAn() || wantsBassAn();
// Jump spring: underdamped impulse so a kick rises in ~50 ms, then settles
// over ~330 ms with a ~16% undershoot. ζ = 0.5, ωn ≈ 24.2, ωd ≈ 20.9.
const JUMP_ZETA_WN = 12.09;
const JUMP_WD = 20.94;
const JUMP_PEAK_T = 0.05;
const JUMP_NORM = Math.exp(-JUMP_ZETA_WN * JUMP_PEAK_T) * Math.sin(JUMP_WD * JUMP_PEAK_T);
const JUMP_REFRACT = 150;
const JUMP_ONSET = 0.45;
let beatT = -1, beatAmp = 0, lastBeatAt = -1e9, prevLevel = 0;
let playing = false;
let audio = null;        // <audio>
let ctx = null, srcNode = null, gain = null, vizAn = null, bassAn = null;
let tapViz = false, tapBass = false;
let plain = false;       // fallback: analysis unavailable, play without Web Audio
let errStreak = 0, retried = false;
let ui = null;

// ---------- playlist ----------
let loading = null;
function loadPlaylist() {
  loading ||= fetch("./music/playlist.json").then((r) => r.json()).then((j) => {
    tracks = (j.tracks || []).filter((t) => t && t.id);
    if (prefs.idx >= tracks.length) prefs.idx = 0;
    buildOrder(prefs.idx);
    renderTrack();
  }).catch((e) => { console.warn("music: playlist", e); setStatus("Playlist unavailable"); });
  return loading;
}
function buildOrder(startIdx) {
  const n = tracks.length;
  order = [...Array(n).keys()];
  if (prefs.shuffle) {
    for (let i = n - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [order[i], order[j]] = [order[j], order[i]]; }
    const k = order.indexOf(startIdx);
    if (k > 0) [order[0], order[k]] = [order[k], order[0]];
    pos = 0;
  } else pos = Math.max(0, order.indexOf(startIdx));
}
const cur = () => tracks[order[pos]];

// ---------- audio graph ----------
function streamUrl(t) { return `${API}/tracks/${encodeURIComponent(t.id)}/stream?app_name=${APP}`; }

function makeAudio() {
  const a = document.createElement("audio");
  a.crossOrigin = "anonymous";       // required for the analyser to see real samples
  a.preload = "auto";
  a.setAttribute("playsinline", "");
  a.setAttribute("hidden", "");
  a.loop = prefs.loop === "one";
  document.body.appendChild(a);
  // Ignore events from an element we've already swapped out.
  const L = (ev, fn) => a.addEventListener(ev, (e) => { if (a === audio) fn(e); });
  L("play", () => { playing = true; syncPlay(); });
  L("pause", () => { playing = false; syncPlay(); });
  L("ended", onEnded);
  L("timeupdate", onTime);
  L("durationchange", onTime);
  L("playing", () => { errStreak = 0; retried = false; setStatus(""); });
  L("waiting", () => setStatus("Buffering…"));
  L("error", onError);
  return a;
}

function ensureGraph() {
  if (ctx || plain) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) { plain = true; return; }
  try {
    // Lets iOS keep playing with the ringer switch on silent and in the background.
    if (navigator.audioSession) navigator.audioSession.type = "playback";
  } catch {}
  ctx = new AC({ latencyHint: "playback" });
  srcNode = ctx.createMediaElementSource(audio);
  gain = ctx.createGain();
  gain.gain.value = prefs.volume;
  vizAn = ctx.createAnalyser();
  vizAn.fftSize = 2048;
  vizAn.smoothingTimeConstant = mmReduce.matches ? 0.88 : 0.78;
  bassAn = ctx.createAnalyser();
  bassAn.fftSize = 1024;
  bassAn.smoothingTimeConstant = 0.15;
  // Analysers tap the source before the volume so the visuals don't depend on it.
  // They are connected only while a part actually needs them (see syncAnalysers).
  srcNode.connect(gain).connect(ctx.destination);
  viz.setAnalyser(vizAn);
  syncAnalysers();
}

function setTap(node, want, flag) {
  if (!srcNode || !node) return flag;
  if (want && !flag) { srcNode.connect(node); return true; }
  if (!want && flag) { try { srcNode.disconnect(node); } catch {} return false; }
  return flag;
}
function syncAnalysers() {
  if (!srcNode || plain) return;
  const on = playing && !document.hidden;
  tapViz = setTap(vizAn, on && wantsVizAn(), tapViz);
  tapBass = setTap(bassAn, on && wantsBassAn(), tapBass);
}

// If the browser refuses to expose the samples (it outputs silence for a
// tainted stream), swap to a plain element so the music still plays.
let zeroMs = 0;
function checkTaint(dt, bins) {
  if (plain || !audio || audio.paused || audio.currentTime < 6) { zeroMs = 0; return; }
  let any = 0;
  for (let i = 0; i < bins.length; i += 8) any |= bins[i];
  zeroMs = any ? 0 : zeroMs + dt;
  if (zeroMs > 5000) {
    console.warn("music: analyser sees silence, falling back to plain playback");
    const t = audio.currentTime, idx = order[pos];
    plain = true; zeroMs = 0;
    try { srcNode.disconnect(); ctx.close(); } catch {}
    ctx = srcNode = gain = vizAn = bassAn = null;
    tapViz = tapBass = false;
    viz.setAnalyser(null);
    audio.pause(); audio.removeAttribute("src"); audio.load();
    audio.remove();
    audio = makeAudio(); audio.crossOrigin = null; audio.volume = prefs.volume;
    load(idx, t, true);
  }
}

function load(idx, at = 0, autoplay = false) {
  const t = tracks[idx];
  if (!t || !audio) return;
  prefs.idx = idx; save();
  audio.src = streamUrl(t);
  if (at > 0) audio.addEventListener("loadedmetadata", () => { try { audio.currentTime = at; } catch {} }, { once: true });
  renderTrack();
  setMeta();
  if (autoplay) play();
}

async function play() {
  if (!tracks.length) await loadPlaylist();
  if (!audio) audio = makeAudio();
  ensureGraph();
  if (!audio.src) load(order[pos] ?? 0);
  // Resume inside the user gesture (iOS starts contexts suspended).
  if (ctx && ctx.state !== "running") ctx.resume().catch(() => {});
  try { await audio.play(); }
  catch (e) { if (e.name !== "AbortError") { console.warn("music: play", e); setStatus("Tap play to start"); } }
}
function pause() { audio?.pause(); }
function toggle() { (audio && !audio.paused) ? pause() : play(); }

function go(step) {
  if (!tracks.length) return;
  const wasPlaying = !!audio && !audio.paused;
  let p = pos + step;
  if (p >= order.length) { if (prefs.shuffle) { buildOrder(order[order.length - 1]); p = 1 % order.length; } else p = 0; }
  if (p < 0) p = order.length - 1;
  pos = p;
  retried = false;
  if (!audio) { prefs.idx = order[pos]; save(); renderTrack(); return; }
  load(order[pos], 0, wasPlaying || playing);
}
function back() {
  if (audio && audio.currentTime > 3) { audio.currentTime = 0; return; }
  go(-1);
}
function next() { go(1); }

function onEnded() {
  if (prefs.loop === "one") { audio.currentTime = 0; play(); return; }
  if (pos + 1 < order.length || prefs.loop === "list") { go(1); if (audio.paused) play(); return; }
  // End of the list with repeat off: stop and park on the first track.
  pos = 0; load(order[0], 0, false);
}

function onError() {
  const t = cur();
  if (!t || !audio?.getAttribute("src")) return;
  // Signed content-node URLs expire; one reload at the same spot usually fixes it.
  if (!retried) { retried = true; load(order[pos], audio.currentTime || 0, true); return; }
  errStreak++;
  if (errStreak >= 3) { setStatus("Audius isn't responding — try again later"); pause(); return; }
  setStatus("Track unavailable, skipping…");
  setTimeout(() => { retried = false; go(1); }, 900);
}

// ---------- Media Session (lock screen / Control Center) ----------
function setMeta() {
  const t = cur();
  if (!("mediaSession" in navigator) || !t) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title, artist: t.artist, album: "F1Dash · on Audius",
      artwork: t.artwork ? [{ src: t.artwork, sizes: "480x480", type: "image/jpeg" }] : [],
    });
  } catch {}
}
function bindMediaSession() {
  if (!("mediaSession" in navigator)) return;
  const ms = navigator.mediaSession;
  const h = (a, fn) => { try { ms.setActionHandler(a, fn); } catch {} };
  h("play", () => play());
  h("pause", () => pause());
  h("stop", () => pause());
  h("previoustrack", () => back());
  h("nexttrack", () => next());
  h("seekto", (d) => { if (audio && Number.isFinite(d.seekTime)) audio.currentTime = d.seekTime; });
}
let lastPos = 0;
function positionState() {
  if (!("mediaSession" in navigator) || !navigator.mediaSession.setPositionState || !audio) return;
  const d = audio.duration;
  if (!Number.isFinite(d) || d <= 0) return;
  try { navigator.mediaSession.setPositionState({ duration: d, playbackRate: audio.playbackRate || 1, position: Math.min(d, audio.currentTime) }); } catch {}
}

// ---------- UI ----------
const ICONS = {
  shuffle: '<path d="M3 7h3.5c2.2 0 3.3 1 4.6 3.1l1.8 3.8c1.3 2.1 2.4 3.1 4.6 3.1H21M3 17h3.5c1.4 0 2.3-.4 3.1-1.2M14.4 8.2c.8-.8 1.7-1.2 3.1-1.2H21M18 4l3 3-3 3M18 14l3 3-3 3"/>',
  back: '<path d="M6 5v14"/><path d="M19 5.5v13L9 12z" fill="currentColor"/>',
  play: '<path d="M8 5.2v13.6L19 12z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7.5 5h3v14h-3zM13.5 5h3v14h-3z" fill="currentColor" stroke="none"/>',
  next: '<path d="M18 5v14"/><path d="M5 5.5v13L15 12z" fill="currentColor"/>',
  loop: '<path d="M4 11V9.5A2.5 2.5 0 0 1 6.5 7H19M16 4l3 3-3 3M20 13v1.5a2.5 2.5 0 0 1-2.5 2.5H5M8 20l-3-3 3-3"/>',
  vol: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z" fill="currentColor"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
};
const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[k]}</svg>`;

function buildUI() {
  const root = $("music");
  root.innerHTML = `
    <a class="mu-art" id="mu-art-link" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true"><img id="mu-art" alt="" width="48" height="48" decoding="async" /></a>
    <div class="mu-meta">
      <div class="mu-line"><a id="mu-title" class="mu-title" target="_blank" rel="noopener">Music</a></div>
      <div class="mu-line mu-sub"><a id="mu-artist" class="mu-artist" target="_blank" rel="noopener"></a><a class="mu-src" href="https://audius.co" target="_blank" rel="noopener">on Audius</a></div>
      <div class="mu-prog"><span class="mu-t" id="mu-t">0:00</span><div class="mu-bar" id="mu-bar" role="progressbar" aria-label="Track progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i id="mu-fill"></i></div><span class="mu-t" id="mu-d">0:00</span></div>
    </div>
    <div class="mu-ctrl" role="toolbar" aria-label="Music controls" focusgroup="toolbar wrap">
      <button type="button" class="mu-btn" id="mu-shuffle" aria-label="Shuffle" title="Shuffle" aria-pressed="false">${svg("shuffle")}</button>
      <button type="button" class="mu-btn" id="mu-back" aria-label="Previous" title="Previous (restarts if past 3 s)">${svg("back")}</button>
      <button type="button" class="mu-btn mu-play" id="mu-play" aria-label="Play" title="Play">${svg("play")}</button>
      <button type="button" class="mu-btn" id="mu-next" aria-label="Next" title="Next">${svg("next")}</button>
      <button type="button" class="mu-btn mu-loop" id="mu-loop" aria-label="Repeat" title="Repeat: off" aria-pressed="false" data-mode="off">${svg("loop")}<span class="mu-one" aria-hidden="true">1</span></button>
      <label class="mu-vol" title="Volume">${svg("vol")}<span class="visually-hidden">Volume</span><input id="mu-vol" type="range" min="0" max="1" step="0.01" /></label>
    </div>
    <p id="mu-status" class="mu-status" role="status"></p>`;
  ui = {
    root, art: $("mu-art"), artLink: $("mu-art-link"), title: $("mu-title"), artist: $("mu-artist"),
    t: $("mu-t"), d: $("mu-d"), bar: $("mu-bar"), fill: $("mu-fill"),
    shuffle: $("mu-shuffle"), back: $("mu-back"), play: $("mu-play"), next: $("mu-next"), loop: $("mu-loop"),
    vol: $("mu-vol"), status: $("mu-status"),
  };
  ui.art.addEventListener("error", () => { ui.art.removeAttribute("src"); ui.artLink.classList.add("noart"); });
  ui.play.addEventListener("click", toggle);
  ui.back.addEventListener("click", back);
  ui.next.addEventListener("click", next);
  ui.shuffle.addEventListener("click", () => {
    prefs.shuffle = !prefs.shuffle; save();
    buildOrder(order[pos] ?? prefs.idx);
    syncModes();
  });
  ui.loop.addEventListener("click", () => {
    prefs.loop = { off: "list", list: "one", one: "off" }[prefs.loop]; save();
    if (audio) audio.loop = prefs.loop === "one";
    syncModes();
    setStatus(`Repeat ${{ off: "off", list: "playlist", one: "this track" }[prefs.loop]}`);
  });
  ui.vol.value = String(prefs.volume);
  ui.vol.addEventListener("input", () => {
    prefs.volume = +ui.vol.value; save();
    if (gain && ctx) gain.gain.setTargetAtTime(prefs.volume, ctx.currentTime, 0.02);
    else if (audio) audio.volume = prefs.volume;
  });
  rovingFallback(root.querySelector(".mu-ctrl"));
  syncModes(); syncPlay();
}

// focusgroup is new; give older browsers the same single-tab-stop arrow keys.
function rovingFallback(bar) {
  if ("focusgroup" in HTMLElement.prototype) return;
  const items = () => [...bar.querySelectorAll("button, input")];
  items().forEach((el, i) => { el.tabIndex = i === 0 ? 0 : -1; });
  bar.addEventListener("keydown", (e) => {
    const list = items(), i = list.indexOf(document.activeElement);
    if (i < 0 || (list[i].type === "range" && (e.key === "ArrowLeft" || e.key === "ArrowRight"))) return;
    let j = null;
    if (e.key === "ArrowRight") j = (i + 1) % list.length;
    else if (e.key === "ArrowLeft") j = (i - 1 + list.length) % list.length;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = list.length - 1;
    if (j === null) return;
    e.preventDefault();
    list[i].tabIndex = -1; list[j].tabIndex = 0; list[j].focus();
  });
}

function syncModes() {
  if (!ui) return;
  ui.shuffle.setAttribute("aria-pressed", String(prefs.shuffle));
  ui.loop.setAttribute("aria-pressed", String(prefs.loop !== "off"));
  ui.loop.dataset.mode = prefs.loop;
  ui.loop.title = `Repeat: ${{ off: "off", list: "playlist", one: "this track" }[prefs.loop]}`;
}
function syncPlay() {
  if (ui) {
    ui.play.innerHTML = svg(playing ? "pause" : "play");
    ui.play.setAttribute("aria-label", playing ? "Pause" : "Play");
    ui.play.title = playing ? "Pause" : "Play";
    ui.root.classList.toggle("is-playing", playing);
  }
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : (audio?.src ? "paused" : "none");
  viz.setPlaying(playing);
  updateNowPlaying();
}
function renderTrack() {
  const t = cur() || tracks[prefs.idx];
  if (!ui || !t) return;
  ui.title.textContent = t.title;
  ui.title.href = t.permalink;
  ui.artist.textContent = t.artist;
  ui.artist.href = `https://audius.co/${encodeURIComponent(t.handle)}`;
  ui.artLink.href = t.permalink;
  ui.artLink.classList.remove("noart");
  if (t.artwork) ui.art.src = t.artwork; else { ui.art.removeAttribute("src"); ui.artLink.classList.add("noart"); }
  ui.d.textContent = fmt(t.duration);
  ui.t.textContent = "0:00";
  ui.fill.style.transform = "scaleX(0)";
}
const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
function onTime() {
  if (!ui || !audio) return;
  const d = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (cur()?.duration || 0);
  const f = d ? Math.min(1, audio.currentTime / d) : 0;
  ui.fill.style.transform = `scaleX(${f.toFixed(4)})`;
  ui.bar.setAttribute("aria-valuenow", String(Math.round(f * 100)));
  ui.t.textContent = fmt(audio.currentTime);
  ui.d.textContent = fmt(d);
  const now = performance.now();
  if (now - lastPos > 5000) { lastPos = now; positionState(); }
}
let statusT = 0;
function setStatus(msg) {
  if (!ui) return;
  ui.status.textContent = msg;
  clearTimeout(statusT);
  if (msg && !/Buffering/.test(msg)) statusT = setTimeout(() => { ui.status.textContent = ""; }, 2600);
}


function updateNowPlaying() {
  const note = $("layers-now");
  const show = playing && !showCtrl;
  if (note) note.hidden = !show;
  $("layers")?.classList.toggle("has-now-playing", show);
  const btn = $("layers-btn");
  if (btn) {
    if (show) btn.setAttribute("title", "Music is playing");
    else btn.removeAttribute("title");
  }
}

// ---------- visualizer ----------
const viz = (() => {
  let cv = null, g = null, an = null, freq = null, wave = null, bassBuf = null;
  let raf = 0, last = 0, drawAcc = 0, active = false, fade = 0, visible = false;
  let W = 0, H = 0, dpr = 1, bars = [], parts = [];
  let env = 0, peak = 0.35, prevEnv = 0, ripPos = 0, ripAmp = 0, jitEnv = 0, jitBurst = 0;
  const MONO = "rgb(228, 236, 248)"; // cool near-white, matches the rails
  const reduce = () => mmReduce.matches;

  function init() {
    cv = $("music-viz");
    g = cv.getContext("2d", { alpha: true, desynchronized: true });
    const ro = new ResizeObserver((ents) => {
      const e = ents[0];
      const box = e.contentBoxSize?.[0];
      resize(box ? box.inlineSize : e.contentRect.width, box ? box.blockSize : e.contentRect.height);
    });
    ro.observe(cv);
    document.addEventListener("visibilitychange", () => {
      syncAnalysers();
      if (document.hidden) park(); else kick();
    });
    mmReduce.addEventListener?.("change", () => { seedParticles(); idle(); });
  }
  function resize(cssW, cssH) {
    // Cap the backing store at 1.5x so retina iPads don't pay for 4x the pixels.
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    W = Math.max(1, Math.round(cssW * dpr)); H = Math.max(1, Math.round(cssH * dpr));
    if (cv.width !== W) cv.width = W;
    if (cv.height !== H) cv.height = H;
    const n = Math.max(24, Math.min(reduce() ? 48 : 96, Math.round(cssW / (reduce() ? 16 : 11))));
    bars = new Float32Array(n);
    seedParticles();
    if (!raf) idle();
  }
  function seedParticles() {
    const n = reduce() ? 0 : (mmCoarse.matches ? 18 : 34);
    parts = Array.from({ length: n }, () => ({ x: Math.random(), y: Math.random(), vx: (Math.random() - 0.5) * 0.012, vy: -0.01 - Math.random() * 0.03, r: 0.6 + Math.random() * 1.6, c: Math.random() < 0.55 }));
  }
  // Log-spaced bands from ~32 Hz to ~14 kHz.
  function bandEdges(n, bins, sr) {
    const hz = sr / 2 / bins, out = new Uint16Array(n + 1);
    for (let i = 0; i <= n; i++) out[i] = Math.min(bins - 1, Math.max(1, Math.round((32 * Math.pow(14000 / 32, i / n)) / hz)));
    return out;
  }
  let edges = null, edgesKey = "";

  function needsEnv() {
    return amt("glow") || amt("pulse") || amt("jump") || amt("jitter") || (visible && vizParts.particles);
  }
  function needsTick() {
    return (active && wantsAnyAn()) || env > 0.001 || jitEnv > 0.001 || jitBurst > 0.001 || (visible && fade > 0) || beatT >= 0;
  }
  function frame(ts) {
    raf = 0;
    const dt = last ? Math.min(100, ts - last) : 16.7;
    last = ts;
    const live = active && !document.hidden && !plain;
    // Track effects (and particle envelope) run even when the strip is hidden.
    if (needsEnv()) updateBass(dt, live);
    else if (env || glowFx.bass || glowFx.pulse || glowFx.jump || glowFx.jitter || ripAmp || beatT >= 0 || jitBurst) zeroFx();
    // Canvas work only while at least one strip part is on.
    if (visible) {
      fade = live ? Math.min(1, fade + dt / 250) : Math.max(0, fade - dt / 600);
      drawAcc += dt;
      const step = (mmCoarse.matches || reduce()) ? 1000 / 31 : 0;
      if (drawAcc >= step) { draw(drawAcc, live); drawAcc = 0; }
    }
    if (needsTick()) raf = requestAnimationFrame(frame);
    else { zeroFx(); if (visible) idle(); last = 0; }
  }
  function updateBass(dt, live) {
    let level = 0;
    if (live && bassAn && tapBass) {
      bassBuf ||= new Uint8Array(bassAn.frequencyBinCount);
      bassAn.getByteFrequencyData(bassBuf);
      const hz = ctx.sampleRate / bassAn.fftSize;
      const a = Math.max(1, Math.floor(20 / hz)), b = Math.max(a, Math.ceil(150 / hz));
      let s = 0; for (let i = a; i <= b; i++) s += bassBuf[i];
      const raw = s / ((b - a + 1) * 255);
      // Running peak: jumps up instantly, relaxes over a few seconds.
      peak = Math.max(raw, peak * Math.pow(0.5, dt / 3500), 0.2);
      const n = raw / peak;
      level = Math.min(1, Math.max(0, (n - 0.6) / 0.38));
      level = level * level * (3 - 2 * level);
      checkTaint(dt, bassBuf);
    }
    // Fast attack (~35 ms), slow release (~260 ms) so peaks bloom without flicker.
    const tau = level > env ? 35 : 260;
    env += (level - env) * (1 - Math.exp(-dt / tau));
    if (env < 0.0005 && !live) env = 0;
    const glowAmt = amt("glow"), pulseAmt = amt("pulse"), jumpAmt = amt("jump");
    glowFx.bass = glowAmt ? 0.10 * env * glowAmt : 0;
    glowFx.jumpAmt = jumpAmt;
    if (pulseAmt) {
      glowFx.pulse = env * pulseAmt;
      // A single traveling bump leaves the start/finish line on a strong beat.
      if (live && env > 0.55 && prevEnv < 0.55 && ripAmp < 0.25) {
        ripPos = 0;
        ripAmp = 0.65 + 0.35 * env;
      }
      prevEnv = env;
      if (!live) ripAmp = 0;
      else if (ripAmp > 0) {
        ripPos += dt / 2400; // one lap in ~2.4 s
        ripAmp *= Math.pow(0.5, dt / 1400);
        if (ripPos > 1.05 || ripAmp < 0.02) ripAmp = 0;
      }
      glowFx.ripple = ripPos;
      glowFx.rippleAmp = ripAmp;
    } else {
      prevEnv = env;
      glowFx.pulse = 0; glowFx.ripple = 0; glowFx.rippleAmp = 0;
      ripAmp = 0;
    }
    // Jitter reads prevLevel before tickJump updates it, so onsets stay in sync.
    tickJitter(dt, live, level);
    if (jumpAmt) tickJump(dt, live, level);
    else { glowFx.jump = 0; glowFx.squash = 0; beatT = -1; prevLevel = live ? level : 0; }
  }

  function tickJitter(dt, live, bassLevel) {
    const a = amt("jitter");
    // Reduced motion: skip the rail shake entirely (more vestibular than a hop).
    if (!a || reduce()) {
      glowFx.jitter = 0; jitEnv = 0; jitBurst = 0;
      return;
    }
    let mid = 0;
    if (live && bassAn && tapBass && bassBuf) {
      const hz = ctx.sampleRate / bassAn.fftSize;
      const lo = Math.max(1, Math.floor(1500 / hz));
      const hi = Math.max(lo, Math.min(bassBuf.length - 1, Math.ceil(6000 / hz)));
      let s = 0; for (let i = lo; i <= hi; i++) s += bassBuf[i];
      const raw = s / ((hi - lo + 1) * 255);
      mid = Math.min(1, Math.max(0, (raw - 0.22) / 0.55));
      mid = mid * mid * (3 - 2 * mid);
    }
    if (live && bassLevel > JUMP_ONSET && prevLevel <= JUMP_ONSET) jitBurst = Math.max(jitBurst, 0.85 + 0.15 * bassLevel);
    jitBurst *= Math.pow(0.5, dt / 90);
    if (jitBurst < 0.02) jitBurst = 0;
    const tau = mid > jitEnv ? 12 : 90;
    jitEnv += (mid - jitEnv) * (1 - Math.exp(-dt / tau));
    if (jitEnv < 0.0005 && !live) jitEnv = 0;
    glowFx.jitter = a * Math.min(1, Math.max(jitEnv, jitBurst));
  }

  function tickJump(dt, live, level) {
    const now = performance.now();
    if (live && level > JUMP_ONSET && prevLevel <= JUMP_ONSET && now - lastBeatAt >= JUMP_REFRACT) {
      lastBeatAt = now;
      beatT = 0;
      const raw = (level - JUMP_ONSET) / (1 - JUMP_ONSET);
      beatAmp = Math.min(1, Math.max(0.45, raw));
      if (mmReduce.matches) beatAmp *= 0.2;
    }
    prevLevel = live ? level : 0;
    if (!live && beatT < 0) { glowFx.jump = 0; glowFx.squash = 0; return; }
    if (beatT < 0) { glowFx.jump = 0; glowFx.squash = 0; return; }
    beatT += dt / 1000;
    const t = beatT;
    if (t > 0.5) { beatT = -1; glowFx.jump = 0; glowFx.squash = 0; return; }
    const y = beatAmp * Math.exp(-JUMP_ZETA_WN * t) * Math.sin(JUMP_WD * t) / JUMP_NORM;
    glowFx.jump = y;
    // Spread the glow a little as the ribbon lands (negative undershoot).
    glowFx.squash = y < 0 ? Math.min(1, -y / (0.2 * Math.max(0.2, beatAmp))) : 0;
  }
  function draw(dt, live) {
    g.clearRect(0, 0, W, H);
    if (!W || !H) return;
    const mid = H * 0.62, up = H * 0.56, down = H * 0.3;
    const n = bars.length;
    const a = fade;
    const canRead = live && an && tapViz;
    if (vizParts.bars) {
      if (canRead) {
        freq ||= new Uint8Array(an.frequencyBinCount);
        an.getByteFrequencyData(freq);
        if (!tapBass) checkTaint(dt, freq);
        const key = `${n}|${freq.length}|${ctx.sampleRate}`;
        if (key !== edgesKey) { edges = bandEdges(n, freq.length, ctx.sampleRate); edgesKey = key; }
        for (let i = 0; i < n; i++) {
          let m = 0; for (let k = edges[i]; k <= Math.max(edges[i], edges[i + 1] - 1); k++) if (freq[k] > m) m = freq[k];
          const v = Math.pow(m / 255, 1.6);
          bars[i] = v > bars[i] ? v : bars[i] + (v - bars[i]) * Math.min(1, dt / 140);
        }
      } else {
        for (let i = 0; i < n; i++) bars[i] *= Math.pow(0.5, dt / 140);
      }
      const bw = W / n, gap = Math.max(1, bw * 0.28), w = bw - gap;
      // Monochrome bars at 32% opacity, no coloured glow. source-over so the
      // alpha is honest. Reflection is the same colour at ~38% of the bar alpha.
      g.globalCompositeOperation = "source-over";
      g.fillStyle = MONO;
      g.globalAlpha = 0.32 * a;
      g.beginPath();
      for (let i = 0; i < n; i++) { const h = Math.max(1 * dpr, bars[i] * up); g.rect(i * bw + gap / 2, mid - h, w, h); }
      g.fill();
      g.globalAlpha = 0.12 * a;
      g.beginPath();
      for (let i = 0; i < n; i++) { const h = bars[i] * down; if (h > 0.5) g.rect(i * bw + gap / 2, mid + 1 * dpr, w, h); }
      g.fill();
      // centre line
      g.globalAlpha = 0.32 * Math.max(a, 0.35);
      g.fillRect(0, mid, W, Math.max(1, dpr));
    } else if (bars.length) {
      bars.fill(0);
    }
    // particles
    if (vizParts.particles && parts.length) {
      const pulse = 1 + env * 1.6;
      for (const pass of [true, false]) {
        g.fillStyle = pass ? "rgba(70,225,255,1)" : "rgba(190,110,255,1)";
        g.globalAlpha = (0.35 + 0.45 * env) * a;
        g.beginPath();
        for (const p of parts) {
          if (p.c !== pass) continue;
          if (live) { p.x += p.vx * dt / 1000 * (1 + env * 2); p.y += p.vy * dt / 1000 * (1 + env * 2); }
          if (p.y < 0) { p.y = 1; p.x = Math.random(); }
          if (p.x < 0) p.x += 1; else if (p.x > 1) p.x -= 1;
          const r = p.r * dpr * pulse;
          g.rect(p.x * W - r / 2, p.y * H - r / 2, r, r);
        }
        g.fill();
      }
    }
    // Waveform: same cool white as the bars, 32% opacity, a very light halo.
    if (vizParts.waves && canRead) {
      wave ||= new Uint8Array(an.fftSize);
      an.getByteTimeDomainData(wave);
      if (!tapBass && !vizParts.bars) {
        freq ||= new Uint8Array(an.frequencyBinCount);
        an.getByteFrequencyData(freq);
        checkTaint(dt, freq);
      }
      const pts = Math.min(220, Math.round(W / (4 * dpr)));
      const stepS = wave.length / pts, amp = H * (reduce() ? 0.16 : 0.26);
      g.beginPath();
      for (let i = 0; i <= pts; i++) {
        const s = wave[Math.min(wave.length - 1, Math.floor(i * stepS))];
        const y = mid - ((s - 128) / 128) * amp;
        const x = (i / pts) * W;
        if (i) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.globalCompositeOperation = "source-over";
      g.strokeStyle = MONO;
      g.globalAlpha = 0.08 * a; g.lineWidth = 3 * dpr; g.stroke();
      g.globalAlpha = 0.32 * a; g.lineWidth = 1.25 * dpr; g.stroke();
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }
  function idle() {
    if (!g || raf || !visible) return;
    g.clearRect(0, 0, W, H);
    if (!visible || !vizParts.bars) return;
    const mid = H * 0.62;
    g.globalAlpha = 0.32;
    g.fillStyle = MONO;
    g.fillRect(0, mid, W, Math.max(1, dpr));
    g.globalAlpha = 1;
  }
  function kick() {
    if (!raf && needsTick() && !document.hidden) {
      last = 0; raf = requestAnimationFrame(frame);
    }
  }
  function syncParts() {
    if (!visible && g) { fade = 0; drawAcc = 0; g.clearRect(0, 0, W, H); }
    else if (visible && !raf) idle();
    syncAnalysers();
    kick();
  }
  function zeroFx() {
    glowFx.bass = 0; glowFx.pulse = 0; glowFx.ripple = 0; glowFx.rippleAmp = 0;
    glowFx.jump = 0; glowFx.squash = 0; glowFx.jitter = 0;
    env = 0; prevEnv = 0; ripAmp = 0; beatT = -1; beatAmp = 0; prevLevel = 0;
    jitEnv = 0; jitBurst = 0;
  }
  function park() { if (raf) cancelAnimationFrame(raf); raf = 0; last = 0; }
  function setVisible(v) {
    visible = !!v;
    if (!visible) {
      fade = 0; drawAcc = 0;
      if (g) g.clearRect(0, 0, W, H);
    } else {
      idle();
    }
    kick();
  }
  return {
    init,
    setAnalyser(a) { an = a; freq = wave = null; edgesKey = ""; },
    setPlaying(v) { active = !!v; syncAnalysers(); kick(); },
    setVisible, park, idle, syncParts,
  };
})();

// ---------- public ----------
let built = false;
function ensureBuilt() {
  if (built) return;
  built = true;
  buildUI();
  viz.init();
  bindMediaSession();
}

// Hiding a layer never pauses playback. The AudioContext, analyser, Media
// Session, and bass envelope stay alive for as long as the song is playing.
export function setControls(v) {
  showCtrl = !!v;
  if (showCtrl) ensureBuilt();
  const root = $("music");
  if (root) root.hidden = !showCtrl;
  if (showCtrl) loadPlaylist();
  // UI exists after the first open; keep the now-playing dot in sync even
  // when the player was built earlier and is only being hidden.
  if (built) updateNowPlaying();
}

function applyVizVisibility() {
  const want = canvasWanted();
  if (want) ensureBuilt();
  const cv = $("music-viz");
  if (cv) cv.hidden = !want;
  if (built) viz.setVisible(want);
  if (built) viz.syncParts();
  else syncAnalysers();
}

export function setVisualizer(v) {
  showViz = !!v;
  applyVizVisibility();
}

// Called from the Layers menu / Visualizer panel. Track effects honour these
// values even when the Visualizer layer is off, as long as music is playing.
export function setVizParts(p) {
  if (p && typeof p === "object") Object.assign(vizParts, migrateViz(p));
  glowFx.jumpAmt = amt("jump");
  glowFx.tilt = amt("tilt");
  glowFx.spill = amt("spill");
  carFx.selScale = +vizParts.selsize || 2;
  if (!amt("jitter")) glowFx.jitter = 0;
  if (!amt("glow")) glowFx.bass = 0;
  if (!amt("pulse")) { glowFx.pulse = 0; glowFx.ripple = 0; glowFx.rippleAmp = 0; }
  if (!amt("jump")) { glowFx.jump = 0; glowFx.squash = 0; }
  applyVizVisibility();
}

function syncSliderVars(el, fx, value) {
  el.style.setProperty("--attr-min", String(fx.min));
  el.style.setProperty("--attr-max", String(fx.max));
  el.style.setProperty("--control-value", String(value));
  const out = el.parentElement?.querySelector(".viz-fx-readout");
  if (out) out.textContent = fmtVizSlider(value);
  el.setAttribute("aria-valuetext", fmtVizSlider(value));
}

function syncSelsizeLock() {
  const row = document.querySelector('.viz-fx-choice[data-fx="selsize"]');
  if (!row) return;
  const on = wireframeOn();
  row.classList.toggle("is-locked", !on);
  for (const r of row.querySelectorAll("input")) r.disabled = !on;
  const hint = row.querySelector("small");
  if (hint) hint.textContent = on ? "Grows the selected driver's car" : "Turn on Wireframe cars in Account";
}

export function syncVizPanel(values) {
  const v = values || vizParts;
  syncSelsizeLock();
  for (const fx of VIZ_FX) {
    const el = $(`viz-${fx.id}`);
    if (!el) continue;
    if (fx.type === "choice") {
      for (const r of el.querySelectorAll("input")) r.checked = +r.value === +v[fx.id];
    } else if (fx.type === "toggle") el.checked = !!v[fx.id];
    else {
      const n = v[fx.id];
      if (document.activeElement !== el) el.value = String(n);
      syncSliderVars(el, fx, document.activeElement === el ? +el.value : n);
    }
  }
}

export function bindVizPanel(onChange) {
  const body = $("viz-panel-body");
  if (!body || body.dataset.bound) return;
  body.dataset.bound = "1";
  const groups = new Map(VIZ_GROUPS.map((g) => [g.id, g]));
  for (const g of VIZ_GROUPS) {
    const set = document.createElement("fieldset");
    set.className = "viz-fx-group";
    const leg = document.createElement("legend");
    leg.textContent = g.label;
    set.appendChild(leg);
    set.dataset.group = g.id;
    body.appendChild(set);
    groups.set(g.id, set);
  }
  for (const fx of VIZ_FX) {
    const host = groups.get(fx.group) || body;
    if (fx.type === "choice") {
      // Native radios styled as a segmented control: arrow keys and
      // screen readers work for free.
      const row = document.createElement("div");
      row.className = "viz-fx-choice";
      row.dataset.fx = fx.id;
      row.setAttribute("role", "radiogroup");
      row.setAttribute("aria-labelledby", `viz-${fx.id}-lbl`);
      row.innerHTML = `<span class="lr-name" id="viz-${fx.id}-lbl">${fx.label}<small>${fx.hint}</small></span>`
        + `<span class="viz-seg" id="viz-${fx.id}">`
        + fx.options.map((o) => `<label><input type="radio" name="viz-${fx.id}" value="${o}" /><span>${o}×</span></label>`).join("")
        + `</span>`;
      for (const r of row.querySelectorAll("input")) {
        r.checked = +r.value === +vizParts[fx.id];
        r.addEventListener("change", () => { if (r.checked) onChange(fx.id, +r.value); });
      }
      host.appendChild(row);
    } else if (fx.type === "toggle") {
      const lab = document.createElement("label");
      lab.className = "layer-row";
      lab.innerHTML = `<input type="checkbox" id="viz-${fx.id}" /><span class="lr-box"></span><span class="lr-name">${fx.label}<small>${fx.hint}</small></span>`;
      const inp = lab.querySelector("input");
      inp.checked = !!vizParts[fx.id];
      inp.addEventListener("change", () => onChange(fx.id, inp.checked));
      host.appendChild(lab);
    } else {
      const row = document.createElement("div");
      row.className = "viz-fx-slider";
      row.innerHTML = `<span class="lr-name" id="viz-${fx.id}-lbl">${fx.label}<small>${fx.hint}</small></span>`
        + `<span class="viz-fx-readout" id="viz-${fx.id}-out"></span>`
        + `<input type="range" id="viz-${fx.id}" min="${fx.min}" max="${fx.max}" step="${fx.step}" `
        + `aria-labelledby="viz-${fx.id}-lbl" />`;
      const inp = row.querySelector("input");
      inp.value = String(vizParts[fx.id]);
      syncSliderVars(inp, fx, vizParts[fx.id]);
      const emit = () => { syncSliderVars(inp, fx, +inp.value); onChange(fx.id, +inp.value); };
      inp.addEventListener("input", emit);
      inp.addEventListener("change", emit);
      host.appendChild(row);
    }
  }
  syncSelsizeLock();
  onWireframeChange(() => syncSelsizeLock());
}

export function bindVizPanelUi() {
  const panel = $("viz-panel"), gear = $("viz-settings-btn"), close = $("viz-panel-close");
  const layersBtn = $("layers-btn"), menu = $("layers-menu");
  if (!panel || !gear) return;
  const hasPopover = Object.hasOwn(HTMLElement.prototype, "popover");
  const hasAnchor = typeof CSS !== "undefined" && CSS.supports("position-area: block-end");
  const place = () => {
    if (!hasPopover || hasAnchor) return;
    const r = (layersBtn || gear).getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.4;
    panel.style.top = `${Math.round(r.bottom + gap)}px`;
    panel.style.right = `${Math.round(document.documentElement.clientWidth - r.right)}px`;
    panel.style.left = "auto";
  };
  if (hasPopover) {
    panel.removeAttribute("hidden");
    // Don't use popovertarget on the gear: the Layers menu is also an auto
    // popover, and the same click that opens this panel would light-dismiss it.
    gear.removeAttribute("popovertarget");
    panel.addEventListener("toggle", (ev) => {
      const on = ev.newState === "open";
      gear.setAttribute("aria-expanded", String(on));
      if (on) place();
    });
    window.addEventListener("resize", () => { if (panel.matches(":popover-open")) place(); });
    const setOpen = (v) => {
      const on = panel.matches(":popover-open");
      if (v && !on) { place(); try { panel.showPopover(); } catch {} }
      else if (!v && on) { try { panel.hidePopover(); } catch {} }
    };
    gear.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const willOpen = !panel.matches(":popover-open");
      if (menu?.matches(":popover-open") && typeof menu.hidePopover === "function") {
        try { menu.hidePopover(); } catch {}
      }
      // Let the menu's close (and its light-dismiss) finish first.
      requestAnimationFrame(() => requestAnimationFrame(() => setOpen(willOpen)));
    });
  } else {
    panel.removeAttribute("popover");
    gear.removeAttribute("popovertarget");
    close?.removeAttribute("popovertarget");
    panel.hidden = true;
    const open = (v) => {
      panel.hidden = !v;
      gear.setAttribute("aria-expanded", String(v));
      if (v) place();
    };
    gear.addEventListener("click", (ev) => { ev.stopPropagation(); ev.preventDefault(); open(panel.hidden); });
    close?.addEventListener("click", (ev) => { ev.stopPropagation(); open(false); });
    panel.addEventListener("click", (ev) => ev.stopPropagation());
    document.addEventListener("click", () => open(false));
    window.addEventListener("keydown", (ev) => { if (ev.key === "Escape") open(false); });
  }
}
