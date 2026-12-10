// TLA labels above car markers. Regular labels match the old selected-driver
// style (Saira Condensed, 10 CSS px, weight 700). The selected label is 50%
// larger and weight 800. Every label sits at a fixed offset above its dot;
// overlaps simply stack, with the selected name drawn last so it stays on top.

export const LABEL_FONT = `"Saira Condensed", "Arial Narrow", sans-serif`;
export const LABEL_SIZE = 10;       // CSS px, unselected
export const LABEL_SEL_SCALE = 1.5;

export function labelStyle(sel, dpr) {
  const size = Math.round(LABEL_SIZE * dpr * (sel ? LABEL_SEL_SCALE : 1));
  return { size, weight: sel ? 800 : 700, font: `${sel ? 800 : 700} ${size}px ${LABEL_FONT}` };
}

/**
 * @param {Array<{ text: string, x: number, y: number, vis?: number, sel?: boolean }>} items
 *        x/y are the baseline (bottom-center) in device pixels, already offset above the dot.
 * @param {{ dpr?: number }} opts
 * @returns {Array<{ text, x, y, vis, sel, size, weight, font, fade }>}
 */
export function layoutCarLabels(items, { dpr = 1 } = {}) {
  const out = items.map((it) => {
    const { size, weight, font } = labelStyle(!!it.sel, dpr);
    return {
      text: it.text, vis: it.vis ?? 1, sel: !!it.sel,
      size, weight, font, fade: 1,
      x: it.x, y: it.y,
    };
  });
  // Unselected first, selected last, so the selected name paints on top.
  out.sort((a, b) => a.sel - b.sel);
  return out;
}

export function drawCarLabels(ctx, placed, dpr) {
  if (!placed.length) return;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const p of placed) {
    const a = p.vis ?? 1;
    if (a < 0.04) continue;
    ctx.font = p.font;
    ctx.lineWidth = Math.max(2, 2.2 * dpr * (p.sel ? 1.15 : 1));
    ctx.strokeStyle = `rgba(11,12,16,${(0.78 * a).toFixed(3)})`;
    ctx.strokeText(p.text, p.x, p.y);
    ctx.fillStyle = `rgba(255,255,255,${(0.95 * a).toFixed(3)})`;
    ctx.fillText(p.text, p.x, p.y);
  }
}
