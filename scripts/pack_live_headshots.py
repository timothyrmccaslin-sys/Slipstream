#!/usr/bin/env python3
"""Store the current grid's headshots locally for live mode.

Reads a DriverList (from the relay /probe snapshot or a saved SignalR snapshot
JSON) and saves each driver's official F1 portrait as
web/classic/img/drivers/live/<Reference>.webp, then writes web/classic/data/live_photos.json
keyed by both Reference (MAXVER01) and TLA (VER) so lookup still works when
racing numbers change.

Source order: cleaned HeadshotUrl from the feed, then the 2026 F1 media
cut-out used on formula1.com/en/drivers. Images are © Formula 1, stored
locally for this unofficial non-commercial fan project.

Usage: python3 scripts/pack_live_headshots.py snapshot.json
"""
import io, json, re, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from pack_drivers import fetch_bytes, source_photo_url, optimize  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
TEAM_SLUG = {
    "McLaren": "mclaren", "Ferrari": "ferrari", "Mercedes": "mercedes",
    "Red Bull Racing": "redbullracing", "Racing Bulls": "racingbulls",
    "Aston Martin": "astonmartin", "Alpine": "alpine", "Williams": "williams",
    "Haas F1 Team": "haas", "Audi": "audi", "Cadillac": "cadillac",
}

def year_portrait(d):
    """Official 2026 cut-out on the F1 media CDN (same path as the driver pages)."""
    ref = (d.get("Reference") or "").lower()
    team = TEAM_SLUG.get(d.get("TeamName") or "")
    if not ref or not team:
        return ""
    return (
        "https://media.formula1.com/image/upload/c_fill,g_face,w_640,h_640/q_auto/"
        f"v1740000001/common/f1/2026/{team}/{ref}/2026{team}{ref}right.webp"
    )

def usable(url):
    if not url:
        return None
    try:
        data, ctype = fetch_bytes(url)
    except Exception:
        return None
    if "image" not in (ctype or "image") or len(data) < 8000:
        return None
    return data

snap = json.load(open(sys.argv[1]))
dl = snap.get("DriverList", snap)
out = {}
for n, d in dl.items():
    if not isinstance(d, dict) or not d.get("Reference"):
        continue
    ref, tla = d["Reference"], d.get("Tla") or ""
    data = usable(source_photo_url(d.get("HeadshotUrl") or "")) or usable(year_portrait(d))
    if not data:
        # last resort: e_trim of the same 2026 render (works for some FP1 reserves)
        team = TEAM_SLUG.get(d.get("TeamName") or "")
        if team:
            ref_l = ref.lower()
            data = usable(
                "https://media.formula1.com/image/upload/e_trim/c_fit,h_742/q_auto/"
                f"v1740000001/common/f1/2026/{team}/{ref_l}/2026{team}{ref_l}right.webp"
            )
    if not data:
        print("no photo", tla or ref)
        continue
    dest = ROOT / "web/classic/img/drivers/live" / f"{ref}.webp"
    size, nbytes = optimize(data, dest)
    path = f"img/drivers/live/{ref}.webp"
    out[ref] = path
    if tla:
        out[tla] = path
    print(tla or ref, size, nbytes)

# keep previously packed drivers that are not in this snapshot
live_dir = ROOT / "web/classic/img/drivers/live"
prev = {}
prev_path = ROOT / "web/classic/data/live_photos.json"
if prev_path.exists():
    try:
        prev = json.load(open(prev_path))
    except Exception:
        prev = {}
for p in live_dir.glob("*.webp"):
    path = f"img/drivers/live/{p.name}"
    out.setdefault(p.stem, path)
    for k, v in prev.items():
        if v == path and k not in out:
            out[k] = path

json.dump(out, open(ROOT / "web/classic/data/live_photos.json", "w"), indent=0, sort_keys=True)
print("wrote", ROOT / "web/classic/data/live_photos.json", len(out), "keys")
