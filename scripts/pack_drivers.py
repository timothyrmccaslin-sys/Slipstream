#!/usr/bin/env python3
"""Build web/classic/data/drivers_meta.json: driver names, country codes, local
headshot paths, and per-driver lap times from the race pack.

Source: OpenF1 /v1/drivers (CC BY-NC-SA 4.0). Official F1 headshots are
downloaded from the F1 media CDN URL OpenF1 returns (the current image for
that driver id — not a historic season path) and stored under
web/classic/img/drivers/ as optimized WebP. Images are © Formula 1, used here only
for this unofficial non-commercial fan project.

Usage:
  python3 scripts/pack_drivers.py --session-key 9558 \\
      --pack web/classic/data/silverstone_2024_race.json \\
      --out web/classic/data/drivers_meta.json \\
      --img-dir web/classic/img/drivers
"""
import argparse, io, json, re, urllib.request
from pathlib import Path

from PIL import Image

UA = "F1Dash/0.1 (unofficial fan project; +https://github.com/timothyrmccaslin-sys/F1Dash)"
MAX_SIDE = 640
WEBP_QUALITY = 82


def fetch_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def fetch_bytes(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=45) as r:
        return r.read(), r.headers.get("Content-Type", "")


def source_photo_url(raw):
    """Drop a .transform/... suffix and Cloudinary's d_default prefix so we get
    the full current CDN portrait, not a tiny fallback placeholder."""
    if not raw:
        return ""
    url = re.sub(r"\.transform/[^/]+/image\.png$", "", raw)
    url = url.replace("https://media.formula1.com/d_driver_fallback_image.png/", "https://media.formula1.com/")
    return url


def optimize(data, dest: Path):
    im = Image.open(io.BytesIO(data)).convert("RGBA")
    im.thumbnail((MAX_SIDE, MAX_SIDE), Image.Resampling.LANCZOS)
    dest.parent.mkdir(parents=True, exist_ok=True)
    im.save(dest, "WEBP", quality=WEBP_QUALITY, method=6)
    return im.size, dest.stat().st_size


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--session-key", type=int, required=True)
    ap.add_argument("--pack", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--img-dir", default="web/classic/img/drivers")
    a = ap.parse_args()
    rows = fetch_json(f"https://api.openf1.org/v1/drivers?session_key={a.session_key}")
    pack = json.load(open(a.pack))
    img_dir = Path(a.img_dir)
    out_path = Path(a.out)
    drivers = {}
    for r in rows:
        n = r["driver_number"]
        rec = {
            "first": (r.get("first_name") or "").title(),
            "last": (r.get("last_name") or "").title(),
            "cc": r.get("country_code") or "",
            "photo": "",
        }
        src = source_photo_url(r.get("headshot_url") or "")
        if src:
            dest = img_dir / f"{n}.webp"
            try:
                data, ctype = fetch_bytes(src)
                if not data or "image" not in (ctype or "image"):
                    raise RuntimeError(f"not an image ({ctype}, {len(data)} bytes)")
                if len(data) < 8000:
                    raise RuntimeError(f"source too small ({len(data)} bytes); likely a CDN fallback")
                size, nbytes = optimize(data, dest)
                if nbytes < 8000:
                    dest.unlink(missing_ok=True)
                    raise RuntimeError(f"optimized image too small ({nbytes} bytes)")
                rec["photo"] = (img_dir.relative_to("web/classic") if img_dir.parts[:2] == ("web", "classic") else img_dir).as_posix() + f"/{n}.webp"
                print(f"  {n} {rec['last']}: {size[0]}x{size[1]} {nbytes}B")
            except Exception as e:
                print(f"  {n} {rec['last']}: FAILED {e}")
        drivers[str(n)] = rec
    laps = {}
    for l in pack.get("laps", []):
        if l.get("dur") is None or l.get("t") is None:
            continue
        laps.setdefault(str(l["n"]), []).append(
            [l["lap"], int(l["t"] + l["dur"] * 1000), l["dur"], 1 if l.get("pit") else 0]
        )
    for v in laps.values():
        v.sort()
    out = {
        "source": "OpenF1 drivers endpoint (CC BY-NC-SA 4.0). Driver photos © Formula 1, stored locally for this unofficial non-commercial fan project.",
        "session": a.session_key,
        "drivers": drivers,
        "laps": laps,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    ok = sum(1 for d in drivers.values() if d["photo"])
    print("wrote", out_path, len(drivers), "drivers,", ok, "photos in", img_dir)


if __name__ == "__main__":
    main()
