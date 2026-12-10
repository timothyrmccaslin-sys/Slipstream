// Off-air replay: when Live is selected and no session is running, F1Dash loops a replay
// of the most recent session we have packed and says what it is and when the next one starts.
// Data: data/latest_session.json (manifest) -> a pack built by scripts/build_latest_session.sh
// from OpenF1's public REST history (same pipeline as the race replays).
// Schedule (past/next sessions) comes from OpenF1 /v1/sessions, which sends CORS headers.

const OPENF1 = "https://api.openf1.org/v1";
const GRACE_MS = 5 * 60_000;
const ENDED = /^(finished|finalis|finaliz|ends?|ended)/i;

export async function loadManifest() {
  try {
    const r = await fetch("./data/latest_session.json", { cache: "no-cache" });
    if (!r.ok) return null;
    const m = await r.json();
    return m && m.pack && m.key ? m : null;
  } catch { return null; }
}

/** The relay's `live` flag stays true for a while after a session ends (its schedule entry for that
 *  same session is still "next"). A session that reports an ended status and is also the "next"
 *  entry is over, not live. */
export function onAir(st) {
  if (!st?.live) return false;
  const s = st.session, n = st.next;
  if (s && ENDED.test(s.status || "") && n && n.session === s.name && n.event === s.meeting) return false;
  return true;
}

/** Recent past + all future sessions (one small request), sorted by start. null when unreachable. */
export async function fetchSchedule(now = Date.now()) {
  try {
    const since = new Date(now - 10 * 864e5).toISOString().slice(0, 19) + "Z";
    const r = await fetch(`${OPENF1}/sessions?date_start%3E=${since}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const rows = await r.json();
    return rows.filter((s) => !s.is_cancelled).map((s) => ({
      key: s.session_key, meetingKey: s.meeting_key, name: s.session_name, type: s.session_type,
      location: s.location, country: s.country_name,
      start: Date.parse(s.date_start), end: Date.parse(s.date_end),
    })).filter((s) => Number.isFinite(s.start)).sort((a, b) => a.start - b.start);
  } catch { return null; }
}

/** First session that starts after `now`: the relay's `next` when it's still in the future, else the schedule. */
export function nextAfter(now, status, schedule) {
  // a session that started a minute ago still counts as "next" until the relay reports it live
  const from = now - GRACE_MS;
  const n = status?.next, t = Date.parse(n?.start);
  const fromSched = schedule?.find((s) => s.start > from);
  if (Number.isFinite(t) && t > from && (!fromSched || t <= fromSched.start + 60_000)) {
    return { start: t, session: n.session, event: n.event, round: n.round };
  }
  if (fromSched) return { start: fromSched.start, session: fromSched.name, location: fromSched.location, meetingKey: fromSched.meetingKey };
  return null;
}

/** The most recently finished session, so we can say honestly when our replay is older than that. */
export function latestEnded(now, schedule) {
  let best = null;
  for (const s of schedule || []) if (Number.isFinite(s.end) && s.end + 10 * 60_000 <= now && (!best || s.end > best.end)) best = s;
  return best;
}

const short = (name) => (name || "").replace(/Grand Prix/i, "GP").trim();
const fmtDay = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
const fmtTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZoneName: "short" });
const fmtWeekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
/** "Sun 7:00 AM CST" within a week, "Sat, Feb 27 · 4:00 AM CST" beyond; always the viewer's own zone. */
export function fmtWhen(ms, now = Date.now()) {
  const d = new Date(ms);
  return ms - now < 6 * 864e5 ? `${fmtWeekday.format(d)} ${fmtTime.format(d)}` : `${fmtDay.format(d)} · ${fmtTime.format(d)}`;
}

/** Everything the note needs. `remain(ms)` formats the countdown (supplied by the app). */
export function describe(man, { status, schedule, now = Date.now() } = {}) {
  const what = `${short(man.meeting)} ${man.session}`;
  const when = fmtDay.format(new Date(Date.parse(man.start)));
  const ended = latestEnded(now, schedule);
  const stale = !!ended && ended.key !== man.key && ended.end > Date.parse(man.end || man.start);
  const nxt = nextAfter(now, status, schedule);
  let nextText = "", nextMs = NaN;
  if (nxt) {
    nextMs = nxt.start;
    const place = nxt.event && short(nxt.event) !== short(man.meeting) ? ` (${short(nxt.event)})`
      : nxt.location && nxt.meetingKey && nxt.meetingKey !== man.meetingKey ? ` (${nxt.location})` : "";
    nextText = nxt.start <= now ? `${nxt.session}${place} is about to start` : `${nxt.session}${place} starts ${fmtWhen(nxt.start, now)}`;
  }
  return {
    head: `Replaying ${what} (${when})`,
    stale: stale ? `${ended.name} replay not ready yet` : "",
    nextText, nextMs,
    plain: [`Replaying ${what} (${when})`, stale ? `${ended.name} replay not ready yet` : "", nextText].filter(Boolean).join(" · "),
  };
}
