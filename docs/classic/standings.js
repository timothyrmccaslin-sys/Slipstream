// Championship standings for the selected-driver card.
// Source: Jolpica (Ergast-compatible). Incoming totals are the official
// standings after the previous round, so a 2024 British GP replay shows
// the table as it was going into Silverstone. During a Race or Sprint the
// card also projects "if the session ended now".

const JOLPICA = "https://api.jolpi.ca/ergast/f1";
const RELAY_DEFAULT = "https://f1dash-live.timothymccaslin.workers.dev";
const LS_KEY = "f1dash-standings-v1";
const TTL_HIST = 7 * 24 * 3600e3;
const TTL_LIVE = 15 * 60e3;

export const RACE_POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
export const SPRINT_POINTS_2022 = [8, 7, 6, 5, 4, 3, 2, 1];
export const SPRINT_POINTS_2021 = [3, 2, 1];

// Team names as they appear on the timing feed / replay packs, mapped to
// Jolpica constructorId. Matching also falls back to a normalised name.
const TEAM_ID = {
  "red bull racing": "red_bull",
  "red bull": "red_bull",
  mercedes: "mercedes",
  ferrari: "ferrari",
  "scuderia ferrari": "ferrari",
  mclaren: "mclaren",
  "aston martin": "aston_martin",
  alpine: "alpine",
  "alpine f1 team": "alpine",
  williams: "williams",
  rb: "rb",
  "rb f1 team": "rb",
  "racing bulls": "rb",
  "visa cash app rb": "rb",
  "visa cash app racing bulls": "rb",
  "kick sauber": "sauber",
  sauber: "sauber",
  "stake f1 team kick sauber": "sauber",
  audi: "audi",
  "haas f1 team": "haas",
  haas: "haas",
  cadillac: "cadillac",
  "cadillac f1 team": "cadillac",
};

let store = { key: "", ctx: null, incoming: null, error: null, status: "idle", gen: 0 };
const waiters = new Set();

export function champState() { return store; }

export function sessionKind({ session = "", title = "", sceneRace = false } = {}) {
  const s = `${session} ${title}`;
  if (/sprint/i.test(s) && !/shootout|qualifying/i.test(s)) return "sprint";
  if (sceneRace || /\brace\b/i.test(s)) return "race";
  return "other";
}

export function hasFastestLapPoint(year) {
  return year >= 2019 && year <= 2024;
}

export function pointsTable(kind, year) {
  if (kind === "race") return RACE_POINTS;
  if (kind === "sprint") return year <= 2021 ? SPRINT_POINTS_2021 : SPRINT_POINTS_2022;
  return [];
}

export function pointsFor(kind, pos, year, { fastestLap = false } = {}) {
  if (!Number.isFinite(pos) || pos < 1) return 0;
  const pts = pointsTable(kind, year)[pos - 1] || 0;
  if (fastestLap && kind === "race" && hasFastestLapPoint(year) && pos <= 10) return pts + 1;
  return pts;
}

export function fmtPts(n) {
  if (!Number.isFinite(n)) return "0";
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
}

export function ctorIdForTeam(team) {
  const raw = String(team || "").trim();
  if (!raw) return "";
  const lower = raw.toLowerCase();
  if (TEAM_ID[lower]) return TEAM_ID[lower];
  const n = norm(raw);
  if (TEAM_ID[n]) return TEAM_ID[n];
  for (const [k, id] of Object.entries(TEAM_ID)) {
    if (n === norm(k) || n.includes(norm(k)) || norm(k).includes(n)) return id;
  }
  return n.replace(/\s+/g, "_");
}

export function matchDriverRow(row, d) {
  if (!row || !d) return false;
  const tla = (d.tla || "").toUpperCase();
  if (row.code && tla && row.code === tla) return true;
  const first = norm(d.first || (d.name || "").split(" ")[0]);
  const last = norm(d.last || (d.name || "").split(" ").slice(1).join(" "));
  if (last && norm(row.familyName) === last) {
    if (!first || !row.givenName) return true;
    // "Andrea Kimi" vs "Kimi"
    const given = norm(row.givenName);
    if (given === first || given.includes(first) || first.includes(given.split(" ").pop())) return true;
  }
  return false;
}

