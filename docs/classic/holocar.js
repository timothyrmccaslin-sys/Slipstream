// F1Dash holographic car: a procedurally lofted wireframe mesh of a modern
// (2022+) F1 car, baked once into a flat edge list. No model files or loaders.
//
// Model space: +x forward (nose at x = +1), +y to the car's left, +z up.
// One unit is half the car's length. Proportions follow a real car
// (5.6 m long, 2.0 m wide, ~0.95 m tall) with height and wing span nudged
// up a little so the silhouette still reads when it is tiny.
//
// The surfaces are quad grids (cross-section rings plus lines running along
// the body), like a holographic mesh. Every edge has a level of detail:
//   0  silhouette: what reads at the full-track view (~15 CSS px long)
//   1  medium grid: the selected car at 1.5x / 2x
//   2  dense grid: 4x or zoomed in
// Edges are sorted by level, so drawing the first HOLO_LOD_COUNT[k] edges
// draws everything up to level k.

const L = [[], [], []];
const seg = (lv, a, b) => L[lv].push(a[0], a[1], a[2], b[0], b[1], b[2]);
const chain = (lv, pts, close = false) => {
  for (let i = 0; i + 1 < pts.length; i++) seg(lv, pts[i], pts[i + 1]);
  if (close) seg(lv, pts[pts.length - 1], pts[0]);
};
const lerp = (a, b, t) => a + (b - a) * t;
const flipY = (p) => [p[0], -p[1], p[2]];

/**
 * Loft: a grid over `stations` (each a list of points, same count).
 * ringLv(i) / longLv(k) give the level of each cross-section ring and each
 * along-body line (null = skip).
 */
function loft(stations, ringLv, longLv, closed) {
  stations.forEach((ring, i) => { const lv = ringLv(i); if (lv != null) chain(lv, ring, closed); });
  const m = stations[0].length;
  for (let k = 0; k < m; k++) {
    const lv = longLv(k);
    if (lv == null) continue;
    for (let i = 0; i + 1 < stations.length; i++) seg(lv, stations[i][k], stations[i + 1][k]);
  }
}

// --- Chassis: nose, cockpit, airbox and engine cover in one loft --------
{
  // x, half-width, z bottom, z top
  const S = [
    [1.00, 0.020, 0.075, 0.095], [0.88, 0.032, 0.072, 0.120], [0.74, 0.048, 0.070, 0.150],
    [0.60, 0.066, 0.066, 0.185], [0.46, 0.085, 0.060, 0.215], [0.32, 0.100, 0.055, 0.240],
    [0.18, 0.110, 0.050, 0.215], [0.04, 0.118, 0.050, 0.230], [-0.08, 0.118, 0.050, 0.365],
    [-0.22, 0.110, 0.050, 0.340], [-0.38, 0.095, 0.052, 0.290], [-0.54, 0.078, 0.058, 0.235],
    [-0.70, 0.060, 0.066, 0.185], [-0.86, 0.042, 0.078, 0.150],
  ];
  // Arch from the right side over the top to the left, plus a flat floor.
  const A = [0, 0.25, 0.5, 0.75, 1];
  const ring = ([x, w, zb, zt]) => {
    const pts = [[x, w * 0.8, zb]];
    for (const a of A) {
      const t = a * Math.PI;
      const c = Math.cos(t), s = Math.sin(t);
      pts.push([x, w * Math.sign(c) * Math.abs(c) ** 0.55, zb + (zt - zb) * (0.12 + 0.88 * s ** 0.6)]);
    }
    pts.push([x, -w * 0.8, zb]);
    return pts;
  };
  const R = S.map(ring);
  const keyRings = new Set([3, 7, 8, 12]);
  loft(R, (i) => (i === 0 ? null : keyRings.has(i) ? 1 : i % 2 ? 2 : 1),
    (k) => (k === 1 || k === 3 || k === 5 ? 0 : k === 0 || k === 6 ? 1 : 2), true);
}

