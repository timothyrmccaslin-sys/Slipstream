# Slipstream

Slipstream is the Twitch chat racing game: viewers type `!join` in THIR13N's chat and race; link a Twitch account to bring your own car; every saved race feeds a points leaderboard. It is being rebuilt from the ground up in Rust: WebAssembly for the web now, native apps later. No UI or web frameworks.

- **App:** https://timothyrmccaslin-sys.github.io/Slipstream/app/ (landing page at the site root)
- **API:** https://slipstream-api.timothymccaslin.workers.dev (see `crates/slipstream-worker/README.md`)

## Rust workspace

| Crate | What |
|---|---|
| `crates/slipstream-core` | Pure Rust, deterministic: race sim, lobby/qualifying/race/results flow, Auto mode, chat command parser, anonymous read-only Twitch IRC parser, liveries, scoring, API types. |
| `crates/slipstream-app` | The app. Platform-agnostic state (`model`), HTML views (`view`), canvas scenes through a `Painter` trait (`scene`), platform traits (`platform`); `web.rs` is the only web-specific part (wasm-bindgen + web-sys: DOM, canvas 2D, WebSocket, fetch, localStorage). |
| `crates/slipstream-worker` | Cloudflare Worker (`worker` crate, hand-rolled routing) + D1: Twitch sign-in, saved cars, results, leaderboard. |
| `crates/f1dash-core` | WebAssembly helper for the earlier JavaScript replay app (unchanged). |

```sh
cargo test                       # all crates
./scripts/build_app.sh           # wasm32 build → web/app/pkg, mirrored to docs/app (GitHub Pages)
```

Debug URL options for the app: `?simspeed=8` (faster races), `?laps=2`, `?api=<url>` (another API), `?channel=<login>`, `?view=leaderboard|car`.

## Earlier JavaScript app (reference)


An unofficial, installable race-replay dashboard for Formula 1.

Standings sit on the left. A large track map on the right places cars by **time gap**, not just GPS, so close racing stays readable. A **Circle of Doom** view (inspired by the pit-wall graphic and MultiViewer) shows where a driver would rejoin after a pit stop, including Safety Car and VSC marks.

This is a fan project. It is **not affiliated with, endorsed by, or associated with** the Formula 1 companies. F1, FORMULA ONE, FORMULA 1 and related marks are trade marks of Formula One Licensing B.V.

**Live:** https://timothyrmccaslin-sys.github.io/F1Dash/

## What’s in v1

- Replay of the **2024 British Grand Prix** at Silverstone
- Timing tower with interval and gap to leader, team colours, tyre compound, and `+N` for lapped cars
- Time-mapped 3D track (on by default) with team-colour car markers: a filled disc, a clear gap, and a same-colour ring
- Circle of Doom with pit-now window and SC / VSC pit-loss marks, calibrated from OpenF1 pit data
- Team-colour theme for the chrome; driver cards keep their own constructor colour
- Rust/WebAssembly replay engine + Canvas renderer, as a fullscreen-capable PWA

## Data

