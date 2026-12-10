// Race Playlist: lists processed races from data/packs/index.json (the single source of truth).
export const PLAYLIST_URL = "./data/packs/index.json";

/** Manifest entry -> replay pack descriptor used by showReplay(). */
export function packFromEntry(e) {
  return { id: e.id, circuitKey: e.circuitKey, label: `${e.year} ${e.gp}`, url: e.pack, scenery: e.scenery, meta: e.meta, weather: e.weather };
}

/** Valid entries, newest first. */
export function normalize(man) {
  const list = Array.isArray(man?.races) ? man.races.filter((e) => e && e.id && e.pack && e.gp) : [];
  return list.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
}

/** True when a "<year> season" heading belongs before this entry (only when more than one season is listed). */
export function seasonBreak(prevYear, e, multi = true) {
  return multi && e.year != null && e.year !== prevYear;
}

export function fmtDate(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(+d) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** Fill the <dialog> list; onPick(entry) is called when a race is chosen. queued(id) -> times it is in the queue. */
export function render(listEl, races, currentId, onPick, queued = () => 0) {
  listEl.replaceChildren();
  let prevYear = null;
  const multi = new Set(races.map((r) => r.year)).size > 1;
  for (const e of races) {
    if (seasonBreak(prevYear, e, multi)) {
      const h = document.createElement("li");
      h.className = "pl-season";
      h.setAttribute("role", "presentation");
      h.textContent = `${e.year} season`;
      listEl.append(h);
    }
    prevYear = e.year;
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.className = "pl-item";
    if (e.id === currentId) b.setAttribute("aria-current", "true");
    b.innerHTML = `<span class="pl-rd"></span><span class="pl-main"><span class="pl-gp"></span><span class="pl-sub"></span></span><span class="pl-add"></span>`;
    const n = queued(e.id);
    b.querySelector(".pl-add").innerHTML = n ? `In queue${n > 1 ? ` <b>×${n}</b>` : ""} <b>+</b>` : "<b>+</b> Queue";
    b.querySelector(".pl-rd").textContent = `R${e.round ?? "?"}`;
    b.querySelector(".pl-gp").textContent = `${e.year} ${e.gp}`;
    b.querySelector(".pl-sub").textContent = [e.circuit, fmtDate(e.date)].filter(Boolean).join(" · ");
    b.addEventListener("click", () => onPick(e));
    li.append(b);
    listEl.append(li);
  }
}
