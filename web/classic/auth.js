// Accounts: "Sign in with Google" against the f1dash-live Worker. A custom Continue-with-Google button
// starts Google's OpenID Connect form_post (id_token) to the Worker's redirect URI. The session is an
// opaque bearer token kept in localStorage (no cookies, so it works on iOS and in the installed PWA).
// Dormant, with no UI, until the Worker reports a configured Google client ID.
import { RELAY } from "./live.js";
import { loadWireframe, wireframeOn, setWireframe, loadAutoLive, autoLiveOn, setAutoLive, streamerOn, onStreamerChange } from "./prefs.js";

const KEY = "f1dash-auth-v1";        // { token, expiresAt, user }
const NONCE_KEY = "f1dash-auth-nonce"; // { nonce, t } kept across the redirect round trip
const listeners = new Set();
let session = null;                  // { token, expiresAt, user } | null
let cfg = null;                      // { enabled, clientId, redirectUri }
let nonceAt = 0;
let nonceVal = "";

// ---- public API (the future chat panel uses this) --------------------------
export const auth = {
  get user() { return session?.user || null; },
  get token() { return session?.token || null; },
  get enabled() { return !!cfg?.enabled; },
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  signOut: () => signOut(),
  openSignIn() {
    if (session) return;
    render();
    openPop();
    prepareSignIn();
  },
  /** Open the signed-in account menu with a stand-in user (screenshots / tests). Does not persist. */
  previewMenu(user = { name: "Driver", email: "driver@example.com" }) {
    if (!session) session = { token: "preview", expiresAt: 9e12, user, preview: true };
    render();
    openPop();
  },
};
const emit = () => { for (const fn of listeners) try { fn(auth.user); } catch {} document.dispatchEvent(new CustomEvent("f1auth:change", { detail: { user: auth.user } })); };

// ---- storage ---------------------------------------------------------------
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "null");
    if (s?.token && s.user && s.expiresAt * 1000 > Date.now()) return s;
  } catch {}
  return null;
}
const save = (s) => { if (s?.preview) return; try { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); } catch {} };

// ---- environment -----------------------------------------------------------
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = () => navigator.standalone === true || ["standalone", "fullscreen", "minimal-ui"].some((m) => matchMedia(`(display-mode: ${m})`).matches);
// Google requires redirect mode on iOS (ITP breaks the popup), and popups are unreliable in installed PWAs.
const useRedirect = () => isIOS() || isStandalone();

// ---- network ---------------------------------------------------------------
async function api(path, { method = "GET", body, token } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(`${RELAY}${path}`, {
      method, signal: ctl.signal, cache: "no-store",
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, ...j };
  } finally { clearTimeout(t); }
}

// ---- UI --------------------------------------------------------------------
let root, btn, pop, msgEl;
const ERR = {
  bad_nonce: "That sign-in expired. Please try again.",
  expired: "That sign-in expired. Please try again.",
  email_unverified: "Your Google email isn't verified.",
  banned: "This account can't sign in.",
  rate_limited: "Too many attempts. Wait a minute and try again.",
  not_configured: "Sign-in isn't available yet.",
  auth_not_configured: "Sign-in isn't available yet.",
  mismatch: "That sign-in couldn't be verified. Please try again.",
};
const errText = (code) => ERR[code] || "Sign-in failed. Please try again.";

const SVG_USER = '<svg class="auth-ico" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="8" cy="5.5" r="2.8"/><path d="M2.6 14c.6-2.7 2.8-4.2 5.4-4.2s4.8 1.5 5.4 4.2"/></svg>';
const initial = (u) => (u?.name || u?.email || "?").trim().charAt(0).toUpperCase();

function avatar(u, cls = "auth-avatar") {
  const wrap = document.createElement("span");
  wrap.className = cls;
  wrap.textContent = initial(u);
  if (u?.avatar) {
    const img = new Image();
    img.className = cls; img.alt = ""; img.width = img.height = 40; img.referrerPolicy = "no-referrer"; img.decoding = "async";
    img.onload = () => wrap.replaceWith(img);
    img.src = u.avatar;
  }
  return wrap;
}

