//! Slipstream API Worker. Hand-rolled routing on the low-level `worker` crate (no router, no web framework).
//!
//! Sessions: a stateless HMAC-signed bearer token (`v1.<payload>.<sig>`, 30 days) handed to the app in the URL
//! fragment after Twitch sign-in and sent back as `Authorization: Bearer`. No cross-site cookies (Safari and
//! Firefox block them for github.io → workers.dev), so CORS never needs credentials. The OAuth `state` is signed
//! and also bound to a short-lived first-party `SameSite=Lax` cookie on the Worker's own domain (CSRF / login
//! fixation guard).

pub mod logic;

#[cfg(target_arch = "wasm32")]
mod app {
    use crate::logic::*;
    use serde::{Deserialize, Serialize};
    use slipstream_core::api::{ApiError, CarRecord, CarsResponse, Leaderboard, Me, RaceReport};
    use slipstream_core::livery::Livery;
    use slipstream_core::scoring::{points_for, Standing};
    use wasm_bindgen::{JsCast, JsValue};
    use worker::*;

    const BROADCASTER_DEFAULT: &str = "thir13n";

    struct Ctx {
        env: Env,
        origin: Option<String>,
        now_s: u64,
        self_origin: String,
    }

    fn now_s() -> u64 {
        Date::now().as_millis() / 1000
    }

    fn secret(env: &Env, name: &str) -> Option<String> {
        env.secret(name).ok().map(|s| s.to_string()).filter(|s| !s.is_empty())
    }

    fn var(env: &Env, name: &str, default: &str) -> String {
        env.var(name).ok().map(|s| s.to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| default.into())
    }

    fn random_hex(n: usize) -> Result<String> {
        let crypto = js_sys::Reflect::get(&js_sys::global(), &"crypto".into())?;
        let f: js_sys::Function = js_sys::Reflect::get(&crypto, &"getRandomValues".into())?.dyn_into()?;
        let arr = js_sys::Uint8Array::new_with_length(n as u32);
        f.call1(&crypto, &arr)?;
        Ok(arr.to_vec().iter().map(|b| format!("{b:02x}")).collect())
    }

    fn cors(ctx: &Ctx, mut r: Response) -> Result<Response> {
        let h = r.headers_mut();
        if let Some(o) = ctx.origin.as_deref().filter(|o| origin_allowed(o)) {
            h.set("Access-Control-Allow-Origin", o)?;
            h.set("Access-Control-Allow-Methods", "GET, PUT, POST, OPTIONS")?;
            h.set("Access-Control-Allow-Headers", "authorization, content-type")?;
            h.set("Access-Control-Max-Age", "86400")?;
        }
        h.set("Vary", "Origin")?;
        h.set("X-Content-Type-Options", "nosniff")?;
        if h.get("Cache-Control")?.is_none() {
            h.set("Cache-Control", "no-store")?;
        }
        Ok(r)
    }

    fn json<T: Serialize>(v: &T, status: u16) -> Result<Response> {
        Ok(Response::from_json(v)?.with_status(status))
    }

    fn err(status: u16, code: &str, msg: &str) -> Result<Response> {
        json(&ApiError { error: code.into(), message: msg.into() }, status)
    }

    fn session_key(env: &Env) -> Option<Vec<u8>> {
        secret(env, "SESSION_KEY").map(|s| s.into_bytes()).filter(|k| k.len() >= 32)
    }

    fn twitch_creds(env: &Env) -> Option<(String, String)> {
        Some((secret(env, "TWITCH_CLIENT_ID")?, secret(env, "TWITCH_CLIENT_SECRET")?))
    }

    fn auth(ctx: &Ctx, req: &Request) -> std::result::Result<Session, Result<Response>> {
        let Some(key) = session_key(&ctx.env) else {
            return Err(err(503, "not_configured", "The server has no session key yet."));
        };
        let h = req.headers().get("Authorization").ok().flatten();
        session_from_bearer(&key, h.as_deref(), ctx.now_s).ok_or_else(|| err(401, "unauthorized", "Sign in with Twitch first."))
    }