- [OpenF1](https://openf1.org/) session data, licensed [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). Packs are derived and cached locally in the app (IndexedDB via the service worker cache). Do not treat this repo as a redistribution of the raw OpenF1 API.
- Track left/right widths from the [TUMFTM racetrack database](https://github.com/TUMFTM/racetrack-database) (LGPL-3.0), applied as a corridor around an OpenF1 reference lap so cars sit in the same frame as the ribbon. A copy of the Silverstone files and the upstream licence is in `vendor-tum/`.
- Scenery (`web/data/silverstone_scenery.json`: buildings, roads, other circuits, water/woods) from [OpenStreetMap](https://www.openstreetmap.org/copyright), © OpenStreetMap contributors, [ODbL](https://opendatacommons.org/licenses/odbl/). Terrain contours and hillshade from [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen; SRTM and other sources). Built by `scripts/pack_scenery.py`, which aligns the OSM circuit to the OpenF1 outline (Silverstone: 4.7 m RMS) and embeds the height grid. The 3D view renders terrain, buildings and the track with WebGL2 (`web/glscene.js`, falling back to Canvas 2D): terrain heights get an 8x vertical exaggeration and building heights (OSM `height`/`building:levels`, else type/size defaults) 1.2x, so the real ~35 m of relief reads at circuit scale. Buildings are planted on the lowest ground under their footprint with walls running below the surface:

  ```
  python3 scripts/pack_scenery.py --pack web/data/silverstone_2024_race.json \
    --bbox 52.050,-1.045,52.092,-0.985 --out web/data/silverstone_scenery.json
  ```
- FastF1 and Jolpica are scaffolded for later historical / same-track comparisons.
- Driver cards (`web/data/drivers_meta.json`, built by `scripts/pack_drivers.py`): first/last name and `country_code` from the OpenF1 drivers endpoint plus per-lap times from the race pack. Headshots are downloaded from the F1 media CDN URL OpenF1 returns (the current image for that driver id) and stored locally as WebP in `web/img/drivers/` (built by the same script). Images are © Formula 1, used here only for this unofficial non-commercial fan project. The app serves those local files and falls back to initials only if a file is missing. No official F1 or team logos are used (team-colour emblem with a short code instead). Fonts: self-hosted [Saira](https://fonts.google.com/specimen/Saira) and [Saira Condensed](https://fonts.google.com/specimen/Saira+Condensed) (SIL OFL 1.1, `web/fonts/OFL-Saira.txt`), used as an open-licence stand-in for Formula 1's proprietary display face. The official Formula1 Display family is not used.

- Layers menu (header, upper right; choices persist in `localStorage`, both default off): **Performance** is a game-style FPS / frame-time counter; **Doppler** is a small rain-radar panel (`web/doppler.js`). Its numbers are real OpenF1 weather (`web/data/weather.json`, built by `scripts/pack_weather.py`: rainfall flag, humidity, wind direction and speed, re-timed to the replay clock); the cloud cells are a stylized visualization, not radar imagery. "Rain incoming" is the time to the next `rainfall=1` sample divided by the field's recent lap pace.
- Selecting a driver: the card's × closes the card but keeps the driver selected; tap the driver's list card or car again to reopen it; tap them once more with the card open, or tap empty track / circle, to deselect.

## Accounts (Sign in with Google) and the chat plan

The first step toward a right-side chat panel (a future Layers option). Accounts are **Sign in with Google only** and live on the same Worker as live timing (`relay/src/auth.js`, D1 database `f1dash`, schema in `relay/migrations/0001_accounts.sql`). Everything stays **dormant, with no UI**, until the Worker var `GOOGLE_CLIENT_ID` is set.

- **Sign-in:** an on-brand **Continue with Google** button (official G logo on a white tile) starts Google's OpenID Connect authorize URL (`response_type=id_token`, `response_mode=form_post`) and posts the ID token to `POST /auth/google/redirect`. The Worker accepts that form's `id_token` (or GIS's `credential`). It verifies the token (Google JWKS RS256 signature, `iss`, `aud` = `GOOGLE_CLIENT_ID`, `exp`, `email_verified`, and a one-time server-issued `nonce` from `POST /auth/nonce`), upserts the user in D1 and returns an **opaque random session token** (`f1s_…`, 30 days, sliding, max 10 per user). Only its SHA-256 is stored. The client keeps it in `localStorage` and sends `Authorization: Bearer …`, so no third-party cookies are involved (iOS Safari / ITP safe). `GET /auth/me` validates it, `POST /auth/logout` revokes it (`{"all":true}` revokes every session), `GET /auth/config` tells the page whether accounts are on (the client ID is public, so it is configured once, on the Worker). CORS allows only the github.io origin; sign-in and nonce are rate limited per IP in D1, the read endpoints in memory.
- **iOS / installed PWA:** the page uses a full-page redirect on any iOS/iPadOS browser or installed PWA (ITP breaks popups, and popups are unreliable from the home screen), and a `window.open` popup elsewhere. After Google posts to `/auth/google/redirect`, the Worker issues a short-lived pickup ticket (`f1c_…`, 10 minutes, reusable until it expires) and 303s to the app with `?f1s=` / `#f1s=` — the ID token never lands in the URL. `POST /auth/claim` exchanges the code, or the nonce this browser stored before leaving, for a session. That way an installed iPad PWA can finish sign-in even if Google returned in Safari (separate storage): the PWA polls `/auth/claim` with its saved nonce when it comes back to the foreground.
- **Public API for the chat panel:** `import { auth } from "./auth.js"` gives `auth.user`, `auth.token`, `auth.onChange(fn)`; a `f1auth:change` event fires on `document`. Server side, `authenticate(req, env)` in `auth.js` resolves a bearer token to a user (banned users and expired sessions resolve to null).
- **Roles / moderation:** `users.role` is `user | mod | admin`, `users.banned` blocks sign-in and kills sessions at once. Set them with SQL on the D1 database (no admin UI yet).
- **Tests:** `node --test relay/test/*.test.mjs` (Node 24, built-in `node:sqlite` stands in for D1; the Google JWKS is mocked with generated RSA keys).
- **Turning it on:** create a Google OAuth *Web application* client with the authorized JavaScript origin `https://timothyrmccaslin-sys.github.io` and the authorized redirect URI `https://f1dash-live.timothymccaslin.workers.dev/auth/google/redirect`, then set the Worker var `GOOGLE_CLIENT_ID` to its client ID (`node relay/tools/make-deploy.mjs --client-id <id>` builds the deploy script; always keep the `secret_text` bindings).

**Chat:** a **Chat** row in the Layers menu opens a right-side panel (a full-height sheet under the header on phones). Reading is open to everyone; posting needs Sign in with Google. The client calls `POST /auth/ws-ticket` (bearer session) for a 30-second single-use ticket and connects to `GET /chat/ws?room=…&ticket=…`. Rooms are one per race weekend (`weekend:<meeting key or year-round>`), or `lobby` between weekends; `GET /chat` and `/status.chatRoom` report the current one. A `ChatRoom` Durable Object (WebSocket Hibernation API) keeps the last 200 messages in its own storage, broadcasts new ones, and reports the live online count. Messages are plain text (280 characters, trimmed, collapsed whitespace), rate-limited to a burst of 5 then one every 2 seconds, with a short duplicate guard. The room owner (matched by the Worker secret/var `CHAT_OWNER_EMAIL` or `CHAT_OWNER_SUB`, not stored in public client files) can delete any message and mute a user; people can delete their own. Deleted messages disappear for everyone.

## Live mode (v1)

A **LIVE** pill sits in the header. When F1's live timing is streaming, it turns red and the app follows the session live: standings cards, intervals and gaps, tyres, lap count, the track-status pill, race-control messages (glass toast), weather into the Doppler layer, and car dots on the 3D map and the Circle of Doom. Tap the pill to switch between live and the bundled replay. With nothing on, the replay plays as before and the header shows `No live session — next: <event · session · local time>`.

How it works:

- **Feed:** F1's live-timing stream, ASP.NET Core SignalR at `wss://livetiming.formula1.com/signalrcore` (JSON hub protocol). The relay does `OPTIONS`/`POST /signalrcore/negotiate?negotiateVersion=1` (keeps the `AWSALBCORS` sticky cookie), opens `wss://…/signalrcore?id=<connectionToken>`, sends `{"protocol":"json","version":1}\x1e`, then invokes `Subscribe` with the topic list. The `Subscribe` completion is a full state snapshot; `feed` invocations carry deltas that are merged in (objects with numeric keys update array slots, e.g. `Sectors`, `Stints`, `Messages`). `.z` topics are base64 raw-deflate JSON.
- **What streams without an account (checked Dec 2026):** `TimingData`, `TimingAppData`, `TimingStats`, `DriverList`, `SessionInfo`, `SessionData`, `SessionStatus`, `TrackStatus`, `LapCount`, `WeatherData`, `RaceControlMessages`, `TeamRadio`, `ExtrapolatedClock`, `Heartbeat`, `PitLaneTimeCollection`. Since August 2025 `Position.z`, `CarData.z` and `ChampionshipPrediction` are only delivered with an F1 TV subscription token, so car dots are placed by **time gap** like the replay: the leader's lap progress comes from its line and sector crossings in `TimingData`; everyone else sits `GapToLeader` seconds behind on the reference lap. If an `F1TV_TOKEN` Worker secret is ever set, the relay sends it as a Bearer token and real `Position` (F1 units ÷ 10 = the same metre frame as the replay pack) takes over (untested).
- **Real car positions (OpenF1, paid tier):** when the Worker secrets `OPENF1_USERNAME` / `OPENF1_PASSWORD` are set, the hub exchanges them for a 1-hour OpenF1 access token (refreshed and reconnected every 50 min, kept only in memory), opens **one** MQTT-over-WebSocket connection (`wss://mqtt.openf1.org:8084/mqtt`, topics `v1/location` + `v1/car_data`) while the F1 stream is up, and sends browsers `{type:"pos"}` batches every 0.5 s (locations ÷ 10 = metres, car data throttled to 2 Hz per car). The app plays them back ~1 s behind the newest sample, interpolated and lightly smoothed, draws cars at their real spot (pit lane included) and shows speed/gear in the driver card; any car without a sample in the last 3 s, or all cars when the feed goes quiet for 5 s, falls back to the time-gap estimate. Alignment: OpenF1 x/y ÷ 10 is the pack's frame as-is — moving-car samples from the 2025 race (9839) and 2026 FP1/FP2 (11429/11430) sit a median 0.4 m (p90 0.7–0.8 m) from the Yas outline with a fitted correction under 0.15 m / 0.01°. `/openf1` runs a rate-limited self-test (login, authenticated REST, MQTT CONNACK/SUBACK) and reports status only; `?sim=yas-2025&pos=1` replays the 2025 race's real OpenF1 locations through the same path. No credentials are in this repo.
- **Relay:** `relay/` is a Cloudflare Worker (`f1dash-live`, https://f1dash-live.timothymccaslin.workers.dev) with one SQLite-backed Durable Object (`LiveHub`, free plan) that holds a single upstream connection and fans it out to browsers over WebSockets, sending new clients the merged snapshot. It only connects upstream while a browser is attached **and** a session is actually running (or starting in about 15 minutes): `live` is true when the feed's `SessionStatus` is `Started`/`Aborted`/`Suspended`, and false once it is `Finished`/`Finalised`/`Ends`, even if F1 leaves `StreamingStatus` as `Available` between sessions. An `Inactive` or missing status uses the scheduled window (start through end plus about 30 minutes for overruns). The upstream SignalR and OpenF1 connections open about 15 minutes before the next session and close when it ends. Endpoints: `/health`, `/status` (live flag, `connect` warmup flag, current session, next session from Jolpica with the sportstimes/f1 calendar as fallback), `/ws`, `/probe` (one rate-limited negotiate + handshake + Subscribe from the edge, reports which topics answered). WebSocket upgrades are refused unless `Origin` is `https://timothyrmccaslin-sys.github.io`; `/status` only sends CORS headers to that origin. No secrets are in this repo.
- **Circuits:** a registry (`web/data/circuits.json`, built by `scripts/slim_circuit.mjs`) maps F1 circuit keys to the full treatment: the replay-pack track (outline, S/F, direction, reference lap, widths, sectors, pit loss) plus the scenery pack. Currently **2 = Silverstone** and **70 = Yas Marina** (2021+ layout, from the OpenF1 2025 Abu Dhabi race). Live mode picks the entry from `SessionInfo.Meeting.Circuit.Key`, so an Abu Dhabi session gets the 3D scene, rings, Circle of Doom and Layers automatically. Any other circuit gets a plain outline from the MultiViewer circuit API (`api.multiviewer.app/api/v1/circuits/<key>/<year>`, same F1 coordinate frame). Add a circuit: build a pack with `scripts/pack_session.py`, a scenery pack with `pack_scenery.py --tag <x>_ --floor 0 --smooth 6`, then `node scripts/slim_circuit.mjs <key> <pack> "<name>" <scenery url>`.
- **Off-air replay:** with LIVE selected (the default) and no session running, the app loops a replay of the latest finished session and shows a note: what is replaying, when the next session starts in the viewer's own time zone, and a countdown. When the relay reports a session live (the 15-minute warm-up still counts as off air), `enterLive()` swaps to real data and the note goes away; tapping LIVE during the replay turns it off and goes back to the 2024 British GP; `?sim=` and `?track=` skip it. The session comes from `web/data/latest_session.json` (a manifest pointing at `latest_<key>_pack.json`, `_meta.json`, `_weather.json`), built by `python3 scripts/build_latest_session.py [--session-key N]` from OpenF1's public REST history through the same `pack_session.py` pipeline as the race replays (sessions without an intervals feed, like qualifying and practice, get a position/gap grid synthesized from OpenF1 position changes and best laps). Run it after each session (OpenF1 has the data a few minutes after it ends; the script also packs a session the live relay reports as Finished or Finalised, even if the scheduled end is still in the future). A scheduled GitHub Action (`.github/workflows/update-offair-replay.yml`) does the same so a new weekend's latest session is picked up without a manual run. After a manual pack, mirror `web/` to `docs/`, bump the cache name in `web/sw.js`, commit and push. The note compares the packed session with OpenF1's schedule (`/v1/sessions`, CORS-enabled) and says "<session> replay not ready yet" while a newer finished session hasn't been packed. `web/offair.js` has the schedule and note logic; the relay's `live` flag lingers after a session ends, so the client treats an ended session that is still the relay's "next" entry as off air.
- **Testing without a live session:** F1's per-session archive now answers 401, so `relay/tools/make_sim.py` re-creates a race as F1-shaped topic deltas (`relay/sim/silverstone-2024.json`, `relay/sim/yas-2025.json`). Open `?sim=silverstone-2024&speed=4&lap=10` or `?sim=yas-2025&speed=4&lap=12` and the relay replays it through the same client path (pill shows **SIM**; the Yas sim reports circuit key 70, so it exercises the auto circuit pick). Add `&relay=http://localhost:8787` with `npx wrangler dev --var ALLOW_LOCALHOST:1` for local work. **Direct replay previews:** `?track=yas` loads the Abu Dhabi 2025 race replay on the Yas Marina map (`?track=silverstone` is the default).
- **Yas Marina data:** replay from OpenF1 (CC BY-NC-SA 4.0), widths from TUMFTM racetrack-database (LGPL-3.0, old layout used only for median width), scenery from OpenStreetMap (ODbL) and AWS Terrain Tiles; rebuilt with `pack_scenery.py --bbox 24.452,54.585,24.492,54.625 --tag yas_ --gp-ways "Yas Marina Circuit" --floor 0 --smooth 6`.
- **Current-grid headshots** for live sessions are stored in `web/img/drivers/live/` (`scripts/pack_live_headshots.py`).

**Legal:** F1's live-timing feed is undocumented and is used here unofficially, for a personal, non-commercial fan project, without any login or paywall bypass. Formula 1 can change or block it at any time. Nothing from the feed is stored or redistributed by the relay beyond the in-memory state it forwards to viewers.

Credits for the protocol details: [FastF1](https://github.com/theOehrly/Fast-F1) (MIT) and its issues on the `/signalrcore` move and the F1 TV gating; [julesr0y/f1-livetiming-api](https://github.com/julesr0y/f1-livetiming-api) (Apache-2.0) for the pre-negotiate `OPTIONS` request, the `BestHTTP` user agent with a `www.formula1.com` origin, and the snapshot-then-deep-merge approach (ideas only, no code copied); [theOehrly/LTM-Worker](https://github.com/theOehrly/LTM-Worker) for the Worker-as-mirror idea; [MultiViewer](https://multiviewer.app) for circuit outlines; [Jolpica](https://github.com/jolpica/jolpica-f1) and [sportstimes/f1](https://github.com/sportstimes/f1) for the schedule.

## Develop

Needs Rust (wasm32-unknown-unknown), [wasm-pack](https://rustwasm.github.io/wasm-pack/), and Python 3.

```bash
# Rebuild a race pack (respects OpenF1’s 3 req/s, 30 req/min budget)
python3 scripts/pack_session.py --session-key 9558 --tum-name Silverstone \
  --out web/data/silverstone_2024_race.json

# Compile the engine and fill docs/ for GitHub Pages
./scripts/build.sh

python3 -m http.server 8765 --directory docs
```

## Licence

Slipstream race map elevation (`web/app/tracks.json`, fields `z` and `ground`, built by `scripts/make_app_elevation.py` at build time; the app never calls OpenF1): per-point track height from public [OpenF1](https://openf1.org/) car location `z` (one clean race lap per circuit, CC BY-NC-SA 4.0) for the 26 circuits OpenF1 covers; older venues use the AWS Terrain Tiles height grids above. The dark ground hillshade comes from the same terrain grids. The isometric view exaggerates relief so it reads at circuit scale.

Country flags in `web/app/flags/` are from [flag-icons](https://github.com/lipis/flag-icons) (MIT, licence in `web/app/flags/LICENSE`).

Application code is MIT (see `LICENSE`). OpenF1 data, TUM track geometry, OpenStreetMap data, terrain tiles and Formula 1 driver photographs keep their own licences, as noted above.
