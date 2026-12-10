//! App state and behaviour, independent of any platform.

use crate::platform::{HttpCall, Storage};
use serde::Deserialize;
use slipstream_core::api::{CarRecord, CarsResponse, Leaderboard, Me};
use slipstream_core::chat::{clean_text, name_color, readable_on_dark, ChatMessage, Unread};
use slipstream_core::game::{Game, Out, Settings, TrackMeta};
use slipstream_core::livery::Livery;
use slipstream_core::track::Track;
use std::collections::{HashMap, VecDeque};

pub const DEFAULT_API: &str = "https://slipstream-api.timothymccaslin.workers.dev";
pub const SESSION_KEY: &str = "slipstream.session.v1";
pub const CHAT_KEEP: usize = 150;
pub const DRIVERS_KEY: &str = "slipstream.drivers.open.v1";
pub const CHAT_KEY: &str = "slipstream.chat.open.v1";

/// Drawer defaults when nothing is remembered: open on wide landscape screens (iPad landscape, desktop), closed on
/// phones and portrait tablets. Mirrors the inline script in index.html.
pub fn default_drawers_open(width: f64, height: f64) -> bool {
    width >= 1000.0 && width > height
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum View {
    Race,
    Leaderboard,
    Car,
}

impl View {
    pub fn from_param(s: &str) -> View {
        match s {
            "leaderboard" | "board" => View::Leaderboard,
            "car" | "mycar" => View::Car,
            _ => View::Race,
        }
    }
    pub fn param(self) -> &'static str {
        match self {
            View::Race => "race",
            View::Leaderboard => "leaderboard",
            View::Car => "car",
        }
    }
}

