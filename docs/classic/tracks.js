// Tracks browser: every F1 circuit as a map only (data/tracks/index.json). Never part of the Race Playlist:
// circuits with races take their map from data/circuits.json, map-only circuits from data/tracks/<slug>_track.json.
export const TRACKS_URL = "./data/tracks/index.json";

/** Valid entries, most recent F1 year first, then by name. */
export function normalize(man) {
  const list = Array.isArray(man?.tracks)
    ? man.tracks.filter((t) => t && t.id && t.name && (t.kind === "race" ? t.circuitKey : t.track))
    : [];
  return list.sort((a, b) => (Number(b.last) || 0) - (Number(a.last) || 0) || String(a.name).localeCompare(String(b.name)));
}

export function yearsLabel(t) {
  if (!t.first) return "";
  return t.first === t.last ? String(t.first) : `${t.first}–${t.last}`;
}

const fold = (s) => String(s || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** Entries matching every word of `q` (name, place, country, Grand Prix, years); accents ignored. */
export function filter(list, q) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((t) => {
    const hay = fold([t.name, t.place, t.country, t.gp, t.first, t.last, t.kind === "map" ? "map only" : ""].join(" "));
    return words.every((w) => hay.includes(w));
  });
}

/** A replay pack with no cars for a circuit's track geometry ({outline, left, right, len, ...} from circuits.json). */
export function packFromTrack(track, t) {
  const o = track.outline;
  const s = [0];
  for (let i = 1; i < o.length; i++) s.push(s[i - 1] + Math.hypot(o[i][0] - o[i - 1][0], o[i][1] - o[i - 1][1]));
  const lapM = s[s.length - 1] + Math.hypot(o[0][0] - o[o.length - 1][0], o[0][1] - o[o.length - 1][1]);
  const lapT = lapM / 50; // nominal 180 km/h: only drives the empty replay clock
  const r2 = (v) => Math.round(v * 100) / 100;
  return {
    v: 1,
    session: { key: 0, meetingKey: 0, year: t.last || 0, name: t.name, session: "Track map", location: t.place || "", circuit: t.name, country: t.country || "", start: "" },
    t0: 0, durationMs: 60000, unitScale: 1, tLapRef: r2(lapT),
    pitLoss: { green: 20, vsc: 14, sc: 12 },
    sectors: [r2(lapT / 3), r2((2 * lapT) / 3)],
    drivers: [], outline: o, left: track.left, right: track.right, raceline: [],
    refLap: { t: s.map((d) => Math.round((d / lapM) * lapT * 1000)), s: s.map(r2), x: o.map((p) => p[0]), y: o.map((p) => p[1]) },
    gaps: { t: [], byDrv: {} }, loc: {}, stints: [], pits: [], laps: [], raceControl: [], neutral: [], results: [],
  };
}

/** Pack descriptor for showReplay(). `circuits` is data/circuits.json (needed for "race" entries). */
export function trackPack(t, circuits) {
  const base = { id: t.id, trackOnly: true, label: t.name, title: `${t.name} · Track map`, scenery: t.scenery };
  if (t.kind === "race") {
    const c = circuits?.circuits?.[t.circuitKey];
    if (!c) return null;
    return { ...base, circuitKey: t.circuitKey, scenery: t.scenery || c.scenery, text: JSON.stringify(packFromTrack(c.track, t)) };
  }
  return { ...base, url: t.track, corners: t.corners || [] };
}

/** Fill the Tracks list; onPick(entry) when a circuit is chosen. */
export function render(listEl, tracks, currentId, onPick) {
  listEl.replaceChildren();
  for (const t of tracks) {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.className = "pl-item tk-item";
    if (t.id === currentId) b.setAttribute("aria-current", "true");
    b.innerHTML = `<span class="tk-yr"></span><span class="pl-main"><span class="pl-gp"></span><span class="pl-sub"></span></span><span class="tk-kind"></span>`;
    b.querySelector(".tk-yr").textContent = t.last ? String(t.last) : "";
    b.querySelector(".pl-gp").textContent = t.name;
    const seasons = t.seasons ? `${t.seasons} season${t.seasons > 1 ? "s" : ""}` : "";
    b.querySelector(".pl-sub").textContent = [[t.place, t.country].filter(Boolean).join(", "), yearsLabel(t), seasons].filter(Boolean).join(" · ");
    const k = b.querySelector(".tk-kind");
    k.textContent = t.kind === "race" ? "Races" : "Map only";
    k.dataset.kind = t.kind;
    b.setAttribute("aria-label", `${t.name}, ${b.querySelector(".pl-sub").textContent}, ${t.kind === "race" ? "also in the Race Playlist" : "map only"}. Show the map`);
    b.addEventListener("click", () => onPick(t));
    li.append(b);
    listEl.append(li);
  }
}