// Cockpit opening, halo and the roll-hoop intake.
{
  chain(0, [[0.30, 0, 0.255], [0.20, 0.065, 0.335], [0.04, 0.095, 0.345], [-0.07, 0.095, 0.30]]);
  chain(0, [[0.30, 0, 0.255], [0.20, -0.065, 0.335], [0.04, -0.095, 0.345], [-0.07, -0.095, 0.30]]);
  seg(1, [0.30, 0, 0.255], [0.30, 0, 0.215]); // centre pillar
  chain(1, [[0.24, 0.075, 0.235], [0.0, 0.085, 0.24], [0.0, -0.085, 0.24], [0.24, -0.075, 0.235]], true);
  chain(1, [[-0.06, 0.05, 0.33], [-0.06, 0.05, 0.40], [-0.06, -0.05, 0.40], [-0.06, -0.05, 0.33]], true); // intake mouth
  chain(1, [[-0.06, 0, 0.40], [-0.30, 0, 0.36], [-0.62, 0, 0.26], [-0.80, 0, 0.30]]); // shark fin spine
}

// --- Sidepods: sculpted, undercut lofts each side -------------------------
for (const s of [1, -1]) {
  // x, outer half-width, z top, undercut
  const S = [[0.20, 0.30, 0.215, 0.10], [0.10, 0.31, 0.205, 0.10], [-0.02, 0.30, 0.19, 0.11],
    [-0.16, 0.27, 0.17, 0.11], [-0.30, 0.22, 0.145, 0.10], [-0.44, 0.17, 0.12, 0.09], [-0.56, 0.13, 0.10, 0.08]];
  const ring = ([x, w, zt, uc]) => {
    const wi = 0.115, zb = 0.05;
    return [[x, wi, zt + 0.01], [x, lerp(wi, w, 0.6), zt], [x, w, zt - 0.04], [x, w, lerp(zb, zt, 0.45)], [x, w - uc * 0.6, zb + 0.005], [x, wi, zb]]
      .map((p) => [p[0], p[1] * s, p[2]]);
  };
  const R = S.map(ring);
  loft(R, (i) => (i === 0 ? 0 : i === 3 ? 1 : 2), (k) => (k === 2 || k === 3 ? 0 : k === 1 || k === 4 ? 1 : 2), false);
}

// --- Floor, visible under the sidepods ------------------------------------
{
  const F = [[0.52, 0.18], [0.30, 0.34], [-0.55, 0.34], [-0.80, 0.24]];
  const z = 0.03;
  for (const s of [1, -1]) chain(0, F.map(([x, w]) => [x, w * s, z]));
  seg(1, [0.52, 0.18, z], [0.52, -0.18, z]);
  for (const x of [0.1, -0.2]) seg(2, [x, 0.34, z], [x, -0.34, z]);
  // diffuser ramp
  for (const yy of [0.22, 0.08, -0.08, -0.22]) seg(yy === 0.22 || yy === -0.22 ? 1 : 2, [-0.78, yy, 0.03], [-0.97, yy, 0.11]);
  seg(1, [-0.97, 0.22, 0.11], [-0.97, -0.22, 0.11]);
}

// --- Front wing: three elements, tall endplates ---------------------------
{
  const span = 0.42;
  const els = [[1.00, 0.93, 0.030, 0.035], [0.94, 0.88, 0.050, 0.070], [0.89, 0.84, 0.080, 0.110]];
  els.forEach(([x0, x1, z0, z1], i) => {
    const lv = i === 0 ? 0 : 1;
    const a = [x0, span, z0], b = [x1, span, z1];
    seg(lv, a, flipY(a)); seg(i === 2 ? 0 : 1, b, flipY(b));
    for (const yy of [-0.3, -0.15, 0.15, 0.3]) seg(2, [x0, yy, z0], [x1, yy, z1]);
  });
  for (const s of [1, -1]) {
    const ep = [[1.0, span * s, 0.02], [1.0, span * s, 0.14], [0.82, span * s, 0.15], [0.82, span * s, 0.06]];
    chain(0, ep, true);
    seg(2, [0.91, span * s, 0.025], [0.91, span * s, 0.145]);
    seg(2, [1.0, span * s, 0.08], [0.82, span * s, 0.105]);
  }
  // nose pylons
  for (const s of [1, -1]) seg(1, [0.95, 0.02 * s, 0.075], [0.95, 0.06 * s, 0.032]);
}