    fn db(ctx: &Ctx) -> Result<D1Database> {
        ctx.env.d1("DB")
    }

    fn redirect(location: &str, cookie: Option<&str>) -> Result<Response> {
        let mut b = ResponseBuilder::new().with_status(302).with_header("Location", location)?.with_header("Cache-Control", "no-store")?;
        if let Some(c) = cookie {
            b = b.with_header("Set-Cookie", c)?;
        }
        Ok(b.empty())
    }

    fn page(status: u16, title: &str, body: &str) -> Result<Response> {
        let html = format!(
            "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>{title}</title>\
             <style>body{{background:#090c12;color:#fefefe;font:16px system-ui;padding:2rem;max-width:40rem;margin:auto}}a{{color:#0edcf3}}</style>\
             <h1>{title}</h1><p>{body}</p><p><a href='{SITE_ORIGIN}/Slipstream/app/'>Back to Slipstream</a></p>"
        );
        Ok(Response::from_html(html)?.with_status(status))
    }

    #[event(fetch)]
    pub async fn fetch(mut req: Request, env: Env, _c: Context) -> Result<Response> {
        let url = req.url()?;
        let ctx = Ctx {
            env,
            origin: req.headers().get("Origin")?,
            now_s: now_s(),
            self_origin: url.origin().ascii_serialization(),
        };
        let method = req.method();
        let path = url.path().trim_end_matches('/').to_string();
        let query = url.query().unwrap_or("").to_string();
        if method == Method::Options {
            return cors(&ctx, Response::empty()?.with_status(204));
        }
        let res = match (method, path.as_str()) {
            (Method::Get, "" | "/health") => json(&serde_json::json!({
                "ok": true, "service": "slipstream-api",
                "auth_configured": twitch_creds(&ctx.env).is_some() && session_key(&ctx.env).is_some(),
                "session_key": session_key(&ctx.env).is_some(),
            }), 200),
            (Method::Get, "/auth/twitch/start") => auth_start(&ctx, &query),
            (Method::Get, "/auth/twitch/callback") => auth_callback(&ctx, &req, &query).await,
            (Method::Get, "/me") => me(&ctx, &req).await,
            (Method::Get, "/me/car") => me_car_get(&ctx, &req).await,
            (Method::Put, "/me/car") => me_car_put(&ctx, &mut req).await,
            (Method::Get, "/cars") => cars(&ctx, &query).await,
            (Method::Post, "/results") => results(&ctx, &mut req).await,
            (Method::Get, "/leaderboard") => leaderboard(&ctx, &query).await,
            (_, "/health" | "/auth/twitch/start" | "/auth/twitch/callback" | "/me" | "/me/car" | "/cars" | "/results" | "/leaderboard") => {
                err(405, "method_not_allowed", "Method not allowed.")
            }
            _ => err(404, "not_found", "No such endpoint."),
        };
        let res = match res {
            Ok(r) => r,
            Err(e) => {
                console_error!("error: {e}");
                err(500, "server_error", "Something went wrong.")?
            }
        };
        cors(&ctx, res)
    }

    fn callback_url(ctx: &Ctx) -> String {
        format!("{}/auth/twitch/callback", ctx.self_origin)
    }

    // ---- auth -----------------------------------------------------------------------------------------------

