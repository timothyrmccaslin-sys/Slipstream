//! Car and helmet colours. Viewers who linked their Twitch account pick their own; everyone else gets a stable
//! generated livery derived from their login, so the same viewer always looks the same.

use serde::{Deserialize, Serialize};

/// Distinct car colours that read on the dark map (from the classic game).
pub const PALETTE: [&str; 50] = [
    "e10600", "ff8700", "ffd800", "39d353", "00d2be", "27a7ff", "3671c6", "9146ff", "ff4fa3", "b6ff3b", "ff5c33",
    "7ee8fa", "c084fc", "f5f5f5", "ff9ec4", "00a67d", "d4a017", "5a8dee", "e63946", "8ecae6", "ff05ff", "6b7029",
    "009900", "ffff8f", "05ff05", "80ff91", "72d600", "c70092", "ccaf75", "24ffff", "9e49ab", "b24b06", "5bb9a6",
    "85b450", "207944", "0558ff", "05ff7a", "b307df", "ff52f3", "c1ffbd", "b47150", "ffff42", "39f9ac", "44a305",
    "8f9900", "ff8370", "ff0569", "6cf939", "ff05bc", "9386cb",
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Livery {
    /// Main body colour, `#rrggbb`.
    pub primary: String,
    /// Accent / stripe colour, `#rrggbb`.
    pub secondary: String,
    /// Car number, 1-99.
    pub number: u8,
    pub helmet_primary: String,
    pub helmet_secondary: String,
}

/// 32-bit FNV-1a, for stable per-login choices.
pub fn fnv1a(s: &str) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for b in s.as_bytes() {
        h ^= *b as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

/// Is `s` a `#rrggbb` colour?
pub fn is_hex_color(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 7 && b[0] == b'#' && b[1..].iter().all(|c| c.is_ascii_hexdigit())
}

pub fn parse_hex(s: &str) -> Option<(u8, u8, u8)> {
    if !is_hex_color(s) {
        return None;
    }
    let n = u32::from_str_radix(&s[1..], 16).ok()?;
    Some(((n >> 16) as u8, (n >> 8) as u8, n as u8))
}

/// Relative luminance 0..1 (sRGB).
pub fn luminance(hex: &str) -> f64 {
    let (r, g, b) = parse_hex(hex).unwrap_or((0, 0, 0));
    let lin = |c: u8| {
        let c = c as f64 / 255.0;
        if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
    };
    0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/// Black or white text, whichever reads better on `hex`.
pub fn ink_on(hex: &str) -> &'static str {
    if luminance(hex) > 0.36 { "#090c12" } else { "#fefefe" }
}

impl Livery {
    /// The generated livery for a viewer without a saved car.
    pub fn default_for(login: &str) -> Livery {
        let h = fnv1a(&login.to_ascii_lowercase());
        let p = PALETTE[(h % PALETTE.len() as u32) as usize];
        let s = PALETTE[((h / 50 + 17) % PALETTE.len() as u32) as usize];
        let hp = PALETTE[((h / 2500 + 31) % PALETTE.len() as u32) as usize];
        Livery {
            primary: format!("#{p}"),
            secondary: format!("#{s}"),
            number: (h % 99 + 1) as u8,
            helmet_primary: format!("#{hp}"),
            helmet_secondary: "#fefefe".into(),
        }
    }

    /// Lower-case colours, range-checked number. Returns an error message for the API.
    pub fn validate(mut self) -> Result<Livery, String> {
        for (name, c) in [
            ("primary", &mut self.primary),
            ("secondary", &mut self.secondary),
            ("helmet_primary", &mut self.helmet_primary),
            ("helmet_secondary", &mut self.helmet_secondary),
        ] {
            if !is_hex_color(c) {
                return Err(format!("{name} must be a #rrggbb colour"));
            }
            *c = c.to_ascii_lowercase();
        }
        if !(1..=99).contains(&self.number) {
            return Err("number must be 1-99".into());
        }
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_livery_is_stable_and_valid() {
        let a = Livery::default_for("SomeViewer");
        let b = Livery::default_for("someviewer");
        assert_eq!(a, b);
        assert!(a.clone().validate().is_ok());
        assert_ne!(Livery::default_for("a"), Livery::default_for("b"));
    }

    #[test]
    fn validation_rejects_bad_input() {
        let mut l = Livery::default_for("x");
        l.number = 0;
        assert!(l.clone().validate().is_err());
        l.number = 100;
        assert!(l.clone().validate().is_err());
        l.number = 7;
        l.primary = "red".into();
        assert!(l.clone().validate().is_err());
        l.primary = "#ABCDEF".into();
        assert_eq!(l.validate().unwrap().primary, "#abcdef");
    }

    #[test]
    fn ink_picks_readable_text() {
        assert_eq!(ink_on("#ffffff"), "#090c12");
        assert_eq!(ink_on("#000000"), "#fefefe");
        assert_eq!(ink_on("#ffd800"), "#090c12");
    }
}
