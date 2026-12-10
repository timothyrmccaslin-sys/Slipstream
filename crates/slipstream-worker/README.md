# slipstream-worker

The Slipstream API: a Cloudflare Worker written in Rust on the low-level [`worker`](https://crates.io/crates/worker)
crate, with routing written by hand (no router or web framework), backed by the D1 database `slipstream`.

Live at **https://slipstream-api.timothymccaslin.workers.dev**

| Method | Path | Auth | What it does |
|---|---|---|---|
| GET | `/health` | none | `{ ok, auth_configured, session_key }` |
| GET | `/auth/twitch/start?return=<url>` | none | Starts Twitch sign-in (authorization-code flow). `return` must be on an allowed origin. |
| GET | `/auth/twitch/callback` | none | Twitch redirects here. Sends the browser to `return#session=<token>`. |
| GET | `/me` | bearer | `{ login, display_name, broadcaster, car }` |
| GET / PUT | `/me/car` | bearer | Read or save your livery `{ livery: { primary, secondary, number, helmet_primary, helmet_secondary } }` |
| GET | `/cars?logins=a,b,c` | none | Saved cars for up to 100 logins (used on `!join`). |
| POST | `/results` | bearer, broadcaster only | Save one finished main race (idempotent by `race_id`). |
| GET | `/leaderboard?limit=50` | none | Points table: 25-18-15-12-10-8-6-4-2-1, then wins, podiums and best finish. |

## Sessions (why bearer tokens, not cookies)

The app runs on `timothyrmccaslin-sys.github.io` and the API on `workers.dev`, which are different sites. Safari and
Firefox block third-party cookies, so a session cookie set by the Worker would not be sent from the app. So:

- After Twitch sign-in the Worker issues a **stateless signed token**: `v1.<base64url JSON {sub, login, name, exp}>.<HMAC-SHA256>`,
  valid for 30 days, signed with the `SESSION_KEY` secret. It is handed to the app in the **URL fragment**
  (`#session=…`), which is never sent to any server. The app moves it to `localStorage` and strips it from the address.
- The app sends it as `Authorization: Bearer …`. CORS never needs credentials. Allowed origins:
  `https://timothyrmccaslin-sys.github.io`, `http://localhost[:port]` and `http://127.0.0.1[:port]`.
- The OAuth `state` is signed (10-minute expiry) and also bound to a first-party `SameSite=Lax; HttpOnly; Secure`
  cookie on the Worker's own domain, so a sign-in can only finish in the browser that started it.
- The Twitch access token is only used once to read the user's id/login/display name, then revoked. No Twitch tokens are stored.
- Signing out just forgets the token in the browser. Rotating `SESSION_KEY` signs everyone out.

## Who can submit results

Only a session whose Twitch login equals `BROADCASTER_LOGIN` (a plain var, `thir13n`) may `POST /results`.
Everyone else gets 403. The Worker computes points itself from the positions (`slipstream-core::scoring`), stores
only human drivers (bots are dropped, but they keep their finishing positions), and ignores a repeated `race_id`.

## Twitch app setup (needed for sign-in)

1. In the Twitch developer console, register an application.
2. **OAuth Redirect URL:** `https://slipstream-api.timothymccaslin.workers.dev/auth/twitch/callback`
3. **Scopes:** none (the sign-in asks for no scopes; it only reads the public user identity).
4. Set the two Worker secrets `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`. Until both exist, `/auth/twitch/start`
   sends the browser back with `#auth_error=not_configured` and everything else keeps working.

## Build, test, deploy

```sh
cargo test -p slipstream-worker            # pure logic: tokens, CORS, return-URL allowlist, parsing
cd crates/slipstream-worker && worker-build --release
npx wrangler dev --local                   # local server with a local D1 (put SESSION_KEY in .dev.vars, never committed)
npx wrangler d1 migrations apply slipstream --local
```

Production was deployed through the Cloudflare API (`scripts/worker_deploy_js.py` writes the upload script). It keeps
existing secrets and creates `SESSION_KEY` inside Cloudflare only if it is missing, without ever printing it.
`wrangler.toml` matches the deployed config, so `wrangler deploy` works too. Migrations live in `migrations/`.
