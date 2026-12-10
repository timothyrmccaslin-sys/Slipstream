// Bake MultiViewer corner marks into web/classic/data/circuits.json.
// Coordinates are divided by 10 so they share the packed-outline metre frame.
//   node scripts/bake_corners.mjs
//   node scripts/bake_corners.mjs --from 70=/tmp/mv70.json,2=/tmp/mv2.json
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cornersFromMv } from "../web/turns.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "web/classic/data/circuits.json");
const reg = JSON.parse(fs.readFileSync(out, "utf8"));

const fromArg = process.argv.find((a) => a.startsWith("--from="))?.slice(7) || "";
const files = Object.fromEntries(fromArg.split(",").filter(Boolean).map((p) => p.split("=")));

function nearest(outline, x, y) {
  let d = Infinity;
  for (const p of outline) d = Math.min(d, Math.hypot(p[0] - x, p[1] - y));
  return d;
}

for (const [key, meta] of Object.entries(reg.circuits)) {
  let mv;
  if (files[key]) {
    mv = JSON.parse(fs.readFileSync(files[key], "utf8"));
  } else {
    const year = new Date().getFullYear();
    const r = await fetch(`https://api.multiviewer.app/api/v1/circuits/${key}/${year}`, {
      headers: { "user-agent": "F1Dash/corners (github.com/timothyrmccaslin-sys/F1Dash)" },
    });
    if (r.status === 404) {  // MultiViewer has no map for this circuit (e.g. Sepang 2026): keep what we have
      console.warn(key, meta.name, "no MultiViewer corners; kept", (meta.corners || []).length);
      continue;
    }
    if (!r.ok) throw new Error(`MultiViewer ${key}: ${r.status}`);
    mv = await r.json();
  }
  const corners = cornersFromMv(mv).map((c) => {
    const item = { n: c.n, x: Math.round(c.x * 100) / 100, y: Math.round(c.y * 100) / 100, a: Math.round(c.a * 100) / 100 };
    if (c.l) item.l = c.l;
    return item;
  });
  const far = corners.filter((c) => nearest(meta.track.outline, c.x, c.y) > 15).map((c) => c.n);
  if (far.length) console.warn(key, "corners far from outline:", far);
  meta.corners = corners;
  console.log(key, meta.name, "corners", corners.length);
}

fs.writeFileSync(out, JSON.stringify(reg, null, 2) + "\n");
console.log("wrote", out);
