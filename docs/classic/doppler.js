// Doppler layer: a small, cheap canvas "rain radar" for the current circuit.
//
// Real data: rainfall flag, humidity, wind direction/speed from OpenF1's
// weather endpoint (web/data/weather.json, re-timed to the replay clock).
// Stylized: the cloud cells themselves. OpenF1 has no radar imagery, so the
// shapes only encode "how wet is it / how soon is rain / where is the wind going".

const TAU = Math.PI * 2;
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const lerp = (a, b, k) => a + (b - a) * k;
const mix3 = (a, b, k) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix, iy, seed) {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + seed;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function valueNoise(x, y, seed) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash2(x0, y0, seed), b = hash2(x0 + 1, y0, seed);
  const c = hash2(x0, y0 + 1, seed), d = hash2(x0 + 1, y0 + 1, seed);
  return lerp(lerp(a, b, sx), lerp(c, d, sx), sy);
}

function fbm(x, y, seed, oct = 5) {
  let s = 0, a = 0.5, n = 0;
  for (let i = 0; i < oct; i++) {
    s += valueNoise(x, y, seed + i * 19) * a;
    n += a;
    x *= 2; y *= 2; a *= 0.5;
  }
  return s / n;
}

/** smooth value noise on a grid, 2 octaves, ~0..1 — used for contour lines */
function makeNoise(seed, gw, gh) {
  const r = rng(seed);
  const g = Array.from({ length: (gw + 1) * (gh + 1) }, () => r());
  const at = (x, y) => g[y * (gw + 1) + x];
  const sm = (t) => t * t * (3 - 2 * t);
  return (u, v) => {
    const x = u * gw, y = v * gh;
    const xi = Math.min(gw - 1, Math.floor(x)), yi = Math.min(gh - 1, Math.floor(y));
    const fx = sm(x - xi), fy = sm(y - yi);
    return lerp(lerp(at(xi, yi), at(xi + 1, yi), fx), lerp(at(xi, yi + 1), at(xi + 1, yi + 1), fx), fy);
  };
}

// teal / cyan fringe → blue → violet → magenta → hot pink → white core
const C_TEAL   = [40, 210, 205];
const C_CYAN   = [70, 200, 230];
const C_BLUE   = [80, 130, 230];
const C_VIOLET = [140, 90, 230];
const C_MAG    = [220, 70, 200];
const C_PINK   = [255, 120, 200];
const C_HOT    = [255, 210, 235];
const C_WHITE  = [255, 250, 255];
const C_SHADOW = [28, 40, 90];

