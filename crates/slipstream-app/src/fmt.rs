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
    }
}
