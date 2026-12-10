//! The chat-race flow: lobby (manual countdown), optional qualifying heats, the race, results, Auto mode.
//! Platform-agnostic: the shell feeds it real time (`tick`), chat messages and the streamer's button presses, and
//! drains [`Out`] messages (fetch these cars, post these results).

use crate::api::{RaceReport, ReportEntry};
use crate::auto_mode::{AutoAction, AutoMode, AutoPhase};
use crate::chat::{normalize_channel, ChatMessage, Command, RateLimiter, DEFAULT_CHANNEL};
use crate::livery::Livery;
use crate::rng::Rng;
use crate::sim::*;
use std::collections::HashMap;

pub const COUNTDOWN_DEFAULT: u32 = 60;
pub const COUNTDOWN_MIN: u32 = 15;
pub const COUNTDOWN_MAX: u32 = 300;
pub const COUNTDOWN_STEP: u32 = 15;
/// Real seconds on the heat card before the next heat starts by itself.
pub const HEAT_CARD_S: f64 = 10.0;
/// Real seconds after the flag before the results screen.
pub const AFTER_FLAG_MS: f64 = 2500.0;
pub const BOT_NAMES: [&str; 24] = [
    "Ada", "Bolt", "Cruz", "Dash", "Echo", "Flux", "Gale", "Hawk", "Iris", "Jett", "Kite", "Lux", "Moss", "Nova", "Onyx", "Pike",
    "Quill", "Rex", "Sky", "Tusk", "Uma", "Vex", "Wren", "Zed",
];

pub fn bot_name(i: usize) -> String {
    BOT_NAMES.get(i).map(|s| s.to_string()).unwrap_or_else(|| format!("Bot{}", i + 1))
}

#[derive(Clone, Debug, PartialEq)]
pub struct TrackMeta {
    pub id: String,
    pub name: String,
    pub lap_m: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Idle,
    Lobby,
    Race,
    HeatCard,
    Results,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    Race,
    Quali,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Settings {
    pub channel: String,
    pub countdown_s: u32,
    /// Fill the field to 24 with bots at race start.
    pub fill_on: bool,
    pub auto_on: bool,
    /// Extra speed multiplier on top of SIM_SPEED (testing only; 1 = normal).
    pub speed: f64,
    /// Fixed lap count (None = default for the track).
    pub laps: Option<u32>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { channel: DEFAULT_CHANNEL.into(), countdown_s: COUNTDOWN_DEFAULT, fill_on: true, auto_on: false, speed: 1.0, laps: None }
    }
}