    fn auth_start(ctx: &Ctx, query: &str) -> Result<Response> {
        let ret = query_param(query, "return").unwrap_or_else(|| format!("{SITE_ORIGIN}/Slipstream/app/"));
        if !return_allowed(&ret) {
            return err(400, "bad_return", "That return address is not allowed.");
        }
        let (Some((client_id, _)), Some(key)) = (twitch_creds(&ctx.env), session_key(&ctx.env)) else {
            // Send the browser back with a readable error instead of a dead end.
            let sep = "#";
            return redirect(&format!("{ret}{sep}auth_error=not_configured"), None);
        };
        let nonce = random_hex(16)?;
        let state = sign(&key, "state", &OAuthState { n: nonce.clone(), r: ret, exp: ctx.now_s + STATE_TTL_S });
        let loc = format!(
            "https://id.twitch.tv/oauth2/authorize?response_type=code&client_id={}&redirect_uri={}&scope=&state={}&force_verify=false",
            pct_encode(&client_id),
            pct_encode(&callback_url(ctx)),
            pct_encode(&state)
        );
        let cookie = format!("ss_state={nonce}; Max-Age={STATE_TTL_S}; Path=/auth/twitch; HttpOnly; Secure; SameSite=Lax");
        redirect(&loc, Some(&cookie))
    }

    #[derive(Deserialize)]
    struct TokenResp {
        access_token: String,
    }

    #[derive(Deserialize)]
    struct HelixUsers {
        data: Vec<HelixUser>,
    }

    #[derive(Deserialize)]
    struct HelixUser {
        id: String,
        login: String,
        display_name: String,
    }

    async fn auth_callback(ctx: &Ctx, req: &Request, query: &str) -> Result<Response> {
        let clear = "ss_state=; Max-Age=0; Path=/auth/twitch; HttpOnly; Secure; SameSite=Lax";
        let (Some((client_id, client_secret)), Some(key)) = (twitch_creds(&ctx.env), session_key(&ctx.env)) else {
            return page(503, "Sign-in is not set up yet", "Twitch sign-in has not been configured on this server.");
        };
        let state = query_param(query, "state").and_then(|s| verify::<OAuthState>(&key, "state", &s));
        let Some(state) = state.filter(|s| s.exp > ctx.now_s && return_allowed(&s.r)) else {
            return page(400, "Sign-in expired", "That sign-in link is invalid or expired. Please try again.");
        };
        let cookie_nonce = cookie(req.headers().get("Cookie")?.as_deref(), "ss_state");
        if cookie_nonce.as_deref() != Some(state.n.as_str()) {
            return page(400, "Sign-in expired", "This sign-in was started in another browser or tab. Please try again.");
        }
        let Some(code) = query_param(query, "code") else {
            // User cancelled on Twitch (error=access_denied) or similar.
            return redirect(&format!("{}#auth_error=cancelled", state.r), Some(clear));
        };
        // Exchange the code.
        let form = format!(
            "client_id={}&client_secret={}&code={}&grant_type=authorization_code&redirect_uri={}",
            pct_encode(&client_id),
            pct_encode(&client_secret),
            pct_encode(&code),
            pct_encode(&callback_url(ctx))
        );
        let h = Headers::new();
        h.set("Content-Type", "application/x-www-form-urlencoded")?;
        let mut init = RequestInit::new();
        init.with_method(Method::Post).with_headers(h).with_body(Some(JsValue::from_str(&form)));
        let mut r = Fetch::Request(Request::new_with_init("https://id.twitch.tv/oauth2/token", &init)?).send().await?;
        if r.status_code() != 200 {
            console_error!("twitch token exchange failed: {}", r.status_code());
            return redirect(&format!("{}#auth_error=twitch", state.r), Some(clear));
        }
        let tok: TokenResp = r.json().await?;
        let h = Headers::new();
        h.set("Authorization", &format!("Bearer {}", tok.access_token))?;
        h.set("Client-Id", &client_id)?;
        let mut init = RequestInit::new();
        init.with_method(Method::Get).with_headers(h);
        let mut r = Fetch::Request(Request::new_with_init("https://api.twitch.tv/helix/users", &init)?).send().await?;
        let users: Option<HelixUsers> = if r.status_code() == 200 { r.json().await.ok() } else { None };
        // We only needed the identity: revoke the Twitch token right away (best effort).
        let h = Headers::new();
        h.set("Content-Type", "application/x-www-form-urlencoded")?;
        let mut init = RequestInit::new();
        init.with_method(Method::Post).with_headers(h).with_body(Some(JsValue::from_str(&format!(
            "client_id={}&token={}",
            pct_encode(&client_id),
            pct_encode(&tok.access_token)
        ))));
        if let Ok(rq) = Request::new_with_init("https://id.twitch.tv/oauth2/revoke", &init) {
            let _ = Fetch::Request(rq).send().await;
        }
        let Some(u) = users.and_then(|u| u.data.into_iter().next()) else {
            return redirect(&format!("{}#auth_error=twitch", state.r), Some(clear));
        };
        let login = u.login.to_ascii_lowercase();
        let d = db(ctx)?;
        let now = ctx.now_s as f64;
        // A login can move between Twitch accounts over time: free it first.
        d.batch(vec![
            d.prepare("UPDATE users SET login = '~' || id WHERE login = ?1 AND id <> ?2").bind(&[login.as_str().into(), u.id.as_str().into()])?,
            d.prepare("DELETE FROM cars WHERE login = ?1 AND user_id <> ?2").bind(&[login.as_str().into(), u.id.as_str().into()])?,
            d.prepare(
                "INSERT INTO users (id, login, display_name, created_at, last_login_at) VALUES (?1, ?2, ?3, ?4, ?4) \
                 ON CONFLICT(id) DO UPDATE SET login = excluded.login, display_name = excluded.display_name, last_login_at = excluded.last_login_at",
            )
            .bind(&[u.id.as_str().into(), login.as_str().into(), u.display_name.as_str().into(), now.into()])?,
            d.prepare("UPDATE cars SET login = ?2 WHERE user_id = ?1").bind(&[u.id.as_str().into(), login.as_str().into()])?,
        ])
        .await?;
        let session = Session { sub: u.id, login, name: u.display_name, exp: ctx.now_s + SESSION_DAYS * 86400 };
        let token = sign(&key, "session", &session);
        redirect(&format!("{}#session={}", state.r, token), Some(clear))
    }