function build() {
  root = document.createElement("div");
  root.className = "auth"; root.id = "auth"; root.hidden = true;
  root.innerHTML = `<button id="auth-btn" class="auth-btn" type="button" popovertarget="auth-pop" aria-haspopup="dialog" aria-expanded="false" aria-controls="auth-pop"></button>
    <div id="auth-pop" class="auth-pop" popover="auto" role="dialog" aria-label="Account" hidden></div>`;
  btn = root.querySelector("#auth-btn"); pop = root.querySelector("#auth-pop");
  const host = document.querySelector(".top-actions") || document.querySelector(".top");
  const layers = host?.querySelector(".layers");
  layers ? layers.after(root) : host?.append(root);

  const hasPopover = Object.hasOwn(HTMLElement.prototype, "popover");
  const hasAnchor = typeof CSS !== "undefined" && CSS.supports("position-area: block-end");
  const place = () => {
    if (!hasPopover || hasAnchor) return;
    const r = btn.getBoundingClientRect();
    pop.style.top = `${Math.round(r.bottom + 6)}px`;
    pop.style.right = `${Math.round(document.documentElement.clientWidth - r.right)}px`;
    pop.style.left = "auto";
  };
  const onOpen = (on) => { btn.setAttribute("aria-expanded", String(on)); if (on) { place(); if (!session) prepareSignIn(); } };
  if (hasPopover) {
    pop.removeAttribute("hidden");
    pop.addEventListener("toggle", (ev) => onOpen(ev.newState === "open"));
    addEventListener("resize", () => { if (pop.matches(":popover-open")) place(); });
  } else {
    pop.removeAttribute("popover"); btn.removeAttribute("popovertarget");
    const open = (v) => { pop.hidden = !v; onOpen(v); };
    btn.addEventListener("click", (ev) => { ev.stopPropagation(); open(pop.hidden); });
    pop.addEventListener("click", (ev) => ev.stopPropagation());
    document.addEventListener("click", () => open(false));
    addEventListener("keydown", (ev) => { if (ev.key === "Escape") open(false); });
  }
}
const openPop = () => { try { pop.matches?.(":popover-open") || (pop.showPopover ? pop.showPopover() : (pop.hidden = false)); } catch {} };
const closePop = () => { try { pop.hidePopover ? pop.hidePopover() : (pop.hidden = true); } catch {} };

function setMsg(text, err = false) { if (msgEl) { msgEl.textContent = text; msgEl.classList.toggle("err", err); } }
const LOADING = "Loading Google sign-in…";
// Clear the "loading" note once the button is up, but never wipe an error the user still needs to read.
const clearLoading = () => { if (msgEl?.textContent === LOADING) setMsg(""); };

function pendingNonce() {
  try {
    const s = JSON.parse(localStorage.getItem(NONCE_KEY) || "null");
    if (s?.nonce && Date.now() - (s.t || 0) < 15 * 60_000) return s.nonce;
  } catch {}
  return "";
}