/// Messages for the platform shell.
#[derive(Clone, Debug, PartialEq)]
pub enum Out {
    /// Look these logins up (`GET /cars`) and call [`Game::apply_livery`].
    FetchCars(Vec<String>),
    /// A main race finished: post it (`POST /results`) if the broadcaster is signed in.
    RaceFinished(RaceReport),
    /// The lobby picked a new track.
    TrackChanged(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Callout {
    pub text: String,
    pub kind: CalloutKind,
    pub at_ms: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CalloutKind {
    Stage,
    Event,
    Weather,
    Winner,
}

#[derive(Clone, Debug, PartialEq)]
pub struct QualiRow {
    pub id: String,
    pub name: String,
    pub livery: Livery,
    pub best: Option<f64>,
    pub ranked: bool,
    pub pos: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FinalResults {
    pub track_name: String,
    pub rows: Vec<RaceResult>,
    pub liveries: Vec<Livery>,
    /// "No race" notice instead of a race (fewer than 2 qualifiers).
    pub no_race: Option<String>,
    pub sole: Option<QualiRow>,
}

pub struct Game {
    pub phase: Phase,
    pub stage: Stage,
    pub settings: Settings,
    rng: Rng,
    pub entrants: Vec<Entrant>,
    tracks: Vec<TrackMeta>,
    pub track: Option<TrackMeta>,
    last_track: Option<String>,
    pub laps: u32,
    pub lap_time: f64,
    pub countdown_running: bool,
    pub countdown_left_ms: f64,
    pub notice: String,
    pub sim: Option<RaceSim>,
    ev_idx: usize,
    over_seen_ms: Option<f64>,
    pub heats: Vec<Vec<Entrant>>,
    pub heat_idx: usize,
    quali_best: HashMap<String, Option<f64>>,
    pub heat_left_s: f64,
    pub auto: AutoMode,
    auto_acc_ms: f64,
    limiter: RateLimiter,
    outbox: Vec<Out>,
    pub results: Option<FinalResults>,
    pub callouts: Vec<Callout>,
    now_ms: f64,
    last_tick_ms: Option<f64>,
    race_counter: u32,
    /// Countries typed with `!join <country>` in this lobby (they beat the saved profile).
    chat_country: HashMap<String, String>,
}

impl Game {
    pub fn new(seed: u32, tracks: Vec<TrackMeta>, settings: Settings) -> Game {
        let auto = AutoMode::new(settings.auto_on);
        Game {
            phase: Phase::Idle,
            stage: Stage::Race,
            settings,
            rng: Rng::new(seed),
            entrants: vec![],
            tracks,
            track: None,
            last_track: None,
            laps: 0,
            lap_time: 90.0,
            countdown_running: false,
            countdown_left_ms: 0.0,
            notice: String::new(),
            sim: None,
            ev_idx: 0,
            over_seen_ms: None,
            heats: vec![],
            heat_idx: 0,
            quali_best: HashMap::new(),
            heat_left_s: 0.0,
            auto,
            auto_acc_ms: 0.0,
            limiter: RateLimiter::default(),
            outbox: vec![],
            results: None,
            callouts: vec![],
            now_ms: 0.0,
            last_tick_ms: None,
            race_counter: 0,
            chat_country: HashMap::new(),
        }
    }

    pub fn drain(&mut self) -> Vec<Out> {
        std::mem::take(&mut self.outbox)
    }

    /// The Twitch channel this game listens to (lower-case login).
    pub fn channel_login(&self) -> String {
        normalize_channel(&self.settings.channel).unwrap_or_else(|| DEFAULT_CHANNEL.into())
    }

    pub fn entrant(&self, id: &str) -> Option<&Entrant> {
        self.entrants.iter().find(|e| e.id == id)
    }

    fn min_to_start(&self) -> usize {
        if self.settings.fill_on { 0 } else { 2 }
    }

    pub fn can_start(&self) -> bool {
        self.phase == Phase::Lobby && self.entrants.len() >= self.min_to_start().max(if self.settings.fill_on { 0 } else { 2 }) && self.track.is_some()
    }

    fn callout(&mut self, kind: CalloutKind, text: String) {
        self.callouts.push(Callout { text, kind, at_ms: self.now_ms });
        if self.callouts.len() > 30 {
            self.callouts.remove(0);
        }
    }

    // ---- lobby ------------------------------------------------------------------------------------------------

    /// Open a fresh lobby on a new track (not the last one).
    pub fn open_lobby(&mut self) {
        if self.phase == Phase::Race {
            return;
        }
        self.phase = Phase::Lobby;
        self.stage = Stage::Race;
        self.entrants.clear();
        self.notice.clear();
        self.countdown_running = false;
        self.countdown_left_ms = 0.0;
        self.limiter.reset();
        self.sim = None;
        self.results = None;
        self.heats.clear();
        self.callouts.clear();
        self.chat_country.clear();
        self.pick_track();
    }

    fn pick_track(&mut self) {
        if self.tracks.is_empty() {
            self.track = None;
            return;
        }
        let avoid = self.track.as_ref().map(|t| t.id.clone()).or(self.last_track.clone());
        let mut t;
        let mut guard = 0;
        loop {
            t = self.tracks[self.rng.below(self.tracks.len())].clone();
            guard += 1;
            if self.tracks.len() == 1 || Some(&t.id) != avoid.as_ref() || guard > 50 {
                break;
            }
        }
        self.lap_time = typical_lap_time(t.lap_m);
        self.laps = self.settings.laps.unwrap_or_else(|| default_laps(self.lap_time));
        self.outbox.push(Out::TrackChanged(t.id.clone()));
        self.last_track = Some(t.id.clone());
        self.track = Some(t);
    }

    /// "New track" in the lobby: pick another circuit, keep everyone who joined.
    pub fn reroll_track(&mut self) {
        if self.phase == Phase::Lobby && !self.countdown_running {
            self.pick_track();
        }
    }

    /// Choose a specific track for the open lobby.
    pub fn set_track(&mut self, id: &str) -> bool {
        if self.phase != Phase::Lobby {
            return false;
        }
        let Some(t) = self.tracks.iter().find(|t| t.id == id).cloned() else { return false };
        self.lap_time = typical_lap_time(t.lap_m);
        self.laps = self.settings.laps.unwrap_or_else(|| default_laps(self.lap_time));
        self.outbox.push(Out::TrackChanged(t.id.clone()));
        self.last_track = Some(t.id.clone());
        self.track = Some(t);
        true
    }

    /// A viewer (or bot) joins the open lobby.
    pub fn join(&mut self, login: &str, name: &str, bot: bool) -> bool {
        self.join_as(login, name, bot, None)
    }

    /// Join with an optional country typed in chat (`!join USA`). Country precedence: the chat choice for this race,
    /// else the saved profile country (applied when the profile arrives, [`Game::apply_profile`]), else random.
    pub fn join_as(&mut self, login: &str, name: &str, bot: bool, chat_country: Option<&str>) -> bool {
        if self.phase != Phase::Lobby || self.entrants.len() >= MAX_ENTRANTS || self.entrants.iter().any(|e| e.id == login) {
            return false;
        }
        let random = crate::country::random_from(self.rng.next_f64());
        let country = crate::country::resolve(chat_country, None, random);
        if let Some(c) = chat_country {
            self.chat_country.insert(login.to_string(), c.to_string());
        }
        self.entrants.push(Entrant { id: login.into(), name: if name.is_empty() { login.into() } else { name.into() }, livery: Livery::default_for(login), bot, country });
        if !bot {
            self.outbox.push(Out::FetchCars(vec![login.into()]));
        }
        true
    }

    /// Saved car from the API for a joined viewer (also updates a running race).
    pub fn apply_livery(&mut self, login: &str, livery: Livery) {
        self.apply_profile(login, livery, None);
    }

    /// Saved profile from the API (`GET /cars`): livery, and the profile country unless chat chose one for this race.
    pub fn apply_profile(&mut self, login: &str, livery: Livery, profile_country: Option<&str>) {
        let chat = self.chat_country.get(login).cloned();
        let country = profile_country.filter(|c| crate::country::is_code(c)).map(|c| crate::country::resolve(chat.as_deref(), Some(c), c));
        let set = |e: &mut Entrant| {
            e.livery = livery.clone();
            if let Some(c) = &country {
                e.country = c.clone();
            }
        };
        self.entrants.iter_mut().filter(|e| e.id == login).for_each(set);
        for h in self.heats.iter_mut() {
            h.iter_mut().filter(|e| e.id == login).for_each(set);
        }
        if let Some(s) = self.sim.as_mut() {
            if let Some(i) = s.car_index(login) {
                s.cars[i].livery = livery.clone();
                if let Some(c) = &country {
                    s.cars[i].country = c.clone();
                }
            }
        }
    }

    /// "Add bots": up to the next multiple of 24 (max 480).
    pub fn add_bots(&mut self) -> usize {
        let target = bot_fill_target(self.entrants.len());
        self.fill_bots(target)
    }

    fn fill_bots(&mut self, target: usize) -> usize {
        let before = self.entrants.len();
        let mut i = 0;
        while self.entrants.len() < target && i < MAX_ENTRANTS * 2 {
            let n = bot_name(i);
            let id = format!("bot-{}", n.to_lowercase());
            if self.entrant(&id).is_none() {
                self.join(&id, &n, true);
            }
            i += 1;
        }
        self.entrants.len() - before
    }

    pub fn set_countdown(&mut self, delta_steps: i32) {
        let v = self.settings.countdown_s as i64 + delta_steps as i64 * COUNTDOWN_STEP as i64;
        self.settings.countdown_s = v.clamp(COUNTDOWN_MIN as i64, COUNTDOWN_MAX as i64) as u32;
    }

    pub fn set_fill(&mut self, on: bool) {
        self.settings.fill_on = on;
    }

    pub fn set_auto(&mut self, on: bool) {
        self.settings.auto_on = on;
        let phase = match self.phase {
            Phase::Lobby => AutoPhase::Lobby { countdown_running: self.countdown_running },
            Phase::Results => AutoPhase::Results,
            Phase::Idle => AutoPhase::Idle,
            _ => AutoPhase::Other,
        };
        if let Some(AutoAction::StartCountdown) = self.auto.set_enabled(on, phase) {
            self.start_countdown();
        }
        self.auto_acc_ms = 0.0;
    }

    pub fn start_countdown(&mut self) {
        if self.phase != Phase::Lobby || self.countdown_running {
            return;
        }
        self.countdown_running = true;
        self.countdown_left_ms = self.settings.countdown_s as f64 * 1000.0;
        self.notice.clear();
    }

    pub fn cancel_countdown(&mut self) {
        if !self.countdown_running {
            return;
        }
        self.countdown_running = false;
        self.countdown_left_ms = 0.0;
        self.notice = "Countdown cancelled. Viewers can keep joining.".into();
    }

    fn countdown_done(&mut self) {
        self.countdown_running = false;
        self.countdown_left_ms = 0.0;
        if self.entrants.len() >= self.min_to_start() {
            self.start_race();
        } else {
            self.notice = "Countdown ended, but fewer than 2 drivers joined. The lobby stays open.".into();
        }
    }

    /// Lights out now (the "Start race" button, or the countdown reaching zero).
    pub fn start_race(&mut self) -> bool {
        if self.phase != Phase::Lobby || self.entrants.len() < self.min_to_start() || self.track.is_none() {
            return false;
        }
        self.countdown_running = false;
        let mut pending = vec![];
        if self.settings.fill_on && self.entrants.len() < RACE_FIELD {
            let added = self.fill_bots(RACE_FIELD);
            if added > 0 {
                pending.push(format!("{added} bot{} join{} the grid", if added == 1 { "" } else { "s" }, if added == 1 { "s" } else { "" }));
            }
        }
        if self.entrants.len() < 2 {
            self.notice = "A race needs at least 2 drivers.".into();
            return false;
        }
        let entrants = self.entrants.clone();
        if entrants.len() > RACE_FIELD {
            self.heats = assign_heats(&entrants, &mut self.rng, RACE_FIELD);
            self.heat_idx = 0;
            self.quali_best.clear();
            self.stage = Stage::Quali;
            for p in pending {
                self.callout(CalloutKind::Stage, p);
            }
            self.start_heat();
            return true;
        }
        self.stage = Stage::Race;
        self.launch(entrants, self.laps, false, false);
        for p in pending {
            self.callout(CalloutKind::Stage, p);
        }
        true
    }

    fn launch(&mut self, entrants: Vec<Entrant>, laps: u32, qualifying: bool, grid_order: bool) {
        let lap_m = self.track.as_ref().map(|t| t.lap_m).unwrap_or(5000.0);
        let seed = self.rng.seed();
        self.sim = Some(RaceSim::new(SimConfig { entrants, lap_m, laps, seed, lap_time: Some(self.lap_time), qualifying, grid_order }));
        self.ev_idx = 0;
        self.over_seen_ms = None;
        self.phase = Phase::Race;
        self.notice.clear();
    }

    fn start_heat(&mut self) {
        let heat = self.heats[self.heat_idx].clone();
        self.stage = Stage::Quali;
        self.launch(heat, HEAT_LAPS, true, false);
        let t = format!("Qualifying Heat {} of {} · chat commands are off", self.heat_idx + 1, self.heats.len());
        self.callout(CalloutKind::Stage, t);
    }

    fn record_heat(&mut self) {
        let Some(sim) = &self.sim else { return };
        for c in &sim.cars {
            let best = (c.best_lap_t > 0.0 && !c.lap_times.is_empty()).then_some(c.best_lap_t);
            let prev = self.quali_best.get(&c.id).copied().flatten();
            match (best, prev) {
                (Some(b), Some(p)) if b < p => {
                    self.quali_best.insert(c.id.clone(), Some(b));
                }
                (Some(b), None) => {
                    self.quali_best.insert(c.id.clone(), Some(b));
                }
                _ => {
                    self.quali_best.entry(c.id.clone()).or_insert(None);
                }
            }
        }
    }

    /// Overall qualifying table so far (drivers who have run).
    pub fn quali_table(&self) -> Vec<QualiRow> {
        let ran: Vec<(String, Option<f64>)> = self.entrants.iter().filter(|e| self.quali_best.contains_key(&e.id)).map(|e| (e.id.clone(), self.quali_best[&e.id])).collect();
        quali_order(&ran)
            .into_iter()
            .enumerate()
            .map(|(i, q)| {
                let e = self.entrant(&q.id).cloned().unwrap();
                QualiRow { id: q.id, name: e.name, livery: e.livery, best: q.best, ranked: q.ranked, pos: i + 1 }
            })
            .collect()
    }

    pub fn last_heat(&self) -> bool {
        self.heat_idx + 1 >= self.heats.len()
    }

    /// Heat card button / its 10 s timer.
    pub fn next_from_heat_card(&mut self) {
        if self.phase != Phase::HeatCard {
            return;
        }
        if !self.last_heat() {
            self.heat_idx += 1;
            self.start_heat();
            return;
        }
        self.start_main_race();
    }

    fn start_main_race(&mut self) {
        let table: Vec<QualiEntry> = self.quali_table().into_iter().map(|r| QualiEntry { id: r.id, best: r.best, ranked: r.ranked }).collect();
        let adv = advancers(&table, RACE_FIELD);
        if adv.len() < 2 {
            let sole = adv.first().and_then(|a| self.quali_table().into_iter().find(|r| r.id == a.id));
            let text = match &sole {
                Some(s) => format!("{} is the only driver to set a qualifying lap. A race needs at least 2, so there is no race today.", s.name),
                None => "No driver set a qualifying lap, so there is no race today.".into(),
            };
            self.sim = None;
            self.stage = Stage::Race;
            self.results = Some(FinalResults { track_name: self.track_name(), rows: vec![], liveries: vec![], no_race: Some(text), sole });
            self.enter_results();
            return;
        }
        let field: Vec<Entrant> = adv.iter().filter_map(|a| self.entrant(&a.id).cloned()).collect();
        self.stage = Stage::Race;
        let n = field.len();
        self.launch(field, self.laps, false, true);
        self.callout(CalloutKind::Stage, format!("Top {n} advance! The race is on"));
    }

    pub fn track_name(&self) -> String {
        self.track.as_ref().map(|t| t.name.clone()).unwrap_or_default()
    }

    fn enter_results(&mut self) {
        self.phase = Phase::Results;
        self.auto.on_results();
        self.auto_acc_ms = 0.0;
    }

    fn finish_main_race(&mut self) {
        let Some(sim) = &self.sim else { return };
        let rows = sim.results();
        let liveries = rows.iter().map(|r| sim.cars[r.car].livery.clone()).collect();
        self.race_counter += 1;
        let race_id = format!("r{:08x}-{:08x}-{}", self.rng.seed(), self.rng.seed(), self.race_counter);
        let report = RaceReport {
            race_id,
            track_id: self.track.as_ref().map(|t| t.id.clone()).unwrap_or_default(),
            track_name: self.track_name(),
            laps: sim.laps,
            entries: rows
                .iter()
                .map(|r| ReportEntry {
                    login: r.id.clone(),
                    name: r.name.clone(),
                    pos: r.pos as u32,
                    finished: r.finished,
                    out: r.out,
                    bot: r.bot,
                    best_lap_s: r.best,
                    grid: Some(r.car as u32 + 1),
                    country: Some(r.country.clone()),
                })
                .collect(),
            channel: Some(self.channel_login()),
        };
        self.results = Some(FinalResults { track_name: self.track_name(), rows, liveries, no_race: None, sole: None });
        self.outbox.push(Out::RaceFinished(report));
        self.enter_results();
    }

    /// Results screen "New lobby" / Auto mode.
    pub fn new_lobby(&mut self) {
        self.auto.reset();
        self.sim = None;
        self.phase = Phase::Idle;
        self.open_lobby();
    }

    pub fn skip_auto(&mut self) {
        if let Some(AutoAction::NewLobby) = self.auto.skip_results() {
            self.auto_next_lobby();
        }
    }

    fn auto_next_lobby(&mut self) {
        if !self.auto.enabled {
            return;
        }
        self.sim = None;
        self.phase = Phase::Idle;
        self.open_lobby();
        self.start_countdown();
    }

    /// End the game (back to idle).
    pub fn end(&mut self) {
        self.auto.reset();
        self.sim = None;
        self.phase = Phase::Idle;
        self.countdown_running = false;
    }

    // ---- chat --------------------------------------------------------------------------------------------------

    pub fn on_chat(&mut self, m: &ChatMessage, now_ms: f64) {
        let Some(cmd) = crate::chat::parse_any_command(&m.text) else { return };
        if cmd.hidden() {
            if self.phase != Phase::Race {
                return;
            }
            if cmd == Command::Boost && !self.limiter.ready(&m.login, Command::Boost, now_ms) {
                return;
            }
            let Some(sim) = self.sim.as_mut() else { return };
            let r = sim.command(&m.login, cmd);
            if cmd == Command::Boost && r == CmdResult::Boost {
                self.limiter.record(&m.login, Command::Boost, now_ms);
            }
            return;
        }
        if !self.limiter.allow(&m.login, cmd, now_ms) {
            return;
        }
        if cmd == Command::Join {
            let c = crate::chat::join_country(&m.text);
            self.join_as(&m.login, &m.name, false, c);
            return;
        }
        if self.phase == Phase::Race {
            if let Some(sim) = self.sim.as_mut() {
                sim.command(&m.login, cmd);
            }
        }
    }

    // ---- time --------------------------------------------------------------------------------------------------

    /// Advance with the real clock (milliseconds, monotonic).
    pub fn tick(&mut self, now_ms: f64) {
        let dt = match self.last_tick_ms {
            Some(prev) => (now_ms - prev).clamp(0.0, 250.0),
            None => 0.0,
        };
        self.last_tick_ms = Some(now_ms);
        self.now_ms = now_ms;
        self.advance(dt);
    }

    /// Advance by `dt_ms` of real time.
    pub fn advance(&mut self, dt_ms: f64) {
        match self.phase {
            Phase::Lobby => {
                if self.countdown_running {
                    self.countdown_left_ms -= dt_ms;
                    if self.countdown_left_ms <= 0.0 {
                        self.countdown_done();
                    }
                }
            }
            Phase::Race => self.advance_race(dt_ms),
            Phase::HeatCard => {
                self.heat_left_s -= dt_ms / 1000.0;
                if self.heat_left_s <= 0.0 {
                    self.next_from_heat_card();
                }
            }
            Phase::Results => {
                if self.auto.pending() {
                    self.auto_acc_ms += dt_ms;
                    while self.auto_acc_ms >= 1000.0 {
                        self.auto_acc_ms -= 1000.0;
                        if let Some(AutoAction::NewLobby) = self.auto.tick_results() {
                            self.auto_next_lobby();
                            break;
                        }
                    }
                }
            }
            Phase::Idle => {}
        }
    }

    fn advance_race(&mut self, dt_ms: f64) {
        let speed = self.settings.speed.clamp(0.25, 64.0);
        let Some(sim) = self.sim.as_mut() else { return };
        if !sim.over {
            sim.step(dt_ms / 1000.0 * SIM_SPEED * speed);
        }
        let new: Vec<Event> = sim.events[self.ev_idx..].to_vec();
        self.ev_idx = sim.events.len();
        let over = sim.over;
        for e in new {
            let kind = match e.kind {
                EventKind::Weather | EventKind::Forecast => CalloutKind::Weather,
                EventKind::Winner => CalloutKind::Winner,
                _ => CalloutKind::Event,
            };
            if !matches!(e.kind, EventKind::Wide | EventKind::Lockup | EventKind::PitCall) {
                self.callout(kind, e.text);
            }
        }
        if over {
            let seen = *self.over_seen_ms.get_or_insert(0.0);
            let seen = seen + dt_ms;
            self.over_seen_ms = Some(seen);
            if seen > AFTER_FLAG_MS / speed.max(1.0) {
                self.over_seen_ms = None;
                if self.stage == Stage::Quali {
                    self.record_heat();
                    self.phase = Phase::HeatCard;
                    self.heat_left_s = HEAT_CARD_S;
                } else {
                    self.finish_main_race();
                }
            }
        }
    }

    /// Recent callouts (newest last) not older than `max_age_ms`.
    pub fn recent_callouts(&self, max_age_ms: f64) -> Vec<&Callout> {
        self.callouts.iter().filter(|c| self.now_ms - c.at_ms <= max_age_ms).collect()
    }
}

#[cfg(test)]
#[path = "game_tests.rs"]
mod tests;
