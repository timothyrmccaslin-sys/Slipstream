//! Number formatting for timing screens.

pub fn lap_time(s: f64) -> String {
    if !s.is_finite() || s <= 0.0 {
        return "—".into();
    }
    let ms = (s * 1000.0).round() as u64;
    format!("{}:{:02}.{:03}", ms / 60000, ms / 1000 % 60, ms % 1000)
}

pub fn gap(s: f64) -> String {
    if s <= 0.0005 {
        return String::new();
    }
    if s >= 60.0 {
        return format!("+{}", lap_time(s));
    }
    format!("+{:.3}", s)
}

/// Timing-tower interval / gap: always `+s.mmm` (3 decimals), `+m:ss.mmm` from a minute.
pub fn interval(s: f64) -> String {
    let s = s.max(0.0);
    if s >= 60.0 {
        return format!("+{}", lap_time(s));
    }
    format!("+{:.3}", s)
}

/// `+1 LAP`, `+2 LAPS`.
pub fn laps_down(n: u32) -> String {
    format!("+{n} LAP{}", if n == 1 { "" } else { "S" })
}

/// Race clock `m:ss` (or `h:mm:ss`).
pub fn clock(s: f64) -> String {
    let t = s.max(0.0) as u64;
    if t >= 3600 {
        format!("{}:{:02}:{:02}", t / 3600, t / 60 % 60, t % 60)
    } else {
        format!("{}:{:02}", t / 60, t % 60)
    }
}

const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/// `10 Dec 2026` (UTC) from unix seconds.
pub fn date(unix_s: u64) -> String {
    let z = (unix_s / 86_400) as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{d} {} {y}", MONTHS[(m - 1) as usize])
}

/// Season id `YYYY-MM` → `December 2026`.
pub fn season(id: &str) -> String {
    match id.split_once('-').and_then(|(y, m)| Some((y, m.parse::<usize>().ok()?))) {
        Some((y, m)) if (1..=12).contains(&m) => format!("{} {y}", MONTHS_LONG[m - 1]),
        _ => id.to_string(),
    }
}

pub fn race_time(s: f64) -> String {
    let ms = (s * 1000.0).round() as u64;
    let h = ms / 3_600_000;
    if h > 0 {
        format!("{}:{:02}:{:02}.{:03}", h, ms / 60000 % 60, ms / 1000 % 60, ms % 1000)
    } else {
        lap_time(s)
    }
}

pub fn ordinal(n: u32) -> String {
    let suf = match (n % 10, n % 100) {
        (_, 11..=13) => "th",
        (1, _) => "st",
        (2, _) => "nd",
        (3, _) => "rd",
        _ => "th",
    };
    format!("{n}{suf}")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn formats() {
        assert_eq!(lap_time(83.4567), "1:23.457");
        assert_eq!(gap(1.2341), "+1.234");
        assert_eq!(gap(0.0), "");
        assert_eq!(race_time(3725.5), "1:02:05.500");
        assert_eq!(ordinal(1), "1st");
        assert_eq!(ordinal(12), "12th");
        assert_eq!(ordinal(23), "23rd");
        assert_eq!(interval(0.2081), "+0.208");
        assert_eq!(interval(12.0), "+12.000");
        assert_eq!(interval(75.5), "+1:15.500");
        assert_eq!(laps_down(1), "+1 LAP");
        assert_eq!(laps_down(3), "+3 LAPS");
        assert_eq!(clock(28.0 * 60.0 + 4.9), "28:04");
        assert_eq!(date(1_796_947_199), "10 Dec 2026");
        assert_eq!(date(951_782_400), "29 Feb 2000");
        assert_eq!(season("2026-12"), "December 2026");
    }
}
