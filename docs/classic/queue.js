// Race queue for the music-style Race Playlist player. Pure state helpers (no DOM) so they are testable.
// State: { ids: [race id...], index: position playing (-1 = none), loop: "off" | "all" | "one" }.
export const QUEUE_KEY = "f1dash-queue-v1";
export const LOOP_MODES = ["off", "all", "one"]; // off -> repeat queue -> repeat current race ("loop once")
export const BACK_RESTART_MS = 5000; // "back" past this point restarts the race, before it goes to the previous one

export function emptyQueue() { return { ids: [], index: -1, loop: "off" }; }

/** Parse stored JSON, dropping ids that are no longer in the manifest. */
export function loadQueue(raw, knownIds) {
  let q;
  try { q = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { q = null; }
  if (!q || !Array.isArray(q.ids)) return emptyQueue();
  const known = knownIds ? new Set(knownIds) : null;
  const ids = q.ids.filter((id) => typeof id === "string" && (!known || known.has(id)));
  const curId = q.ids[q.index];
  const index = ids.indexOf(curId);
  return { ids, index, loop: LOOP_MODES.includes(q.loop) ? q.loop : "off" };
}
export function saveQueue(q) { return JSON.stringify({ ids: q.ids, index: q.index, loop: q.loop }); }

export function currentId(q) { return q.index >= 0 ? q.ids[q.index] ?? null : null; }

/** Append a race (a race can be queued more than once, like a song). */
export function add(q, id) { return { ...q, ids: [...q.ids, id] }; }

export function removeAt(q, i) {
  if (i < 0 || i >= q.ids.length) return q;
  const ids = q.ids.filter((_, k) => k !== i);
  let index = q.index;
  if (i < index) index--;
  else if (i === index) index = -1; // the playing race left the queue; playback carries on, queue restarts from the next
  return { ...q, ids, index: ids.length ? index : -1 };
}

/** Move item `from` to position `to` (in the final list). The playing race keeps playing. */
export function move(q, from, to) {
  const n = q.ids.length;
  if (from < 0 || from >= n) return q;
  to = Math.max(0, Math.min(n - 1, to));
  if (from === to) return q;
  const ids = q.ids.slice();
  const [it] = ids.splice(from, 1);
  ids.splice(to, 0, it);
  let index = q.index;
  if (index === from) index = to;
  else if (from < index && to >= index) index--;
  else if (from > index && to <= index) index++;
  return { ...q, ids, index };
}

export function clear(q) { return { ...emptyQueue(), loop: q.loop }; }

export function cycleLoop(q) { return { ...q, loop: LOOP_MODES[(LOOP_MODES.indexOf(q.loop) + 1) % LOOP_MODES.length] }; }

/** Where to go when the race ends on its own: {index, restart} or null (stop). "one" repeats the race. */
export function onEnded(q) {
  if (!q.ids.length) return null;
  if (q.loop === "one" && q.index >= 0) return { index: q.index, restart: true };
  const nx = q.index + 1;
  if (nx < q.ids.length) return { index: nx, restart: false };
  return q.loop === "all" ? { index: 0, restart: q.ids.length === 1 } : null;
}

/** Skip button: next race (wraps when looping the queue, otherwise null at the end). */
export function skip(q) {
  if (!q.ids.length) return null;
  const nx = q.index + 1;
  if (nx < q.ids.length) return { index: nx, restart: false };
  return q.loop !== "off" ? { index: 0, restart: q.ids.length === 1 } : null;
}

/** Back button: restart the race unless we're within the first few seconds, then go to the previous one. */
export function back(q, playheadMs) {
  if (q.index < 0) return null;
  if (playheadMs > BACK_RESTART_MS || (q.index === 0 && q.loop === "off")) return { index: q.index, restart: true };
  const pv = q.index - 1;
  if (pv >= 0) return { index: pv, restart: false };
  return { index: q.ids.length - 1, restart: q.ids.length === 1 };
}

/** Lap readout for a scrub position, given the leader's lap start times (ms, ascending). */
export function lapAt(lapStarts, t) {
  let lo = 0, hi = lapStarts.length - 1, ans = 0;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (lapStarts[m] <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
  return lapStarts.length ? ans + 1 : 1;
}