function render() {
  if (!root) return;
  loadWireframe();
  loadAutoLive();
  const pending = !session && !!(pendingNonce() || nonceVal);
  root.hidden = !(cfg?.enabled || session || pending);
  root.classList.toggle("is-in", !!session);
  root.classList.toggle("is-wait", pending);
  pop.replaceChildren();
  btn.replaceChildren();
  if (session && streamerOn()) {
    // Streamer Mode: no name, email or avatar anywhere in the DOM, tooltip or accessible name.
    const ph = document.createElement("span");
    ph.className = "auth-avatar"; ph.innerHTML = SVG_USER;
    const n = document.createElement("span"); n.className = "auth-name"; n.textContent = "Account"; btn.append(ph, n);
    btn.setAttribute("aria-label", "Account"); btn.title = "Account";
    const note = document.createElement("p");
    note.className = "auth-streamer";
    note.textContent = "Streamer Mode is on. Your account details are hidden. Turn it off, next to Live, to see them.";
    const out = document.createElement("button"); out.type = "button"; out.className = "auth-out"; out.textContent = "Sign out";
    out.addEventListener("click", () => signOut());
    pop.append(note, out);
    msgEl = null;
  } else if (session) {
    const u = session.user;
    btn.append(avatar(u));
    const n = document.createElement("span"); n.className = "auth-name"; n.textContent = u.name || "Account"; btn.append(n);
    btn.setAttribute("aria-label", `Account: ${u.name || u.email}`); btn.title = u.email || "Account";
    const me = document.createElement("div"); me.className = "auth-me";
    me.append(avatar(u));
    const t = document.createElement("div"); t.className = "auth-me-text";
    t.innerHTML = '<span class="auth-me-name"></span><span class="auth-me-mail"></span>';
    t.firstChild.textContent = u.name || "Account"; t.lastChild.textContent = u.email || "";
    me.append(t);
    const pref = document.createElement("label");
    pref.className = "auth-pref";
    pref.innerHTML = '<input type="checkbox" id="auth-wireframe" /><span>Wireframe cars</span>';
    const box = pref.querySelector("input");
    box.checked = wireframeOn();
    box.addEventListener("change", () => setWireframe(box.checked));
    const auto = document.createElement("label");
    auto.className = "auth-pref";
    auto.innerHTML = '<input type="checkbox" id="auth-auto-live" /><span>Auto switch to live on event start</span>';
    const autoBox = auto.querySelector("input");
    autoBox.checked = autoLiveOn();
    autoBox.addEventListener("change", () => setAutoLive(autoBox.checked));
    const out = document.createElement("button"); out.type = "button"; out.className = "auth-out"; out.textContent = "Sign out";
    out.addEventListener("click", () => signOut());
    const legal = document.createElement("p");
    legal.className = "auth-legal";
    legal.innerHTML = '<a href="./privacy.html">Privacy</a> · <a href="./terms.html">Terms</a>';
    pop.append(me, pref, auto, out, legal);
    if (!isStandalone() && isIOS()) {
      const hint = document.createElement("p");
      hint.className = "auth-handoff";
      hint.textContent = "Using the home-screen app? Open it now and it will finish signing you in there.";
      pop.append(hint);
    }
    msgEl = null;
  } else if (pending) {
    btn.insertAdjacentHTML("beforeend", `${SVG_USER}<span class="auth-txt">Signing in…</span>`);
    btn.setAttribute("aria-label", "Signing in"); btn.title = "Signing in…";
    pop.innerHTML = `<h2>Finishing sign-in</h2><p>If Google opened in Safari, come back to this app — it will finish signing you in here.</p>
      <p class="auth-msg" id="auth-msg" role="status" aria-live="polite">Waiting for Google…</p>
      <p class="auth-legal"><a href="./privacy.html">Privacy</a> · <a href="./terms.html">Terms</a></p>`;
    msgEl = pop.querySelector("#auth-msg");
  } else {
    btn.insertAdjacentHTML("beforeend", `${SVG_USER}<span class="auth-txt">Sign in</span>`);
    btn.setAttribute("aria-label", "Sign in with Google"); btn.title = "Sign in";
    pop.innerHTML = `<h2>Sign in to F1Dash</h2><p>An account is needed for the upcoming live chat. Google shares only your name, email and picture.</p>
      <div class="auth-gis" id="auth-gis"></div><p class="auth-msg" id="auth-msg" role="status" aria-live="polite"></p>
      <p class="auth-legal"><a href="./privacy.html">Privacy</a> · <a href="./terms.html">Terms</a></p>`;
    msgEl = pop.querySelector("#auth-msg");
  }
}

