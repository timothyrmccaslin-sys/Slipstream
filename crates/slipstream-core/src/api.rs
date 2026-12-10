//! JSON shapes shared by the app and the Worker.

use crate::livery::Livery;
use serde::{Deserialize, Serialize};

/// A saved car, keyed by Twitch login (`GET /cars`, `GET/PUT /me/car`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CarRecord {
    pub login: String,
    pub display_name: String,
    pub livery: Livery,
    /// Profile country (ISO alpha-2). Empty for old clients / no profile.
    #[serde(default)]
    pub country: String,
}

/// The driver half of a profile (`GET/PUT /me/driver`): helmet and country.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DriverRecord {
    pub helmet_primary: String,
    pub helmet_secondary: String,
    /// ISO 3166-1 alpha-2, upper case.
    pub country: String,
}

impl DriverRecord {
    pub fn validate(mut self) -> Result<DriverRecord, String> {
        for (name, c) in [("helmet_primary", &mut self.helmet_primary), ("helmet_secondary", &mut self.helmet_secondary)] {
            if !crate::livery::is_hex_color(c) {
                return Err(format!("{name} must be a #rrggbb colour"));
            }
            *c = c.to_ascii_lowercase();
        }
        self.country = self.country.to_ascii_uppercase();
        if !crate::country::is_code(&self.country) {
            return Err("unknown country".into());
        }
        Ok(self)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CarsResponse {
    pub cars: Vec<CarRecord>,
}

/// `GET /me`
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Me {
    pub login: String,
    pub display_name: String,
    pub broadcaster: bool,
    pub car: Option<Livery>,
    /// Has bought / subscribed: the Race page runs on their own channel.
    #[serde(default)]
    pub purchased: bool,
    /// Profile country (ISO alpha-2).
    #[serde(default)]
    pub country: String,
}

/// One driver in a race report.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ReportEntry {
    /// Twitch login (bots use a `bot-` id and are flagged).
    pub login: String,
    pub name: String,
    pub pos: u32,
    pub finished: bool,
    pub out: bool,
    pub bot: bool,
    pub best_lap_s: Option<f64>,
    /// Starting position (1-based).
    #[serde(default)]
    pub grid: Option<u32>,
    #[serde(default)]
    pub country: Option<String>,
}

/// `POST /results`: one finished main race.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RaceReport {
    /// Client-generated unique id (idempotency).
    pub race_id: String,
    pub track_id: String,
    pub track_name: String,
    pub laps: u32,
    pub entries: Vec<ReportEntry>,
    /// Twitch channel the race ran on (lower-case login).
    #[serde(default)]
    pub channel: Option<String>,
}

impl RaceReport {
    /// Basic shape checks shared by both ends.
    pub fn check(&self) -> Result<(), String> {
        let id_ok = (8..=64).contains(&self.race_id.len()) && self.race_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        if !id_ok {
            return Err("race_id must be 8-64 letters, digits or dashes".into());
        }
        if self.entries.len() < 2 || self.entries.len() > crate::sim::RACE_FIELD {
            return Err("a race has 2-24 entries".into());
        }
        if self.track_name.len() > 120 || self.track_id.len() > 80 {
            return Err("track name too long".into());
        }
        let mut seen = std::collections::HashSet::new();
        for (i, e) in self.entries.iter().enumerate() {
            if e.pos as usize != i + 1 {
                return Err("entries must be in finishing order with pos 1..n".into());
            }
            if !e.bot && !crate::chat::is_login(&e.login) {
                return Err(format!("bad login {:?}", e.login));
            }
            if e.name.chars().count() > 40 {
                return Err("name too long".into());
            }
            if !seen.insert(e.login.clone()) {
                return Err("duplicate login".into());
            }
        }
        Ok(())
    }
}

/// `GET /leaderboard`
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Leaderboard {
    pub rows: Vec<crate::scoring::Standing>,
    pub races: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ApiError {
    pub error: String,
    pub message: String,
}

/// One of my races (`GET /me/history`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct HistoryRow {
    pub race_id: String,
    /// Unix seconds.
    pub at: u64,
    pub track_id: String,
    pub track_name: String,
    pub channel: String,
    pub grid: Option<u32>,
    pub pos: u32,
    pub classified: bool,
    pub entrants: u32,
    pub best_lap_s: Option<f64>,
    pub points: u32,
    pub season: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct History {
    pub rows: Vec<HistoryRow>,
}

/// Best result on one track.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TrackRecord {
    pub track_id: String,
    pub track_name: String,
    pub races: u32,
    pub best_finish: Option<u32>,
    pub best_lap_s: Option<f64>,
}

/// Personal records (`GET /me/records`), computed server-side by [`crate::records::compute`].
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Records {
    pub races: u32,
    pub wins: u32,
    pub podiums: u32,
    pub points: u32,
    pub dnfs: u32,
    pub best_finish: Option<u32>,
    pub best_lap_s: Option<f64>,
    pub best_lap_track: Option<String>,
    /// Most wins in one season, and which season.
    pub most_season_wins: u32,
    pub most_season_wins_season: Option<String>,
    pub current_season: String,
    pub current_season_points: u32,
    pub current_season_wins: u32,
    pub tracks: Vec<TrackRecord>,
}
