// Render-resolution policy for the map canvas.
//
// The map draws at the screen's real pixel density (capped at 2x, as before) and
// only steps down when frames are genuinely being missed for a sustained period.
// A 2 s dip (a chat message, a music visualiser burst, iOS throttling a
// background tab) must not leave an iPad stuck at half resolution.

export const QUALITY_MODES = ["auto", "high", "max"];
export const QUALITY_KEY = "f1dash-quality-v1";
const STEP = 0.25;            // scale change per governor move
const WINDOW_MS = 2000;       // fps sampling window
const DROP_AFTER = 3;         // consecutive bad windows (≈6 s) before stepping down
const RISE_AFTER = 5;         // consecutive good windows (≈10 s) before stepping up
const MAX_PIXELS = 9e6;       // backing-store ceiling (iOS canvases get unstable well above this)

export function loadQualityMode() {
  try {
    const v = localStorage.getItem(QUALITY_KEY);
    return QUALITY_MODES.includes(v) ? v : "auto";
  } catch {
    return "auto";
  }
}

export function saveQualityMode(mode) {
  try { localStorage.setItem(QUALITY_KEY, mode); } catch {}
}

/**
 * Backing-store pixels per CSS pixel.
 *  auto / high: the device pixel ratio, capped at 2 (phones with 3x stay at 2x).
 *  max: supersample 1.5x past native (up to 3x), downsampled by the browser.
 * `scale` (0..1) is the governor's reduction and now applies to every mode,
 *  so High and Max can fall back when frames are badly missed. Never below 1.
 */
export function renderDpr({ native = 1, cssW = 1, cssH = 1, mode = "auto", scale = 1 }) {
  native = Math.max(1, native || 1);
  let d = mode === "max" ? Math.min(3, native * 1.5) : Math.min(2, native);
  d = Math.max(1, d * (scale || 1));
  const area = Math.max(1, cssW * cssH);
  if (area * d * d > MAX_PIXELS) d = Math.max(1, Math.sqrt(MAX_PIXELS / area));
  return d;
}

export class QualityGovernor {
  constructor() {
    this.scale = 1;
    this.reset();
    this.best = 0;
    this.hold = RISE_AFTER;   // grows if a step up gets knocked straight back down
    this.lastRise = -Infinity;
  }

  reset() {
    this.t0 = 0; this.n = 0; this.bad = 0; this.good = 0;
  }

  /** Call once per animation frame. Returns the current scale (1 = native).
   *  `hold` is for High/Max: only step down when fps stays under 30 for
   *  several seconds, then recover above 45. Auto keeps the tighter rule. */
  frame(ts, native = 1, { hold = false } = {}) {
    if (!this.t0) { this.t0 = ts; this.n = 0; return this.scale; }
    this.n++;
    const span = ts - this.t0;
    if (span < WINDOW_MS) return this.scale;
    const fps = (this.n * 1000) / span;
    this.t0 = ts; this.n = 0;
    // a window stretched by a stall (tab hidden, app suspended) says nothing about speed
    if (span > WINDOW_MS * 2) { this.bad = 0; this.good = 0; return this.scale; }
    // The display's own cap (30 Hz in Low Power Mode, 60 or 120 Hz otherwise) is the
    // best rate we have seen lately; only a shortfall against it, or an absolute
    // crawl, counts as a missed frame.
    this.best = Math.max(Math.min(fps, 125), this.best * 0.85);
    const floor = hold ? 30 : Math.max(24, this.best * 0.6);
    const rise = hold ? 45 : Math.max(24, this.best * 0.9);
    const minScale = 1 / Math.max(1, Math.min(2, native));
    if (fps < floor && this.scale > minScale + 1e-6) {
      this.good = 0;
      if (++this.bad >= DROP_AFTER) {
        this.scale = Math.max(minScale, this.scale - STEP);
        this.bad = 0;
        if (ts - this.lastRise < 40000) this.hold = Math.min(40, this.hold * 2);
      }
    } else if (fps >= rise && this.scale < 1) {
      this.bad = 0;
      if (++this.good >= this.hold) {
        this.scale = Math.min(1, this.scale + STEP);
        this.good = 0;
        this.lastRise = ts;
      }
    } else { this.bad = 0; this.good = 0; }
    return this.scale;
  }
}