// ---- Google sign-in (on-brand button, OpenID Connect form_post) ------------
async function freshNonce() {
  const r = await api("/auth/nonce", { method: "POST", body: {} });
  if (!r.ok || !r.nonce) throw new Error(r.error || "nonce");
  nonceVal = r.nonce; nonceAt = Date.now();
  // Remember it so the installed PWA can claim the ticket if the return lands in Safari.
  try { localStorage.setItem(NONCE_KEY, JSON.stringify({ nonce: r.nonce, t: nonceAt })); } catch {}
  return r.nonce;
}

let preparing = false;


const G_SVG = '<span class="auth-google-g" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg></span>';

function googleAuthUrl(nonce) {
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.searchParams.set("client_id", cfg.clientId);
  u.searchParams.set("redirect_uri", cfg.redirectUri);
  u.searchParams.set("response_type", "id_token");
  u.searchParams.set("response_mode", "form_post");
  u.searchParams.set("scope", "openid email profile");
  u.searchParams.set("nonce", nonce);
  u.searchParams.set("prompt", "select_account");
  return u.href;
}

async function startGoogle(ev) {
  ev?.preventDefault();
  if (!cfg?.enabled) return;
  setMsg("Opening Google…");
  let popup = null;
  const redirect = useRedirect();
  if (!redirect) {
    // Open synchronously so the browser does not block the popup.
    popup = window.open("about:blank", "f1google", "popup=yes,width=480,height=680");
  }
  try {
    const nonce = (nonceVal && Date.now() - nonceAt < 20 * 60_000) ? nonceVal : await freshNonce();
    const url = googleAuthUrl(nonce);
    watchPending();
    if (redirect) location.assign(url);
    else if (popup) popup.location.assign(url);
    else location.assign(url);
  } catch {
    try { popup?.close(); } catch {}
    setMsg("Couldn't reach Google sign-in. Check your connection and try again.", true);
  }
}

async function prepareSignIn() {
  const box = pop.querySelector("#auth-gis");
  if (!box || preparing || !cfg?.enabled) return;
  if (box.querySelector(".auth-google") && Date.now() - nonceAt < 20 * 60_000) return;
  preparing = true;
  if (!msgEl?.textContent) setMsg(LOADING);
  try {
    if (!(nonceVal && Date.now() - nonceAt < 20 * 60_000)) await freshNonce();
    box.replaceChildren();
    const b = document.createElement("button");
    b.type = "button";
    b.className = "auth-google";
    b.id = "auth-google";
    b.innerHTML = G_SVG + "<span class=\"auth-google-txt\">Continue with Google</span>";
    b.addEventListener("click", startGoogle);
    box.append(b);
    clearLoading();
  } catch {
    setMsg("Couldn't reach Google sign-in. Check your connection and try again.", true);
  } finally { preparing = false; }
}

// ---- sign in / out ---------------------------------------------------------
function b64urlJson(part) {
  try {
    const s = part.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(s + "=".repeat((4 - (s.length % 4)) % 4)));
  } catch { return null; }
}
const jwtNonce = (jwt) => (typeof jwt === "string" && jwt.split(".")[1] && b64urlJson(jwt.split(".")[1])?.nonce) || null;

function applySession(r) {
  if (!r?.token || !r.user) return false;
  session = { token: r.token, expiresAt: r.expiresAt, user: r.user };
  save(session);
  try { localStorage.removeItem(NONCE_KEY); } catch {}
  nonceVal = ""; nonceAt = 0;
  render(); emit(); closePop();
  return true;
}

async function exchange(credential) {
  setMsg("Signing in…");
  try {
    const r = await api("/auth/google", { method: "POST", body: { credential } });
    if (!r.ok) { setMsg(errText(r.error), true); nonceAt = 0; return; }
    applySession(r);
  } catch {
    setMsg("Couldn't reach the server. Try again.", true);
  }
}