/** Pre-render one billowy cumulus sprite (body + a separate bloom/glow). */
function bakeCloud(seed, heat) {
  const S = 280, pad = 0.08;
  const r = rng(seed);
  const lobes = [];
  lobes.push({ x: 0, y: 0.02, rx: 0.40 + r() * 0.05, ry: 0.34 + r() * 0.04, w: 1 });
  const nL = 8 + (r() * 3 | 0);
  for (let i = 0; i < nL; i++) {
    const a = (i / nL) * TAU + (r() - 0.5) * 0.35;
    const d = 0.12 + r() * 0.18;
    const rad = 0.14 + r() * 0.14;
    lobes.push({ x: Math.cos(a) * d, y: Math.sin(a) * d * 0.88, rx: rad, ry: rad * (0.85 + r() * 0.25), w: 0.7 + r() * 0.5 });
  }
  for (let i = 0; i < 6; i++) {
    const a = r() * TAU, d = 0.22 + r() * 0.14, rad = 0.07 + r() * 0.08;
    lobes.push({ x: Math.cos(a) * d, y: Math.sin(a) * d, rx: rad, ry: rad * (0.8 + r() * 0.3), w: 0.45 + r() * 0.4 });
  }
  const wPts = Array.from({ length: 22 }, () => [r(), r()]);
  const worley = (u, v) => {
    let m = 9;
    for (const [px, py] of wPts) {
      const dx = u - px, dy = v - py, d = dx * dx + dy * dy;
      if (d < m) m = d;
    }
    return Math.sqrt(m);
  };

  const dens = new Float32Array(S * S);
  let maxD = 0.0001, cx = 0, cy = 0, mass = 0;
  for (let y = 0; y < S; y++) {
    const v = y / (S - 1);
    const py = (v - 0.5) / (0.5 - pad);
    for (let x = 0; x < S; x++) {
      const u = x / (S - 1);
      const px = (u - 0.5) / (0.5 - pad);
      // soft-max of lobes keeps each bud distinct (cauliflower, not one oval)
      let acc = 0, peak = 0;
      for (const L of lobes) {
        const qx = (px - L.x) / L.rx, qy = (py - L.y) / L.ry;
        const q = qx * qx + qy * qy;
        if (q > 4.5) continue;
        const val = L.w * Math.exp(-q * 2.3);
        peak = Math.max(peak, val);
        acc += val;
      }
      let d = peak * 0.45 + acc * 0.22;
      const n = fbm(u * 6.2, v * 6.2, seed, 5);
      const scallop = 0.78 + 0.32 * (1 - clamp(worley(u * 0.95, v * 0.95) * 2.8)) + (n - 0.5) * 0.22;
      d *= scallop;
      // wispy fringe just outside the body
      const rad = Math.hypot(px * 0.92, py);
      if (rad > 0.4 && rad < 1.2) {
        const ridge = Math.abs(fbm(u * 8 + 3, v * 3.4, seed + 7, 4) - 0.48);
        d += (1 - ridge * 2) * clamp(1 - (rad - 0.4) / 0.75) * 0.16 * Math.max(0, 1.1 - d);
      }
      d = Math.max(0, d);
      dens[y * S + x] = d;
      if (d > maxD) maxD = d;
      if (d > 0.15) { cx += x * d; cy += y * d; mass += d; }
    }
  }
  const inv = 1 / maxD;
  for (let i = 0; i < dens.length; i++) dens[i] *= inv;
  // slightly harden the body so lobes have a clearer silhouette
  for (let i = 0; i < dens.length; i++) {
    const d = dens[i];
    dens[i] = d < 0.03 ? 0 : Math.pow(clamp((d - 0.03) / 0.97), 0.85);
  }
  const gx0 = mass > 0 ? cx / mass : S / 2;
  const gy0 = mass > 0 ? cy / mass : S / 2;

  const body = document.createElement("canvas");
  body.width = body.height = S;
  const bctx = body.getContext("2d");
  const img = bctx.createImageData(S, S);
  const P = img.data;
  const Lx = -0.55, Ly = -0.72, Lz = 0.48;
  const Llen = Math.hypot(Lx, Ly, Lz);
  const lx = Lx / Llen, ly = Ly / Llen, lz = Lz / Llen;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const d0 = dens[y * S + x];
      if (d0 < 0.018) continue;
      const dx = d0 - dens[y * S + Math.min(S - 1, x + 1)];
      const dy = d0 - dens[Math.min(S - 1, y + 1) * S + x];
      const nx = dx * 4.4, ny = dy * 4.4, nz = 0.45;
      const invN = 1 / Math.hypot(nx, ny, nz);
      const ndl = Math.max(0, (nx * lx + ny * ly + nz * lz) * invN);
      const wrap = clamp((ndl + 0.2) / 1.2);
      let col;
      if (d0 < 0.25) col = mix3(C_TEAL, C_CYAN, d0 / 0.25);
      else if (d0 < 0.48) col = mix3(C_CYAN, C_BLUE, (d0 - 0.25) / 0.23);
      else if (d0 < 0.68) col = mix3(C_BLUE, C_VIOLET, (d0 - 0.48) / 0.2);
      else col = mix3(C_VIOLET, C_MAG, (d0 - 0.68) / 0.32);
      const distCore = Math.hypot(x - gx0, y - gy0) / S;
      if (heat > 0 && d0 > 0.48 && distCore < 0.22) {
        const ck = clamp(1 - distCore / 0.22) * heat;
        col = mix3(col, C_PINK, clamp((d0 - 0.48) / 0.22) * ck);
        col = mix3(col, C_HOT, clamp((d0 - 0.64) / 0.18) * ck);
        col = mix3(col, C_WHITE, clamp((d0 - 0.8) / 0.14) * ck * clamp(1 - distCore / 0.12));
      }
      // volume shading: lit top-left, softer than a hard sphere highlight
      const shaded = mix3(C_SHADOW, col, 0.48 + 0.52 * wrap);
      col = mix3(shaded, col, 0.35 + 0.65 * wrap);
      const spec = (ndl ** 12) * (0.08 + 0.22 * heat) * clamp(1.1 - distCore * 3);
      col = [col[0] + 255 * spec, col[1] + 250 * spec, col[2] + 255 * spec];
      const a = Math.round(clamp(0.2 + d0 * 0.95) * 255);
      const i = (y * S + x) * 4;
      P[i] = Math.min(255, col[0] + 0.5);
      P[i + 1] = Math.min(255, col[1] + 0.5);
      P[i + 2] = Math.min(255, col[2] + 0.5);
      P[i + 3] = a;
    }
  }
  bctx.putImageData(img, 0, 0);
  const tmp = document.createElement("canvas");
  tmp.width = tmp.height = S;
  tmp.getContext("2d").drawImage(body, 0, 0);
  bctx.clearRect(0, 0, S, S);
  bctx.filter = "blur(1.1px)";
  bctx.drawImage(tmp, 0, 0);
  bctx.filter = "none";

  const glow = document.createElement("canvas");
  glow.width = glow.height = S;
  const gctx = glow.getContext("2d");
  if (heat > 0.15) {
    const rad = S * (0.15 + heat * 0.1);
    const g = gctx.createRadialGradient(gx0, gy0, 0, gx0, gy0, rad);
    g.addColorStop(0, `rgba(255,240,250,${0.85 * heat})`);
    g.addColorStop(0.16, `rgba(255,140,215,${0.6 * heat})`);
    g.addColorStop(0.4, `rgba(235,70,200,${0.38 * heat})`);
    g.addColorStop(0.7, `rgba(150,70,220,${0.12 * heat})`);
    g.addColorStop(1, "rgba(80,120,220,0)");
    gctx.fillStyle = g;
    gctx.fillRect(0, 0, S, S);
  }
  return { body, glow, heat };
}