// --- Rear wing: main plane, DRS flap, endplates and beam wing -------------
{
  const span = 0.30;
  const main = [[-0.86, 0.32], [-0.99, 0.335]], flap = [[-0.90, 0.37], [-1.00, 0.40]];
  const plane = (pl, lv) => {
    const [[x0, z0], [x1, z1]] = pl;
    seg(lv, [x0, span, z0], [x0, -span, z0]); seg(lv, [x1, span, z1], [x1, -span, z1]);
    for (const yy of [-0.2, -0.1, 0, 0.1, 0.2]) seg(2, [x0, yy, z0], [x1, yy, z1]);
  };
  plane(main, 0); plane(flap, 1);
  for (const s of [1, -1]) {
    const y = span * s;
    chain(0, [[-0.84, y, 0.10], [-0.84, y, 0.42], [-1.01, y, 0.44], [-1.01, y, 0.10]], true);
    for (const z of [0.18, 0.26, 0.34]) seg(2, [-0.84, y, z], [-1.01, y, z + 0.01]);
    seg(2, [-0.925, y, 0.10], [-0.925, y, 0.43]);
  }
  seg(1, [-0.86, span, 0.18], [-0.86, -span, 0.18]); // beam wing
  seg(1, [-0.94, span, 0.20], [-0.94, -span, 0.20]);
  chain(1, [[-0.80, 0, 0.16], [-0.90, 0, 0.26], [-0.93, 0, 0.33]]); // swan neck
}

// --- Wheels: gridded tyres --------------------------------------------------
function wheel(x, y, r, w) {
  const s = Math.sign(y), yo = y + s * w / 2, yi = y - s * w / 2;
  const N = 12;
  const pt = (k, rr, yy) => { const a = (k / N) * Math.PI * 2; return [x + Math.cos(a) * rr, yy, r + Math.sin(a) * rr]; };
  const circle = (lv, rr, yy) => { for (let k = 0; k < N; k++) seg(lv, pt(k, rr, yy), pt(k + 1, rr, yy)); };
  circle(0, r, yo);
  circle(1, r, yi);
  circle(1, r * 0.62, yo);
  circle(2, r * 0.82, yo);
  circle(2, r * 0.62, yi);
  for (let k = 0; k < N; k++) {
    seg(k % 3 === 0 ? 0 : k % 3 === 1 ? 1 : 2, pt(k, r, yo), pt(k, r, yi)); // tread
    if (k % 2 === 0) seg(2, pt(k, r * 0.62, yo), pt(k, r, yo)); // sidewall spokes
  }
}
wheel(0.62, 0.31, 0.12, 0.11); wheel(0.62, -0.31, 0.12, 0.11);
wheel(-0.64, 0.30, 0.13, 0.14); wheel(-0.64, -0.30, 0.13, 0.14);
// Suspension wishbones.
for (const s of [1, -1]) {
  chain(1, [[0.66, 0.255 * s, 0.10], [0.50, 0.07 * s, 0.13], [0.72, 0.255 * s, 0.11]]);
  chain(2, [[0.64, 0.255 * s, 0.15], [0.48, 0.07 * s, 0.19]]);
  chain(1, [[-0.60, 0.23 * s, 0.11], [-0.72, 0.06 * s, 0.12], [-0.68, 0.23 * s, 0.11]]);
  chain(2, [[-0.62, 0.23 * s, 0.16], [-0.74, 0.06 * s, 0.17]]);
}

/** Flat edge list: [x0, y0, z0, x1, y1, z1] per edge, model units, by level. */
export const HOLO_EDGES = new Float32Array([...L[0], ...L[1], ...L[2]]);
export const HOLO_EDGE_COUNT = HOLO_EDGES.length / 6;
/** Edges to draw for LOD 0, 1, 2 (each includes the levels below). */
export const HOLO_LOD_COUNT = [L[0].length / 6, (L[0].length + L[1].length) / 6, HOLO_EDGE_COUNT];
/** Mid-point x of each edge, for the travelling scan line. */
export const HOLO_EDGE_MIDX = Float32Array.from({ length: HOLO_EDGE_COUNT }, (_, i) => (HOLO_EDGES[i * 6] + HOLO_EDGES[i * 6 + 3]) / 2);