    // ---- cars -----------------------------------------------------------------------------------------------

    #[derive(Deserialize)]
    struct CarRow {
        login: String,
        display_name: Option<String>,
        primary_color: String,
        secondary_color: String,
        number: f64,
        helmet_primary: String,
        helmet_secondary: String,
    }

    impl CarRow {
        fn record(self) -> CarRecord {
            CarRecord {
                display_name: self.display_name.unwrap_or_else(|| self.login.clone()),
                login: self.login,
                livery: Livery {
                    primary: self.primary_color,
                    secondary: self.secondary_color,
                    number: self.number as u8,
                    helmet_primary: self.helmet_primary,
                    helmet_secondary: self.helmet_secondary,
                },
            }
        }
    }

    const CAR_SELECT: &str = "SELECT c.login, u.display_name, c.primary_color, c.secondary_color, c.number, c.helmet_primary, c.helmet_secondary \
                              FROM cars c LEFT JOIN users u ON u.id = c.user_id";

    async fn car_of(ctx: &Ctx, user_id: &str) -> Result<Option<Livery>> {
        let r = db(ctx)?.prepare(format!("{CAR_SELECT} WHERE c.user_id = ?1")).bind(&[user_id.into()])?.first::<CarRow>(None).await?;
        Ok(r.map(|c| c.record().livery))
    }

    fn broadcaster(ctx: &Ctx) -> String {
        var(&ctx.env, "BROADCASTER_LOGIN", BROADCASTER_DEFAULT).to_ascii_lowercase()
    }

    async fn me(ctx: &Ctx, req: &Request) -> Result<Response> {
        let s = match auth(ctx, req) {
            Ok(s) => s,
            Err(r) => return r,
        };
        let car = car_of(ctx, &s.sub).await?;
        json(&Me { broadcaster: s.login == broadcaster(ctx), login: s.login, display_name: s.name, car }, 200)
    }

