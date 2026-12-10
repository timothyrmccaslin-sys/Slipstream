import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { normalize, filter, packFromTrack, trackPack, yearsLabel } from "./tracks.js";
import { normalize as normalizeRaces } from "./playlist.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const man = read("./data/tracks/index.json");
const circuits = read("./data/circuits.json");

test("tracks manifest: every entry resolves, newest F1 year first", () => {
  const list = normalize(man);
  assert.equal(list.length, man.tracks.length, "no invalid entries");
  for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].last >= list[i].last);
  for (const t of list) {
    if (t.kind === "race") assert.ok(circuits.circuits[t.circuitKey], `${t.id} circuit`);
    else assert.ok(existsSync(new URL(t.track, import.meta.url)), `${t.id} track file`);
    if (t.scenery) assert.ok(existsSync(new URL(t.scenery, import.meta.url)), `${t.id} scenery`);
  }
});

test("track maps never enter the Race Playlist", () => {
  const races = normalizeRaces(read("./data/packs/index.json"));
  const ids = new Set(normalize(man).map((t) => t.id));
  for (const r of races) {
    assert.ok(!ids.has(r.id));
    assert.ok(!String(r.pack).includes("/tracks/"), `${r.id} points at a track map`);
  }
});

test("filter matches name, place, country and years, ignoring accents", () => {
  const list = [
    { id: "a", name: "Autódromo Hermanos Rodríguez", place: "Mexico City", country: "Mexico", first: 1963, last: 2026, kind: "race" },
    { id: "b", name: "Circuit Bremgarten", place: "Bern", country: "Switzerland", first: 1950, last: 1954, kind: "map" },
  ];
  assert.deepEqual(filter(list, "rodriguez").map((t) => t.id), ["a"]);
  assert.deepEqual(filter(list, "swiss").map((t) => t.id), []);
  assert.deepEqual(filter(list, "1954").map((t) => t.id), ["b"]);
  assert.deepEqual(filter(list, "map only").map((t) => t.id), ["b"]);
  assert.equal(filter(list, "  ").length, 2);
  assert.equal(yearsLabel(list[1]), "1950–1954");
  assert.equal(yearsLabel({ first: 2020, last: 2020 }), "2020");
});

test("race circuits build a car-free pack the engine accepts", async () => {
  const t = normalize(man).find((x) => x.kind === "race");
  const p = trackPack(t, circuits);
  assert.ok(p.trackOnly && p.text && !p.url);
  const pack = JSON.parse(p.text);
  assert.equal(pack.drivers.length, 0);
  assert.equal(pack.refLap.t.length, pack.outline.length);
  const { default: init, Engine } = await import("./wasm/f1dash_core.js");
  await init({ module_or_path: readFileSync(new URL("./wasm/f1dash_core_bg.wasm", import.meta.url)) });
  const e = new Engine();
  e.load_pack(p.text);
  assert.equal(JSON.parse(e.drivers_json()).length, 0);
  assert.equal(JSON.parse(e.session_json()).session, "Track map");
  assert.ok(JSON.parse(e.track_json()).outline.length > 100);
  for (const m of normalize(man).filter((x) => x.kind === "map")) e.load_pack(readFileSync(new URL(m.track, import.meta.url), "utf8"));
});

test("packFromTrack gives a monotonic reference lap", () => {
  const sq = { outline: [[0, 0], [100, 0], [100, 100], [0, 100]], left: [], right: [] };
  const p = packFromTrack(sq, { name: "Box", last: 1999 });
  assert.deepEqual(p.refLap.s, [0, 100, 200, 300]);
  assert.equal(p.session.year, 1999);
  assert.ok(p.tLapRef > 0);
});