export function parseJolpica(driverDoc, ctorDoc) {
  const table = driverDoc?.MRData?.StandingsTable || {};
  const dList = table.StandingsLists?.[0]?.DriverStandings || [];
  const cList = ctorDoc?.MRData?.StandingsTable?.StandingsLists?.[0]?.ConstructorStandings
    || ctorDoc?.constructors || [];
  const drivers = (dList.length ? dList : driverDoc?.drivers || []).map((r, i) => {
    if (r.code || r.familyName) return { ...r };
    const d = r.Driver || {};
    const c = r.Constructors?.[0] || {};
    return {
      pos: Number(r.position) || i + 1,
      pts: Number(r.points) || 0,
      wins: Number(r.wins) || 0,
      code: (d.code || "").toUpperCase(),
      givenName: d.givenName || "",
      familyName: d.familyName || "",
      number: d.permanentNumber ? Number(d.permanentNumber) : 0,
      constructorId: c.constructorId || "",
      constructorName: c.name || "",
    };
  });
  const constructors = (cList.length && cList[0].Constructor ? cList : cList).map((r, i) => {
    if (r.constructorId && r.pts != null && !r.Constructor) return { ...r };
    const c = r.Constructor || r;
    return {
      pos: Number(r.position || r.pos) || i + 1,
      pts: Number(r.points || r.pts) || 0,
      wins: Number(r.wins) || 0,
      constructorId: c.constructorId || r.constructorId || "",
      name: c.name || r.name || "",
    };
  });
  const season = Number(table.season || driverDoc?.season) || 0;
  const round = Number(table.round || driverDoc?.round) || 0;
  return { season, round, drivers, constructors, source: driverDoc?.source || "jolpica" };
}

export function resolveRound(races, ctx) {
  if (!races?.length || !ctx) return null;
  const byRound = (n) => races.find((r) => Number(r.round) === Number(n)) || null;
  const nameHits = races.filter((r) => namesOverlap(ctx.name, r.raceName));
  if (nameHits.length === 1) return nameHits[0];
  const cirHits = races.filter((r) => {
    const cir = r.Circuit || {};
    return namesOverlap(ctx.circuit, cir.circuitName)
      || namesOverlap(ctx.location, cir.circuitName)
      || namesOverlap(ctx.location, cir.Location?.locality)
      || namesOverlap(ctx.circuit, cir.Location?.locality)
      || namesOverlap(ctx.name, cir.Location?.country);
  });
  if (cirHits.length === 1) return cirHits[0];
  if (ctx.start) {
    const day = String(ctx.start).slice(0, 10);
    const hit = races.find((r) => r.date === day);
    if (hit) return hit;
  }
  if (nameHits.length && ctx.roundHint) {
    const hit = nameHits.find((r) => Number(r.round) === Number(ctx.roundHint));
    if (hit) return hit;
  }
  if (cirHits.length && ctx.roundHint) {
    const hit = cirHits.find((r) => Number(r.round) === Number(ctx.roundHint));
    if (hit) return hit;
  }
  // Live practice/quali of a weekend we couldn't uniquely name: prefer the hint.
  if (ctx.roundHint) return byRound(ctx.roundHint);
  return nameHits[0] || cirHits[0] || null;
}

export function rankList(rows, ptsOf, tieBreak) {
  const list = rows.map((r, i) => ({ row: r, i, pts: ptsOf(r) }));
  list.sort((a, b) => (b.pts - a.pts) || (tieBreak?.(a, b) || 0) || (a.row.pos - b.row.pos) || (a.i - b.i));
  let lastPts = null, lastRank = 0;
  return list.map((item, i) => {
    const pos = lastPts != null && item.pts === lastPts ? lastRank : i + 1;
    lastPts = item.pts;
    lastRank = pos;
    return { ...item.row, projPts: item.pts, projPos: pos };
  });
}