    async fn me_car_get(ctx: &Ctx, req: &Request) -> Result<Response> {
        let s = match auth(ctx, req) {
            Ok(s) => s,
            Err(r) => return r,
        };
        let car = car_of(ctx, &s.sub).await?;
        json(&CarRecord { livery: car.unwrap_or_else(|| Livery::default_for(&s.login)), login: s.login, display_name: s.name }, 200)
    }

    async fn me_car_put(ctx: &Ctx, req: &mut Request) -> Result<Response> {
        let s = match auth(ctx, req) {
            Ok(s) => s,
            Err(r) => return r,
        };
        let body = req.text().await?;
        if body.len() > 2048 {
            return err(413, "too_large", "Request too large.");
        }
        #[derive(Deserialize)]
        struct Put {
            livery: Livery,
        }
        let liv = match serde_json::from_str::<Put>(&body).map_err(|e| e.to_string()).and_then(|p| p.livery.validate()) {
            Ok(l) => l,
            Err(e) => return err(400, "bad_car", &e),
        };
        let d = db(ctx)?;
        d.batch(vec![
            // The user row normally exists from sign-in; make sure (cars reference users).
            d.prepare("INSERT OR IGNORE INTO users (id, login, display_name, created_at, last_login_at) VALUES (?1, ?2, ?3, ?4, ?4)")
                .bind(&[s.sub.as_str().into(), s.login.as_str().into(), s.name.as_str().into(), (ctx.now_s as f64).into()])?,
            d.prepare("DELETE FROM cars WHERE login = ?1 AND user_id <> ?2").bind(&[s.login.as_str().into(), s.sub.as_str().into()])?,
            d.prepare(
                "INSERT INTO cars (user_id, login, primary_color, secondary_color, number, helmet_primary, helmet_secondary, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT(user_id) DO UPDATE SET login = excluded.login, \
                 primary_color = excluded.primary_color, secondary_color = excluded.secondary_color, number = excluded.number, \
                 helmet_primary = excluded.helmet_primary, helmet_secondary = excluded.helmet_secondary, updated_at = excluded.updated_at",
            )
            .bind(&[
                s.sub.as_str().into(),
                s.login.as_str().into(),
                liv.primary.as_str().into(),
                liv.secondary.as_str().into(),
                (liv.number as f64).into(),
                liv.helmet_primary.as_str().into(),
                liv.helmet_secondary.as_str().into(),
                (ctx.now_s as f64).into(),
            ])?,
        ])
        .await?;
        json(&CarRecord { login: s.login, display_name: s.name, livery: liv }, 200)
    }

    async fn cars(ctx: &Ctx, query: &str) -> Result<Response> {
        let logins = parse_logins(&query_param(query, "logins").unwrap_or_default());
        if logins.is_empty() {
            return json(&CarsResponse { cars: vec![] }, 200);
        }
        let marks: Vec<String> = (1..=logins.len()).map(|i| format!("?{i}")).collect();
        let args: Vec<JsValue> = logins.iter().map(|l| JsValue::from_str(l)).collect();
        let rows = db(ctx)?.prepare(format!("{CAR_SELECT} WHERE c.login IN ({})", marks.join(","))).bind(&args)?.all().await?.results::<CarRow>()?;
        let mut r = json(&CarsResponse { cars: rows.into_iter().map(CarRow::record).collect() }, 200)?;
        r.headers_mut().set("Cache-Control", "public, max-age=15")?;
        Ok(r)
    }

    // ---- results & leaderboard ------------------------------------------------------------------------------

