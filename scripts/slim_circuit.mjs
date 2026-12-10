// Build a slim circuit entry for live mode from a replay pack, using the same WASM engine as the app
// (so the outline, ribbon edges, bounds and reference lap are exactly what the replay draws).
//   node scripts/slim_circuit.mjs <F1 circuit key> <pack.json> "<name>" <scenery url> [--merge web/classic/data/circuits.json]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { default: init, Engine } = await import(path.join(root, "web/classic/wasm/f1dash_core.js"));
await init({ module_or_path: fs.readFileSync(path.join(root, "web/classic/wasm/f1dash_core_bg.wasm")) });
const [key, packPath, name, scenery] = process.argv.slice(2);
const out = path.join(root, "web/classic/data/circuits.json");
const text = fs.readFileSync(packPath, "utf8");
const e = new Engine();
e.load_pack(text);
const pack = JSON.parse(text);
const track = JSON.parse(e.track_json());
const r = (v) => Math.round(v * 100) / 100;
const pts = (a) => a.map((p) => [r(p[0]), r(p[1])]);
for (const k of ["outline", "left", "right", "raceline"]) track[k] = pts(track[k]);
track.refT = track.refT.map(Math.round);
const reg = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : { v: 1, circuits: {} };
const prev = reg.circuits[key] || {};
reg.circuits[key] = {
  name, track, pit: JSON.parse(e.pit_loss_json()), sectors: pack.sectors || null,
  scenery: scenery || null, source: `${pack.session.year} ${pack.session.name} replay pack (OpenF1, CC BY-NC-SA 4.0)`,
};
if (prev.corners) reg.circuits[key].corners = prev.corners;
fs.writeFileSync(out, JSON.stringify(reg));
console.log("wrote", out, key, name, "outline", track.outline.length, "lap", track.tLapRef, "pit", JSON.stringify(reg.circuits[key].pit), "bytes", fs.statSync(out).size);