export function projectDrivers(incoming, awards, roster) {
  const rows = incoming.map((r) => ({ ...r }));
  const used = new Set();
  for (const d of roster) {
    const award = awards.get(d.n) || 0;
    let row = rows.find((r) => matchDriverRow(r, d));
    if (row) {
      used.add(row);
      row._award = (row._award || 0) + award;
      row._n = d.n;
      row._tla = d.tla;
      row._team = d.team;
    } else {
      rows.push({
        pos: 99, pts: 0, wins: 0, code: (d.tla || "").toUpperCase(),
        givenName: d.first || "", familyName: d.last || "", number: d.n,
        constructorId: ctorIdForTeam(d.team), constructorName: d.team || "",
        _award: award, _n: d.n, _tla: d.tla, _team: d.team,
      });
    }
  }
  return rankList(rows, (r) => (r.pts || 0) + (r._award || 0), (a, b) => (b.row.wins || 0) - (a.row.wins || 0));
}

export function projectConstructors(incoming, awardsByCtor) {
  const rows = incoming.map((r) => ({ ...r }));
  for (const [id, award] of awardsByCtor) {
    let row = rows.find((r) => r.constructorId === id);
    if (!row) {
      row = { pos: 99, pts: 0, wins: 0, constructorId: id, name: id };
      rows.push(row);
    }
    row._award = (row._award || 0) + award;
  }
  return rankList(rows, (r) => (r.pts || 0) + (r._award || 0), (a, b) => (b.row.wins || 0) - (a.row.wins || 0));
}

export function awardsFromCars(cars, kind, year, { flN } = {}) {
  const awards = new Map();
  for (const c of cars || []) {
    const pos = Number(c.spos || c.pos);
    const unclass = c.out && !(pos >= 1 && pos <= 32 && pos !== 99);
    const pts = unclass ? 0 : pointsFor(kind, pos, year, { fastestLap: flN != null && c.n === flN });
    awards.set(c.n, pts);
  }
  return awards;
}

export function ctorAwards(awards, roster) {
  const by = new Map();
  for (const d of roster) {
    const id = ctorIdForTeam(d.team);
    if (!id) continue;
    by.set(id, (by.get(id) || 0) + (awards.get(d.n) || 0));
  }
  return by;
}

export function gapsFor(sorted, idx) {
  const me = sorted[idx];
  if (!me) return { ahead: null, behind: null };
  const pts = me.projPts ?? me.pts;
  let ahead = null, behind = null;
  for (let i = idx - 1; i >= 0; i--) {
    const p = sorted[i].projPts ?? sorted[i].pts;
    if (p > pts) { ahead = { pos: sorted[i].projPos ?? sorted[i].pos, tla: tlaOf(sorted[i]), gap: roundGap(p - pts) }; break; }
  }
  for (let i = idx + 1; i < sorted.length; i++) {
    const p = sorted[i].projPts ?? sorted[i].pts;
    if (p < pts) { behind = { pos: sorted[i].projPos ?? sorted[i].pos, tla: tlaOf(sorted[i]), gap: roundGap(pts - p) }; break; }
  }
  return { ahead, behind };
}