/// Network requests the app wants made.
#[derive(Clone, Debug, PartialEq)]
pub enum Req {
    Health,
    Me,
    Cars(Vec<String>),
    Leaderboard,
    PutCar(Livery),
    PostResults(String, Box<slipstream_core::api::RaceReport>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Session {
    pub token: String,
    pub login: String,
    pub name: String,
    pub broadcaster: bool,
}

#[derive(Clone, Debug)]
pub struct ChatLine {
    pub id: u64,
    pub name: String,
    pub color: String,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct TrackFile {
    pub tracks: Vec<TrackJson>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct TrackJson {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub place: String,
    #[serde(default)]
    pub country: String,
    pub lap_m: f64,
    #[serde(default = "half_w")]
    pub half_w: f64,
    pub outline: Vec<[f64; 2]>,
}

fn half_w() -> f64 {
    6.0
}

pub struct TrackGeom {
    pub track: Track,
    pub half_w: f64,
    pub place: String,
    pub country: String,
}

/// Options read from the page URL.
#[derive(Clone, Debug, Default)]
pub struct Options {
    pub api: Option<String>,
    pub simspeed: Option<f64>,
    pub laps: Option<u32>,
    pub channel: Option<String>,
    pub view: Option<String>,
    pub seed: Option<u32>,
}

impl Options {
    pub fn from_query(q: &str) -> Options {
        let mut o = Options::default();
        for kv in q.trim_start_matches('?').split('&') {
            let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
            match k {
                "api" if v.starts_with("http") => o.api = Some(pct_decode(v)),
                "simspeed" => o.simspeed = v.parse().ok().filter(|x: &f64| *x > 0.0),
                "laps" => o.laps = v.parse().ok().filter(|&x: &u32| (1..=80).contains(&x)),
                "channel" => o.channel = Some(v.to_string()),
                "view" => o.view = Some(v.to_string()),
                "seed" => o.seed = v.parse().ok(),
                _ => {}
            }
        }
        o
    }
}

pub fn pct_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = vec![];
    let mut i = 0;
    while i < b.len() {
        let hx = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%' && i + 2 < b.len() && hx(b[i + 1]).is_some() && hx(b[i + 2]).is_some() {
            out.push((hx(b[i + 1]).unwrap() * 16 + hx(b[i + 2]).unwrap()) as u8);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn pct_encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

pub struct App {
    pub game: Game,
    pub tracks: Vec<TrackGeom>,
    pub view: View,
    pub api: String,
    pub chat: VecDeque<ChatLine>,
    chat_seq: u64,
    pub unread: Unread,
    pub chat_status: String,
    pub session: Option<Session>,
    pub auth_configured: Option<bool>,
    pub auth_notice: Option<String>,
    pub leaderboard: Option<Leaderboard>,
    pub leaderboard_error: Option<String>,
    pub car_draft: Livery,
    pub car_saved: Option<Livery>,
    pub car_status: String,
    pub selected: Option<String>,
    /// Bumped when the car form must be redrawn from `car_draft` (not on every keystroke).
    pub car_form_rev: u32,
    pub post_status: String,
    cars: HashMap<String, Livery>,
    want_cars: Vec<String>,
    pending: Vec<Req>,
    /// Set when the view or the address should change (shell updates history).
    pub url_dirty: bool,
    /// Left drawer (drivers / standings) open.
    pub drivers_open: bool,
    /// Narrow screens (under 900 px wide: phones, portrait tablets): opening one drawer closes the other so they don't overlap.
    pub narrow: bool,
}

impl App {
    pub fn new(tracks_json: &str, opts: &Options, seed: u32) -> Result<App, String> {
        let file: TrackFile = serde_json::from_str(tracks_json).map_err(|e| format!("tracks: {e}"))?;
        let tracks: Vec<TrackGeom> = file
            .tracks
            .into_iter()
            .filter(|t| t.outline.len() >= 8)
            .map(|t| TrackGeom { track: Track::new(&t.id, &t.name, t.outline), half_w: t.half_w, place: t.place, country: t.country })
            .collect();
        let metas = tracks.iter().map(|g| TrackMeta { id: g.track.id.clone(), name: g.track.name.clone(), lap_m: g.track.len.max(1000.0) }).collect();
        let mut settings = Settings::default();
        if let Some(c) = opts.channel.as_deref().and_then(slipstream_core::chat::normalize_channel) {
            settings.channel = c;
        }
        settings.speed = opts.simspeed.unwrap_or(1.0);
        settings.laps = opts.laps;
        let mut game = Game::new(opts.seed.unwrap_or(seed), metas, settings);
        game.open_lobby();
        let mut app = App {
            game,
            tracks,
            view: opts.view.as_deref().map(View::from_param).unwrap_or(View::Race),
            api: opts.api.clone().unwrap_or_else(|| DEFAULT_API.into()).trim_end_matches('/').to_string(),
            chat: VecDeque::new(),
            chat_seq: 0,
            unread: Unread::default(),
            chat_status: "Connecting to chat…".into(),
            session: None,
            auth_configured: None,
            auth_notice: None,
            leaderboard: None,
            leaderboard_error: None,
            car_draft: Livery::default_for("you"),
            car_saved: None,
            car_status: String::new(),
            selected: None,
            car_form_rev: 0,
            post_status: String::new(),
            cars: HashMap::new(),
            want_cars: vec![],
            pending: vec![Req::Health],
            url_dirty: false,
            drivers_open: false,
            narrow: false,
        };
        app.unread.set_open(true);
        app.pump_game();
        if app.view == View::Leaderboard {
            app.pending.push(Req::Leaderboard);
        }
        Ok(app)
    }

    pub fn channel(&self) -> String {
        self.game.house_id()
    }

    pub fn track_geom(&self) -> Option<&TrackGeom> {
        let id = &self.game.track.as_ref()?.id;
        self.tracks.iter().find(|t| &t.track.id == id)
    }

    // ---- session ----------------------------------------------------------------------------------------------

    /// Restore a saved session and read a fresh one (or a sign-in error) from the URL fragment.
    /// Returns true when the fragment should be cleared from the address bar.
    pub fn boot_session(&mut self, store: &dyn Storage, fragment: &str) -> bool {
        let frag = fragment.trim_start_matches('#');
        let mut consumed = false;
        for kv in frag.split('&') {
            let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
            match k {
                "session" if v.starts_with("v1.") => {
                    store.set(SESSION_KEY, v);
                    consumed = true;
                }
                "auth_error" => {
                    self.auth_notice = Some(
                        match v {
                            "not_configured" => "Twitch sign-in isn't switched on yet. Everything else works; saved cars arrive once it is.",
                            "cancelled" => "Sign-in was cancelled.",
                            _ => "Twitch sign-in failed. Please try again.",
                        }
                        .into(),
                    );
                    if self.view == View::Race {
                        self.view = View::Car;
                    }
                    consumed = true;
                }
                _ => {}
            }
        }
        if let Some(tok) = store.get(SESSION_KEY) {
            if let Some((login, name, exp)) = peek_token(&tok) {
                let _ = exp;
                self.session = Some(Session { token: tok, login, name, broadcaster: false });
                self.pending.push(Req::Me);
            } else {
                store.remove(SESSION_KEY);
            }
        }
        consumed
    }

    /// Drawer states: remembered choices win, otherwise the screen-size default.
    pub fn boot_drawers(&mut self, store: &dyn Storage, width: f64, height: f64) {
        let d = default_drawers_open(width, height);
        let pick = |k: &str| match store.get(k).as_deref() {
            Some("1") => true,
            Some("0") => false,
            _ => d,
        };
        self.narrow = width < 900.0;
        self.drivers_open = pick(DRIVERS_KEY);
        self.unread.set_open(pick(CHAT_KEY));
        if self.narrow && self.drivers_open && self.unread.open {
            self.unread.set_open(false);
        }
    }

    pub fn sign_out(&mut self, store: &dyn Storage) {
        store.remove(SESSION_KEY);
        self.session = None;
        self.car_saved = None;
        self.car_status = "Signed out.".into();
        self.car_form_rev += 1;
    }

    pub fn sign_in_url(&self, return_url: &str) -> String {
        format!("{}/auth/twitch/start?return={}", self.api, pct_encode(return_url))
    }

    // ---- requests ---------------------------------------------------------------------------------------------

    pub fn take_requests(&mut self) -> Vec<(Req, HttpCall)> {
        if !self.want_cars.is_empty() {
            let logins: Vec<String> = std::mem::take(&mut self.want_cars);
            for chunk in logins.chunks(100) {
                self.pending.push(Req::Cars(chunk.to_vec()));
            }
        }
        std::mem::take(&mut self.pending).into_iter().map(|r| {
            let call = self.http(&r);
            (r, call)
        }).collect()
    }

    fn http(&self, r: &Req) -> HttpCall {
        let tok = self.session.as_ref().map(|s| s.token.clone());
        let (method, path, body, bearer) = match r {
            Req::Health => ("GET", "/health".to_string(), None, None),
            Req::Me => ("GET", "/me".into(), None, tok),
            Req::Cars(l) => ("GET", format!("/cars?logins={}", l.join(",")), None, None),
            Req::Leaderboard => ("GET", "/leaderboard?limit=100".into(), None, None),
            Req::PutCar(l) => ("PUT", "/me/car".into(), Some(serde_json::json!({ "livery": l }).to_string()), tok),
            Req::PostResults(_, rep) => ("POST", "/results".into(), Some(serde_json::to_string(rep).unwrap()), tok),
        };
        HttpCall { method, url: format!("{}{}", self.api, path), body, bearer }
    }

    /// `status` 0 = network failure.
    pub fn on_response(&mut self, req: Req, status: u16, body: &str, store: &dyn Storage) {
        let ok = (200..300).contains(&status);
        let api_msg = || serde_json::from_str::<slipstream_core::api::ApiError>(body).map(|e| e.message).unwrap_or_else(|_| if status == 0 { "Can't reach the Slipstream server.".into() } else { format!("Server error {status}.") });
        match req {
            Req::Health => {
                #[derive(Deserialize)]
                struct H {
                    auth_configured: bool,
                }
                self.auth_configured = serde_json::from_str::<H>(body).ok().map(|h| h.auth_configured);
            }
            Req::Me => {
                if status == 401 {
                    self.sign_out(store);
                    self.car_status = "Your sign-in expired. Please sign in again.".into();
                    return;
                }
                if let (true, Ok(me)) = (ok, serde_json::from_str::<Me>(body)) {
                    if let Some(s) = self.session.as_mut() {
                        s.login = me.login.clone();
                        s.name = me.display_name.clone();
                        s.broadcaster = me.broadcaster;
                    }
                    let car = me.car.clone().unwrap_or_else(|| Livery::default_for(&me.login));
                    self.car_saved = me.car;
                    self.car_draft = car;
                    self.car_form_rev += 1;
                }
            }
            Req::Cars(_) => {
                if let (true, Ok(r)) = (ok, serde_json::from_str::<CarsResponse>(body)) {
                    for c in r.cars {
                        self.apply_car(c);
                    }
                }
            }
            Req::Leaderboard => match (ok, serde_json::from_str::<Leaderboard>(body)) {
                (true, Ok(lb)) => {
                    for r in &lb.rows {
                        if !self.cars.contains_key(&r.login) && !self.want_cars.contains(&r.login) {
                            self.want_cars.push(r.login.clone());
                        }
                    }
                    self.leaderboard = Some(lb);
                    self.leaderboard_error = None;
                }
                _ => self.leaderboard_error = Some(api_msg()),
            },
            Req::PutCar(_) => {
                if let (true, Ok(c)) = (ok, serde_json::from_str::<CarRecord>(body)) {
                    self.car_saved = Some(c.livery.clone());
                    self.car_status = "Saved. Your car will be on the grid next time you !join.".into();
                    self.apply_car(c);
                } else {
                    if status == 401 {
                        self.sign_out(store);
                    }
                    self.car_status = format!("Couldn't save: {}", api_msg());
                }
            }
            Req::PostResults(..) => {
                if ok {
                    self.post_status = "Results saved to the leaderboard.".into();
                    self.pending.push(Req::Leaderboard);
                } else {
                    self.post_status = format!("Results not saved: {}", api_msg());
                }
            }
        }
    }

    /// Saved livery if we have it, else the generated one.
    pub fn livery_of(&self, login: &str) -> Livery {
        self.cars.get(login).cloned().unwrap_or_else(|| Livery::default_for(login))
    }

    fn apply_car(&mut self, c: CarRecord) {
        self.cars.insert(c.login.clone(), c.livery.clone());
        self.game.apply_livery(&c.login, c.livery);
    }

    // ---- game ------------------------------------------------------------------------------------------------

    fn pump_game(&mut self) {
        for o in self.game.drain() {
            match o {
                Out::FetchCars(logins) => {
                    for l in logins {
                        if let Some(liv) = self.cars.get(&l).cloned() {
                            self.game.apply_livery(&l, liv);
                        } else if !self.want_cars.contains(&l) {
                            self.want_cars.push(l);
                        }
                    }
                }
                Out::RaceFinished(rep) => {
                    let humans = rep.entries.iter().filter(|e| !e.bot).count();
                    match &self.session {
                        Some(s) if s.broadcaster && humans > 0 => {
                            self.post_status = "Saving results…".into();
                            self.pending.push(Req::PostResults(rep.race_id.clone(), Box::new(rep)));
                        }
                        Some(s) if s.broadcaster => self.post_status = "Bots-only race: nothing to save.".into(),
                        _ => self.post_status = format!("Results are saved when {} is signed in.", self.game.house_id().to_uppercase()),
                    }
                }
                Out::TrackChanged(_) => {}
            }
        }
    }

    pub fn tick(&mut self, now_ms: f64) {
        self.game.tick(now_ms);
        self.pump_game();
    }

    pub fn on_chat(&mut self, m: &ChatMessage, now_ms: f64) {
        self.chat_seq += 1;
        let color = readable_on_dark(&name_color(&m.color, &m.login));
        self.chat.push_back(ChatLine { id: self.chat_seq, name: m.name.clone(), color, text: clean_text(&m.text).to_string() });
        while self.chat.len() > CHAT_KEEP {
            self.chat.pop_front();
        }
        self.unread.message();
        self.game.on_chat(m, now_ms);
        self.pump_game();
    }

    pub fn set_view(&mut self, v: View) {
        if v == View::Leaderboard {
            self.pending.push(Req::Leaderboard);
        }
        if v == View::Car && self.session.is_some() {
            self.pending.push(Req::Me);
        }
        self.view = v;
        self.url_dirty = true;
    }

    /// A button press (`data-act`). Returns a URL to navigate to, if any.
    pub fn act(&mut self, a: &str, store: &dyn Storage, here: &str) -> Option<String> {
        let g = &mut self.game;
        match a {
            "nav:race" => self.set_view(View::Race),
            "nav:leaderboard" => self.set_view(View::Leaderboard),
            "nav:car" => self.set_view(View::Car),
            "lobby:countdown" => g.start_countdown(),
            "lobby:cancel" => g.cancel_countdown(),
            "lobby:start" => {
                g.start_race();
            }
            "lobby:bots" => {
                g.add_bots();
            }
            "lobby:track" => {
                g.reroll_track();
            }
            "cd:-" => g.set_countdown(-1),
            "cd:+" => g.set_countdown(1),
            "tog:house" => {
                let v = !g.settings.house_on;
                g.set_house(v)
            }
            "tog:fill" => {
                let v = !g.settings.fill_on;
                g.set_fill(v)
            }
            "tog:auto" => {
                let v = !g.settings.auto_on;
                g.set_auto(v)
            }
            "heat:next" => g.next_from_heat_card(),
            "results:new" => g.new_lobby(),
            "results:skip" => g.skip_auto(),
            "drivers:toggle" => {
                self.drivers_open = !self.drivers_open;
                store.set(DRIVERS_KEY, if self.drivers_open { "1" } else { "0" });
                if self.drivers_open && self.narrow && self.unread.open {
                    self.unread.set_open(false);
                    store.set(CHAT_KEY, "0");
                }
            }
            "chat:toggle" => {
                let o = !self.unread.open;
                self.unread.set_open(o);
                store.set(CHAT_KEY, if o { "1" } else { "0" });
                if o && self.narrow && self.drivers_open {
                    self.drivers_open = false;
                    store.set(DRIVERS_KEY, "0");
                }
            }
            "card:close" => self.selected = None,
            "car:save" => match self.car_draft.clone().validate() {
                Ok(l) if self.session.is_some() => {
                    self.car_status = "Saving…".into();
                    self.pending.push(Req::PutCar(l));
                }
                Ok(_) => self.car_status = "Sign in with Twitch to save your car.".into(),
                Err(e) => self.car_status = e,
            },
            "car:reset" => {
                self.car_draft = self.car_saved.clone().unwrap_or_else(|| Livery::default_for(self.session.as_ref().map_or("you", |s| s.login.as_str())));
                self.car_status.clear();
                self.car_form_rev += 1;
            }
            "signin" => {
                if self.auth_configured == Some(false) {
                    self.auth_notice = Some("Twitch sign-in isn't switched on yet. Everything else works; saved cars arrive once it is.".into());
                    return None;
                }
                return Some(self.sign_in_url(here));
            }
            "signout" => self.sign_out(store),
            "lb:refresh" => self.pending.push(Req::Leaderboard),
            _ => {
                if let Some(id) = a.strip_prefix("card:") {
                    self.selected = Some(id.to_string());
                }
            }
        }
        self.pump_game();
        None
    }

    /// A form field changed (`data-field`).
    pub fn input(&mut self, field: &str, value: &str) {
        let d = &mut self.car_draft;
        let v = value.trim().to_ascii_lowercase();
        match field {
            "primary" => d.primary = v,
            "secondary" => d.secondary = v,
            "helmet_primary" => d.helmet_primary = v,
            "helmet_secondary" => d.helmet_secondary = v,
            "number" => {
                if let Ok(n) = v.parse::<u8>() {
                    d.number = n.clamp(1, 99);
                }
            }
            _ => {}
        }
    }
}

/// Read login/name/exp from a session token without verifying it (display only; the server verifies).
pub fn peek_token(tok: &str) -> Option<(String, String, u64)> {
    let body = tok.split('.').nth(1)?;
    let bytes = b64url_decode(body)?;
    #[derive(Deserialize)]
    struct P {
        login: String,
        name: String,
        exp: u64,
    }
    let p: P = serde_json::from_slice(&bytes).ok()?;
    Some((p.login, p.name, p.exp))
}

fn b64url_decode(s: &str) -> Option<Vec<u8>> {
    const B: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let (mut acc, mut bits, mut out) = (0u32, 0u32, vec![]);
    for c in s.bytes() {
        acc = acc << 6 | B.iter().position(|&x| x == c)? as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

#[cfg(test)]
#[path = "model_tests.rs"]
mod tests;
