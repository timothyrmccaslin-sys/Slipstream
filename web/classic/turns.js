// Turn numbers: a static annotation layer, redrawn only when the camera or
// track changes — never with the cars or effects. Corner coordinates are
// MultiViewer's trackPosition, divided by 10 into the packed-outline metre
// frame (same as trackFromOutline), then snapped to the drawn centreline.
// Labels must use the terrain-draped ribbon height (tv.z + raise), not a
// flat z: the 3D projection lifts high corners (Copse, Maggotts) by tens of
// metres of exaggerated elevation, and a flat z makes the numbers look like
// they belong to a different track.

export function cornersFromMv(mv) {
  const list = [];
  for (const c of mv?.corners || []) {
    const tp = c.trackPosition || {};
    const n = Number(c.number);
    const x = Number(tp.x) / 10;
    const y = Number(tp.y) / 10;
    const a = Number(c.angle);
    if (!Number.isFinite(n) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(a)) continue;
    const item = { n, x, y, a };
    const letter = String(c.letter || "").trim();
    if (letter) item.l = letter;
    list.push(item);
  }
  list.sort((a, b) => a.n - b.n || (a.l || "").localeCompare(b.l || ""));
  return list;
}

/** Nearest point on a closed or open polyline, in metres. */
export function nearestOnPolyline(outline, x, y) {
  if (!outline?.length) return { x, y, dist: Infinity, i: 0, t: 0 };
  let best = { x: outline[0][0], y: outline[0][1], dist: Infinity, i: 0, t: 0 };
  const n = outline.length;
  for (let i = 0; i < n; i++) {
    const a = outline[i], b = outline[(i + 1) % n];
    const sx = b[0] - a[0], sy = b[1] - a[1];
    const seg2 = sx * sx + sy * sy;
    const t = seg2 > 1e-12 ? Math.max(0, Math.min(1, ((x - a[0]) * sx + (y - a[1]) * sy) / seg2)) : 0;
    const px = a[0] + sx * t, py = a[1] + sy * t;
    const dist = Math.hypot(x - px, y - py);
    if (dist < best.dist) best = { x: px, y: py, dist, i, t };
  }
  return best;
}

/** Project each corner onto the outline the app actually draws. */
export function snapCorners(track, corners) {
  const outline = track?.outline;
  if (!corners?.length) return corners || [];
  if (!outline?.length) return corners;
  return corners.map((c) => {
    const p = nearestOnPolyline(outline, c.x, c.y);
    if (!Number.isFinite(p.dist) || p.dist > 80) return c;
    if (p.dist < 1e-6) return c;
    const next = { n: c.n, x: p.x, y: p.y, a: c.a };
    if (c.l) next.l = c.l;
    return next;
  });
}

export function attachCorners(track, corners) {
  if (!track || !corners?.length) return track;
  const snapped = snapCorners(track, corners);
  if (track.corners === snapped) return track;
  return { ...track, corners: snapped };
}

/** Ribbon height in metres: ground (exaggerated terrain) plus the raised surface. */
export function pointHeight(tv, x, y) {
  const raise = (tv.TRACK_RAISE || 0) + 0.6;
  const ground = typeof tv.z === "function" ? Number(tv.z(x, y)) : 0;
  return (Number.isFinite(ground) ? ground : 0) + raise;
}

