//! App state and behaviour, independent of any platform.

use crate::platform::{HttpCall, Storage};
use serde::Deserialize;
use slipstream_core::api::{CarRecord, CarsResponse, DriverRecord, History, Leaderboard, Me, Records};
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
    /// Signed-in home: car + driver cards, race history, personal records.
    Dashboard,
    Race,
    /// Shown instead of Race to signed-in drivers who haven't purchased.
    Buy,
    Leaderboard,
    Car,
    Driver,
}

impl View {
    pub fn from_param(s: &str) -> View {
        match s {
            "dashboard" | "home" => View::Dashboard,
            "buy" => View::Buy,
            "leaderboard" | "board" => View::Leaderboard,
            "car" | "mycar" => View::Car,
            "driver" | "mydriver" => View::Driver,
            _ => View::Race,
        }
    }
    pub fn param(self) -> &'static str {
        match self {
            View::Dashboard => "dashboard",
            View::Race => "race",
            View::Buy => "buy",
            View::Leaderboard => "leaderboard",
            View::Car => "car",
            View::Driver => "driver",
        }
    }
    pub fn title(self) -> &'static str {
        match self {
            View::Dashboard => "Dashboard · Slipstream",
            View::Race => "Slipstream",
            View::Buy => "Buy · Slipstream",
            View::Leaderboard => "Leaderboard · Slipstream",
            View::Car => "My Car · Slipstream",
            View::Driver => "My Driver · Slipstream",
        }
    }
}

/// The exact Buy page text.
pub const BUY_TEXT: &str = "In Early Development - Check Back Soon";

