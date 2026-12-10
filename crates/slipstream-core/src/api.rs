//! JSON shapes shared by the app and the Worker.

use crate::livery::Livery;
use serde::{Deserialize, Serialize};

/// A saved car, keyed by Twitch login (`GET /cars`, `GET/PUT /me/car`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CarRecord {
    pub login: String,
    pub display_name: String,
    pub livery: Livery,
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
