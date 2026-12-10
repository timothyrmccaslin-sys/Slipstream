//! The race simulation: pure, deterministic for a given seed. Everything is in race seconds; the game advances it
//! at [`SIM_SPEED`]x real time, so pit loss, mistakes, weather timing and gaps all stay realistic race time.

use crate::livery::Livery;
use crate::rng::Rng;

pub const SIM_SPEED: f64 = 8.0;
/// Safety ceiling on joins (20 full heats of 24).
pub const MAX_ENTRANTS: usize = 480;
/// More than this many joined: qualifying heats decide who races.
pub const RACE_FIELD: usize = 24;
pub const HEAT_LAPS: u32 = 5;
/// Default race length on screen (seconds).
pub const TARGET_SCREEN_S: f64 = 240.0;
pub const MIN_LAPS: u32 = 3;
pub const MAX_LAPS: u32 = 80;
/// The forecast appears this many leader laps ahead.
pub const WEATHER_WARN_LAPS: u32 = 3;
/// Hard minimum warning: two full leader laps between notice and change.
pub const WEATHER_MIN_WARN: u32 = 2;

pub const BOOST_SPEED: f64 = 1.5;
pub const BOOST_REAL_S: f64 = 2.0;
pub const BOOST_RACE_S: f64 = BOOST_REAL_S * SIM_SPEED;
pub const OVERTAKE_SPEED: f64 = 1.3;
pub const HIDDEN_WEAR: f64 = 1.3;
pub const HIDDEN_RISK: f64 = 1.2;

pub const BASE_MISTAKE_PER_S: f64 = 0.00018;
const WET_TRACK_RISK: [f64; 3] = [1.0, 1.2, 1.5];

/// House driver: pit when the card's wear gauge shows this much.
pub const HOUSE_WEAR_PIT_PCT: u32 = 60;
/// House driver boost cooldown: once a minute of real time, i.e. 60 x SIM_SPEED race seconds.
pub const HOUSE_BOOST_COOLDOWN_RACE_S: f64 = 60.0 * SIM_SPEED;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Weather {
    Dry,
    Damp,
    Wet,
}

impl Weather {
    fn i(self) -> usize {
        self as usize
    }
    pub fn name(self) -> &'static str {
        match self {
            Weather::Dry => "dry",
            Weather::Damp => "damp",
            Weather::Wet => "wet",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tyre {
    /// The one dry slick.
    Medium,
    Intermediate,
    Wet,
}

impl Tyre {
    pub fn label(self) -> &'static str {
        match self {
            Tyre::Medium => "slicks",
            Tyre::Intermediate => "inters",
            Tyre::Wet => "wets",
        }
    }
    pub fn letter(self) -> &'static str {
        match self {
            Tyre::Medium => "M",
            Tyre::Intermediate => "I",
            Tyre::Wet => "W",
        }
    }
    fn i(self) -> usize {
        self as usize
    }
}

/// Viewers never choose: a pit stop fits the best tyre for the weather at that moment.
pub fn best_tyre(w: Weather) -> Tyre {
    match w {
        Weather::Wet => Tyre::Wet,
        Weather::Damp => Tyre::Intermediate,
        Weather::Dry => Tyre::Medium,
    }
}

const PACE: [[f64; 3]; 3] = [[1.0, 1.05, 1.14], [1.05, 1.0, 1.04], [1.1, 1.03, 1.0]];
const RISK: [[f64; 3]; 3] = [[1.0, 2.2, 4.5], [1.6, 1.0, 1.6], [2.2, 1.3, 1.0]];
const WEAR: [[f64; 3]; 3] = [[1.0, 1.3, 1.3], [2.4, 1.0, 1.2], [3.2, 1.5, 1.0]];
pub fn tyre_pace(t: Tyre, w: Weather) -> f64 {
    PACE[t.i()][w.i()]
}
pub fn tyre_risk(t: Tyre, w: Weather) -> f64 {
    RISK[t.i()][w.i()]
}
pub fn tyre_wear_rate(t: Tyre, w: Weather) -> f64 {
    WEAR[t.i()][w.i()]
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Save,
    Normal,
    Push,
}

impl Mode {
    pub fn pace(self) -> f64 {
        match self {
            Mode::Save => 1.01,
            Mode::Normal => 1.0,
            Mode::Push => 0.992,
        }
    }
    pub fn wear(self) -> f64 {
        match self {
            Mode::Save => 0.55,
            Mode::Normal => 1.0,
            Mode::Push => 1.7,
        }
    }
    pub fn risk(self) -> f64 {
        match self {
            Mode::Save => 0.5,
            Mode::Normal => 1.0,
            Mode::Push => 1.8,
        }
    }
    fn up(self) -> Mode {
        match self {
            Mode::Save => Mode::Normal,
            _ => Mode::Push,
        }
    }
    fn down(self) -> Mode {
        match self {
            Mode::Push => Mode::Normal,
            _ => Mode::Save,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Mode::Save => "save",
            Mode::Normal => "normal",
            Mode::Push => "push",
        }
    }
}

pub fn wear_risk_factor(wear: f64) -> f64 {
    1.0 + 12.0 * (wear - 0.7).max(0.0)
}
pub fn grip_penalty(wear: f64) -> f64 {
    1.0 + 0.14 * wear.min(1.2).max(0.0).powf(1.6)
}
/// The wear % exactly as the driver card shows it.
pub fn displayed_wear(wear: f64) -> u32 {
    ((wear * 100.0).round().max(0.0) as u32).min(100)
}