function makeCloudSprites() {
  return [
    bakeCloud(11, 0.15),
    bakeCloud(29, 0.25),
    bakeCloud(47, 0.55),
    bakeCloud(67, 0.95),
    bakeCloud(89, 1.0),
    bakeCloud(107, 0.7),
  ];
}

export class Doppler {
  /**
   * @param {{root:HTMLElement, canvas:HTMLCanvasElement, moist:HTMLElement, rain:HTMLElement,
   *          rainLbl:HTMLElement, rainSub:HTMLElement, note:HTMLElement}} els
   */
  constructor(els) {
    this.els = els;
    this.ctx = els.canvas.getContext("2d");
    this.visible = false;
    this.weather = null; // { samples: [[tMs, rain, hum, dir, spd, air, track, p]] }
    this.outline = null;
    this.w = 0; this.h = 0; this.dpr = 1;
    this.sprites = makeCloudSprites();
    this.staticBg = null;
    this.staticTrack = null;
    this.lastDraw = 0;
    this.lastClock = 0;
    this.idx = 0;
    this.wind = { dir: 225, spd: 1.5 };
    this.inten = 0.2;
    this.presence = 0.2;
    this.txt = {};
    this.cells = this.makeCells();
    this.arrows = Array.from({ length: 7 }, (_, i) => ({ u: ((i * 0.37) % 1), v: ((i * 0.61 + 0.1) % 1), ph: i * 0.9 }));
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => { if (this.visible) this.resize(); });
      this.ro.observe(els.root);
    }
  }

  makeCells() {
    const r = rng(7);
    const cells = [];
    // fixed homes over the circuit, with only a short wind drift, so the cells stay in frame
    // like the reference (three main cells and a smaller fourth, with dark gaps between them)
    const layout = [
      { hx: 0.34, hy: 0.52, size: 0.32, light: 0, heavy: 3 },
      { hx: 0.70, hy: 0.30, size: 0.28, light: 1, heavy: 4 },
      { hx: 0.64, hy: 0.70, size: 0.26, light: 2, heavy: 5 },
    ];
    for (const L of layout) {
      cells.push({
        ...L,
        rot: r() * TAU,
        spin: (r() < 0.5 ? -1 : 1) * (0.06 + r() * 0.08),
        churn: r() * TAU,
        chSp: 0.14 + r() * 0.16,
        breath: r() * TAU,
        brSp: 0.15 + r() * 0.2,
        phase: r() * TAU,
      });
    }
    return cells;
  }

  setWeather(doc) { this.weather = doc && doc.samples && doc.samples.length ? doc : null; }

  setTrack(outline) {
    this.outline = outline && outline.length > 8 ? outline : null;
    this.staticTrack = null;
  }

  setVisible(v) {
    v = !!v;
    if (v === this.visible) return;
    this.visible = v;
    this.els.root.hidden = !v;
    if (v) { this.lastDraw = 0; this.resize(); }
  }

  resize() {
    const rect = this.els.root.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    if (w === this.w && h === this.h && dpr === this.dpr && this.staticBg) return;
    this.w = w; this.h = h; this.dpr = dpr;
    const c = this.els.canvas;
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    this.staticBg = null; this.staticTrack = null;
    this.lastDraw = 0;
  }

  // ---- weather lookup ----------------------------------------------------
  sample(tMs) {
    const S = this.weather?.samples;
    if (!S) return null;
    let i = this.idx;
    if (i >= S.length || S[i][0] > tMs) i = 0;
    while (i + 1 < S.length && S[i + 1][0] <= tMs) i++;
    this.idx = i;
    const a = S[i], b = S[Math.min(S.length - 1, i + 1)];
    const k = b[0] > a[0] ? clamp((tMs - a[0]) / (b[0] - a[0])) : 0;
    const hum = lerp(a[2] ?? 60, b[2] ?? a[2] ?? 60, k);
    const spd = lerp(a[4] ?? 1, b[4] ?? a[4] ?? 1, k);
    return { i, rain: a[1] === 1, hum, dir: a[3] ?? 225, spd, air: a[5], track: a[6] };
  }

  /** ms until the next rain=1 (or until clear if raining now); null if none ahead */
  timing(i, tMs, raining) {
    const S = this.weather.samples;
    for (let j = i + 1; j < S.length; j++) {
      if ((S[j][1] === 1) !== raining) return S[j][0] - tMs;
    }
    return null;
  }

  // ---- per-frame entry ---------------------------------------------------
  /** @param {number} now rAF time (ms)  @param {number} tMs replay clock  @param {number} paceSec current lap pace */
  update(now, tMs, paceSec) {
    if (!this.visible || document.hidden) return;
    if (now - this.lastDraw < 33) return; // ~30 fps
    const dt = this.lastDraw ? Math.min(0.1, (now - this.lastDraw) / 1000) : 0.033;
    this.lastDraw = now;
    const s = this.sample(tMs);
    let raining = false, hum = 60, lapsAway = null, clearLaps = null;
    if (s) {
      raining = s.rain; hum = s.hum;
      const dMs = this.timing(s.i, tMs, raining);
      if (dMs != null) {
        const laps = Math.max(1, Math.ceil(dMs / 1000 / Math.max(40, paceSec || 90)));
        if (raining) clearLaps = laps; else lapsAway = laps;
      }
      let dd = ((s.dir - this.wind.dir + 540) % 360) - 180;
      this.wind.dir = (this.wind.dir + dd * Math.min(1, dt * 1.2) + 360) % 360;
      this.wind.spd = lerp(this.wind.spd, s.spd, Math.min(1, dt * 1.2));
    }
    const wet = clamp((hum - 55) / 25);
    let target = 0.1 + wet * 0.3;
    let pres = 0.5 + wet * 0.3;
    if (raining) { target = 0.72 + wet * 0.26; pres = 1; }
    else if (lapsAway != null) {
      const near = clamp(1 - (lapsAway - 1) / 8);
      target += near * 0.4; pres = clamp(pres + near * 0.55);
    }
    const ke = Math.min(1, dt * 1.5);
    this.inten = lerp(this.inten, target, ke);
    this.presence = lerp(this.presence, pres, ke);
    this.updateText(s, raining, lapsAway, clearLaps);
    this.draw(now / 1000, dt);
  }

  setTxt(key, el, v) {
    if (this.txt[key] === v) return;
    this.txt[key] = v;
    el.textContent = v;
  }

  updateText(s, raining, lapsAway, clearLaps) {
    const e = this.els;
    if (!s) {
      this.setTxt("m", e.moist, "--");
      this.setTxt("r", e.rain, "—");
      this.setTxt("rl", e.rainLbl, "Rain incoming:");
      this.setTxt("rs", e.rainSub, "no data");
      return;
    }
    this.setTxt("m", e.moist, `${Math.round(s.hum)}%`);
    if (raining) {
      this.setTxt("rl", e.rainLbl, "Rain on track:");
      this.setTxt("r", e.rain, "NOW");
      this.setTxt("rs", e.rainSub, clearLaps != null ? `clears ~${clearLaps} lap${clearLaps > 1 ? "s" : ""}` : "no end in data");
    } else {
      this.setTxt("rl", e.rainLbl, "Rain incoming:");
      this.setTxt("r", e.rain, lapsAway != null ? String(lapsAway) : "—");
      this.setTxt("rs", e.rainSub, lapsAway != null ? (lapsAway > 1 ? "laps" : "lap") : "dry");
    }
  }

  // ---- drawing -----------------------------------------------------------
  buildBg() {
    const { w, h, dpr } = this;
    const c = document.createElement("canvas");
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    const x = c.getContext("2d");
    x.scale(dpr, dpr);
    // faint contour lines only — the panel glass (CSS) is the backdrop, so the map can show through
    const GW = 44, GH = 30;
    const n1 = makeNoise(11, 5, 4), n2 = makeNoise(23, 11, 8);
    const F = [];
    for (let j = 0; j <= GH; j++) for (let i = 0; i <= GW; i++) F.push(0.7 * n1(i / GW, j / GH) + 0.3 * n2(i / GW, j / GH));
    const f = (i, j) => F[j * (GW + 1) + i];
    const sx = w / GW, sy = h / GH;
    x.strokeStyle = "rgba(190,230,240,0.22)";
    x.lineWidth = 1;
    x.beginPath();
    for (const L of [0.34, 0.42, 0.5, 0.58, 0.66]) {
      for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
        const a = f(i, j), b = f(i + 1, j), cc = f(i + 1, j + 1), d = f(i, j + 1);
        const idx = (a > L ? 8 : 0) | (b > L ? 4 : 0) | (cc > L ? 2 : 0) | (d > L ? 1 : 0);
        if (idx === 0 || idx === 15) continue;
        const ip = (p, q) => (L - p) / (q - p);
        const top = [(i + ip(a, b)) * sx, j * sy], right = [(i + 1) * sx, (j + ip(b, cc)) * sy];
        const bot = [(i + ip(d, cc)) * sx, (j + 1) * sy], left = [i * sx, (j + ip(a, d)) * sy];
        const seg = (p, q) => { x.moveTo(p[0], p[1]); x.lineTo(q[0], q[1]); };
        switch (idx) {
          case 1: case 14: seg(left, bot); break;
          case 2: case 13: seg(bot, right); break;
          case 3: case 12: seg(left, right); break;
          case 4: case 11: seg(top, right); break;
          case 5: seg(top, left); seg(bot, right); break;
          case 6: case 9: seg(top, bot); break;
          case 7: case 8: seg(top, left); break;
          case 10: seg(top, right); seg(left, bot); break;
        }
      }
    }
    x.stroke();
    return c;
  }

  buildTrack() {
    const { w, h, dpr } = this;
    const o = this.outline;
    if (!o) return null;
    const aw = w * 0.86, ah = h * 0.72;
    const rot = (ang) => {
      const cs = Math.cos(ang), sn = Math.sin(ang);
      return o.map(([px, py]) => [px * cs - -py * sn, px * sn + -py * cs]);
    };
    let best = null;
    for (let deg = 0; deg < 180; deg += 5) {
      const pts = rot((deg * Math.PI) / 180);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const [px, py] of pts) { x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py); }
      const k = Math.min(aw / (x1 - x0 || 1), ah / (y1 - y0 || 1));
      if (!best || k > best.k * 1.02) best = { k, pts, x0, x1, y0, y1 };
    }
    const minX = best.x0, maxX = best.x1, minY = best.y0, maxY = best.y1;
    const sc = best.k;
    const ox = (w - (maxX - minX) * sc) / 2 - minX * sc;
    const oy = h * 0.13 + (ah - (maxY - minY) * sc) / 2 - minY * sc;
    const c = document.createElement("canvas");
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    const x = c.getContext("2d");
    x.scale(dpr, dpr);
    const path = new Path2D();
    best.pts.forEach(([px, py], i) => { const X = ox + px * sc, Y = oy + py * sc; i ? path.lineTo(X, Y) : path.moveTo(X, Y); });
    path.closePath();
    const grad = x.createLinearGradient(w * 0.1, 0, w * 0.9, 0);
    grad.addColorStop(0, "rgb(70,235,225)");
    grad.addColorStop(0.5, "rgb(150,170,255)");
    grad.addColorStop(1, "rgb(255,90,175)");
    x.lineJoin = "round";
    x.strokeStyle = grad;
    x.globalAlpha = 0.16; x.lineWidth = Math.max(8, w * 0.03); x.stroke(path);
    x.globalAlpha = 0.4; x.lineWidth = Math.max(4, w * 0.014); x.stroke(path);
    x.globalAlpha = 1; x.lineWidth = Math.max(1.6, w * 0.0055); x.stroke(path);
    x.strokeStyle = "rgba(255,255,255,0.7)";
    x.lineWidth = Math.max(0.7, w * 0.0022); x.stroke(path);
    return c;
  }

  drawCloud(sp, cx, cy, R, rot, alpha) {
    if (alpha < 0.02) return;
    const { ctx } = this;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.globalAlpha = alpha;
    ctx.drawImage(sp.body, -R, -R, R * 2, R * 2);
    ctx.restore();
  }

  drawGlow(sp, cx, cy, R, rot, alpha) {
    if (alpha < 0.02 || !sp.glow || sp.heat < 0.1) return;
    const { ctx } = this;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = alpha;
    ctx.drawImage(sp.glow, -R, -R, R * 2, R * 2);
    ctx.restore();
    ctx.globalCompositeOperation = "source-over";
  }

  draw(t, dt) {
    if (!this.w) this.resize();
    const { ctx, w, h, dpr } = this;
    if (!this.staticBg) this.staticBg = this.buildBg();
    if (!this.staticTrack) this.staticTrack = this.buildTrack();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w * dpr, h * dpr);
    ctx.drawImage(this.staticBg, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const a = ((this.wind.dir + 180) * Math.PI) / 180;
    const vx = Math.sin(a), vy = -Math.cos(a);
    const rate = (0.012 + this.wind.spd * 0.016);
    const I = this.inten;
    const heatK = clamp((I - 0.42) / 0.5);
    // drift amplitude stays modest so cells wander over the circuit instead of leaving the pane
    const drift = (0.04 + this.wind.spd * 0.025) * Math.min(w, h);

    const placed = [];
    for (const c of this.cells) {
      c.rot += c.spin * dt;
      c.churn += c.chSp * dt;
      c.breath += c.brSp * dt;
      c.phase += rate * dt * 1.6;
      const cx = c.hx * w + vx * Math.sin(c.phase) * drift;
      const cy = c.hy * h + vy * Math.sin(c.phase * 0.85 + 0.4) * drift;
      const R = c.size * w * (0.92 + I * 0.4) * (0.97 + 0.03 * Math.sin(c.breath));
      const alpha = clamp(0.55 + this.presence * 0.5);
      placed.push({ c, cx, cy, R, alpha });
    }

    // body first, so cells stay discrete; a light sprite plus a heavy one cross-fades with intensity
    ctx.globalCompositeOperation = "source-over";
    for (const p of placed) {
      const light = this.sprites[p.c.light];
      const heavy = this.sprites[p.c.heavy];
      this.drawCloud(light, p.cx, p.cy, p.R, p.c.rot, p.alpha * (1 - heatK * 0.4));
      // second layer, slightly offset and counter-rotated, gives a slow internal churn
      const jx = Math.cos(p.c.churn) * p.R * 0.04, jy = Math.sin(p.c.churn * 0.85) * p.R * 0.04;
      this.drawCloud(heavy, p.cx + jx, p.cy + jy, p.R * (0.92 + 0.04 * Math.sin(p.c.churn)), -p.c.rot * 0.6, p.alpha * (0.12 + heatK * 0.9));
    }

    // track outline on top of the cloud bodies
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.staticTrack) ctx.drawImage(this.staticTrack, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // hot cores bloom through the track a little, like the reference
    for (const p of placed) {
      const glowA = p.alpha * heatK * 0.8;
      this.drawGlow(this.sprites[p.c.heavy], p.cx, p.cy, p.R, p.c.rot, glowA);
    }

    // wind-flow arrows
    ctx.strokeStyle = "rgba(200,240,245,0.5)";
    ctx.lineWidth = 1.15;
    const span = 0.12 * w;
    for (const ar of this.arrows) {
      const k = (ar.u + t * rate * 2.2 + ar.ph * 0.01) % 1;
      const x0 = w * ((ar.u + vx * (k - 0.5) * 0.35 + 1.2) % 1.0);
      const y0 = h * 0.12 + (h * 0.62) * ((ar.v + vy * (k - 0.5) * 0.35 + 1.2) % 1.0);
      ctx.globalAlpha = 0.5 * Math.sin(k * Math.PI);
      ctx.beginPath();
      ctx.moveTo(x0 - vx * span * 0.25, y0 - vy * span * 0.25);
      ctx.lineTo(x0 + vx * span * 0.25, y0 + vy * span * 0.25);
      ctx.moveTo(x0 + vx * span * 0.25 - (vx * 0.5 - vy * 0.45) * 5, y0 + vy * span * 0.25 - (vy * 0.5 + vx * 0.45) * 5);
      ctx.lineTo(x0 + vx * span * 0.25, y0 + vy * span * 0.25);
      ctx.lineTo(x0 + vx * span * 0.25 - (vx * 0.5 + vy * 0.45) * 5, y0 + vy * span * 0.25 - (vy * 0.5 - vx * 0.45) * 5);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

/** median-ish lap pace (s) of the field's recent clean laps, for "laps until rain" */
export function lapPace(lapsByN, tMs, fallback) {
  const d = [];
  for (const arr of lapsByN.values()) {
    for (let i = arr.length - 1; i >= 0; i--) {
      const l = arr[i];
      if (l[1] > tMs) continue;
      if (tMs - l[1] > 400000) break;
      if (!l[3] && l[2] > 40 && l[2] < 200) d.push(l[2]);
      if (d.length > 120) break;
    }
  }
  if (d.length < 5) return fallback;
  d.sort((a, b) => a - b);
  return d[Math.floor(d.length / 2)];
}
