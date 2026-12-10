//! Seasons and personal records, computed from a driver's stored race rows (the Worker uses this for `/me/records`).

use crate::api::{HistoryRow, Records, TrackRecord};

/// Length of a season in calendar months (UTC). 1 = monthly seasons; change here only.
pub const SEASON_MONTHS: u32 = 1;

/// Civil date (year, month 1-12) from unix seconds, UTC.
pub fn year_month(unix_s: u64) -> (i64, u32) {
    // Howard Hinnant's days-from-civil inverse.
    let z = (unix_s / 86_400) as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    (y, m)
}

/// Season id for a moment: `YYYY-MM` of the season's first month (monthly: just the month).
pub fn season_of(unix_s: u64) -> String {
    let (y, m) = year_month(unix_s);
    let first = (m - 1) / SEASON_MONTHS * SEASON_MONTHS + 1;
    format!("{y:04}-{first:02}")
}

/// Records from a driver's rows (any order). `now_s` picks the current season.
pub fn compute(rows: &[HistoryRow], now_s: u64) -> Records {
    let current = season_of(now_s);
    let mut r = Records { current_season: current.clone(), ..Default::default() };
    let mut season_wins: Vec<(String, u32)> = vec![];
    for h in rows {
        r.races += 1;
        r.points += h.points;
        let won = h.classified && h.pos == 1;
        if won {
            r.wins += 1;
            match season_wins.iter_mut().find(|s| s.0 == h.season) {
                Some(s) => s.1 += 1,
                None => season_wins.push((h.season.clone(), 1)),
            }
        }
        if h.classified && h.pos <= 3 {
            r.podiums += 1;
        }
        if !h.classified {
            r.dnfs += 1;
        }
        if h.classified {
            r.best_finish = Some(r.best_finish.map_or(h.pos, |b| b.min(h.pos)));
        }
        if let Some(l) = h.best_lap_s.filter(|l| *l > 0.0) {
            if r.best_lap_s.map_or(true, |b| l < b) {
                r.best_lap_s = Some(l);
                r.best_lap_track = Some(h.track_name.clone());
            }
        }
        if h.season == current {
            r.current_season_points += h.points;
            r.current_season_wins += won as u32;
        }
        let t = match r.tracks.iter_mut().position(|t| t.track_id == h.track_id) {
            Some(i) => &mut r.tracks[i],
            None => {
                r.tracks.push(TrackRecord { track_id: h.track_id.clone(), track_name: h.track_name.clone(), ..Default::default() });
                r.tracks.last_mut().unwrap()
            }
        };
        t.races += 1;
        if h.classified {
            t.best_finish = Some(t.best_finish.map_or(h.pos, |b| b.min(h.pos)));
        }
        if let Some(l) = h.best_lap_s.filter(|l| *l > 0.0) {
            t.best_lap_s = Some(t.best_lap_s.map_or(l, |b| b.min(l)));
        }
    }
    season_wins.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    if let Some((s, n)) = season_wins.first() {
        r.most_season_wins = *n;
        r.most_season_wins_season = Some(s.clone());
    }
    r.tracks.sort_by(|a, b| a.best_finish.unwrap_or(99).cmp(&b.best_finish.unwrap_or(99)).then(b.races.cmp(&a.races)).then(a.track_name.cmp(&b.track_name)));
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(track: &str, pos: u32, classified: bool, lap: Option<f64>, season: &str, points: u32) -> HistoryRow {
        HistoryRow { track_id: track.into(), track_name: track.to_uppercase(), pos, classified, best_lap_s: lap, season: season.into(), points, ..Default::default() }
    }

    #[test]
    fn seasons_are_calendar_months_utc() {
        assert_eq!(year_month(0), (1970, 1));
        assert_eq!(season_of(0), "1970-01");
        assert_eq!(season_of(1_796_947_199), "2026-12"); // 2026-12-10T…Z
        assert_eq!(season_of(1_798_761_599), "2026-12"); // 2026-12-31T23:59:59Z
        assert_eq!(season_of(1_798_761_600), "2027-01");
        assert_eq!(season_of(951_782_400), "2000-02"); // 2000-02-29
    }

    #[test]
    fn records_aggregate() {
        let rows = vec![
            row("monza", 1, true, Some(81.2), "2026-11", 25),
            row("monza", 3, true, Some(80.9), "2026-12", 15),
            row("spa", 1, true, Some(105.0), "2026-12", 25),
            row("spa", 1, true, None, "2026-12", 25),
            row("spa", 7, false, None, "2026-12", 0),
        ];
        let r = compute(&rows, 1_796_947_199);
        assert_eq!((r.races, r.wins, r.podiums, r.dnfs, r.points), (5, 3, 4, 1, 90));
        assert_eq!(r.best_finish, Some(1));
        assert_eq!(r.best_lap_s, Some(80.9));
        assert_eq!(r.best_lap_track.as_deref(), Some("MONZA"));
        assert_eq!((r.most_season_wins, r.most_season_wins_season.as_deref()), (2, Some("2026-12")));
        assert_eq!((r.current_season.as_str(), r.current_season_points, r.current_season_wins), ("2026-12", 65, 2));
        let monza = r.tracks.iter().find(|t| t.track_id == "monza").unwrap();
        assert_eq!((monza.races, monza.best_finish, monza.best_lap_s), (2, Some(1), Some(80.9)));
        let spa = r.tracks.iter().find(|t| t.track_id == "spa").unwrap();
        assert_eq!((spa.races, spa.best_finish, spa.best_lap_s), (3, Some(1), Some(105.0)));
        assert_eq!(compute(&[], 0), Records { current_season: "1970-01".into(), ..Default::default() });
    }
}
