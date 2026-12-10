// F1Dash track view: tilted "3D" circuit on real terrain.
//
// Projection: tilted orthographic (rotate by yaw, squash Y by cos(tilt), lift
// heights by sin(tilt)). It is affine, so everything static (terrain mesh,
// contours, buildings, the track and its edge glow) is rendered once into an
// oversized cache canvas and re-used with a cheap scale/translate while the
// camera moves. Only the per-car light and cars draw every frame.

import { GLScene, lineUnit } from "./glscene.js";
import { jumpMeters, carFx } from "./fx.js";
import { HOLO_EDGES, HOLO_EDGE_COUNT, HOLO_LOD_COUNT, HOLO_EDGE_MIDX, HOLO_STRIDE, HoloGL, holoPair } from "./holocar.js";
import { wireframeOn } from "./prefs.js";
import { layoutCarLabels, drawCarLabels } from "./carlabels.js";
import { syncTurnLabels } from "./turns.js";

const SLOW = [255, 128, 36];  // corners: amber/orange
const FAST = [40, 210, 255];  // straights: cyan
const TILT_DEG = 52;
// SRTM puts ~35 m of relief in this window (the track itself spans ~13 m, 145-158 m). That is
// real but too subtle to read at circuit scale, so terrain gets a modest,
// honest vertical exaggeration; buildings a smaller one so they read as blocks.
const EXAG_TERRAIN = 8;
const EXAG_BUILDING = 1.2;
// Widen the TUMFTM / pack edge polylines around the outline; corners stay
// relatively narrower. 1.4 = 40% wider than the recorded ribbon.
const TRACK_WIDTH_SCALE = 1.4;
// Must match RAIL_HEIGHT in glscene.js (see comment there).
const RAIL_HEIGHT = 7;
// Marker outer diameter relative to the on-screen ribbon width.
const MARKER_TO_RIBBON = 1.3;
// Ring thickness as a fraction of the ring's outer radius (was 0.10).
const MARKER_RING_THICK = 0.22;
// Floor on marker radius, in device pixels, so cars stay readable at phone zoom.
const MARKER_MIN_R = 11; // CSS px radius so cars stay readable at full-track zoom
// Hologram car: half its length as a fraction of the marker's outer radius.
// A mini model well over true scale: nose and rear wing reach past the ring
// so the silhouette reads at the full-track view. Extra height so the wings
// and halo show at the tilted camera.
const HOLO_HALF_LEN = 1.25;
// Mesh density by on-screen half-length in CSS px: the silhouette grid at
// the full-track view, the medium grid from about the 2x selected size,
// the dense grid from about 4x.
const HOLO_LOD_PX = [26, 50];
const HOLO_Z_EXAG = 1.35;
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function scaleEdge(outline, edge, k) {
  if (!edge || !outline || edge.length !== outline.length) return edge;
  return edge.map((p, i) => {
    const o = outline[i];
    return [o[0] + (p[0] - o[0]) * k, o[1] + (p[1] - o[1]) * k];
  });
}

function lerpPt(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function circumradius(a, b, c) {
  const ab = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
  const ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
  const area2 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const area = Math.abs(area2) / 2;
  if (area < 1e-9) return Infinity;
  return (ab * bc * ca) / (4 * area);
}

/** Walk `window` metres along a closed polyline from i in direction dir (±1). */
function walkArc(pts, i, dir, window = 16) {
  const n = pts.length;
  let acc = 0, j = i;
  for (let s = 0; s < n; s++) {
    const k = (j + dir + n) % n;
    acc += Math.hypot(pts[k][0] - pts[j][0], pts[k][1] - pts[j][1]);
    j = k;
    if (acc >= window) break;
  }
  return j;
}

/**
 * Unit left-normal and curvature at i. Radius is measured over a ~16 m window,
 * not from adjacent vertices: after densify, 3 neighbouring points at a sharp
 * polygonal corner have a tiny circumradius and would falsely invert the offset.
 */
function ribbonFrame(mid, i, window = 16) {
  const a = mid[walkArc(mid, i, -1, window)], b = mid[i], c = mid[walkArc(mid, i, 1, window)];
  let tx = c[0] - a[0], ty = c[1] - a[1];
  const len = Math.hypot(tx, ty) || 1;
  tx /= len; ty /= len;
  const turn = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
  return { nx: -ty, ny: tx, turn, R: circumradius(a, b, c), tx, ty };
}

/**
 * Widen left/right about the true centreline, placing each vertex at a constant
 * offset (round join, not a miter). The inner half-width is clamped to a
 * fraction of the local radius so tight corners cannot self-intersect.
 */
function widenRibbon(left, right, k, innerFrac = 0.82) {
  const n = left.length;
  if (!left || !right || right.length !== n) return { left, right };
  const mid = new Array(n);
  const hL0 = new Float32Array(n), hR0 = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mid[i] = [(left[i][0] + right[i][0]) / 2, (left[i][1] + right[i][1]) / 2];
    hL0[i] = Math.hypot(left[i][0] - mid[i][0], left[i][1] - mid[i][1]);
    hR0[i] = Math.hypot(right[i][0] - mid[i][0], right[i][1] - mid[i][1]);
  }
  const nL = new Array(n), nR = new Array(n);
  for (let i = 0; i < n; i++) {
    let { nx, ny, turn, R } = ribbonFrame(mid, i);
    // Keep "left" on the same side as the source polyline.
    const vx = left[i][0] - mid[i][0], vy = left[i][1] - mid[i][1];
    if (nx * vx + ny * vy < 0) { nx = -nx; ny = -ny; }
    let hL = hL0[i] * k, hR = hR0[i] * k;
    const cap = Number.isFinite(R) ? R * innerFrac : Infinity;
    if (turn > 0) hL = Math.min(hL, cap);
    else if (turn < 0) hR = Math.min(hR, cap);
    nL[i] = [mid[i][0] + nx * hL, mid[i][1] + ny * hL];
    nR[i] = [mid[i][0] - nx * hR, mid[i][1] - ny * hR];
  }
  const clean = (E) => {
    const out = E.map((p) => [p[0], p[1]]);
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < n; i++) {
        const a = out[(i - 1 + n) % n], b = out[i], c = out[(i + 1) % n];
        const d = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]);
        if (d < 0) {
          out[i] = [(a[0] + c[0] + mid[i][0]) / 3, (a[1] + c[1] + mid[i][1]) / 3];
        }
      }
    }
    return out;
  };
  return { left: clean(nL), right: clean(nR) };
}

/** Push both edges outward by `extra` metres, still clamped on the inside of a bend. */
function expandRibbon(left, right, extra, innerFrac = 0.90) {
  const n = left.length;
  const mid = left.map((p, i) => [(p[0] + right[i][0]) / 2, (p[1] + right[i][1]) / 2]);
  const nL = new Array(n), nR = new Array(n);
  for (let i = 0; i < n; i++) {
    let { nx, ny, turn, R } = ribbonFrame(mid, i);
    const vx = left[i][0] - mid[i][0], vy = left[i][1] - mid[i][1];
    if (nx * vx + ny * vy < 0) { nx = -nx; ny = -ny; }
    const hL0 = Math.hypot(vx, vy), hR0 = Math.hypot(right[i][0] - mid[i][0], right[i][1] - mid[i][1]);
    let hL = hL0 + extra, hR = hR0 + extra;
    if (Number.isFinite(R) && R < 36) {
      const cap = R * innerFrac;
      if (turn > 0) hL = Math.min(hL, cap);
      else if (turn < 0) hR = Math.min(hR, cap);
    }
    nL[i] = [mid[i][0] + nx * hL, mid[i][1] + ny * hL];
    nR[i] = [mid[i][0] - nx * hR, mid[i][1] - ny * hR];
  }
  return { left: nL, right: nR };
}

/** Denser polyline in tight corners so joins stay round and quads cannot fold. */
function densifyRibbon(outline, left, right, speed, maxStep = 10, maxDeg = 14) {
  // The default view is the full-track zoom. Keep the mesh close to the
  // source polyline (~400 pts) so the glow stays even and the frame is cheap.
  // Only split the tightest corners, and never explode past 800 vertices.
  const n = outline.length;
  const maxRad = (maxDeg * Math.PI) / 180;
  const partsAt = new Int16Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const step = Math.hypot(outline[j][0] - outline[i][0], outline[j][1] - outline[i][1]);
    const rad = circumradius(outline[(i - 1 + n) % n], outline[i], outline[j]);
    let parts = 1;
    if (Number.isFinite(rad) && rad < 40) {
      parts = Math.max(1, Math.ceil(step / Math.max(maxStep, rad * maxRad)));
    }
    partsAt[i] = parts;
    total += parts;
  }
  if (total > 800) {
    const k = 800 / total;
    total = 0;
    for (let i = 0; i < n; i++) {
      partsAt[i] = Math.max(1, Math.round(partsAt[i] * k));
      total += partsAt[i];
    }
  }
  const O = [], L = [], R = [], S = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, parts = partsAt[i];
    for (let k = 0; k < parts; k++) {
      const t = k / parts;
      O.push(lerpPt(outline[i], outline[j], t));
      L.push(lerpPt(left[i], left[j], t));
      R.push(lerpPt(right[i], right[j], t));
      S.push(speed[i] * (1 - t) + speed[j] * t);
    }
  }
  return { outline: O, left: L, right: R, speed: new Float32Array(S) };
}

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.max(0, Math.min(1, v));
function mix(c0, c1, t) {
  return [Math.round(lerp(c0[0], c1[0], t)), Math.round(lerp(c0[1], c1[1], t)), Math.round(lerp(c0[2], c1[2], t))];
}
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const speedColor = (v) => mix(SLOW, FAST, v);

function bboxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p[0] < x0) x0 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[0] > x1) x1 = p[0];
    if (p[1] > y1) y1 = p[1];
  }
  return [x0, y0, x1, y1];
}

function cumlen(pts) {
  const out = [0];
  for (let i = 1; i < pts.length; i++) {
    out.push(out[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  return out;
}

/** Speed along the outline from the reference lap, normalised 0 (slowest) .. 1 (fastest). */
function speedProfile(track) {
  const n = track.outline.length;
  const out = new Float32Array(n).fill(0.6);
  const T = track.refT, S = track.refS;
  if (!T || !S || T.length < 4) return out;
  const refLen = S[S.length - 1] || 1;
  const os = cumlen(track.outline);
  const olen = os[os.length - 1] + Math.hypot(
    track.outline[0][0] - track.outline[n - 1][0], track.outline[0][1] - track.outline[n - 1][1]);
  const v = [];
  for (let i = 0; i < S.length; i++) {
    const a = Math.max(0, i - 2), b = Math.min(S.length - 1, i + 2);
    const dt = (T[b] - T[a]) / 1000;
    v.push(dt > 0 ? (S[b] - S[a]) / dt : 0);
  }
  const sorted = [...v].filter((x) => x > 5).sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.06)] || 20;
  const hi = sorted[Math.floor(sorted.length * 0.94)] || 90;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const s = (os[i] / olen) * refLen;
    while (j < S.length - 2 && S[j + 1] < s) j++;
    const f = S[j + 1] > S[j] ? (s - S[j]) / (S[j + 1] - S[j]) : 0;
    const vv = lerp(v[j], v[j + 1], clamp01(f));
    out[i] = clamp01((vv - lo) / Math.max(1, hi - lo));
  }
  const sm = new Float32Array(n);
  const K = 4;
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let k = -K; k <= K; k++) acc += out[(i + k + n) % n];
    sm[i] = acc / (2 * K + 1);
  }
  return sm;
}

export class TrackView {
  constructor(track, scenery) {
    this.track = track;
    this.scenery = scenery;
    this.tilted = true;
    const tiltQ = Number(new URLSearchParams(location.search).get("tilt"));
    this.tiltDeg = Number.isFinite(tiltQ) && tiltQ >= 10 && tiltQ <= 80 ? tiltQ : TILT_DEG;
    this.speed = speedProfile(track);
    const b = track.bounds;
    this.fullSpan = Math.max(b[2] - b[0], b[3] - b[1]) * 1.18;
    this.worldCenter = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
    this.yaw = 0;
    this.yawKey = "";
    this.cache = null;
    this.cacheInfo = null;
    this.carIdx = new Map();
    this.prepHeights();
    this.prepTrack();
    this.prepScenery();
    this.EXAG_TERRAIN = EXAG_TERRAIN;
    this.EXAG_BUILDING = EXAG_BUILDING;
    this.TRACK_RAISE = 1.2;
    // WebGL2 scene (depth-tested terrain + buildings + track); 2D path is the fallback
    this.gls = this.scenery && this.hg && !/[?&]gl=0/.test(location.search) ? GLScene.create(this) : null;
  }

  edgeColor(i) { return speedColor(this.speed[i]); }

  /** world-space light: from the back-left of the screen, ~40 degrees up */
  lightDir() {
    // Screen up-left key, like the photo: upper-left slopes lit, lower-right
    // in shade. Kept relatively low so flat ground stays dark and the track pops.
    const lv = [-0.74, 0.68];
    const c = Math.cos(-this.yaw), s = Math.sin(-this.yaw);
    const lx = c * lv[0] - s * lv[1], ly = s * lv[0] + c * lv[1];
    const z = 0.46;
    const L = Math.hypot(lx, ly, z);
    return [lx / L, ly / L, z / L];
  }

  setTilted(on) {
    this.tilted = !!on;
    this.yawKey = "";
    this.cacheInfo = null;
  }