/** Deterministic 0..1 hash so each number has a stable tilt / wobble. */
export function hash01(n, salt = 1) {
  const s = Math.sin(n * 12.9898 + salt * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

export function turnText(c) {
  return `${c.n}${c.l || ""}`;
}

function minScreenDist(tv, xCss, yCss, outline) {
  const dpr = tv.T.dpr || 1;
  let best = Infinity;
  for (const p of outline) {
    const s = tv.px(p[0], p[1], pointHeight(tv, p[0], p[1]));
    const d = Math.hypot(s[0] / dpr - xCss, s[1] / dpr - yCss);
    if (d < best) best = d;
  }
  return best;
}

function outlineScreenNormal(tv, c) {
  const outline = tv.track?.outline;
  if (!outline?.length) return null;
  const dpr = tv.T.dpr || 1;
  const z = pointHeight(tv, c.x, c.y);
  const p0 = tv.px(c.x, c.y, z);
  let bestI = 0, bestD = Infinity;
  for (let i = 0; i < outline.length; i++) {
    const s = tv.px(outline[i][0], outline[i][1], pointHeight(tv, outline[i][0], outline[i][1]));
    const d = Math.hypot(s[0] - p0[0], s[1] - p0[1]);
    if (d < bestD) { bestD = d; bestI = i; }
  }
  const a = outline[(bestI - 1 + outline.length) % outline.length];
  const b = outline[(bestI + 1) % outline.length];
  const pa = tv.px(a[0], a[1], pointHeight(tv, a[0], a[1]));
  const pb = tv.px(b[0], b[1], pointHeight(tv, b[0], b[1]));
  let tx = (pb[0] - pa[0]) / dpr, ty = (pb[1] - pa[1]) / dpr;
  const len = Math.hypot(tx, ty) || 1;
  return { x: -ty / len, y: tx / len };
}

/** Place a label a short, even screen gap off the ribbon.
 *  MultiViewer's angle picks the side; if tilt would sit the mark on the
 *  track, we flip or use the outline's screen normal instead. */
export function projectTurn(tv, c, { meters = 36, minCss = 28 } = {}) {
  const dpr = tv.T.dpr || 1;
  const z = pointHeight(tv, c.x, c.y);
  const rad = (c.a * Math.PI) / 180;
  const p0 = tv.px(c.x, c.y, z);
  const p1 = tv.px(c.x + Math.cos(rad) * meters, c.y + Math.sin(rad) * meters, pointHeight(tv, c.x + Math.cos(rad) * meters, c.y + Math.sin(rad) * meters));
  let dx = (p1[0] - p0[0]) / dpr, dy = (p1[1] - p0[1]) / dpr;
  let len = Math.hypot(dx, dy);
  if (len < 4) {
    const n = outlineScreenNormal(tv, c);
    if (n) { dx = n.x; dy = n.y; len = 1; }
  }
  if (len < 1e-6) { dx = 1; dy = 0; len = 1; }
  dx /= len; dy /= len;

  const x0 = p0[0] / dpr, y0 = p0[1] / dpr;
  const cand = (dirx, diry) => ({
    x: x0 + dirx * minCss,
    y: y0 + diry * minCss,
    trackX: x0,
    trackY: y0,
    text: turnText(c),
  });

  const options = [cand(dx, dy), cand(-dx, -dy)];
  const n = outlineScreenNormal(tv, c);
  if (n) options.push(cand(n.x, n.y), cand(-n.x, -n.y));
  const outline = tv.track?.outline;
  if (outline?.length) {
    let best = options[0], bestD = -1;
    for (const o of options) {
      const d = minScreenDist(tv, o.x, o.y, outline);
      if (d > bestD) { bestD = d; best = o; }
    }
    return best;
  }
  return options[0];
}

let lastKey = "";

export function hideTurnLabels() {
  lastKey = "off";
  const el = typeof document !== "undefined" && document.getElementById("turn-labels");
  if (!el) return;
  el.hidden = true;
  el.setAttribute("aria-hidden", "true");
  el.replaceChildren();
}

/** Rebuild the DOM layer only when the view (not the cars) has changed. */
export function syncTurnLabels(tv, { on, view } = {}) {
  const el = typeof document !== "undefined" && document.getElementById("turn-labels");
  if (!el) return;
  const show = !!on && view !== "circle" && !!tv?.track?.corners?.length && !!tv.T;
  const T = tv?.T;
  const key = !show
    ? "off"
    : [
      T.w, T.h, T.scale.toFixed(4), T.ox.toFixed(2), T.oy.toFixed(2),
      Number(T.lift || 0).toFixed(2), tv.tilted ? 1 : 0, Number(tv.yaw || 0).toFixed(4),
      tv.track.len, tv.track.corners.length, tv.track.corners[0].x,
    ].join("|");
  if (key === lastKey) return;
  lastKey = key;
  if (!show) {
    el.hidden = true;
    el.setAttribute("aria-hidden", "true");
    el.replaceChildren();
    return;
  }
  el.hidden = false;
  el.setAttribute("aria-hidden", "false");
  const frag = document.createDocumentFragment();
  for (const c of tv.track.corners) {
    const p = projectTurn(tv, c);
    const mark = document.createElement("div");
    mark.className = "turn-mark";
    mark.style.transform = `translate(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px)`;
    mark.dataset.n = p.text;
    const num = document.createElement("span");
    num.className = "turn-num";
    num.textContent = p.text;
    mark.append(num);
    frag.append(mark);
  }
  el.replaceChildren(frag);
}