/// Network requests the app wants made.
#[derive(Clone, Debug, PartialEq)]
pub enum Req {
    Health,
    Me,
    Cars(Vec<String>),
    Leaderboard,
    PutCar(Livery),
    PutDriver(DriverRecord),
    History,
    Records,
    PostResults(String, Box<slipstream_core::api::RaceReport>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Session {
    pub token: String,
    pub login: String,
    pub name: String,
    pub broadcaster: bool,
    /// Has purchased: Race runs on their own channel. Known once `/me` answers.
    pub purchased: bool,
    /// `/me` has answered (or failed), so the chat channel can be chosen.
    pub me_loaded: bool,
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
    /// Metres above the lap's lowest point, one per outline point (static build-time data).
    #[serde(default)]
    pub z: Vec<f64>,
    #[serde(default)]
    pub ground: Option<GroundJson>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct GroundJson {
    pub x0: f64,
    pub y0: f64,
    pub step: f64,
    pub w: usize,
    pub h: usize,
    pub shade: String,
}

impl GroundJson {
    fn decode(&self) -> Option<crate::iso::Ground> {
        let shade = crate::iso::b64(&self.shade);
        (self.w >= 2 && self.h >= 2 && self.step > 0.0 && shade.len() == self.w * self.h).then(|| crate::iso::Ground {
            x0: self.x0,
            y0: self.y0,
            step: self.step,
            w: self.w,
            h: self.h,
            shade,
        })
    }
}

fn half_w() -> f64 {
    6.0
}

pub struct TrackGeom {
    pub track: Track,
    pub half_w: f64,
    pub place: String,
    pub country: String,
    pub profile: crate::iso::Profile,
    pub ground: Option<crate::iso::Ground>,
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
    /// Camera for the driver point-of-view (opened by selecting a driver).
    pub pov_cam: crate::pov::CamMode,
    /// Bumped when the car form must be redrawn from `car_draft` (not on every keystroke).
    pub car_form_rev: u32,
    pub post_status: String,
    /// My Driver form: helmet colours + country.
    pub driver_draft: DriverRecord,
    pub driver_saved: Option<DriverRecord>,
    pub driver_status: String,
    pub driver_form_rev: u32,
    /// Country picker search text.
    pub country_q: String,
    pub history: Option<History>,
    pub records: Option<Records>,
    pub dash_error: Option<String>,
    /// The URL asked for a view (`?view=`), so don't jump to the dashboard on sign-in.
    view_explicit: bool,
    /// `?channel=` was given: keep it even for purchased sessions (testing).
    channel_override: bool,
    cars: HashMap<String, Livery>,
    countries: HashMap<String, String>,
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
            .map(|t| TrackGeom {
                profile: crate::iso::Profile::new(&t.outline, &t.z),
                ground: t.ground.as_ref().and_then(GroundJson::decode),
                track: Track::new(&t.id, &t.name, t.outline),
                half_w: t.half_w,
                place: t.place,
                country: t.country,
            })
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
            pov_cam: crate::pov::CamMode::Onboard,
            car_form_rev: 0,
            post_status: String::new(),
            driver_draft: driver_of(&Livery::default_for("you"), ""),
            driver_saved: None,
            driver_status: String::new(),
            driver_form_rev: 0,
            country_q: String::new(),
            history: None,
            records: None,
            dash_error: None,
            view_explicit: opts.view.is_some(),
            channel_override: opts.channel.is_some(),
            cars: HashMap::new(),
            countries: HashMap::new(),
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
        self.game.channel_login()
    }

    /// The Twitch chat to listen to, once it is known: signed-in sessions wait for `/me` (a purchased driver races
    /// on their own channel).
    pub fn desired_channel(&self) -> Option<String> {
        match &self.session {
            Some(s) if !s.me_loaded => None,
            _ => Some(self.channel()),
        }
    }

    pub fn purchased(&self) -> bool {
        self.session.as_ref().is_some_and(|s| s.purchased)
    }

    /// Signed in but not purchased: Race is replaced by Buy.
    pub fn gated(&self) -> bool {
        self.session.as_ref().is_some_and(|s| !s.purchased)
    }

    fn set_channel(&mut self, login: &str) {
        if let Some(c) = slipstream_core::chat::normalize_channel(login) {
            if c != self.game.settings.channel {
                self.game.settings.channel = c;
            }
        }
    }

    /// Move the selection to the next / previous driver in tower order (wrapping).
    pub fn step_selected(&mut self, by: i32) {
        let ids: Vec<String> = crate::view::tower_rows(self).into_iter().map(|r| r.id).collect();
        if ids.is_empty() {
            return;
        }
        let at = self.selected.as_ref().and_then(|s| ids.iter().position(|i| i == s)).unwrap_or(0) as i32;
        let n = ids.len() as i32;
        self.selected = Some(ids[(at + by).rem_euclid(n) as usize].clone());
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
                self.session = Some(Session { token: tok, login, name, broadcaster: false, purchased: false, me_loaded: false });
                self.pending.push(Req::Me);
                if !self.view_explicit {
                    self.view = View::Dashboard;
                    self.url_dirty = true;
                }
                if self.view == View::Dashboard {
                    self.pending.push(Req::History);
                    self.pending.push(Req::Records);
                }
            } else {
                store.remove(SESSION_KEY);
            }
        }
        if self.session.is_none() && matches!(self.view, View::Dashboard | View::Buy) {
            self.view = View::Race;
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
        let was_purchased = self.purchased();
        self.session = None;
        self.car_saved = None;
        self.driver_saved = None;
        self.history = None;
        self.records = None;
        self.car_status = "Signed out.".into();
        self.car_form_rev += 1;
        self.driver_form_rev += 1;
        if was_purchased && !self.channel_override {
            self.set_channel(slipstream_core::chat::DEFAULT_CHANNEL);
        }
        if matches!(self.view, View::Dashboard | View::Buy) {
            self.view = View::Race;
            self.url_dirty = true;
        }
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
            Req::PutDriver(d) => ("PUT", "/me/driver".into(), Some(serde_json::to_string(d).unwrap()), tok),
            Req::History => ("GET", "/me/history?limit=50".into(), None, tok),
            Req::Records => ("GET", "/me/records".into(), None, tok),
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
                        s.purchased = me.purchased;
                        s.me_loaded = true;
                    }
                    let car = me.car.clone().unwrap_or_else(|| Livery::default_for(&me.login));
                    let drv = driver_of(&car, &me.country);
                    self.car_saved = me.car;
                    self.car_draft = car;
                    self.car_form_rev += 1;
                    self.driver_saved = Some(drv.clone());
                    self.driver_draft = drv;
                    self.driver_form_rev += 1;
                    if me.purchased && !self.channel_override {
                        self.set_channel(&me.login);
                    }
                    if !me.purchased && self.view == View::Race {
                        self.view = View::Buy;
                        self.url_dirty = true;
                    }
                } else if let Some(s) = self.session.as_mut() {
                    // Server unreachable: fall back to the public channel rather than wait forever.
                    s.me_loaded = true;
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
            Req::PutDriver(_) => {
                if let (true, Ok(d)) = (ok, serde_json::from_str::<DriverRecord>(body)) {
                    self.driver_saved = Some(d.clone());
                    self.driver_status = "Saved. This is you on the grid next time you !join.".into();
                    self.car_draft.helmet_primary = d.helmet_primary.clone();
                    self.car_draft.helmet_secondary = d.helmet_secondary.clone();
                    if let Some(c) = self.car_saved.as_mut() {
                        c.helmet_primary = d.helmet_primary.clone();
                        c.helmet_secondary = d.helmet_secondary.clone();
                    }
                    if let Some(login) = self.session.as_ref().map(|s| s.login.clone()) {
                        let mut liv = self.livery_of(&login);
                        liv.helmet_primary = d.helmet_primary.clone();
                        liv.helmet_secondary = d.helmet_secondary.clone();
                        self.apply_car(CarRecord { login: login.clone(), display_name: login, livery: liv, country: d.country.clone() });
                    }
                } else {
                    if status == 401 {
                        self.sign_out(store);
                    }
                    self.driver_status = format!("Couldn't save: {}", api_msg());
                }
            }
            Req::History => match (ok, serde_json::from_str::<History>(body)) {
                (true, Ok(h)) => {
                    self.history = Some(h);
                    self.dash_error = None;
                }
                _ => self.dash_error = Some(api_msg()),
            },
            Req::Records => match (ok, serde_json::from_str::<Records>(body)) {
                (true, Ok(r)) => self.records = Some(r),
                _ => self.dash_error = Some(api_msg()),
            },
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

    /// Profile country we know for a login (empty if none).
    pub fn country_of(&self, login: &str) -> String {
        self.countries.get(login).cloned().unwrap_or_default()
    }

    fn apply_car(&mut self, c: CarRecord) {
        self.cars.insert(c.login.clone(), c.livery.clone());
        let country = Some(c.country.clone()).filter(|x| slipstream_core::country::is_code(x));
        if let Some(x) = &country {
            self.countries.insert(c.login.clone(), x.clone());
        }
        self.game.apply_profile(&c.login, c.livery, country.as_deref());
    }

    // ---- game ------------------------------------------------------------------------------------------------

    fn pump_game(&mut self) {
        for o in self.game.drain() {
            match o {
                Out::FetchCars(logins) => {
                    for l in logins {
                        if let Some(liv) = self.cars.get(&l).cloned() {
                            let country = self.countries.get(&l).cloned();
                            self.game.apply_profile(&l, liv, country.as_deref());
                        } else if !self.want_cars.contains(&l) {
                            self.want_cars.push(l);
                        }
                    }
                }
                Out::RaceFinished(rep) => {
                    let humans = rep.entries.iter().filter(|e| !e.bot).count();
                    let own = self.session.as_ref().is_some_and(|s| s.purchased && s.login == self.game.channel_login());
                    match own {
                        true if humans > 0 => {
                            self.post_status = "Saving results…".into();
                            self.pending.push(Req::PostResults(rep.race_id.clone(), Box::new(rep)));
                        }
                        true => self.post_status = "Bots-only race: nothing to save.".into(),
                        false => self.post_status = "Results are saved when the channel owner is signed in.".into(),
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
        let v = match v {
            View::Race if self.gated() => View::Buy,
            View::Buy if !self.gated() => View::Race,
            View::Dashboard if self.session.is_none() => View::Race,
            v => v,
        };
        if v == View::Leaderboard {
            self.pending.push(Req::Leaderboard);
        }
        if matches!(v, View::Car | View::Driver | View::Dashboard) && self.session.is_some() {
            self.pending.push(Req::Me);
        }
        if v == View::Dashboard {
            self.pending.push(Req::History);
            self.pending.push(Req::Records);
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
            "nav:driver" => self.set_view(View::Driver),
            "nav:dashboard" => self.set_view(View::Dashboard),
            "nav:buy" => self.set_view(View::Buy),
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
            "card:close" | "pov:close" => self.selected = None,
            "pov:cam" => {
                self.pov_cam = match self.pov_cam {
                    crate::pov::CamMode::Onboard => crate::pov::CamMode::Chase,
                    crate::pov::CamMode::Chase => crate::pov::CamMode::Onboard,
                }
            }
            "pov:next" => self.step_selected(1),
            "pov:prev" => self.step_selected(-1),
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
            "drv:save" => match self.driver_draft.clone().validate() {
                Ok(d) if self.session.is_some() => {
                    self.driver_status = "Saving…".into();
                    self.pending.push(Req::PutDriver(d));
                }
                Ok(_) => self.driver_status = "Sign in with Twitch to save your driver.".into(),
                Err(e) => self.driver_status = e,
            },
            "drv:reset" => {
                let login = self.session.as_ref().map_or("you".to_string(), |s| s.login.clone());
                self.driver_draft = self.driver_saved.clone().unwrap_or_else(|| driver_of(&Livery::default_for(&login), ""));
                self.driver_status.clear();
                self.driver_form_rev += 1;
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
                } else if let Some(c) = a.strip_prefix("country:") {
                    if slipstream_core::country::is_code(c) {
                        self.driver_draft.country = c.to_string();
                        self.driver_form_rev += 1;
                    }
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
            "helmet_primary" => self.driver_draft.helmet_primary = v,
            "helmet_secondary" => self.driver_draft.helmet_secondary = v,
            "country_q" => self.country_q = value.to_string(),
            "number" => {
                if let Ok(n) = v.parse::<u8>() {
                    d.number = n.clamp(1, 99);
                }
            }
            _ => {}
        }
    }
}

/// The driver half of a profile from a livery and a country (random-free: empty country falls back in the view).
pub fn driver_of(l: &Livery, country: &str) -> DriverRecord {
    DriverRecord { helmet_primary: l.helmet_primary.clone(), helmet_secondary: l.helmet_secondary.clone(), country: country.to_ascii_uppercase() }
}

/// The car-draft livery wearing the driver-draft helmet (My Driver preview).
pub fn driver_livery(app: &App) -> Livery {
    Livery { helmet_primary: app.driver_draft.helmet_primary.clone(), helmet_secondary: app.driver_draft.helmet_secondary.clone(), ..app.car_draft.clone() }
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