export function champFor(incoming, roster, driver, cars, { kind, year, flN } = {}) {
  if (!incoming || !driver) return null;
  const useProj = kind === "race" || kind === "sprint";
  const awards = useProj ? awardsFromCars(cars, kind, year, { flN }) : new Map();
  const dProj = useProj ? projectDrivers(incoming.drivers, awards, roster) : incoming.drivers.map((r) => ({ ...r, projPts: r.pts, projPos: r.pos }));
  const cProj = useProj ? projectConstructors(incoming.constructors, ctorAwards(awards, roster)) : incoming.constructors.map((r) => ({ ...r, projPts: r.pts, projPos: r.pos }));

  let mine = dProj.find((r) => matchDriverRow(r, driver));
  if (!mine) {
    mine = {
      pos: 0, pts: 0, code: (driver.tla || "").toUpperCase(), familyName: driver.last || "",
      projPts: awards.get(driver.n) || 0, projPos: 0, _award: awards.get(driver.n) || 0,
    };
    // If we are projecting, re-rank so a new driver gets a real projected slot.
    if (useProj) {
      const full = projectDrivers(incoming.drivers, awards, roster);
      mine = full.find((r) => matchDriverRow(r, driver)) || mine;
    }
  }
  const idx = dProj.findIndex((r) => r === mine || matchDriverRow(r, driver));
  const list = idx >= 0 ? dProj : [...dProj, mine];
  const at = idx >= 0 ? idx : list.length - 1;
  const { ahead, behind } = gapsFor(list, at);

  const ctorId = ctorIdForTeam(driver.team) || mine.constructorId;
  const ctor = cProj.find((r) => r.constructorId === ctorId) || null;

  const inPos = mine.pos && mine.pos < 99 ? mine.pos : 0;
  const inPts = mine.pts || 0;
  const projPos = mine.projPos || 0;
  const projPts = mine.projPts ?? inPts;
  const sessionPts = mine._award || (useProj ? (awards.get(driver.n) || 0) : 0);
  const delta = useProj && inPos && projPos ? inPos - projPos : (useProj && projPos && !inPos ? 0 : 0);

  return {
    season: incoming.season,
    afterRound: incoming.round,
    pos: inPos,
    pts: inPts,
    kind,
    year,
    proj: useProj ? { pos: projPos, pts: projPts, session: sessionPts, delta: inPos && projPos ? inPos - projPos : 0 } : null,
    ahead,
    behind,
    ctor: ctor ? {
      pos: ctor.pos && ctor.pos < 99 ? ctor.pos : 0,
      pts: ctor.pts || 0,
      name: ctor.name || driver.team || "",
      id: ctor.constructorId,
      proj: useProj ? { pos: ctor.projPos || 0, pts: ctor.projPts ?? ctor.pts, delta: ctor.pos && ctor.projPos ? ctor.pos - ctor.projPos : 0 } : null,
    } : null,
  };
}

/** Load (or reuse) incoming standings for the session being viewed. */
export function primeStandings(ctx, opts = {}) {
  const key = ctxKey(ctx);
  if (store.key === key && store.incoming && store.status === "ready") return Promise.resolve(store);
  if (store.key === key && store.status === "loading") {
    return new Promise((resolve) => waiters.add(resolve));
  }
  const gen = ++store.gen;
  store = { key, ctx, incoming: null, error: null, status: "loading", gen };
  return loadIncoming(ctx, opts).then((incoming) => {
    if (store.gen !== gen) return store;
    store = { key, ctx, incoming, error: incoming ? null : "unavailable", status: incoming ? "ready" : "empty", gen };
    for (const w of waiters) w(store);
    waiters.clear();
    return store;
  }).catch((err) => {
    if (store.gen !== gen) return store;
    store = { key, ctx, incoming: null, error: String(err?.message || err), status: "error", gen };
    for (const w of waiters) w(store);
    waiters.clear();
    return store;
  });
}

export async function loadIncoming(ctx, opts = {}) {
  if (!ctx?.year) return null;
  const races = await loadRaces(ctx.year, opts);
  const race = races ? resolveRound(races, ctx) : null;
  let after = 0;
  if (race) after = Math.max(0, Number(race.round) - 1);
  else if (sessionKind(ctx) === "other") {
    // Practice/quali of an unmatched weekend: latest published table is fine.
    const latest = await loadTable(ctx.year, "current", opts);
    return latest;
  } else {
    // A race we cannot place: don't guess, or we might include its own results.
    return null;
  }
  if (after < 1) return { season: ctx.year, round: 0, drivers: [], constructors: [], source: "empty" };
  return loadTable(ctx.year, after, opts);
}

async function loadRaces(year, opts) {
  const key = `races:${year}`;
  const cached = lsGet(key);
  if (cached?.data && !isExpired(cached)) return cached.data;
  try {
    const doc = await fetchJson(jolpicaUrl(`${year}/races/?limit=40`), opts);
    const races = doc?.MRData?.RaceTable?.Races || [];
    if (races.length) lsSet(key, races, TTL_HIST);
    return races.length ? races : (cached?.data || null);
  } catch {
    return cached?.data || null;
  }
}

