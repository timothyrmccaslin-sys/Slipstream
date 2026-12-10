//! Championship scoring: F1-style points for the top ten, plus wins, podiums and races started.

use serde::{Deserialize, Serialize};

pub const POINTS: [u32; 10] = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];

/// Points for a classified finishing position (1-based). Retired cars score nothing.
pub fn points_for(pos: u32, classified: bool) -> u32 {
    if !classified || pos == 0 {
        return 0;
    }
    POINTS.get(pos as usize - 1).copied().unwrap_or(0)
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Standing {
    pub login: String,
    pub name: String,
    pub points: u32,
    pub wins: u32,
    pub podiums: u32,
    pub starts: u32,
    pub best: Option<u32>,
}

/// One driver's result in one race, as stored.
#[derive(Clone, Debug, PartialEq)]
pub struct ResultRow {
    pub login: String,
    pub name: String,
    pub pos: u32,
    pub classified: bool,
}

/// Aggregate race results into a sorted table: points, then wins, then podiums, then best finish, then name.
pub fn aggregate(rows: &[ResultRow]) -> Vec<Standing> {
    let mut by: Vec<Standing> = Vec::new();
    for r in rows {
        let i = match by.iter().position(|s| s.login == r.login) {
            Some(i) => i,
            None => {
                by.push(Standing { login: r.login.clone(), name: r.name.clone(), ..Default::default() });
                by.len() - 1
            }
        };
        let s = &mut by[i];
        s.name = r.name.clone();
        s.starts += 1;
        s.points += points_for(r.pos, r.classified);
        if r.classified && r.pos == 1 {
            s.wins += 1;
        }
        if r.classified && r.pos <= 3 {
            s.podiums += 1;
        }
        if r.classified {
            s.best = Some(s.best.map_or(r.pos, |b| b.min(r.pos)));
        }
    }
    by.sort_by(|a, b| {
        b.points
            .cmp(&a.points)
            .then(b.wins.cmp(&a.wins))
            .then(b.podiums.cmp(&a.podiums))
            .then(a.best.unwrap_or(u32::MAX).cmp(&b.best.unwrap_or(u32::MAX)))
            .then(a.login.cmp(&b.login))
    });
    by
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f1_points_top_ten_only() {
        let pts: Vec<u32> = (1..=12).map(|p| points_for(p, true)).collect();
        assert_eq!(pts, vec![25, 18, 15, 12, 10, 8, 6, 4, 2, 1, 0, 0]);
        assert_eq!(points_for(1, false), 0);
    }

    #[test]
    fn aggregate_counts_points_wins_podiums_starts() {
        let r = |l: &str, p: u32, c: bool| ResultRow { login: l.into(), name: l.to_uppercase(), pos: p, classified: c };
        let rows = vec![r("a", 1, true), r("b", 2, true), r("c", 3, true), r("b", 1, true), r("a", 4, true), r("c", 2, false)];
        let t = aggregate(&rows);
        assert_eq!(t[0].login, "b");
        assert_eq!((t[0].points, t[0].wins, t[0].podiums, t[0].starts), (43, 1, 2, 2));
        assert_eq!(t[1].login, "a");
        assert_eq!((t[1].points, t[1].wins, t[1].podiums), (37, 1, 1));
        assert_eq!(t[2].login, "c");
        assert_eq!((t[2].points, t[2].starts, t[2].best), (15, 2, Some(3)));
    }
}