  // --- heights ------------------------------------------------------------
  prepHeights() {
    const g = this.scenery?.heights;
    this.hg = null;
    if (!g?.cm) return;
    const bin = atob(g.cm);
    const n = g.w * g.h;
    const H = new Float32Array(n);
    for (let i = 0; i < n; i++) H[i] = (bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8)) / 100;
    this.sculpt(H, g);
    // 3x Catmull-Rom upsample (18 m -> 6 m) so the terrain surface is smooth
    const F = 3;
    const w2 = (g.w - 1) * F + 1, h2 = (g.h - 1) * F + 1;
    const cr = (p0, p1, p2, p3, t) =>
      0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
    const at = (i, j) => H[Math.max(0, Math.min(g.h - 1, j)) * g.w + Math.max(0, Math.min(g.w - 1, i))];
    const tmp = new Float32Array(w2 * g.h);
    for (let j = 0; j < g.h; j++) for (let i2 = 0; i2 < w2; i2++) {
      const i = Math.floor(i2 / F), f = (i2 % F) / F;
      tmp[j * w2 + i2] = cr(at(i - 1, j), at(i, j), at(i + 1, j), at(i + 2, j), f);
    }
    const H2 = new Float32Array(w2 * h2);
    const tat = (i2, j) => tmp[Math.max(0, Math.min(g.h - 1, j)) * w2 + i2];
    for (let j2 = 0; j2 < h2; j2++) {
      const j = Math.floor(j2 / F), f = (j2 % F) / F;
      for (let i2 = 0; i2 < w2; i2++) H2[j2 * w2 + i2] = Math.max(0, cr(tat(i2, j - 1), tat(i2, j), tat(i2, j + 1), tat(i2, j + 2), f));
    }
    this.hg = { x0: g.x0, y0: g.y0, step: g.step / F, w: w2, h: h2, H: H2 };
  }

  /**
   * Stylised "rolling rise" on top of the real DEM, like the reference render:
   * the land swells away from the circuit (more inside the loop than outside)
   * in smooth contour-stepped rises, modulated by the DEM's own large-scale
   * shape so highs stay high and lows stay low. Zero at the track, so the
   * circuit keeps its real height profile, and nothing here is random noise.
   */
  sculpt(H, g) {
    const out = this.track.outline;
    const n = out.length;
    const w = g.w, h = g.h;
    // DEM large-scale shape, normalised 0..1 (box blur ~150 m)
    const blur = (src, r) => {
      const a = new Float32Array(src.length), b = new Float32Array(src.length);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        let s = 0, c = 0;
        for (let k = -r; k <= r; k++) { const ii = i + k; if (ii >= 0 && ii < w) { s += src[j * w + ii]; c++; } }
        a[j * w + i] = s / c;
      }
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        let s = 0, c = 0;
        for (let k = -r; k <= r; k++) { const jj = j + k; if (jj >= 0 && jj < h) { s += a[jj * w + i]; c++; } }
        b[j * w + i] = s / c;
      }
      return b;
    };
    const B = blur(H, 4);
    let bmin = Infinity, bmax = -Infinity;
    for (const v of B) { bmin = Math.min(bmin, v); bmax = Math.max(bmax, v); }
    // local relief (DEM minus its broad trend), amplified so real bumps roll
    const B2 = blur(H, 10);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const x = g.x0 + i * g.step, y = g.y0 + j * g.step;
        let d2 = Infinity, inside = false;
        for (let a = 0, b = n - 1; a < n; b = a++) {
          const ax = out[a][0], ay = out[a][1], bx = out[b][0], by = out[b][1];
          const ex = bx - ax, ey = by - ay;
          const tt = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
          const dx = x - ax - ex * tt, dy = y - ay - ey * tt;
          d2 = Math.min(d2, dx * dx + dy * dy);
          if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
        }
        const d = Math.sqrt(d2);
        const k = j * w + i;
        const shape = (B[k] - bmin) / Math.max(1, bmax - bmin); // 0 low .. 1 high
        const rise = (inside ? 7.5 : 4.5) * (0.45 + 0.75 * shape);
        const f = d < 28 ? 0 : 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, (d - 28) / 260));
        H[k] = Math.max(0, H[k] + rise * f + (H[k] - B2[k]) * 1.5 * Math.min(1, d / 60));
      }
    }
    let mx = 0;
    for (const v of H) mx = Math.max(mx, v);
    this.hMax = mx;
  }

  /** ground height (metres above the lowest point, already exaggerated) */
  z(x, y) {
    const g = this.hg;
    if (!g) return 0;
    let fx = (x - g.x0) / g.step, fy = (y - g.y0) / g.step;
    fx = Math.max(0, Math.min(g.w - 1.001, fx));
    fy = Math.max(0, Math.min(g.h - 1.001, fy));
    const i = Math.floor(fx), j = Math.floor(fy);
    const ax = fx - i, ay = fy - j;
    const H = g.H, w = g.w;
    const h = H[j * w + i] * (1 - ax) * (1 - ay) + H[j * w + i + 1] * ax * (1 - ay)
      + H[(j + 1) * w + i] * (1 - ax) * ay + H[(j + 1) * w + i + 1] * ax * ay;
    return h * EXAG_TERRAIN;
  }

  lift3(pts, dz = 0) {
    return pts.map((p) => [p[0], p[1], this.z(p[0], p[1]) + dz]);
  }

  prepTrack() {
    const tr = this.track;
    if (tr.left?.length && tr.right?.length && tr.left.length === tr.outline.length) {
      const wide = widenRibbon(tr.left, tr.right, TRACK_WIDTH_SCALE);
      this.left = wide.left;
      this.right = wide.right;
    } else {
      this.left = tr.left?.length ? scaleEdge(tr.outline, tr.left, TRACK_WIDTH_SCALE) : null;
      this.right = tr.right?.length ? scaleEdge(tr.outline, tr.right, TRACK_WIDTH_SCALE) : null;
    }
    this.out3 = this.lift3(tr.outline, 0.6);
    this.left3 = this.left ? this.lift3(this.left, 0.6) : null;
    this.right3 = this.right ? this.lift3(this.right, 0.6) : null;
    if (this.left && this.right) {
      const mesh = densifyRibbon(tr.outline, this.left, this.right, this.speed);
      this.meshOut = mesh.outline;
      this.meshLeft = mesh.left;
      this.meshRight = mesh.right;
      this.meshSpeed = mesh.speed;
      this.meshOut3 = this.lift3(mesh.outline, 0.6);
      this.meshLeft3 = this.lift3(mesh.left, 0.6);
      this.meshRight3 = this.lift3(mesh.right, 0.6);
      this.drawSpeed = mesh.speed;
      this.drawN = mesh.outline.length;
      this.meshCum = cumlen(mesh.outline);
      const m0 = mesh.outline[0], mN = mesh.outline[mesh.outline.length - 1];
      this.meshLoop = this.meshCum[this.meshCum.length - 1]
        + Math.hypot(m0[0] - mN[0], m0[1] - mN[1]);
      this.bins = null;
    } else {
      this.meshOut = tr.outline;
      this.meshLeft = this.left;
      this.meshRight = this.right;
      this.meshSpeed = this.speed;
      this.meshOut3 = this.out3;
      this.meshLeft3 = this.left3;
      this.meshRight3 = this.right3;
      this.drawSpeed = this.speed;
      this.drawN = tr.outline.length;
    }
  }

  colorAtSpeed(v) { return speedColor(v); }

  /** On-screen width of the ribbon at a world point, in device pixels. */
  ribbonWidthPx(x, y) {
    const T = this.T;
    if (!this.left3 || !this.right3 || !this.track?.outline?.length) {
      return 12 * TRACK_WIDTH_SCALE * T.scale;
    }
    const out = this.track.outline;
    let bi = 0, best = 1e18;
    const prev = this._ribbonIdx;
    const scan = (i) => {
      const d = (out[i][0] - x) ** 2 + (out[i][1] - y) ** 2;
      if (d < best) { best = d; bi = i; }
    };
    if (prev != null) for (let k = -10; k <= 10; k++) scan((prev + k + out.length) % out.length);
    if (prev == null || best > 80 * 80) for (let i = 0; i < out.length; i++) scan(i);
    this._ribbonIdx = bi;
    const L = this.left3[bi], R = this.right3[bi];
    // Both edges at their mean height: on a cross-slope (Monaco's harbour cliff) the exaggerated
    // terrain lifts one edge, which would double the on-screen width and the car markers with it.
    const zm = (L[2] + R[2]) / 2;
    const pL = this.px(L[0], L[1], zm), pR = this.px(R[0], R[1], zm);
    const screen = Math.hypot(pL[0] - pR[0], pL[1] - pR[1]);
    const world = Math.hypot(L[0] - R[0], L[1] - R[1]) * T.scale;
    return Math.max(screen, world * 0.5);
  }

  startHalfWidth() {
    if (this.left3 && this.right3) {
      return 0.5 * Math.hypot(this.left3[0][0] - this.right3[0][0], this.left3[0][1] - this.right3[0][1]);
    }
    return 7 * TRACK_WIDTH_SCALE;
  }

  prepScenery() {
    const s = this.scenery;
    if (!s) return;
    const withBox = (p) => ({ p: this.lift3(p, 0.3), bb: bboxOf(p) });
    this.contours = (s.contours || []).map((c) => ({ ...withBox(c.p), m: c.m }));
    this.roads = (s.roads || []).map((r) => ({ ...withBox(r.p), k: r.k }));
    this.circuits = (s.circuits || []).map(withBox);
    this.water = (s.water || []).map(withBox);
    this.woods = (s.woods || []).map(withBox);
    // buildings: sit on the lowest ground under the footprint, and pick up a
    // little of the nearest track-edge light colour if they're close to it
    const out = this.track.outline;
    this.buildings = (s.buildings || []).filter((b) => b.h > 0).map((b) => {
      const bb = bboxOf(b.p);
      const cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2;
      let base = Infinity;
      for (const p of b.p) base = Math.min(base, this.z(p[0], p[1]));
      let best = 1e9, bi = 0;
      for (let i = 0; i < out.length; i++) {
        const d = (out[i][0] - cx) ** 2 + (out[i][1] - cy) ** 2;
        if (d < best) { best = d; bi = i; }
      }
      const dist = Math.sqrt(best);
      const glow = Math.pow(clamp01(1 - dist / 110), 2);
      const lc = speedColor(this.speed[bi]);
      return {
        p: b.p, bb, cx, cy, base,
        h: Math.max(3, b.h) * EXAG_BUILDING,
        wall: rgba(mix([24, 27, 34], lc, glow * 0.3), 1),
        wallLit: rgba(mix([58, 63, 74], lc, glow * 0.45), 1),
        roof: rgba(mix([122, 128, 140], lc, glow * 0.25), 1),
      };
    });
  }

  // --- projection -------------------------------------------------------
  tiltCos() { return this.tilted ? Math.cos((this.tiltDeg * Math.PI) / 180) : 1; }
  tiltSin() { return this.tilted ? Math.sin((this.tiltDeg * Math.PI) / 180) : 0; }

  view(x, y) {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    return [c * x - s * y, (s * x + c * y) * this.tiltCos()];
  }

  chooseYaw(vw, vh) {
    const key = `${Math.round(vw / 8)}x${Math.round(vh / 8)}:${this.tilted}`;
    if (key === this.yawKey) return;
    this.yawKey = key;
    const pts = this.track.outline;
    let best = null;
    for (let deg = -90; deg <= 90; deg += 5) {
      this.yaw = (deg * Math.PI) / 180;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of pts) {
        const [vx, vy] = this.view(p[0], p[1]);
        x0 = Math.min(x0, vx); x1 = Math.max(x1, vx); y0 = Math.min(y0, vy); y1 = Math.max(y1, vy);
      }
      const fit = Math.min(vw / (x1 - x0), vh / (y1 - y0));
      const score = fit * (1 - 0.0008 * Math.abs(deg));
      if (!best || score > best.score) best = { score, deg, box: [x0, y0, x1, y1] };
    }
    this.yaw = (best.deg * Math.PI) / 180;
    this.fitBox = best.box;
    this.cacheInfo = null;
    // depth range of the circuit along the view axis (for distance fog)
    const ys = Math.sin(this.yaw), yc = Math.cos(this.yaw);
    let r0 = Infinity, r1 = -Infinity;
    for (const p of pts) { const r = ys * p[0] + yc * p[1]; r0 = Math.min(r0, r); r1 = Math.max(r1, r); }
    this.ryRange = [r0, r1];
    const bb = this.track.bounds;
    this.circuitCenter = [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2, 0.5 * Math.hypot(bb[2] - bb[0], bb[3] - bb[1])];
    if (!this.gls) this.prepTerrainMesh();
  }

  setup(canvas, cam) {
    const w = canvas.width, h = canvas.height;
    const css = Math.max(1, canvas.getBoundingClientRect().width);
    const dpr = w / css;
    const padT = 58 * dpr, pad = 22 * dpr;
    // inset: [left, bottom] in CSS px. Left is the drivers column; the card/chat do not inset.
    const ins = this.inset || [0, 0];
    const insL = (ins[0] || 0) * dpr, insB = (ins[1] || 0) * dpr;
    const vw = Math.max(1, w - pad * 2 - insL), vh = Math.max(1, h - padT - pad - insB);
    this.yawC = Math.cos(this.yaw);
    this.yawS = Math.sin(this.yaw);
    this.tc = this.tiltCos();
    // orientation is chosen for the full stage so opening the driver card never spins the map
    this.chooseYaw(Math.max(1, w - pad * 2), Math.max(1, h - padT - pad));
    this.yawC = Math.cos(this.yaw);
    this.yawS = Math.sin(this.yaw);
    const bx = this.fitBox;
    // the terrain lifts the circuit a bit on screen; leave room for it
    const relief = this.hg ? Math.min(30, (this.hMax || 12) * 0.6) * EXAG_TERRAIN * this.tiltSin() : 0;
    const fitScale = Math.min(vw / (bx[2] - bx[0]), vh / (bx[3] - bx[1] + relief)) * 0.94;
    const scale = Math.max(fitScale, Math.min(vw, vh) / Math.max(1, cam.span));
    const zoom = scale / fitScale;
    const boxC = [(bx[0] + bx[2]) / 2, (bx[1] + bx[3]) / 2 + relief / 2];
    const camV = this.view(cam.cx, cam.cy);
    const fullV = this.view(this.worldCenter[0], this.worldCenter[1]);
    const wgt = clamp01((1.6 - zoom) / 0.6);
    // when zoomed, centre on the camera point *on the ground*
    const camZ = this.z(cam.cx, cam.cy) * this.tiltSin() * (1 - wgt);
    const cx = camV[0] + (boxC[0] - fullV[0]) * wgt;
    const cy = camV[1] + (boxC[1] - fullV[1]) * wgt + camZ;
    this.T = {
      scale, dpr, zoom,
      ox: pad + insL + vw / 2 - cx * scale,
      oy: padT + vh / 2 + cy * scale,
      lift: this.tiltSin() * scale,
      w, h,
    };
  }

  px(x, y, z = 0) {
    const T = this.T;
    const rx = this.yawC * x - this.yawS * y;
    const ry = (this.yawS * x + this.yawC * y) * this.tc;
    return [T.ox + rx * T.scale, T.oy - ry * T.scale - z * T.lift];
  }

  visible(bb, z0 = 0, z1 = 0) {
    const T = this.T;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of [[bb[0], bb[1]], [bb[2], bb[1]], [bb[0], bb[3]], [bb[2], bb[3]]]) {
      const p = this.px(x, y, z0);
      x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
    }
    y0 -= (z1 - z0) * T.lift;
    return x1 >= -30 && y1 >= -30 && x0 <= T.w + 30 && y0 <= T.h + 30;
  }

  polyline(ctx, pts3, close) {
    for (let i = 0; i < pts3.length; i++) {
      const q = pts3[i];
      const [x, y] = this.px(q[0], q[1], q[2]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    if (close) ctx.closePath();
  }

  // --- terrain mesh ------------------------------------------------------
  prepTerrainMesh() {
    const g = this.hg;
    this.mesh = null;
    if (!g) return;
    const S = 2; // mesh every 2 DEM samples (36 m); shading from full-res normals
    const nx = Math.floor((g.w - 1) / S) + 1, ny = Math.floor((g.h - 1) / S) + 1;
    const H = g.H, w = g.w;
    const [Lx, Ly, Lz] = this.lightDir();
    const range = Math.max(1, (this.scenery.terrain.max - this.scenery.terrain.min));
    const nodes = new Array(nx * ny);
    const b = this.scenery.terrain.shadeBounds || [g.x0, g.y0, g.x0 + g.step * (g.w - 1), g.y0 + g.step * (g.h - 1)];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const gi = Math.min(g.w - 1, i * S), gj = Math.min(g.h - 1, j * S);
        const h = H[gj * w + gi];
        const hx = (H[gj * w + Math.min(g.w - 1, gi + 1)] - H[gj * w + Math.max(0, gi - 1)]) / (2 * g.step);
        const hy = (H[Math.min(g.h - 1, gj + 1) * w + gi] - H[Math.max(0, gj - 1) * w + gi]) / (2 * g.step);
        // shading normal uses a stronger exaggeration so gentle slopes still model
        const e = EXAG_TERRAIN * 2.5;
        const nxv = -hx * e, nyv = -hy * e;
        const nl = Math.hypot(nxv, nyv, 1);
        const lam = (nxv * Lx + nyv * Ly + Lz) / nl;
        const x = g.x0 + gi * g.step, y = g.y0 + gj * g.step;
        const edge = Math.min(x - b[0], b[2] - x, y - b[1], b[3] - y);
        nodes[j * nx + i] = {
          x, y, z: h * EXAG_TERRAIN,
          shade: clamp01(lam) * 0.8 + (h / range) * 0.2,
          fade: clamp01(edge / 320),
        };
      }
    }
    const quads = [];
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = nodes[j * nx + i], bq = nodes[j * nx + i + 1], cq = nodes[(j + 1) * nx + i + 1], d = nodes[(j + 1) * nx + i];
        const sh = (a.shade + bq.shade + cq.shade + d.shade) / 4;
        const fade = Math.min(a.fade, bq.fade, cq.fade, d.fade);
        if (fade <= 0.01) continue;
        const lvl = Math.round(sh * 40) / 40;
        const col = [Math.round(12 + 70 * lvl), Math.round(13 + 73 * lvl), Math.round(17 + 78 * lvl)];
        const cx = (a.x + cq.x) / 2, cy = (a.y + cq.y) / 2;
        quads.push({
          v: [a, bq, cq, d],
          bb: [a.x, a.y, cq.x, cq.y],
          z0: Math.min(a.z, bq.z, cq.z, d.z), z1: Math.max(a.z, bq.z, cq.z, d.z),
          fill: rgba(col, 1),
          alpha: Math.round(fade * 20) / 20,
          depth: this.yawS * cx + this.yawC * cy,
        });
      }
    }
    quads.sort((p, q) => q.depth - p.depth); // far first
    this.mesh = quads;
  }

  drawTerrain(ctx) {
    if (!this.mesh) return;
    let alpha = -1;
    for (const q of this.mesh) {
      if (!this.visible(q.bb, q.z0, q.z1)) continue;
      const pts = q.v.map((n) => this.px(n.x, n.y, n.z));
      // nudge corners outward ~0.6px to hide anti-aliasing seams
      const mx = (pts[0][0] + pts[1][0] + pts[2][0] + pts[3][0]) / 4;
      const my = (pts[0][1] + pts[1][1] + pts[2][1] + pts[3][1]) / 4;
      ctx.beginPath();
      for (let k = 0; k < 4; k++) {
        let dx = pts[k][0] - mx, dy = pts[k][1] - my;
        const l = Math.hypot(dx, dy) || 1;
        const x = pts[k][0] + (dx / l) * 0.6, y = pts[k][1] + (dy / l) * 0.6;
        if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      if (q.alpha !== alpha) { alpha = q.alpha; ctx.globalAlpha = alpha; }
      ctx.fillStyle = q.fill;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // edge-coloured strokes, bucketed by colour so each pass is a few strokes
  strokeEdges(ctx, edges, alpha, width, whiten = 0) {
    const n = edges[0]?.length || this.drawN || this.track.outline.length;
    const sp = (n === this.drawN && this.drawSpeed) ? this.drawSpeed : this.speed;
    const BINS = 14;
    const binKey = n;
    if (!this.bins || this._binN !== binKey) {
      this._binN = binKey;
      this.bins = Array.from({ length: BINS }, () => []);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        this.bins[Math.min(BINS - 1, Math.floor(((sp[i] + sp[j]) / 2) * BINS))].push(i);
      }
    }
    ctx.lineWidth = width;
    for (let k = 0; k < BINS; k++) {
      const list = this.bins[k];
      if (!list.length) continue;
      let c = speedColor((k + 0.5) / BINS);
      if (whiten) c = mix(c, [255, 255, 255], whiten);
      ctx.strokeStyle = rgba(c, alpha);
      ctx.beginPath();
      for (const e of edges) {
        let last = -2;
        for (const i of list) {
          const j = (i + 1) % n;
          if (i !== last + 1) { const a = this.px(...e[i]); ctx.moveTo(a[0], a[1]); }
          const b = this.px(...e[j]);
          ctx.lineTo(b[0], b[1]);
          last = i;
        }
      }
      ctx.stroke();
    }
  }

  // --- static layers (cached) --------------------------------------------
  drawStatic(ctx) {
    const T = this.T;
    const m = T.scale;
    const W = T.w, H = T.h;

    ctx.fillStyle = "#101216";
    ctx.fillRect(0, 0, W, H);
    const g = ctx.createRadialGradient(W * 0.5, H * 0.5, Math.min(W, H) * 0.05, W * 0.5, H * 0.5, Math.max(W, H) * 0.6);
    g.addColorStop(0, "#1e2128");
    g.addColorStop(1, "#0d0e12");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    const s = this.scenery;
    const edges = [this.meshLeft3 || this.left3, this.meshRight3 || this.right3].filter(Boolean);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    if (s) {
      this.drawTerrain(ctx);

      ctx.fillStyle = "rgba(0,0,0,0.25)";
      for (const f of this.woods) if (this.visible(f.bb)) { ctx.beginPath(); this.polyline(ctx, f.p, true); ctx.fill(); }
      ctx.fillStyle = "rgba(34,62,92,0.55)";
      for (const f of this.water) if (this.visible(f.bb)) { ctx.beginPath(); this.polyline(ctx, f.p, true); ctx.fill(); }

      // contours, lifted to their real (exaggerated) height
      for (const major of [0, 1]) {
        ctx.strokeStyle = major ? "rgba(214,224,240,0.30)" : "rgba(200,212,230,0.15)";
        ctx.lineWidth = (major ? 1.1 : 0.7) * T.dpr;
        ctx.beginPath();
        for (const c of this.contours) {
          if (c.m !== major || !this.visible(c.bb, 0, 160)) continue;
          this.polyline(ctx, c.p, false);
        }
        ctx.stroke();
      }

      // roads and other circuits: quiet, so terrain/track/buildings lead
      const roadW = [3, 4.5, 6, 8, 11];
      for (let k = 0; k <= 4; k++) {
        ctx.lineWidth = Math.max(0.6, roadW[k] * m * 0.8);
        ctx.strokeStyle = `rgba(105,112,126,${k >= 3 ? 0.3 : k >= 1 ? 0.18 : 0.1})`;
        ctx.beginPath();
        for (const r of this.roads) if (r.k === k && this.visible(r.bb, 0, 160)) this.polyline(ctx, r.p, false);
        ctx.stroke();
      }
      ctx.lineWidth = Math.max(1.2, 8 * m);
      ctx.strokeStyle = "rgba(78,84,96,0.5)";
      ctx.beginPath();
      for (const c of this.circuits) if (this.visible(c.bb, 0, 160)) this.polyline(ctx, c.p, false);
      ctx.stroke();
    }

    // A wide ground wash read as one-sided haze and corner blobs at the
    // default zoom, so the 2D fallback relies on the neon edge strokes alone.

    // runoff apron: a raised grey bed the circuit sits on
    ctx.strokeStyle = "rgba(58,63,73,0.85)";
    ctx.lineWidth = Math.max(4, 34 * TRACK_WIDTH_SCALE * m);
    ctx.beginPath(); this.polyline(ctx, this.out3, true); ctx.stroke();
    ctx.strokeStyle = "rgba(0,0,0,0.35)";
    ctx.lineWidth = Math.max(2, 20 * TRACK_WIDTH_SCALE * m);
    ctx.beginPath(); this.polyline(ctx, this.out3, true); ctx.stroke();

    // buildings far-to-near, after the ground light so it reads as a wash on them
    if (this.buildings?.length) {
      const lift = T.lift;
      const order = this.buildings
        .filter((b) => this.visible(b.bb, b.base, b.base + b.h))
        .map((b) => ({ b, d: this.yawS * b.cx + this.yawC * b.cy }))
        .sort((a, c) => c.d - a.d);
      // soft contact shadows first so blocks sit on the ground
      ctx.fillStyle = "rgba(0,0,0,0.38)";
      for (const { b } of order) {
        ctx.beginPath();
        b.p.forEach((p, i) => {
          const [x, y] = this.px(p[0] + b.h * 0.35, p[1] - b.h * 0.25, b.base);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.closePath();
        ctx.fill();
      }
      for (const { b } of order) {
        const base = b.p.map((p) => this.px(p[0], p[1], b.base));
        const top = base.map(([x, y]) => [x, y - b.h * lift]);
        if (lift > 0.01) {
          // walls: each edge quad; edges facing the viewer's left are "lit"
          for (let i = 0; i < base.length; i++) {
            const a = base[i], c = base[(i + 1) % base.length];
            const ex = c[0] - a[0];
            ctx.beginPath();
            ctx.moveTo(a[0], a[1]);
            ctx.lineTo(c[0], c[1]);
            ctx.lineTo(top[(i + 1) % base.length][0], top[(i + 1) % base.length][1]);
            ctx.lineTo(top[i][0], top[i][1]);
            ctx.closePath();
            ctx.fillStyle = ex < 0 ? b.wallLit : b.wall;
            ctx.fill();
          }
        }
        ctx.beginPath();
        top.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.closePath();
        ctx.fillStyle = b.roof;
        ctx.fill();
        ctx.strokeStyle = "rgba(200,210,228,0.28)";
        ctx.lineWidth = 0.7 * T.dpr;
        ctx.stroke();
      }
    }

    this.drawCircuit(ctx, edges);
  }

  /** Soft ground light as a filled, curvature-clamped dilation of the ribbon. */
  fillWash(ctx, alpha) {
    const n = this.drawN;
    const sp = this.drawSpeed;
    if (!n || !this.washLeft3 || !this.washRight3) return;
    const BINS = 14;
    const bins = Array.from({ length: BINS }, () => []);
    for (let i = 0; i < n; i++) {
      bins[Math.min(BINS - 1, Math.floor(((sp[i] + sp[(i + 1) % n]) / 2) * BINS))].push(i);
    }
    const WL = this.washLeft3, WR = this.washRight3;
    for (let k = 0; k < BINS; k++) {
      if (!bins[k].length) continue;
      ctx.fillStyle = rgba(speedColor((k + 0.5) / BINS), alpha);
      ctx.beginPath();
      for (const i of bins[k]) {
        const j = (i + 1) % n;
        const a = this.px(...WL[i]), b = this.px(...WL[j]);
        const c = this.px(...WR[j]), d = this.px(...WR[i]);
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.lineTo(c[0], c[1]);
        ctx.lineTo(d[0], d[1]);
        ctx.closePath();
      }
      ctx.fill();
    }
  }

  /**
   * The wash is drawn small (1/6 size), blurred, then scaled up additively:
   * a smooth falloff with no stroke seams, and cheap because it's cached.
   */
  drawWash(ctx, edges) {
    const T = this.T;
    const D = 6;
    const sw = Math.ceil(T.w / D), sh = Math.ceil(T.h / D);
    if (!this.washC) this.washC = document.createElement("canvas");
    if (this.washC.width !== sw || this.washC.height !== sh) { this.washC.width = sw; this.washC.height = sh; }
    const w = this.washC.getContext("2d");
    w.setTransform(1, 0, 0, 1, 0, 0);
    w.clearRect(0, 0, sw, sh);
    const m = T.scale;
    const saved = this.T;
    this.T = { ...T, scale: T.scale / D, ox: T.ox / D, oy: T.oy / D, lift: T.lift / D, w: sw, h: sh };
    w.globalCompositeOperation = "lighter";
    w.lineCap = "round";
    w.lineJoin = "round";
    if ("filter" in w) w.filter = `blur(${Math.min(24, Math.max(1, (16 * m) / D)).toFixed(1)}px)`;
    if (this.washLeft3 && this.washRight3) this.fillWash(w, 0.20);
    else {
      this.strokeEdges(w, edges, 0.12, Math.max(1, (22 * m) / D));
      this.strokeEdges(w, edges, 0.11, Math.max(0.6, (10 * m) / D));
    }
    if ("filter" in w) w.filter = "none";
    this.T = saved;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(this.washC, 0, 0, sw * D, sh * D);
    ctx.restore();
  }

  drawStaticGL(ctx, scene) {
    const T = this.T;
    // Present the scene on the #map-gl overlay. Do not copy it into this
    // 2D canvas — that readback is what tanked iPad Safari.
    this.gls.render(T, this, scene ? this.carGlowAlongs(scene) : null);
    // start / finish chequer on the raised ribbon
    const o = this.track.outline;
    const a = o[0], b = o[1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.hypot(dx, dy) || 1;
    const nx = -dy / L, ny = dx / L;
    const za = this.out3[0][2] + this.TRACK_RAISE + 0.2 + jumpMeters(this.T);
    const hw = this.startHalfWidth();
    const p0 = this.px(a[0] - nx * hw, a[1] - ny * hw, za);
    const p1 = this.px(a[0] + nx * hw, a[1] + ny * hw, za);
    ctx.lineCap = "butt";
    for (let k = 0; k < 6; k++) {
      ctx.beginPath();
      ctx.moveTo(lerp(p0[0], p1[0], k / 6), lerp(p0[1], p1[1], k / 6));
      ctx.lineTo(lerp(p0[0], p1[0], (k + 1) / 6), lerp(p0[1], p1[1], (k + 1) / 6));
      ctx.strokeStyle = k % 2 ? "#0b0c10" : "#e8eaf0";
      ctx.lineWidth = Math.max(2.5 * T.dpr, 3 * T.scale);
      ctx.stroke();
    }
  }

  drawCircuit(ctx, edges) {
    const T = this.T;
    const m = T.scale;
    const n = this.drawN || this.track.outline.length;
    if (n < 3) return;
    const left = this.meshLeft3 || this.left3;
    const right = this.meshRight3 || this.right3;
    const out3 = this.meshOut3 || this.out3;

    // dark asphalt ribbon
    if (left && right) {
      ctx.beginPath();
      this.polyline(ctx, left, true);
      this.polyline(ctx, right, true);
      ctx.fillStyle = "#0d1015";
      ctx.fill("evenodd");
    } else {
      ctx.strokeStyle = "#0d1015";
      ctx.lineWidth = Math.max(3, 12 * TRACK_WIDTH_SCALE * m);
      ctx.beginPath(); this.polyline(ctx, this.out3, true); ctx.stroke();
    }

    // kerbs in the slow corners: red/white just outside the glowing edge
    if (edges.length && m > 3.5) {
      const sp = this.speed;
      ctx.lineCap = "butt";
      ctx.lineWidth = Math.min(3 * T.dpr, Math.max(1, 1.1 * m));
      const dash = Math.max(2, 4 * m);
      for (const [col, off] of [["rgba(220,44,44,0.7)", 0], ["rgba(235,235,235,0.6)", dash]]) {
        ctx.setLineDash([dash, dash]);
        ctx.lineDashOffset = off;
        ctx.strokeStyle = col;
        ctx.beginPath();
        const spK = this.drawSpeed || this.speed;
        for (const e of edges) {
          let open = false;
          const o = out3;
          for (let i = 0; i < n; i++) {
            if (spK[i] < 0.32) {
              const ex = e[i][0] - o[i][0], ey = e[i][1] - o[i][1];
              const el = Math.hypot(ex, ey) || 1;
              const a = this.px(e[i][0] + (ex / el) * 1.6, e[i][1] + (ey / el) * 1.6, e[i][2]);
              if (!open) { ctx.moveTo(a[0], a[1]); open = true; } else ctx.lineTo(a[0], a[1]);
            } else open = false;
          }
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    // neon edges: bloom passes, then a hot core. Centre of the track stays dark.
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    // widths grow a little with zoom but are capped so close-ups stay crisp
    const d = lineUnit(T.dpr);
    const zf = Math.min(1.35, 1 + 0.15 * Math.log2(Math.max(1, T.zoom)));
    this.strokeEdges(ctx, edges, 0.10, 6.5 * d * zf);
    this.strokeEdges(ctx, edges, 0.22, 3.2 * d * zf);
    this.strokeEdges(ctx, edges, 0.70, 1.5 * d * zf);
    this.strokeEdges(ctx, edges, 0.65, 0.55 * d, 0.3);
    // Elevated white rails (2D fallback): same edges, lifted in z.
    if (left && right) {
      const liftRails = (E) => E.map((p) => [p[0], p[1], p[2] + RAIL_HEIGHT]);
      const rails = [liftRails(left), liftRails(right)];
      this.strokeEdges(ctx, rails, 0.05, 3.4 * d * zf);
      this.strokeEdges(ctx, rails, 0.275, 1.1 * d * zf, 0.7);
    }
    ctx.restore();
    ctx.lineCap = "round";

    // start / finish
    const o = this.track.outline;
    const a = o[0], b = o[1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.hypot(dx, dy) || 1;
    const nx = -dy / L, ny = dx / L;
    const za = this.out3[0][2];
    const hw = this.startHalfWidth();
    const p0 = this.px(a[0] - nx * hw, a[1] - ny * hw, za);
    const p1 = this.px(a[0] + nx * hw, a[1] + ny * hw, za);
    ctx.lineCap = "butt";
    for (let k = 0; k < 6; k++) {
      ctx.beginPath();
      ctx.moveTo(lerp(p0[0], p1[0], k / 6), lerp(p0[1], p1[1], k / 6));
      ctx.lineTo(lerp(p0[0], p1[0], (k + 1) / 6), lerp(p0[1], p1[1], (k + 1) / 6));
      ctx.strokeStyle = k % 2 ? "#0b0c10" : "#ffffff";
      ctx.lineWidth = Math.max(2.5 * T.dpr, 3 * m);
      ctx.stroke();
    }
    ctx.lineCap = "round";
  }

  /** Oversized cache drawn at some scale/offset; reused by affine blit. */
  ensureStatic(ctx) {
    const T = this.T;
    const ci = this.cacheInfo;
    let ok = false;
    if (ci && ci.yaw === this.yaw && ci.tilted === this.tilted && ci.w === T.w && ci.h === T.h) {
      const k = T.scale / ci.scale;
      if (k > 0.88 && k < 1.14) {
        // where would the cache's corners land on screen?
        const dx = T.ox - ci.ox * k, dy = T.oy - ci.oy * k;
        const cw = ci.cw * k, ch = ci.ch * k;
        if (dx <= 0 && dy <= 0 && dx + cw >= T.w && dy + ch >= T.h) {
          ok = true;
          ci.dx = dx; ci.dy = dy; ci.k = k;
        }
      }
    }
    if (!ok) {
      // Full-track default view does not pan, so a tiny pad is enough and the
      // per-frame blit stays close to on-screen pixels (helps hold 60 fps).
      const M = T.zoom < 1.12
        ? Math.round(Math.max(8, Math.max(T.w, T.h) * 0.02))
        : Math.round(Math.max(T.w, T.h) * 0.35);
      const cw = T.w + 2 * M, ch = T.h + 2 * M;
      if (!this.cache) this.cache = document.createElement("canvas");
      if (this.cache.width !== cw || this.cache.height !== ch) {
        this.cache.width = cw;
        this.cache.height = ch;
      }
      const c2 = this.cache.getContext("2d");
      c2.setTransform(1, 0, 0, 1, 0, 0);
      // lead the cache in the direction the camera is panning so it lasts longer
      const v = this.vel || [0, 0];
      const sx = Math.max(-0.8 * M, Math.min(0.8 * M, v[0] * 700));
      const sy = Math.max(-0.8 * M, Math.min(0.8 * M, v[1] * 700));
      const saved = this.T;
      this.T = { ...T, ox: T.ox + M + sx, oy: T.oy + M + sy, w: cw, h: ch };
      if (this.gls) this.drawStaticGL(c2); else this.drawStatic(c2);
      this.T = saved;
      this.cacheInfo = {
        yaw: this.yaw, tilted: this.tilted, w: T.w, h: T.h,
        scale: T.scale, ox: T.ox + M + sx, oy: T.oy + M + sy, cw, ch, dx: -M - sx, dy: -M - sy, k: 1,
      };
      this.cacheRenders = (this.cacheRenders || 0) + 1;
    }
    // blit only the part of the cache that lands on screen
    const c = this.cacheInfo;
    let sx = -c.dx / c.k, sy = -c.dy / c.k;
    // At 1:1 land on whole device pixels: a fractional source offset makes the
    // browser resample the whole map bilinearly, which softens it on a 2x screen.
    if (Math.abs(c.k - 1) < 1e-3) { sx = Math.round(sx); sy = Math.round(sy); }
    ctx.drawImage(this.cache, sx, sy, T.w / c.k, T.h / c.k, 0, 0, T.w, T.h);
  }

  // --- per frame ---------------------------------------------------------
  nearestIdx(n, x, y) {
    const out = this.track.outline;
    const N = out.length;
    const prev = this.carIdx.get(n);
    let best = 1e18, bi = 0;
    const scan = (i) => {
      const d = (out[i][0] - x) ** 2 + (out[i][1] - y) ** 2;
      if (d < best) { best = d; bi = i; }
    };
    if (prev != null) {
      for (let k = -12; k <= 12; k++) scan((prev + k + N) % N);
    }
    if (prev == null || best > 60 * 60) for (let i = 0; i < N; i++) scan(i);
    this.carIdx.set(n, bi);
    return { i: bi, d: Math.sqrt(best) };
  }

  glowSprite(bin) {
    if (!this.sprites) this.sprites = [];
    if (!this.sprites[bin]) {
      const S = 64;
      const c = document.createElement("canvas");
      c.width = c.height = S;
      const g = c.getContext("2d");
      const col = speedColor((bin + 0.5) / 14);
      const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
      gr.addColorStop(0, rgba(col, 0.22));
      gr.addColorStop(0.5, rgba(col, 0.06));
      gr.addColorStop(1, rgba(col, 0));
      g.fillStyle = gr;
      g.fillRect(0, 0, S, S);
      this.sprites[bin] = c;
    }
    return this.sprites[bin];
  }

  /**
   * Along-track glow boost: up to 31% brighter edge glow and wash where a car
   * is, falling off smoothly over ~2 track-widths. Overlapping cars use the
   * max influence, never stacking past 1.31. Drawn every frame on top of the
   * cached base glow; in 3D, segments hidden behind buildings are skipped.
   */
  /**
   * A 31% along-track glow boost was tried and dropped: at the default
   * full-track view it read as blotches and the per-segment strokes
   * dragged the frame time well past 16 ms. The base glow is even again.
   */
  drawCarLight(ctx, scene) {}

  /** Spatial index of building blocks (world footprints + roof height). */
  occluders() {
    if (this._occ !== undefined) return this._occ;
    const list = this.gls?.occluders || [];
    const C = 40, grid = new Map();
    let top = -Infinity;
    for (const o of list) {
      top = Math.max(top, o.zt);
      for (let gx = Math.floor(o.bb[0] / C); gx <= Math.floor(o.bb[2] / C); gx++) {
        for (let gy = Math.floor(o.bb[1] / C); gy <= Math.floor(o.bb[3] / C); gy++) {
          const k = gx + "," + gy;
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k).push(o);
        }
      }
    }
    this._occ = list.length ? { grid, C, top } : null;
    return this._occ;
  }

  /** Is a world point hidden behind a building, seen from the tilted camera? */
  occluded(x, y, z) {
    const occ = this.occluders();
    if (!occ || !this.tilted) return false;
    const sinT = this.tiltSin(), cosT = Math.cos(Math.asin(sinT));
    const hx = -sinT * this.yawS, hy = -sinT * this.yawC; // toward the camera, per unit ray length
    for (let s = 2; s < 400; s += 2.5) {
      const zz = z + s * cosT;
      if (zz > occ.top) return false;
      const px = x + hx * s, py = y + hy * s;
      const cell = occ.grid.get(Math.floor(px / occ.C) + "," + Math.floor(py / occ.C));
      if (!cell) continue;
      for (const o of cell) {
        if (zz > o.zt || px < o.bb[0] || px > o.bb[2] || py < o.bb[1] || py > o.bb[3]) continue;
        let inside = false;
        const q = o.p;
        for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
          if ((q[i][1] > py) !== (q[j][1] > py) && px < ((q[j][0] - q[i][0]) * (py - q[i][1])) / (q[j][1] - q[i][1]) + q[i][0]) inside = !inside;
        }
        if (inside) return true;
      }
    }
    return false;
  }

  /**
   * Cached marker: a dark team-tinted projector pad, a thin dark gap, and a bright
   * crisp ring hugging it, with a short soft glow outside so it pops on the
   * dark map. The ring grows inward; the outer radius stays the same.
   */
  markerSprite(hex, glass = false) {
    if (!this._markers) this._markers = new Map();
    const key = glass ? `${hex}-g` : hex;
    let c = this._markers.get(key);
    if (c) return c;
    const S = 256, cx = S / 2, cy = S / 2, Ro = S * 0.38;
    // Grow the thicker ring inward so overall marker size stays put.
    const tRing = Ro * MARKER_RING_THICK;
    const featherIn = Ro * 0.025, featherOut = Ro * 0.06;
    const dot = Ro * 0.69;
    const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
    const lr = Math.min(255, Math.round(r * 0.32 + 255 * 0.68));
    const lg = Math.min(255, Math.round(g * 0.32 + 255 * 0.68));
    const lb = Math.min(255, Math.round(b * 0.32 + 255 * 0.68));
    c = document.createElement("canvas");
    c.width = c.height = S;
    const x = c.getContext("2d");
    const Rgrad = Ro + featherOut;
    const st = (rad) => Math.max(0, Math.min(1, rad / Rgrad));
    const inner = st(Ro - tRing - featherIn);
    const i0 = st(Ro - tRing);
    const peak = st(Ro - tRing * 0.5);
    const o0 = st(Ro);
    const ring = x.createRadialGradient(cx, cy, 0, cx, cy, Rgrad);
    ring.addColorStop(0, "rgba(0,0,0,0)");
    ring.addColorStop(Math.max(0, inner - 0.002), "rgba(0,0,0,0)");
    ring.addColorStop(inner, `rgba(${r},${g},${b},0)`);
    ring.addColorStop(i0, `rgba(${r},${g},${b},0.72)`);
    ring.addColorStop(peak, `rgba(${lr},${lg},${lb},1)`);
    ring.addColorStop(o0, `rgba(${r},${g},${b},0.7)`);
    ring.addColorStop(1, `rgba(${r},${g},${b},0)`);
    x.fillStyle = ring;
    x.beginPath();
    x.arc(cx, cy, Rgrad, 0, Math.PI * 2);
    x.fill();
    if (glass) {
      // Projector pad: a dark glass disc with a faint team-colour glow in the
      // middle, so the hologram car standing on it reads in its team colour.
      const pad = x.createRadialGradient(cx, cy, 0, cx, cy, dot);
      pad.addColorStop(0, `rgba(${r},${g},${b},0.42)`);
      pad.addColorStop(0.55, `rgba(${Math.round(r * 0.35)},${Math.round(g * 0.35)},${Math.round(b * 0.35)},0.62)`);
      pad.addColorStop(0.86, `rgba(${Math.round(r * 0.25)},${Math.round(g * 0.25)},${Math.round(b * 0.25)},0.7)`);
      pad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      x.beginPath();
      x.arc(cx, cy, dot, 0, Math.PI * 2);
      x.fillStyle = pad;
      x.fill();
    } else {
      // Solid team-colour disc, slightly luminous in the middle, soft rim.
      const cr = Math.min(255, Math.round(r * 0.68 + 255 * 0.32));
      const cg = Math.min(255, Math.round(g * 0.68 + 255 * 0.32));
      const cb = Math.min(255, Math.round(b * 0.68 + 255 * 0.32));
      const grd = x.createRadialGradient(cx, cy, 0, cx, cy, dot);
      grd.addColorStop(0, `rgb(${cr},${cg},${cb})`);
      grd.addColorStop(0.58, `rgb(${r},${g},${b})`);
      grd.addColorStop(0.82, `rgb(${r},${g},${b})`);
      grd.addColorStop(1, `rgba(${r},${g},${b},0)`);
      x.beginPath();
      x.arc(cx, cy, dot, 0, Math.PI * 2);
      x.fillStyle = grd;
      x.fill();
    }
    this._markers.set(key, c);
    return c;
  }

  /**
   * Per-car hologram state: smoothed heading, travel direction vote,
   * selected-size scale and building-occlusion fade.
   */
  holoState(c, dt) {
    if (!this._holo) this._holo = new Map();
    let st = this._holo.get(c.n);
    const out = this.track.outline;
    const N = out?.length || 0;
    let tx = 1, ty = 0, dOff = 0;
    if (N > 4) {
      const { i, d } = this.nearestIdx(c.n, c.x, c.y);
      const a = out[(i - 2 + N) % N], b = out[(i + 2) % N];
      tx = b[0] - a[0]; ty = b[1] - a[1];
      dOff = d;
    }
    if (!st) {
      st = { h: Math.atan2(ty, tx), vote: 0, lx: c.x, ly: c.y, sc: 1, vis: 0, mh: null };
      this._holo.set(c.n, st);
    }
    // Which way along the outline the car is going: a vote from its motion,
    // so a reversed outline or a spin still points the nose the right way.
    const mx = c.x - st.lx, my = c.y - st.ly;
    const moved = Math.hypot(mx, my);
    if (moved > 0.05) {
      if (moved < 120) {
        const dot = mx * tx + my * ty;
        st.vote = Math.max(-6, Math.min(6, st.vote + Math.sign(dot) * Math.min(1, moved)));
        if (moved > 0.3) st.mh = Math.atan2(my, mx);
      }
      st.lx = c.x; st.ly = c.y;
    }
    const dir = st.vote < 0 ? -1 : 1;
    // Off the racing line (pit lane), follow the motion instead.
    let target = Math.atan2(ty * dir, tx * dir);
    if (dOff > 25 && st.mh != null) target = st.mh;
    const k = this._reduced ? 1 : 1 - Math.exp(-dt / 0.12);
    st.h = wrapPi(st.h + wrapPi(target - st.h) * k);
    return st;
  }

  /** Instanced hologram renderer on its own overlay canvas (#map-cars). */
  holoRenderer() {
    if (!wireframeOn()) return null;
    if (this._holoGL !== undefined) return this._holoGL;
    this._holoGL = null;
    try { this._holoGL = HoloGL.create(document.getElementById("map-cars")); } catch (e) { console.warn("F1Dash: hologram cars on 2D", e); }
    return this._holoGL;
  }

  /** Release the #map-cars WebGL context when wireframe cars are turned off. */
  dropHolo() {
    this._holoGL = undefined;
    this._holoN = 0;
    try { HoloGL.drop(document.getElementById("map-cars")); } catch {}
  }

  /**
   * Wireframe hologram of an F1 car standing on its marker. The model is a
   * baked, gridded edge list; the projection is affine, so each car is one
   * 2×3 basis. With WebGL the car becomes one instance of a single
   * instanced draw (queued here, drawn in drawCars); otherwise it is
   * stroked in 2D. Either way it lands after the GL pass, so tilt shift
   * never blurs it.
   */
  drawHoloCar(ctx, st, x, y, c, hex, Ro, now, sel) {
    const T = this.T;
    const fx = Math.cos(st.h), fy = Math.sin(st.h); // forward, world
    const k = (Ro * HOLO_HALF_LEN) / T.scale; // metres per model unit
    // World axes on screen (device px per metre).
    const exX = this.yawC * T.scale, exY = -this.yawS * this.tc * T.scale;
    const eyX = -this.yawS * T.scale, eyY = -this.yawC * this.tc * T.scale;
    const Ax = (exX * fx + eyX * fy) * k, Ay = (exY * fx + eyY * fy) * k;
    const Bx = (-exX * fy + eyX * fx) * k, By = (-exY * fy + eyY * fx) * k;
    const Cy = -T.lift * k * HOLO_Z_EXAG;
    const halfCss = (Ro * HOLO_HALF_LEN) / T.dpr;
    const nE = HOLO_LOD_COUNT[halfCss < HOLO_LOD_PX[0] ? 0 : halfCss < HOLO_LOD_PX[1] ? 1 : 2];
    // Shimmer: a gentle per-car breathing plus a rare one-frame dropout.
    let a = st.vis;
    let scanX = -9;
    if (!this._reduced) {
      const t = now / 1000;
      a *= 0.9 + 0.08 * Math.sin(t * 9.3 + c.n * 1.7);
      const g = Math.sin((Math.floor(t * 14) + c.n * 7.13) * 12.9898) * 43758.5453;
      if (g - Math.floor(g) > 0.988) a *= 0.55;
      // Scan line: a bright slice sweeping nose to tail.
      scanX = 1.15 - (((t * 0.55 + c.n * 0.137) % 1) * 2.6);
    }
    // Line weight follows the car's on-screen size (thin when tiny).
    const u = lineUnit(T.dpr) * Math.min(1.7, Math.max(0.75, halfCss / 22));
    const pr = holoPair(hex);
    const E = HOLO_EDGES;
    const gl = this.holoRenderer();
    // Project on the CPU only when needed: the 2D fallback, or the label
    // position above the selected car.
    let P = null, top = y;
    if (!gl || sel) {
      P = this._holoPts || (this._holoPts = new Float32Array(HOLO_EDGE_COUNT * 4));
      for (let e = 0, o = 0; e < nE; e++, o += 4) {
        const b = e * 6;
        P[o] = x + E[b] * Ax + E[b + 1] * Bx;
        P[o + 1] = y + E[b] * Ay + E[b + 1] * By + E[b + 2] * Cy;
        P[o + 2] = x + E[b + 3] * Ax + E[b + 4] * Bx;
        P[o + 3] = y + E[b + 3] * Ay + E[b + 4] * By + E[b + 5] * Cy;
        top = Math.min(top, P[o + 1], P[o + 3]);
      }
    }
    this._holoTop = top;
    const ext = Math.hypot(Ax, Ay) + Math.hypot(Bx, By) * 0.5 + Math.abs(Cy) * 0.5 + 3 * u;
    const bb = this._holoBB;
    bb[0] = Math.min(bb[0], x - ext); bb[1] = Math.min(bb[1], y - ext);
    bb[2] = Math.max(bb[2], x + ext); bb[3] = Math.max(bb[3], y + ext);
    if (gl) {
      if (!this._holoInst) this._holoInst = new Float32Array(32 * HOLO_STRIDE);
      if (this._holoN >= 32) return;
      const d = this._holoInst, o = this._holoN++ * HOLO_STRIDE;
      d[o] = x; d[o + 1] = y; d[o + 2] = Ax; d[o + 3] = Ay;
      d[o + 4] = Bx; d[o + 5] = By; d[o + 6] = Cy; d[o + 7] = a;
      d[o + 8] = u; d[o + 9] = nE; d[o + 10] = scanX; d[o + 11] = 0;
      d.set(pr.noseRgb, o + 12); d.set(pr.tailRgb, o + 15);
      return;
    }
    const path = new Path2D();
    for (let o = 0; o < nE * 4; o += 4) { path.moveTo(P[o], P[o + 1]); path.lineTo(P[o + 2], P[o + 3]); }
    // Nose-to-tail gradient between two shades of the team colour.
    const nx = x + Ax, ny = y + Ay;
    let tx = x - Ax, ty = y - Ay;
    if (Math.abs(tx - nx) + Math.abs(ty - ny) < 0.5) tx += 0.5; // never a zero-length gradient
    const grad = (n, t, al) => {
      const g = ctx.createLinearGradient(nx, ny, tx, ty);
      g.addColorStop(0, `${n}${al.toFixed(3)})`);
      g.addColorStop(1, `${t}${al.toFixed(3)})`);
      return g;
    };
    ctx.globalCompositeOperation = "source-over";
    ctx.lineWidth = 2.2 * u;
    ctx.strokeStyle = grad(pr.nose, pr.tail, 0.35 * a);
    ctx.stroke(path);
    ctx.lineWidth = 0.9 * u;
    ctx.strokeStyle = grad(pr.nose, pr.tail, 0.95 * a);
    ctx.stroke(path);
    if (scanX > -1.1) {
      const scan = new Path2D();
      let any = false;
      for (let e = 0, o = 0; e < nE; e++, o += 4) {
        if (Math.abs(HOLO_EDGE_MIDX[e] - scanX) > 0.08) continue;
        scan.moveTo(P[o], P[o + 1]); scan.lineTo(P[o + 2], P[o + 3]); any = true;
      }
      if (any) {
        ctx.lineWidth = 1.1 * u;
        ctx.strokeStyle = grad(pr.nose, pr.tail, 0.7 * a);
        ctx.stroke(scan);
      }
    }
  }

  /**
   * Cars: a team-colour ring with either a solid disc (default) or a dark
   * glass pad and a holographic wireframe car (opt-in). The selected marker
   * grows to the Visualizer's "Selected car size" (1.5×, 2×, 4×) over about
   * 200 ms when wireframe cars are on; in dot mode the marker stays the same size. Cars behind a building fade out.
   */
  drawCars(ctx, scene, opts) {
    const T = this.T;
    const { driverByN, selected } = opts;
    const wire = wireframeOn();
    const now = performance.now();
    const dt = Math.min(0.25, Math.max(0, (now - (this._carT || now)) / 1000));
    this._carT = now;
    this._reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const inWin = new Set(scene.circle?.inWindow || []);
    const raise = 0.6 + (this.gls ? this.TRACK_RAISE : 0) + jumpMeters(this.T);
    const sq = Math.max(0.55, this.tc);
    const css = T.dpr;
    // Ring is at 0.38 of the sprite's full size (not of its half-size), so
    // the draw scale is (canvas half) / (S * 0.38) = 0.5 / 0.38.
    const pad = 0.5 / 0.38;
    // Selected-car size is a wireframe option; dots stay the same size when selected.
    const selTarget = wire ? Math.min(4, Math.max(1, +carFx.selScale || 2)) : 1;
    const kSc = this._reduced ? 1 : 1 - Math.exp(-dt / 0.06);
    const kVis = this._reduced ? 1 : 1 - Math.exp(-dt / 0.08);
    const list = [];
    for (const c of scene.cars) {
      const d = driverByN.get(c.n);
      if (!d) continue;
      const st = this.holoState(c, dt);
      const sel = selected === c.n;
      st.sc += ((sel ? selTarget : 1) - st.sc) * kSc;
      if (Math.abs(st.sc - (sel ? selTarget : 1)) < 0.002) st.sc = sel ? selTarget : 1;
      const z = this.z(c.x, c.y) + raise;
      st.vis += ((this.occluded(c.x, c.y, z) ? 0 : 1) - st.vis) * kVis;
      if (st.vis < 0.02) continue;
      list.push({ c, d, st, z, sel });
    }
    // Keep leaders on top, and the selected / growing car above everything.
    list.sort((a, b) => (a.st.sc - b.st.sc) || (b.c.pos - a.c.pos));
    this.hits = [];
    this._holoN = 0;
    this._holoBB = [Infinity, Infinity, -Infinity, -Infinity];
    const labels = [];
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const { c, d, st, z, sel } of list) {
      const [x, y] = this.px(c.x, c.y, z);
      const hex = d.color;
      const outerR = Math.max(MARKER_MIN_R * T.dpr, this.ribbonWidthPx(c.x, c.y) * MARKER_TO_RIBBON / 2);
      const Ro = outerR * st.sc;
      const hitR = wire ? Ro * Math.max(1, HOLO_HALF_LEN * 0.8) : Ro;
      if (st.vis > 0.5) this.hits.push({ n: c.n, x: x / css, y: y / css, r: (hitR + 4 * T.dpr) / css });
      ctx.globalAlpha = st.vis;
      if (inWin.has(c.n)) {
        ctx.beginPath();
        ctx.ellipse(x, y, Ro + 2.2 * T.dpr, (Ro + 2.2 * T.dpr) * sq, 0, 0, Math.PI * 2);
        ctx.lineWidth = 1.1 * T.dpr;
        ctx.strokeStyle = "rgba(94,226,168,0.65)";
        ctx.stroke();
      }
      if (sel) {
        ctx.beginPath();
        ctx.ellipse(x, y, Ro + 1.5 * T.dpr, (Ro + 1.5 * T.dpr) * sq, 0, 0, Math.PI * 2);
        ctx.lineWidth = 1 * T.dpr;
        ctx.strokeStyle = "rgba(255,255,255,0.85)";
        ctx.stroke();
      }
      const spr = this.markerSprite(hex, wire);
      const rw = Ro * pad, rh = Ro * pad * sq;
      ctx.drawImage(spr, x - rw, y - rh, rw * 2, rh * 2);
      ctx.globalAlpha = 1;
      if (wire) this.drawHoloCar(ctx, st, x, y, c, hex, Ro, now, sel);
      const top = wire ? Math.min(y - Ro * sq, this._holoTop ?? y - Ro * sq) : y - Ro * sq;
      // In dot mode every car gets a TLA label; wireframe keeps the
      // selected-only label so the mesh stays readable.
      if (!wire || sel) {
        labels.push({
          text: c.down > 0 ? `${d.tla} +${c.down}` : d.tla,
          x, y: top - 3 * T.dpr,
          vis: st.vis, sel,
        });
      }
    }
    if (wire) {
      // Present holograms on the #map-cars overlay (stacked above the rings).
      // Nothing is copied back into this 2D canvas.
      const holo = this.holoRenderer();
      if (holo) holo.render(T.w, T.h, this._holoInst, this._holoN);
    }
    const lab = typeof document !== "undefined" && document.getElementById("map-labels");
    const lx = lab ? lab.getContext("2d") : ctx;
    if (lab) {
      if (lab.width !== T.w || lab.height !== T.h) { lab.width = T.w; lab.height = T.h; }
      lx.clearRect(0, 0, T.w, T.h);
    }
    if (labels.length) {
      drawCarLabels(lx, layoutCarLabels(labels, { dpr: T.dpr }), T.dpr);
    }
    ctx.restore();
  }

  /** css-pixel hit test for taps on the map */
  carAt(x, y) {
    let best = null, bd = Infinity;
    for (const h of this.hits || []) {
      const lim = (h.r || 22);
      const d = (h.x - x) ** 2 + (h.y - y) ** 2;
      if (d < lim * lim && d < bd) { bd = d; best = h.n; }
    }
    return best;
  }

  /**
   * Along-track positions of on-track cars, in the same metre coordinate as
   * the glow mesh's aAlong (mesh cumulative length). Used to lift edge and
   * rail intensity by up to 10%.
   */
  carGlowAlongs(scene) {
    const out = this.meshOut || this.track.outline;
    const n = out?.length || 0;
    if (n < 2) return { alongs: [], loop: 1, sigma: 36 };
    let cum = this.meshCum;
    let loop = this.meshLoop;
    if (!cum || cum.length !== n) {
      cum = cumlen(out);
      loop = cum[n - 1] + Math.hypot(out[0][0] - out[n - 1][0], out[0][1] - out[n - 1][1]);
    }
    const tw = (this.left && this.right)
      ? Math.hypot(this.left[0][0] - this.right[0][0], this.left[0][1] - this.right[0][1])
      : 18;
    const sigma = Math.max(12, tw * 2);
    const alongs = [];
    const cars = Array.isArray(scene?.cars) ? scene.cars : [...(scene?.cars || [])];
    for (const c of cars) {
      if (c.pit || c.out) continue;
      // Reuse the outline-indexed cache when `out` is the source outline;
      // otherwise scan the densified mesh, starting near the last index.
      let i, d;
      if (out === this.track.outline) {
        ({ i, d } = this.nearestIdx(c.n, c.x, c.y));
      } else {
        const prev = this._meshIdx?.get(c.n);
        const N = n;
        let best = 1e18, bi = 0;
        const scan = (k) => {
          const dd = (out[k][0] - c.x) ** 2 + (out[k][1] - c.y) ** 2;
          if (dd < best) { best = dd; bi = k; }
        };
        if (prev != null) for (let k = -16; k <= 16; k++) scan((prev + k + N) % N);
        if (prev == null || best > 80 * 80) for (let k = 0; k < N; k++) scan(k);
        if (!this._meshIdx) this._meshIdx = new Map();
        this._meshIdx.set(c.n, bi);
        i = bi;
        d = Math.sqrt(best);
      }
      if (d > 40) continue;
      const j = (i + 1) % n;
      const p = out[i], q = out[j];
      const sx = q[0] - p[0], sy = q[1] - p[1];
      const seg2 = sx * sx + sy * sy || 1;
      const t = Math.max(0, Math.min(1, ((c.x - p[0]) * sx + (c.y - p[1]) * sy) / seg2));
      const next = j === 0 ? loop : cum[j];
      let along = cum[i] + t * (next - cum[i]);
      if (along < 0) along += loop;
      if (along >= loop) along -= loop;
      alongs.push(along);
      if (alongs.length >= 22) break;
    }
    return { alongs, loop, sigma };
  }

  draw(ctx, canvas, scene, opts) {
    this.setup(canvas, scene.cam);
    // screen-space pan velocity (px/ms), smoothed; used to lead the cache
    const now = performance.now();
    if (this.lastO && now > this.lastO[2]) {
      const dt = Math.min(100, now - this.lastO[2]);
      const vx = (this.T.ox - this.lastO[0]) / dt, vy = (this.T.oy - this.lastO[1]) / dt;
      const v = this.vel || [0, 0];
      this.vel = [v[0] * 0.8 + vx * 0.2, v[1] * 0.8 + vy * 0.2];
    }
    this.lastO = [this.T.ox, this.T.oy, now];
    if (this.gls) {
      // Glow and rails are drawn live (10% near-car lift). The heavy terrain
      // is still baked inside GLScene, so this stays cheap.
      this.drawStaticGL(ctx, scene);
    } else {
      this.ensureStatic(ctx);
      this.drawCarLight(ctx, scene);
    }
    this.drawCars(ctx, scene, opts);
    // Turn numbers live on their own DOM layer and skip this call when the
    // camera has not moved (jump/music does not count as a view change).
    syncTurnLabels(this, { on: opts?.turns, view: opts?.view });
  }
}