async function claim(body, { quiet } = {}) {
  const r = await api("/auth/claim", { method: "POST", body });
  if (r.ok && applySession(r)) return "ok";
  if (r.status === 404 && r.error === "pending") return "pending";
  if (!quiet) { render(); openPop(); setMsg(errText(r.error), true); }
  return "error";
}

async function signOut() {
  const s = session;
  session = null; save(null);
  try { window.google?.accounts?.id?.disableAutoSelect(); } catch {}
  render(); emit(); closePop();
  if (s) api("/auth/logout", { method: "POST", body: {}, token: s.token }).catch(() => {});
}

function takeReturnParams() {
  const url = new URL(location.href);
  const hash = url.hash || "";
  const err = /^#f1auth_error=(.*)$/.exec(hash);
  const code = url.searchParams.get("f1s")
    || (/^#f1s=([^&]+)$/.exec(hash) || [])[1]
    || "";
  const jwt = (/^#f1auth=(.*)$/.exec(hash) || [])[1] || "";
  if (!err && !code && !jwt) return null;
  url.hash = "";
  url.searchParams.delete("f1s");
  history.replaceState(null, "", url.pathname + url.search);
  if (err) return { error: decodeURIComponent(err[1]) };
  return { code, jwt };
}

// Back from Google's redirect flow. Prefer the short pickup code (query or hash). Fall back to a
// leftover ID token in the hash. If this is an installed PWA that was just brought to the front
// without the return URL, claimPending() still finishes sign-in with the nonce in localStorage.
async function handleRedirectReturn() {
  const got = takeReturnParams();
  if (!got) return false;
  if (got.error) { render(); openPop(); setMsg(errText(got.error), true); return true; }
  if (got.code) { setMsg("Signing in…"); await claim({ code: got.code }); return true; }
  if (got.jwt) {
    const saved = pendingNonce();
    if (!saved || jwtNonce(got.jwt) !== saved) { render(); openPop(); setMsg(errText("mismatch"), true); return true; }
    await exchange(got.jwt);
    return true;
  }
  return false;
}

let claimTimer = 0;
async function claimPending({ quiet = true } = {}) {
  if (session) return;
  const n = pendingNonce() || nonceVal;
  if (!n) return;
  try {
    const st = await claim({ nonce: n }, { quiet });
    if (st === "ok") stopClaimWatch();
  } catch { /* keep the pending nonce and try again */ }
}
function stopClaimWatch() { if (claimTimer) { clearInterval(claimTimer); claimTimer = 0; } }
function watchPending() {
  stopClaimWatch();
  if (session || !(pendingNonce() || nonceVal)) return;
  let n = 0;
  claimTimer = setInterval(() => { if (session || ++n > 80) stopClaimWatch(); else claimPending(); }, 1500);
  claimPending();
}

let validating = false;
async function validate() {
  if (!session || validating) return;
  validating = true;
  try {
    const r = await api("/auth/me", { token: session.token });
    if (r.status === 401) { session = null; save(null); render(); emit(); return; }
    if (r.ok) {
      const prev = session.user;
      session = { ...session, user: r.user, expiresAt: r.expiresAt };
      save(session);
      render();
      // Re-emit so the chip and chat pick up a name/avatar that changed after a re-sign-in.
      if (prev?.id !== r.user?.id || prev?.name !== r.user?.name || prev?.avatar !== r.user?.avatar) emit();
    }
  } catch { /* offline: keep the cached session */ }
  finally { validating = false; }
}
function onForeground() {
  claimPending();
  validate();
}

// ---- boot ------------------------------------------------------------------
async function boot() {
  session = load();
  build();
  render();
  if (session) emit();
  try {
    const c = await api("/auth/config");
    cfg = c.ok ? c : null;
  } catch { cfg = null; }
  render();
  await handleRedirectReturn();
  if (!session) await claimPending({ quiet: true });
  validate();
  watchPending();
  addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") onForeground(); });
  addEventListener("pageshow", onForeground);
  addEventListener("focus", () => validate());
}
onStreamerChange(() => render());
boot();