function hexRgb(hex) {
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}
function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hslToRgb(h, s, l) {
  h = (((h % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => {
    t = (t + 1) % 1;
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}
const hsl = (h, s, l) => `hsla(${Math.round(((h % 360) + 360) % 360)},${Math.round(s * 100)}%,${Math.round(l * 100)}%,`;

/**
 * Two shades of the team colour for the nose-to-tail gradient: a lighter,
 * hue-shifted tint at the nose, the saturated team colour at the rear.
 * Returns CSS colour prefixes; append `${alpha})`. Cached per team.
 */
const pairs = new Map();
export function holoPair(hex) {
  let p = pairs.get(hex);
  if (p) return p;
  const [h, s, l] = rgbToHsl(hexRgb(hex));
  const grey = s < 0.15; // e.g. Haas silver: keep it cool and neutral
  // Stay in the team hue. The nose is a little lighter, the tail a little
  // darker; neither is lifted toward white, which was washing every car out.
  const sat = grey ? Math.max(0.08, s) : Math.min(1, Math.max(0.82, s));
  const mid = grey ? Math.min(0.72, Math.max(0.58, l + 0.08)) : Math.min(0.54, Math.max(0.40, l));
  const nose = [h, sat, Math.min(grey ? 0.78 : 0.58, mid + 0.06)];
  const tail = [h, sat, Math.max(grey ? 0.50 : 0.34, mid - 0.07)];
  p = {
    nose: hsl(...nose),
    tail: hsl(...tail),
    noseRgb: hslToRgb(...nose),
    tailRgb: hslToRgb(...tail),
    noseCore: hsl(...nose),
    tailCore: hsl(...tail),
  };
  pairs.set(hex, p);
  return p;
}

// --- WebGL renderer -------------------------------------------------------
// All cars in one instanced draw: the static buffer holds every edge as a
// screen-space quad (4 vertices); each instance is one car's affine
// model-to-screen basis, colours, alpha, line width and LOD edge count.
// Lines are drawn with premultiplied alpha (not additive) into a transparent
// buffer, with an anti-aliased core and a soft team-colour bloom.

const VS_HOLO = `#version 300 es
layout(location = 0) in vec3 aA;
layout(location = 1) in vec3 aB;
layout(location = 2) in vec3 aEnd;   // x: which end (0/1), y: side (-1/1), z: edge index
layout(location = 3) in vec4 iPosA;  // centre.xy, model +x axis on screen
layout(location = 4) in vec4 iBC;    // model +y axis on screen, +z screen dy, alpha
layout(location = 5) in vec4 iMisc;  // half line unit (px), edge count, scan x, unused
layout(location = 6) in vec3 iColN;
layout(location = 7) in vec3 iColT;
uniform vec2 uRes;
out vec3 vCol;
out float vSide;
out float vHalf;
out float vAlpha;
out float vScan;
vec2 proj(vec3 m) { return iPosA.xy + m.x * iPosA.zw + m.y * iBC.xy + vec2(0.0, m.z * iBC.z); }
void main() {
  if (aEnd.z >= iMisc.y) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vCol = vec3(0.0); vSide = 0.0; vHalf = 1.0; vAlpha = 0.0; vScan = 0.0; return; }
  vec2 pa = proj(aA), pb = proj(aB);
  vec2 d = pb - pa;
  float L = length(d);
  d = L > 1e-4 ? d / L : vec2(1.0, 0.0);
  vec2 n = vec2(-d.y, d.x);
  float hw = iMisc.x * 1.7;
  vec2 p = mix(pa, pb, aEnd.x) + n * aEnd.y * hw + d * (aEnd.x * 2.0 - 1.0) * hw * 0.5;
  float mx = mix(aA.x, aB.x, aEnd.x);
  vCol = mix(iColT, iColN, clamp(mx * 0.5 + 0.5, 0.0, 1.0));
  vSide = aEnd.y * hw;
  vHalf = iMisc.x;
  vAlpha = iBC.w;
  vScan = abs(0.5 * (aA.x + aB.x) - iMisc.z) < 0.08 ? 1.0 : 0.0;
  gl_Position = vec4(p.x / uRes.x * 2.0 - 1.0, 1.0 - p.y / uRes.y * 2.0, 0.0, 1.0);
}`;

const FS_HOLO = `#version 300 es
precision mediump float;
in vec3 vCol;
in float vSide;
in float vHalf;
in float vAlpha;
in float vScan;
out vec4 o;
void main() {
  float dpx = abs(vSide);
  float coreR = vHalf * 0.4;
  float core = 1.0 - smoothstep(coreR - 0.45, coreR + 0.45, dpx);
  float bloom = exp(-dpx * dpx / (vHalf * vHalf * 1.7));
  // A slight lift on the core and scan, capped so packed lines stay
  // the team colour instead of stacking to white.
  vec3 col = vCol * (1.0 + 0.16 * core + 0.12 * vScan);
  col = min(col, vCol * 1.22 + 0.03);
  float a = min(1.0, core * 0.95 + bloom * 0.28) * vAlpha;
  o = vec4(col * a, a);
}`;

/** Floats per instance in the dynamic buffer. */
export const HOLO_STRIDE = 18;

export class HoloGL {
  /** Own WebGL2 context on the overlay canvas, so cars are never copied
   *  back from the scene buffer. Returns null if WebGL2 is unavailable. */
  static create(canvas) {
    const el = canvas || (typeof document !== "undefined" && document.getElementById("map-cars")) || (typeof document !== "undefined" && document.createElement("canvas"));
    if (!el) return null;
    if (el._holoGL) return el._holoGL;
    const gl = el.getContext("webgl2", { antialias: false, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: false });
    if (!gl) return null;
    const r = new HoloGL(gl, el);
    el._holoGL = r;
    el.hidden = false;
    return r;
  }

  /** Tear down the overlay context so dot mode pays nothing for the car layer. */
  static drop(canvas) {
    const el = canvas || (typeof document !== "undefined" && document.getElementById("map-cars"));
    if (!el) return;
    const r = el._holoGL;
    if (r?.gl) {
      try { r.gl.getExtension("WEBGL_lose_context")?.loseContext(); } catch {}
    }
    el._holoGL = undefined;
    el.hidden = true;
    if (el.parentNode) {
      const fresh = el.cloneNode(false);
      fresh.hidden = true;
      el.replaceWith(fresh);
    }
  }

  constructor(gl, canvas) {
    this.gl = gl;
    this.canvas = canvas;
    const mk = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      return sh;
    };
    const p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, VS_HOLO));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, FS_HOLO));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    this.p = p;
    this.uRes = gl.getUniformLocation(p, "uRes");
    const n = HOLO_EDGE_COUNT;
    const v = new Float32Array(n * 4 * 9);
    const idx = new Uint16Array(n * 6);
    for (let e = 0; e < n; e++) {
      const A = HOLO_EDGES.subarray(e * 6, e * 6 + 3), B = HOLO_EDGES.subarray(e * 6 + 3, e * 6 + 6);
      let k = 0;
      for (const end of [0, 1]) for (const side of [-1, 1]) {
        v.set([A[0], A[1], A[2], B[0], B[1], B[2], end, side, e], (e * 4 + k) * 9);
        k++;
      }
      idx.set([e * 4, e * 4 + 1, e * 4 + 2, e * 4 + 2, e * 4 + 1, e * 4 + 3], e * 6);
    }
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 36, i * 12);
    }
    this.ib = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ib);
    this.cap = 32;
    gl.bufferData(gl.ARRAY_BUFFER, this.cap * HOLO_STRIDE * 4, gl.DYNAMIC_DRAW);
    const lay = [[3, 4, 0], [4, 4, 4], [5, 4, 8], [6, 3, 12], [7, 3, 15]];
    for (const [loc, size, off] of lay) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, HOLO_STRIDE * 4, off * 4);
      gl.vertexAttribDivisor(loc, 1);
    }
    const eb = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, eb);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    this.nIdx = idx.length;
    gl.bindVertexArray(null);
    this.data = new Float32Array(this.cap * HOLO_STRIDE);
  }

  /**
   * Draw `count` instances from `data` onto this overlay canvas, cleared
   * to transparent. The canvas is already in the page, so nothing is copied.
   */
  render(w, h, data, count) {
    const gl = this.gl, c = this.canvas;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    count = Math.min(count || 0, this.cap);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!count || !data) return c;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.p);
    gl.uniform2f(this.uRes, w, h);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ib);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * HOLO_STRIDE);
    gl.drawElementsInstanced(gl.TRIANGLES, this.nIdx, gl.UNSIGNED_SHORT, 0, count);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    return c;
  }
}