    async fn results(ctx: &Ctx, req: &mut Request) -> Result<Response> {
        let s = match auth(ctx, req) {
            Ok(s) => s,
            Err(r) => return r,
        };
        if s.login != broadcaster(ctx) {
            return err(403, "forbidden", "Only the broadcaster can submit race results.");
        }
        let body = req.text().await?;
        if body.len() > 64 * 1024 {
            return err(413, "too_large", "Request too large.");
        }
        let rep: RaceReport = match serde_json::from_str(&body) {
            Ok(r) => r,
            Err(e) => return err(400, "bad_report", &e.to_string()),
        };
        if let Err(e) = rep.check() {
            return err(400, "bad_report", &e);
        }
        let d = db(ctx)?;
        let exists = d.prepare("SELECT race_id FROM races WHERE race_id = ?1").bind(&[rep.race_id.as_str().into()])?.first::<serde_json::Value>(None).await?;
        if exists.is_some() {
            return json(&serde_json::json!({ "ok": true, "duplicate": true }), 200);
        }
        let mut stmts = vec![d
            .prepare("INSERT INTO races (race_id, track_id, track_name, laps, entrants, submitted_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
            .bind(&[
                rep.race_id.as_str().into(),
                rep.track_id.as_str().into(),
                rep.track_name.as_str().into(),
                (rep.laps as f64).into(),
                (rep.entries.len() as f64).into(),
                s.login.as_str().into(),
                (ctx.now_s as f64).into(),
            ])?];
        let mut stored = 0;
        for e in rep.entries.iter().filter(|e| !e.bot) {
            let classified = !e.out;
            let pts = points_for(e.pos, classified);
            let best = e.best_lap_s.map(JsValue::from_f64).unwrap_or(JsValue::NULL);
            stmts.push(
                d.prepare("INSERT INTO race_results (race_id, login, name, pos, classified, points, best_lap_s) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
                    .bind(&[
                        rep.race_id.as_str().into(),
                        e.login.to_ascii_lowercase().as_str().into(),
                        e.name.as_str().into(),
                        (e.pos as f64).into(),
                        (classified as i32 as f64).into(),
                        (pts as f64).into(),
                        best,
                    ])?,
            );
            stored += 1;
        }
        d.batch(stmts).await?;
        json(&serde_json::json!({ "ok": true, "duplicate": false, "stored": stored }), 201)
    }

    #[derive(Deserialize)]
    struct LbRow {
        login: String,
        name: String,
        points: f64,
        wins: f64,
        podiums: f64,
        starts: f64,
        best: Option<f64>,
    }

    async fn leaderboard(ctx: &Ctx, query: &str) -> Result<Response> {
        let limit = query_param(query, "limit").and_then(|l| l.parse::<u32>().ok()).unwrap_or(50).clamp(1, 200);
        let d = db(ctx)?;
        let rows = d
            .prepare(
                "SELECT r.login AS login, \
                   COALESCE(u.display_name, (SELECT r2.name FROM race_results r2 JOIN races x ON x.race_id = r2.race_id \
                     WHERE r2.login = r.login ORDER BY x.created_at DESC LIMIT 1)) AS name, \
                   SUM(r.points) AS points, SUM(r.classified = 1 AND r.pos = 1) AS wins, SUM(r.classified = 1 AND r.pos <= 3) AS podiums, \
                   COUNT(*) AS starts, MIN(CASE WHEN r.classified = 1 THEN r.pos END) AS best \
                 FROM race_results r LEFT JOIN users u ON u.login = r.login \
                 GROUP BY r.login ORDER BY points DESC, wins DESC, podiums DESC, best IS NULL, best ASC, r.login ASC LIMIT ?1",
            )
            .bind(&[(limit as f64).into()])?
            .all()
            .await?
            .results::<LbRow>()?;
        #[derive(Deserialize)]
        struct N {
            n: f64,
        }
        let races = d.prepare("SELECT COUNT(*) AS n FROM races").first::<N>(None).await?.map_or(0.0, |n| n.n) as u32;
        let rows = rows
            .into_iter()
            .map(|r| Standing {
                login: r.login,
                name: r.name,
                points: r.points as u32,
                wins: r.wins as u32,
                podiums: r.podiums as u32,
                starts: r.starts as u32,
                best: r.best.map(|b| b as u32),
            })
            .collect();
        let mut res = json(&Leaderboard { rows, races }, 200)?;
        res.headers_mut().set("Cache-Control", "public, max-age=10")?;
        Ok(res)
    }
}