/// Typical race lap from circuit length: 160-225 km/h average, so a 5 km lap is about 90 s.
pub fn typical_lap_time(lap_m: f64) -> f64 {
    let km = lap_m / 1000.0;
    let kmh = (150.0 + 12.0 * km).clamp(160.0, 225.0);
    lap_m / (kmh / 3.6)
}

/// Default laps: about TARGET_SCREEN_S on screen at SIM_SPEED.
pub fn default_laps(lap_time_s: f64) -> u32 {
    ((TARGET_SCREEN_S * SIM_SPEED / lap_time_s).round() as u32).clamp(MIN_LAPS, MAX_LAPS)
}

pub fn screen_seconds(laps: u32, lap_time_s: f64) -> f64 {
    laps as f64 * lap_time_s / SIM_SPEED
}

/// First three letters of a name, upper case, no spaces (the circle on the cards).
pub fn circle_letters(name: &str) -> String {
    name.chars().filter(|c| !c.is_whitespace()).flat_map(|c| c.to_uppercase()).take(3).collect()
}

#[derive(Clone, Debug, PartialEq)]
pub struct WeatherChange {
    pub lap: u32,
    pub to: Weather,
    pub announce_lap: i64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WeatherPlan {
    pub start: Weather,
    pub changes: Vec<WeatherChange>,
}

/// Leader-lap numbers at which the track changes, one step at a time, each announced at least
/// WEATHER_MIN_WARN full leader laps ahead, never too near the start or the flag.
pub fn plan_weather(rng: &mut Rng, laps: u32) -> WeatherPlan {
    let first = WEATHER_WARN_LAPS + 2;
    let last = laps as i64 - 2;
    let r = rng.next_f64();
    let mut state = if r < 0.62 { 0 } else if r < 0.88 { 1 } else { 2 };
    let w = |i: usize| [Weather::Dry, Weather::Damp, Weather::Wet][i];
    let mut plan = WeatherPlan { start: w(state), changes: vec![] };
    if last < first as i64 {
        return plan;
    }
    let span = ((last - first as i64) / 2 + 1).max(1) as f64;
    let mut lap = first as i64 + (rng.next_f64() * span).floor() as i64;
    let want = if rng.next_f64() < 0.75 { if rng.next_f64() < 0.45 { 2 } else { 1 } } else { 0 };
    while plan.changes.len() < want && lap <= last {
        let to = match state {
            0 | 2 => 1,
            _ => {
                if rng.next_f64() < 0.55 { 2 } else { 0 }
            }
        };
        plan.changes.push(WeatherChange { lap: lap as u32, to: w(to), announce_lap: lap - WEATHER_WARN_LAPS as i64 });
        state = to;
        lap += 4 + (rng.next_f64() * 5.0).floor() as i64;
    }
    plan
}

/// "Rain in 3 laps" / "Rain next lap".
pub fn forecast_text(from: Weather, to: Weather, laps_ahead: u32) -> String {
    let what = match to {
        Weather::Wet => "Heavy rain",
        Weather::Damp => {
            if from == Weather::Wet { "Track easing" } else { "Rain" }
        }
        Weather::Dry => "Track drying",
    };
    if laps_ahead <= 1 { format!("{what} next lap") } else { format!("{what} in {laps_ahead} laps") }
}

/// Fewest heats of at most `field`, as equal as possible (largest first).
pub fn heat_sizes(n: usize, field: usize) -> Vec<usize> {
    if n <= field {
        return if n > 0 { vec![n] } else { vec![] };
    }
    let heats = n.div_ceil(field);
    let (base, extra) = (n / heats, n % heats);
    (0..heats).map(|i| base + usize::from(i < extra)).collect()
}

/// Shuffle into heats of [`heat_sizes`].
pub fn assign_heats<T: Clone>(drivers: &[T], rng: &mut Rng, field: usize) -> Vec<Vec<T>> {
    let mut pool = drivers.to_vec();
    rng.shuffle(&mut pool);
    let mut out = vec![];
    let mut k = 0;
    for size in heat_sizes(pool.len(), field) {
        out.push(pool[k..k + size].to_vec());
        k += size;
    }
    out
}

#[derive(Clone, Debug, PartialEq)]
pub struct QualiEntry {
    pub id: String,
    pub best: Option<f64>,
    pub ranked: bool,
}

/// Overall qualifying order: best single lap; no lap = unranked, last; ties keep input order.
pub fn quali_order(entries: &[(String, Option<f64>)]) -> Vec<QualiEntry> {
    let valid = |b: &Option<f64>| matches!(b, Some(x) if x.is_finite() && *x > 0.0);
    let mut ranked: Vec<&(String, Option<f64>)> = entries.iter().filter(|e| valid(&e.1)).collect();
    ranked.sort_by(|a, b| a.1.unwrap().partial_cmp(&b.1.unwrap()).unwrap());
    let mut out: Vec<QualiEntry> = ranked.into_iter().map(|e| QualiEntry { id: e.0.clone(), best: e.1, ranked: true }).collect();
    out.extend(entries.iter().filter(|e| !valid(&e.1)).map(|e| QualiEntry { id: e.0.clone(), best: None, ranked: false }));
    out
}

/// Main-race field after qualifying: ranked drivers in order, at most `field`.
pub fn advancers(table: &[QualiEntry], field: usize) -> Vec<QualiEntry> {
    table.iter().filter(|e| e.ranked).take(field).cloned().collect()
}

/// "Add bots" target: next multiple of 24 strictly above n, capped at the ceiling.
pub fn bot_fill_target(n: usize) -> usize {
    ((n / RACE_FIELD + 1) * RACE_FIELD).min(MAX_ENTRANTS)
}

/// Bots needed at race start to fill the field to 24.
pub fn bots_to_fill(n: usize) -> usize {
    RACE_FIELD.saturating_sub(n)
}

#[derive(Clone, Debug, PartialEq)]
pub struct Entrant {
    pub id: String,
    pub name: String,
    pub livery: Livery,
    pub bot: bool,
    pub house: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PitPhase {
    In,
    Stop,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pit {
    pub phase: PitPhase,
    pub left: f64,
    pub stop: f64,
    pub tyre: Tyre,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Penalty {
    left: f64,
    mult: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MistakeKind {
    Lockup,
    Wide,
    Spin,
    Out,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct OvertakeRun {
    pub target: usize,
    pub start_d: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LapRecord {
    pub lap: u32,
    pub t: f64,
    pub dur: f64,
}

#[derive(Clone, Debug)]
pub struct Car {
    pub id: String,
    pub name: String,
    pub livery: Livery,
    pub bot: bool,
    pub house: bool,
    /// Distance in metres; the line is 0 / lap_m; the grid is behind it.
    pub d: f64,
    pub v: f64,
    pub skill: f64,
    lap_noise: f64,
    lap_start: f64,
    pub lap: u32,
    pub last_lap_t: f64,
    pub best_lap_t: f64,
    pub lap_times: Vec<LapRecord>,
    pub tyre: Tyre,
    pub wear: f64,
    wear_life: f64,
    pub mode: Mode,
    pub pits: u32,
    pub pit_req: bool,
    pub pit: Option<Pit>,
    penalty: Option<Penalty>,
    pub out: bool,
    pub finished: bool,
    pub finish_t: f64,
    pub laps_done: u32,
    pub pos: usize,
    pub mistakes: u32,
    pub last_mistake: Option<MistakeKind>,
    pub boost_left: f64,
    pub ot: Option<OvertakeRun>,
    pub ot_used: bool,
    pit_tyre: Option<Tyre>,
    pub last_pit_lap: i64,
    house_boost_at: f64,
    cross_lap: Option<u32>,
    autopilot_call: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventKind {
    PitCall,
    Pit,
    Boost,
    Overtake,
    Passed,
    Weather,
    Forecast,
    Spin,
    Wide,
    Lockup,
    Dnf,
    Winner,
    End,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    pub t: f64,
    pub kind: EventKind,
    pub text: String,
    pub car: Option<usize>,
    pub leader_lap: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CmdResult {
    Ignored,
    Locked,
    House,
    Mode(Mode),
    Boost,
    Overtake,
    Leader,
    Pit,
    Already,
}

#[derive(Clone, Debug, PartialEq)]
pub struct StandingRow {
    pub car: usize,
    pub pos: usize,
    pub gap_s: f64,
    pub int_s: f64,
    pub down: u32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RaceResult {
    pub car: usize,
    pub id: String,
    pub name: String,
    pub pos: usize,
    pub out: bool,
    pub finished: bool,
    pub time: Option<f64>,
    pub laps: u32,
    pub pits: u32,
    pub best: Option<f64>,
    pub bot: bool,
    pub house: bool,
}

#[derive(Clone, Debug)]
pub struct SimConfig {
    pub entrants: Vec<Entrant>,
    pub lap_m: f64,
    pub laps: u32,
    pub seed: u32,
    pub lap_time: Option<f64>,
    pub qualifying: bool,
    /// Entrants are already in grid order (after qualifying).
    pub grid_order: bool,
}

#[derive(Clone, Copy, Debug)]
struct PitLoss {
    lane: f64,
    lane_speed: f64,
    stop_min: f64,
    stop_max: f64,
}

pub struct RaceSim {
    pub qualifying: bool,
    rng: Rng,
    pub lap_m: f64,
    pub laps: u32,
    pub lap_time: f64,
    pub t: f64,
    pub events: Vec<Event>,
    pub weather_plan: WeatherPlan,
    pub weather: Weather,
    next_change: usize,
    announced: Vec<(usize, u32)>,
    pub leader_lap: u32,
    pub finish_order: Vec<usize>,
    pub over: bool,
    pub over_at: f64,
    pub cars: Vec<Car>,
    /// Indices into `cars`, race order.
    pub order: Vec<usize>,
    pit_loss: PitLoss,
    /// Race seconds held on the grid before lights out.
    pub grid: f64,
}

impl RaceSim {
    pub fn new(cfg: SimConfig) -> RaceSim {
        let mut rng = Rng::new(cfg.seed);
        let laps = cfg.laps.clamp(1, 200);
        let lap_time = cfg.lap_time.unwrap_or_else(|| typical_lap_time(cfg.lap_m));
        let weather_plan = if cfg.qualifying { WeatherPlan { start: Weather::Dry, changes: vec![] } } else { plan_weather(&mut rng, laps) };
        let entrants: Vec<Entrant> = if cfg.grid_order {
            cfg.entrants.clone()
        } else {
            let mut k: Vec<(f64, Entrant)> = cfg.entrants.iter().enumerate().map(|(i, e)| (rng.next_f64() + i as f64 * 1e-9, e.clone())).collect();
            k.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
            k.into_iter().map(|x| x.1).collect()
        };
        let start_tyre = best_tyre(weather_plan.start);
        let mut cars = Vec::with_capacity(entrants.len());
        for (i, e) in entrants.into_iter().enumerate() {
            let skill = 1.0 + (rng.next_f64() - 0.5) * 0.024;
            let wear = 0.02 * rng.next_f64();
            let wear_life = 0.85 + rng.next_f64() * 0.2;
            cars.push(Car {
                id: e.id,
                name: e.name,
                livery: e.livery,
                bot: e.bot,
                house: e.house,
                d: -(8.0 + i as f64 * 8.0),
                v: 0.0,
                skill,
                lap_noise: 1.0,
                lap_start: 0.0,
                lap: 1,
                last_lap_t: 0.0,
                best_lap_t: 0.0,
                lap_times: vec![],
                tyre: start_tyre,
                wear,
                wear_life,
                mode: if cfg.qualifying { Mode::Push } else { Mode::Normal },
                pits: 0,
                pit_req: false,
                pit: None,
                penalty: None,
                out: false,
                finished: false,
                finish_t: 0.0,
                laps_done: 0,
                pos: i + 1,
                mistakes: 0,
                last_mistake: None,
                boost_left: 0.0,
                ot: None,
                ot_used: false,
                pit_tyre: None,
                last_pit_lap: -9,
                house_boost_at: f64::NEG_INFINITY,
                cross_lap: None,
                autopilot_call: false,
            });
        }
        let mut sim = RaceSim {
            qualifying: cfg.qualifying,
            rng,
            lap_m: cfg.lap_m,
            laps,
            lap_time,
            t: 0.0,
            events: vec![],
            weather: weather_plan.start,
            weather_plan,
            next_change: 0,
            announced: vec![],
            leader_lap: 1,
            finish_order: vec![],
            over: false,
            over_at: 0.0,
            order: (0..cars.len()).collect(),
            cars,
            pit_loss: PitLoss { lane: 22.0, lane_speed: 0.35, stop_min: 2.2, stop_max: 4.2 },
            grid: 3.0,
        };
        sim.rank();
        sim
    }

    fn emit(&mut self, kind: EventKind, text: String, car: Option<usize>) {
        self.events.push(Event { t: self.t, kind, text, car, leader_lap: self.leader_lap });
    }

    pub fn car_index(&self, id: &str) -> Option<usize> {
        self.cars.iter().position(|c| c.id == id)
    }

    /// A chat command from a joined driver.
    pub fn command(&mut self, id: &str, cmd: crate::chat::Command) -> CmdResult {
        let Some(i) = self.car_index(id) else { return CmdResult::Ignored };
        self.command_idx(i, cmd, false)
    }

    fn command_idx(&mut self, i: usize, cmd: crate::chat::Command, autopilot: bool) -> CmdResult {
        use crate::chat::Command as C;
        let c = &self.cars[i];
        if c.out || c.finished || self.over {
            return CmdResult::Ignored;
        }
        if self.qualifying {
            return CmdResult::Locked;
        }
        if c.house && !autopilot && !c.autopilot_call {
            return CmdResult::House;
        }
        match cmd {
            C::Push => {
                let m = self.cars[i].mode.up();
                self.cars[i].mode = m;
                CmdResult::Mode(m)
            }
            C::Save => {
                let m = self.cars[i].mode.down();
                self.cars[i].mode = m;
                CmdResult::Mode(m)
            }
            C::Boost => self.boost(i),
            C::Overtake => self.overtake(i),
            C::Pit => {
                if self.cars[i].pit_req || self.cars[i].pit.is_some() {
                    return CmdResult::Already;
                }
                self.cars[i].pit_req = true;
                let t = format!("{} is boxing", self.cars[i].name);
                self.emit(EventKind::PitCall, t, Some(i));
                CmdResult::Pit
            }
            C::Join => CmdResult::Ignored,
        }
    }

    fn house_call(&mut self, i: usize, cmd: crate::chat::Command) -> CmdResult {
        self.command_idx(i, cmd, true)
    }

    fn boost(&mut self, i: usize) -> CmdResult {
        if self.cars[i].pit.is_some() {
            return CmdResult::Ignored;
        }
        self.cars[i].boost_left = BOOST_RACE_S;
        let t = format!("⚡ {} boosts!", circle_letters(&self.cars[i].name));
        self.emit(EventKind::Boost, t, Some(i));
        CmdResult::Boost
    }

    fn overtake(&mut self, i: usize) -> CmdResult {
        let c = &self.cars[i];
        if c.ot_used || c.ot.is_some() || c.pit.is_some() {
            return CmdResult::Ignored;
        }
        let Some(ahead) = self.car_ahead(i) else { return CmdResult::Leader };
        let d = self.cars[i].d;
        self.cars[i].ot = Some(OvertakeRun { target: ahead, start_d: d });
        self.cars[i].ot_used = true;
        let t = format!("{} goes for the overtake!", circle_letters(&self.cars[i].name));
        self.emit(EventKind::Overtake, t, Some(i));
        CmdResult::Overtake
    }

    /// The running car directly ahead of `i` (None when leading).
    pub fn car_ahead(&self, i: usize) -> Option<usize> {
        let ranked: Vec<usize> = self.order.iter().copied().filter(|&x| !self.cars[x].out && !self.cars[x].finished).collect();
        let k = ranked.iter().position(|&x| x == i)?;
        (k > 0).then(|| ranked[k - 1])
    }

    fn set_weather(&mut self, w: Weather) {
        if w == self.weather {
            return;
        }
        self.weather = w;
        let t = match w {
            Weather::Wet => "It's raining hard, the track is wet",
            Weather::Damp => "The track is damp",
            Weather::Dry => "The track is dry",
        };
        self.emit(EventKind::Weather, t.into(), None);
    }

    /// Rank: by distance (finishers by finish time on ties), retired cars last. Returns the leader.
    pub fn rank(&mut self) -> Option<usize> {
        let cars = &self.cars;
        let mut live: Vec<usize> = (0..cars.len()).filter(|&i| !cars[i].out).collect();
        live.sort_by(|&a, &b| {
            let (ca, cb) = (&cars[a], &cars[b]);
            let fa = if ca.finished { ca.finish_t } else { f64::INFINITY };
            let fb = if cb.finished { cb.finish_t } else { f64::INFINITY };
            cb.d.partial_cmp(&ca.d).unwrap().then(fa.partial_cmp(&fb).unwrap()).then(a.cmp(&b))
        });
        let mut out: Vec<usize> = (0..cars.len()).filter(|&i| cars[i].out).collect();
        out.sort_by(|&a, &b| cars[b].d.partial_cmp(&cars[a].d).unwrap());
        live.extend(out);
        for (p, &i) in live.iter().enumerate() {
            self.cars[i].pos = p + 1;
        }
        self.order = live;
        self.order.iter().copied().find(|&i| !self.cars[i].out)
    }

    fn hidden_speed(c: &Car) -> f64 {
        (if c.boost_left > 0.0 { BOOST_SPEED } else { 1.0 }) * (if c.ot.is_some() { OVERTAKE_SPEED } else { 1.0 })
    }

    pub fn lap_time_of(&self, i: usize) -> f64 {
        let c = &self.cars[i];
        let pace = tyre_pace(c.tyre, self.weather) * grip_penalty(c.wear) * c.mode.pace() * c.skill * c.lap_noise / Self::hidden_speed(c);
        self.lap_time * pace
    }

    pub fn mistake_rate(&self, i: usize) -> f64 {
        let c = &self.cars[i];
        BASE_MISTAKE_PER_S
            * (if Self::hidden_speed(c) > 1.0 { HIDDEN_RISK } else { 1.0 })
            * c.mode.risk()
            * wear_risk_factor(c.wear)
            * tyre_risk(c.tyre, self.weather)
            * WET_TRACK_RISK[self.weather.i()]
    }

    /// Advance by `dt` race seconds (split into steps of at most 0.5 s).
    pub fn step(&mut self, dt: f64) {
        let mut left = dt;
        while left > 1e-9 {
            let h = left.min(0.5);
            self.sub(h);
            left -= h;
        }
    }

    fn sub(&mut self, h: f64) {
        self.t += h;
        if self.t < self.grid {
            self.house_push();
            return;
        }
        let racing: Vec<usize> = (0..self.cars.len()).filter(|&i| !self.cars[i].out).collect();
        for &i in &racing {
            if !self.cars[i].finished {
                let c = &self.cars[i];
                let per_s = 1.0 / (c.wear_life * self.laps as f64 * self.lap_time);
                let inc = per_s * h * c.mode.wear() * tyre_wear_rate(c.tyre, self.weather) * (if c.pit.is_some() { 0.0 } else { 1.0 }) * (if Self::hidden_speed(c) > 1.0 { HIDDEN_WEAR } else { 1.0 });
                self.cars[i].wear = (self.cars[i].wear + inc).min(1.25);
            }
            if self.cars[i].boost_left > 0.0 {
                self.cars[i].boost_left = (self.cars[i].boost_left - h).max(0.0);
            }
            let c = &self.cars[i];
            if !c.finished && c.pit.is_none() && c.penalty.is_none() && c.d > 20.0 {
                let rate = self.mistake_rate(i);
                if self.rng.next_f64() < rate * h {
                    self.mistake(i);
                }
            }
            if self.cars[i].out {
                continue;
            }
            let mut mult = 1.0;
            if let Some(mut p) = self.cars[i].pit {
                p.left -= h;
                match p.phase {
                    PitPhase::In => {
                        mult = self.pit_loss.lane_speed;
                        if p.left <= 0.0 {
                            p.phase = PitPhase::Stop;
                            p.left = p.stop;
                        }
                        self.cars[i].pit = Some(p);
                    }
                    PitPhase::Stop => {
                        mult = 0.0;
                        self.cars[i].pit = Some(p);
                        if p.left <= 0.0 {
                            self.finish_pit(i);
                        }
                    }
                }
            } else if let Some(mut pen) = self.cars[i].penalty {
                pen.left -= h;
                mult = pen.mult;
                self.cars[i].penalty = if pen.left <= 0.0 { None } else { Some(pen) };
            }
            let target = self.lap_m / self.lap_time_of(i) * mult;
            let c = &mut self.cars[i];
            c.v += (target - c.v) * (h * 1.2).min(1.0);
        }
        // overtaking: a car catching the one ahead either gets by or follows
        let ranked: Vec<usize> = self.order.iter().copied().filter(|&x| !self.cars[x].out && !self.cars[x].finished).collect();
        for k in (1..ranked.len()).rev() {
            let (me, ahead) = (ranked[k], ranked[k - 1]);
            let gap = self.cars[ahead].d - self.cars[me].d;
            let (mv, av) = (self.cars[me].v, self.cars[ahead].v);
            if gap < 18.0 && gap > -2.0 && mv > av && self.cars[me].pit.is_none() && self.cars[ahead].pit.is_none() {
                let edge = (mv - av) / av.max(1.0);
                if self.rng.next_f64() < (4.0 + edge * 120.0).min(0.9) * h * 0.25 {
                    self.cars[me].d = self.cars[ahead].d + 1.5;
                    continue;
                }
                self.cars[me].v = mv.min(av * 0.999);
            }
        }
        for &i in &racing {
            if self.cars[i].out {
                continue;
            }
            if matches!(self.cars[i].pit, Some(Pit { phase: PitPhase::Stop, .. })) || self.cars[i].finished {
                continue;
            }
            let was_lap = (self.cars[i].d / self.lap_m).floor();
            self.cars[i].d += self.cars[i].v * h;
            let now_lap = (self.cars[i].d / self.lap_m).floor();
            if now_lap > was_lap && now_lap >= 1.0 {
                let done = (now_lap as u32).min(self.laps);
                self.cross_line(i, done);
                if now_lap as u32 >= self.laps || !self.finish_order.is_empty() {
                    self.finish(i, done);
                }
            }
        }
        let lead = self.rank();
        self.update_leader_lap(lead);
        self.check_overtakes();
        self.house_continuous();
        if !self.over && !self.finish_order.is_empty() {
            let running = self.cars.iter().any(|c| !c.out && !c.finished);
            let winner_t = self.cars[self.finish_order[0]].finish_t;
            if !running || self.t - winner_t > 120.0 {
                self.over = true;
                self.over_at = self.t;
                self.emit(EventKind::End, "Chequered flag".into(), None);
            }
        }
        if !self.over && self.cars.iter().all(|c| c.out) {
            self.over = true;
            self.over_at = self.t;
        }
    }

    fn check_overtakes(&mut self) {
        for i in 0..self.cars.len() {
            let Some(ot) = self.cars[i].ot else { continue };
            let c = &self.cars[i];
            if c.out || c.finished || c.pit.is_some() {
                self.cars[i].ot = None;
                continue;
            }
            let target = &self.cars[ot.target];
            if target.out || c.d > target.d {
                self.cars[i].ot = None;
                if !self.cars[ot.target].out {
                    let t = format!("{} completes the overtake!", circle_letters(&self.cars[i].name));
                    self.emit(EventKind::Passed, t, Some(i));
                }
                continue;
            }
            if c.d - ot.start_d >= self.lap_m {
                self.cars[i].ot = None;
            }
        }
    }

    fn cross_line(&mut self, i: usize, laps_done: u32) {
        let t = self.t;
        let noise = 1.0 + (self.rng.next_f64() - 0.5) * 0.008;
        {
            let c = &mut self.cars[i];
            let dur = t - c.lap_start;
            c.lap_times.push(LapRecord { lap: laps_done, t, dur });
            if c.best_lap_t == 0.0 || dur < c.best_lap_t {
                c.best_lap_t = dur;
            }
            c.last_lap_t = dur;
            c.lap_start = t;
            c.lap = laps_done + 1;
            c.lap_noise = noise;
        }
        if self.cars[i].bot && !self.cars[i].house && !self.cars[i].finished {
            self.autopilot(i);
        }
        self.cars[i].cross_lap = Some(laps_done);
        if self.cars[i].house {
            self.house_lap_decisions(i);
        }
        if self.cars[i].pit_req && !self.cars[i].finished {
            self.enter_pit(i);
        }
    }

    /// Bots drive themselves: pit for worn or wrong tyres, push or save now and then.
    fn autopilot(&mut self, i: usize) {
        if self.qualifying {
            return;
        }
        let best = best_tyre(self.weather);
        let c = &self.cars[i];
        let remaining = self.laps as i64 - c.lap as i64 + 1;
        if !c.pit_req && remaining > 2 && (c.tyre != best || c.wear > 0.8) {
            self.command_idx(i, crate::chat::Command::Pit, false);
            return;
        }
        let r = self.rng.next_f64();
        if r < 0.12 {
            self.command_idx(i, crate::chat::Command::Push, false);
        } else if r < 0.24 {
            self.command_idx(i, crate::chat::Command::Save, false);
        }
    }

    fn enter_pit(&mut self, i: usize) {
        let weather = self.weather;
        let stop = self.pit_loss.stop_min + self.rng.next_f64() * (self.pit_loss.stop_max - self.pit_loss.stop_min) + if self.rng.next_f64() < 0.05 { 4.0 } else { 0.0 };
        let lap_m = self.lap_m;
        let lane = self.pit_loss.lane;
        let c = &mut self.cars[i];
        c.pit_req = false;
        c.ot = None;
        c.boost_left = 0.0;
        let tyre = c.pit_tyre.take().unwrap_or_else(|| best_tyre(weather));
        c.last_pit_lap = c.cross_lap.map(|x| x as i64).unwrap_or_else(|| (c.d.max(0.0) / lap_m).floor() as i64);
        c.pit = Some(Pit { phase: PitPhase::In, left: lane, stop, tyre });
        let t = format!("{} pits for {}", c.name, tyre.label());
        self.emit(EventKind::Pit, t, Some(i));
    }

    fn finish_pit(&mut self, i: usize) {
        let w = 0.01 * self.rng.next_f64();
        let life = 0.85 + self.rng.next_f64() * 0.2;
        let q = self.qualifying;
        let c = &mut self.cars[i];
        if let Some(p) = c.pit {
            c.tyre = p.tyre;
        }
        c.wear = w;
        c.wear_life = life;
        c.mode = if q || c.house { Mode::Push } else { Mode::Normal };
        c.pits += 1;
        c.pit = None;
    }

    fn mistake(&mut self, i: usize) {
        let r = self.rng.next_f64();
        self.cars[i].mistakes += 1;
        let wet = self.weather != Weather::Dry;
        let wear = self.cars[i].wear;
        let spin = 0.15 + if wet { 0.07 } else { 0.0 } + if wear > 0.9 { 0.1 } else { 0.0 };
        let name = self.cars[i].name.clone();
        if r < spin {
            if self.rng.next_f64() < 0.05 + if wet { 0.03 } else { 0.0 } + if wear > 1.0 { 0.04 } else { 0.0 } {
                let c = &mut self.cars[i];
                c.out = true;
                c.v = 0.0;
                c.mode = Mode::Normal;
                c.ot = None;
                c.boost_left = 0.0;
                c.last_mistake = Some(MistakeKind::Out);
                self.emit(EventKind::Dnf, format!("{name} is out of the race!"), Some(i));
                return;
            }
            self.cars[i].penalty = Some(Penalty { left: 8.0 / 0.9, mult: 0.1 });
            self.cars[i].last_mistake = Some(MistakeKind::Spin);
            self.emit(EventKind::Spin, format!("{name} spins!"), Some(i));
        } else if r < 0.52 {
            self.cars[i].penalty = Some(Penalty { left: 3.0 / 0.4, mult: 0.6 });
            self.cars[i].last_mistake = Some(MistakeKind::Wide);
            self.emit(EventKind::Wide, format!("{name} runs wide"), Some(i));
        } else {
            self.cars[i].penalty = Some(Penalty { left: 1.2 / 0.2, mult: 0.8 });
            self.cars[i].wear = (wear + 0.04).min(1.25);
            self.cars[i].last_mistake = Some(MistakeKind::Lockup);
            self.emit(EventKind::Lockup, format!("{name} locks up"), Some(i));
        }
    }

    fn finish(&mut self, i: usize, laps_done: u32) {
        let t = self.t;
        let lap_m = self.lap_m;
        let c = &mut self.cars[i];
        c.finished = true;
        c.finish_t = t;
        c.laps_done = laps_done;
        c.d = laps_done as f64 * lap_m;
        if !c.house {
            c.mode = Mode::Normal;
        }
        c.pit_req = false;
        let name = c.name.clone();
        self.finish_order.push(i);
        if self.finish_order.len() == 1 {
            self.emit(EventKind::Winner, format!("{name} wins!"), Some(i));
        }
    }

    fn update_leader_lap(&mut self, lead: Option<usize>) {
        let Some(l) = lead else { return };
        let lap = ((self.cars[l].d.max(0.0) / self.lap_m).floor() as u32 + 1).min(self.laps);
        if lap == self.leader_lap && self.t > self.grid {
            self.maybe_forecast();
            return;
        }
        if lap > self.leader_lap {
            self.leader_lap = lap;
            self.maybe_forecast();
            if let Some(ch) = self.weather_plan.changes.get(self.next_change).cloned() {
                if lap >= ch.lap {
                    self.next_change += 1;
                    self.set_weather(ch.to);
                }
            }
        }
    }

    fn maybe_forecast(&mut self) {
        let Some(ch) = self.weather_plan.changes.get(self.next_change).cloned() else { return };
        let ahead = ch.lap as i64 - self.leader_lap as i64;
        if ahead >= 1 && ahead <= WEATHER_WARN_LAPS as i64 {
            let key = (self.next_change, ahead as u32);
            if !self.announced.contains(&key) {
                self.announced.push(key);
                let t = forecast_text(self.weather, ch.to, ahead as u32);
                self.emit(EventKind::Forecast, t, None);
            }
        }
    }

    /// The pending forecast for the weather indicator: (to, laps ahead).
    pub fn forecast(&self) -> Option<(Weather, u32)> {
        let ch = self.weather_plan.changes.get(self.next_change)?;
        let laps = ch.lap as i64 - self.leader_lap as i64;
        (laps >= 1 && laps <= WEATHER_WARN_LAPS as i64).then_some((ch.to, laps as u32))
    }

    /// Gap to the leader and interval to the car ahead, race seconds; laps down.
    pub fn standings(&self) -> Vec<StandingRow> {
        let lead = self.order.iter().copied().find(|&i| !self.cars[i].out);
        let nominal = self.lap_m / self.lap_time;
        let same_laps = |a: &Car, b: &Car| a.finished && b.finished && a.laps_done == b.laps_done;
        self.order
            .iter()
            .enumerate()
            .map(|(k, &i)| {
                let c = &self.cars[i];
                let ahead = (k > 0).then(|| &self.cars[self.order[k - 1]]);
                let (gap_s, down) = match lead {
                    Some(l) if l != i => {
                        let lc = &self.cars[l];
                        let down = if c.out { 0 } else { ((lc.d - c.d) / self.lap_m + 1e-9).floor().max(0.0) as u32 };
                        let g = if same_laps(c, lc) { (c.finish_t - lc.finish_t).max(0.0) } else { ((lc.d - c.d) % self.lap_m / nominal).max(0.0) };
                        (g, down)
                    }
                    _ => (0.0, 0),
                };
                let int_s = match ahead {
                    Some(a) if Some(i) != lead => {
                        if same_laps(c, a) { (c.finish_t - a.finish_t).max(0.0) } else { ((a.d - c.d) / nominal).max(0.0) }
                    }
                    _ => 0.0,
                };
                StandingRow { car: i, pos: k + 1, gap_s, int_s, down }
            })
            .collect()
    }

    pub fn results(&self) -> Vec<RaceResult> {
        self.order
            .iter()
            .enumerate()
            .map(|(k, &i)| {
                let c = &self.cars[i];
                RaceResult {
                    car: i,
                    id: c.id.clone(),
                    name: c.name.clone(),
                    pos: k + 1,
                    out: c.out,
                    finished: c.finished,
                    time: c.finished.then(|| c.finish_t - self.grid),
                    laps: if c.finished { c.laps_done } else { ((c.d.max(0.0) / self.lap_m).floor() as u32).min(self.laps) },
                    pits: c.pits,
                    best: (c.best_lap_t > 0.0).then_some(c.best_lap_t),
                    bot: c.bot,
                    house: c.house,
                }
            })
            .collect()
    }

    // ---- THIR13N house driver -------------------------------------------------------------------------------

    fn house_push(&mut self) {
        for c in self.cars.iter_mut() {
            if c.house && !c.out && c.mode != Mode::Push {
                c.mode = Mode::Push;
            }
        }
    }

    /// Every step: permanent push; boost as soon as the cooldown is ready (not in the pit, not on the grid).
    fn house_continuous(&mut self) {
        if self.qualifying || self.over {
            return;
        }
        for i in 0..self.cars.len() {
            let c = &self.cars[i];
            if !c.house || c.out || c.finished {
                continue;
            }
            self.cars[i].mode = Mode::Push;
            if self.cars[i].pit.is_some() || self.t < self.grid {
                continue;
            }
            if self.t - self.cars[i].house_boost_at >= HOUSE_BOOST_COOLDOWN_RACE_S && self.house_call(i, crate::chat::Command::Boost) == CmdResult::Boost {
                self.cars[i].house_boost_at = self.t;
            }
        }
    }

    /// Lap-line decisions for the house driver (after the lap counter advanced, before it may pit).
    fn house_lap_decisions(&mut self, i: usize) {
        let c = &self.cars[i];
        if self.qualifying || c.out || c.finished || self.over {
            return;
        }
        let laps_done = c.cross_lap.unwrap_or(0);
        if c.lap == self.laps && !c.ot_used && c.ot.is_none() && c.pit.is_none() {
            let lead = self.order.iter().copied().find(|&x| !self.cars[x].out);
            if lead.is_some() && lead != Some(i) {
                self.house_call(i, crate::chat::Command::Overtake);
            }
        }
        let c = &self.cars[i];
        if c.pit.is_some() || c.pit_req {
            return;
        }
        if laps_done as i64 >= self.laps as i64 - 1 {
            return;
        }
        if laps_done as i64 <= c.last_pit_lap + 1 {
            return;
        }
        let ch = self.weather_plan.changes.get(self.next_change).cloned();
        let to_change = ch.as_ref().map(|ch| ch.lap as i64 - c.lap as i64);
        let weather_pit = to_change == Some(1);
        let wear_pit = displayed_wear(c.wear) >= HOUSE_WEAR_PIT_PCT;
        if !weather_pit && !wear_pit {
            return;
        }
        if let (Some(ch), Some(tc)) = (ch, to_change) {
            if (1..=2).contains(&tc) {
                self.cars[i].pit_tyre = Some(best_tyre(ch.to));
            }
        }
        self.house_call(i, crate::chat::Command::Pit);
    }

    // test hooks
    #[doc(hidden)]
    pub fn force_weather(&mut self, w: Weather) {
        self.weather = w;
    }
    #[doc(hidden)]
    pub fn set_plan(&mut self, plan: WeatherPlan) {
        self.weather = plan.start;
        self.weather_plan = plan;
        self.next_change = 0;
    }
}

#[cfg(test)]
#[path = "sim_tests.rs"]
mod tests;
