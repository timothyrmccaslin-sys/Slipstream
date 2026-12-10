import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { normalize, packFromEntry, seasonBreak } from "./playlist.js";

test("playlist manifest lists real files, newest first", () => {
  const man = JSON.parse(readFileSync(new URL("./data/packs/index.json", import.meta.url)));
  const races = normalize(man);
  assert.ok(races.length >= 1);
  assert.equal(races[0].id, "2026_r23_abu_dhabi_race");
  for (const e of races) {
    for (const k of ["pack", "meta", "weather", "scenery"]) {
      if (e[k]) assert.ok(existsSync(new URL(e[k].replace("./", "./"), import.meta.url)), `${e.id} ${k} missing`);
    }
    const p = packFromEntry(e);
    assert.equal(p.url, e.pack);
    assert.ok(p.label.includes(e.gp));
  }
});

test("normalize drops broken entries", () => {
  assert.deepEqual(normalize({ races: [{ id: "x" }, null] }), []);
  assert.deepEqual(normalize(null), []);
});

test("a season heading goes where the year changes, and above the first row when seasons are mixed", () => {
  assert.equal(seasonBreak(null, { year: 2026 }), true);
  assert.equal(seasonBreak(null, { year: 2026 }, false), false);
  assert.equal(seasonBreak(2026, { year: 2026 }), false);
  assert.equal(seasonBreak(2026, { year: 2025 }), true);
});