async function loadTable(year, round, opts) {
  const key = `table:${year}:${round}`;
  const cached = lsGet(key);
  if (cached?.data && !isExpired(cached)) return cached.data;
  const ttl = ttlFor(year, round);
  try {
    const data = await fetchTable(year, round, opts);
    if (data) lsSet(key, data, ttl);
    return data || cached?.data || null;
  } catch {
    if (cached?.data) return cached.data;
    try {
      const data = await fetchTable(year, round, { ...opts, relayFirst: true });
      if (data) lsSet(key, data, ttl);
      return data;
    } catch {
      return cached?.data || null;
    }
  }
}

async function fetchTable(year, round, opts = {}) {
  const slimPath = `/standings?season=${year}&round=${round === "current" ? "current" : round}`;
  const driversPath = round === "current" ? `${year}/driverStandings.json` : `${year}/${round}/driverStandings.json`;
  const ctorsPath = round === "current" ? `${year}/constructorStandings.json` : `${year}/${round}/constructorStandings.json`;
  if (opts.relayFirst) {
    const slim = await fetchJson(relayUrl(slimPath, opts), opts);
    const parsed = parseJolpica(slim, slim);
    if (parsed.drivers.length || parsed.constructors.length || parsed.round >= 0) return parsed;
  }
  try {
    const [d, c] = await Promise.all([
      fetchJson(jolpicaUrl(driversPath), opts),
      fetchJson(jolpicaUrl(ctorsPath), opts),
    ]);
    return parseJolpica(d, c);
  } catch (err) {
    if (opts.relayFirst) throw err;
    const slim = await fetchJson(relayUrl(slimPath, opts), opts);
    return parseJolpica(slim, slim);
  }
}

function jolpicaUrl(path) { return `${JOLPICA}/${path}`; }
function relayUrl(path, opts) {
  const base = (opts.relay || RELAY_DEFAULT).replace(/\/$/, "");
  return `${base}${path}`;
}

async function fetchJson(url, opts = {}) {
  const ctrl = new AbortController();
  const ms = opts.timeoutMs || 8000;
  const t = setTimeout(() => ctrl.abort(), ms);
  const signal = (typeof AbortSignal !== "undefined" && AbortSignal.timeout && !opts.timeoutMs)
    ? AbortSignal.timeout(ms)
    : ctrl.signal;
  try {
    const req = { method: "GET", mode: "cors", credentials: "omit", signal };
    if (opts.priority) req.priority = opts.priority;
    else req.priority = "low";
    const res = await fetch(url, req);
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

function ttlFor(year, round) {
  const y = Number(year), nowY = new Date().getUTCFullYear();
  if (y < nowY) return TTL_HIST;
  if (round === "current") return TTL_LIVE;
  return TTL_LIVE;
}

function lsGet(key) {
  try {
    const all = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
    return all[key] || null;
  } catch { return null; }
}
function lsSet(key, data, ttl) {
  try {
    const all = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
    all[key] = { at: Date.now(), ttl, data };
    const keys = Object.keys(all);
    if (keys.length > 40) {
      keys.sort((a, b) => (all[a].at || 0) - (all[b].at || 0));
      for (const k of keys.slice(0, keys.length - 40)) delete all[k];
    }
    localStorage.setItem(LS_KEY, JSON.stringify(all));
  } catch { /* quota / private mode */ }
}
function isExpired(e) { return !e || (Date.now() - (e.at || 0) > (e.ttl || TTL_LIVE)); }

function ctxKey(ctx) {
  if (!ctx) return "";
  return [ctx.year, ctx.name, ctx.circuit, ctx.location, ctx.session, ctx.start, ctx.roundHint].map((x) => x ?? "").join("|");
}

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/formula\s*1|f1/g, " ")
    .replace(/grand prix|\bgp\b/g, " ")
    .replace(/international|circuit|autodromo|autódromo|street/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function namesOverlap(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.includes(y) || y.includes(x)) return true;
  const xs = new Set(x.split(" ").filter((w) => w.length > 2));
  const ys = y.split(" ").filter((w) => w.length > 2);
  if (!xs.size || !ys.length) return false;
  return ys.every((w) => xs.has(w)) || [...xs].every((w) => ys.includes(w));
}

function tlaOf(row) { return (row._tla || row.code || (row.familyName || "").slice(0, 3)).toUpperCase(); }
function roundGap(n) { return Number.isInteger(n) ? n : Math.round(n * 10) / 10; }
