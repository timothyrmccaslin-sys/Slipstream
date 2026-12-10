//! Isometric, elevation-aware projection for the race map. Pure math, no platform types.
//!
//! World: metres, x right, y up (the track outline frame), z metres above the lap's lowest point.
//! The view rotates the circuit by a yaw (chosen in 5° steps to fill the box best), tilts the ground plane by
//! [`TILT_DEG`] and lifts every point by `z × exag`, where `exag` is picked per track and viewport so the
//! relief reads clearly even on flat circuits.

pub const TILT_DEG: f64 = 52.0;
/// How tall the highest point of the lap should look, as a share of the shorter viewport side.
pub const RELIEF_SHARE: f64 = 0.085;
pub const EXAG_MIN: f64 = 1.5;
pub const EXAG_MAX: f64 = 14.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Iso {
    pub cos: f64,
    pub sin: f64,
    /// cos(tilt): ground-plane foreshortening.
    pub ct: f64,
    /// sin(tilt): how much z lifts on screen.
    pub st: f64,
    pub scale: f64,
    pub ox: f64,
    pub oy: f64,
    /// Elevation exaggeration applied to z.
    pub exag: f64,
    pub yaw_deg: f64,
}

impl Iso {
    fn raw(yaw_deg: f64) -> Iso {
        let (s, c) = yaw_deg.to_radians().sin_cos();
        let (st, ct) = TILT_DEG.to_radians().sin_cos();
        Iso { cos: c, sin: s, ct, st, scale: 1.0, ox: 0.0, oy: 0.0, exag: 1.0, yaw_deg }
    }

    /// Unit-scale screen offsets (before scale/origin): (x, y-down).
    fn unit(&self, x: f64, y: f64, z: f64) -> (f64, f64) {
        let rx = self.cos * x - self.sin * y;
        let ry = (self.sin * x + self.cos * y) * self.ct;
        (rx, -ry - z * self.exag * self.st)
    }

    /// Fit `pts` (x, y, z) into the box `w × h` with `pad` on every side.
    pub fn fit(pts: &[(f64, f64, f64)], w: f64, h: f64, pad: f64) -> Iso {
        let relief = pts.iter().map(|p| p.2).fold(0.0_f64, f64::max);
        let (aw, ah) = ((w - 2.0 * pad).max(1.0), (h - 2.0 * pad).max(1.0));
        let mut best: Option<(f64, Iso)> = None;
        let mut deg = -90.0;
        while deg <= 90.0 + 1e-9 {
            let mut iso = Iso::raw(deg);
            // pass 1: flat fit gives the scale, which sets the exaggeration; pass 2 refits with the lift included
            for pass in 0..2 {
                let b = iso.bounds(pts);
                let scale = (aw / (b[2] - b[0]).max(1e-6)).min(ah / (b[3] - b[1]).max(1e-6));
                if pass == 0 {
                    iso.exag = if relief > 0.05 {
                        (RELIEF_SHARE * w.min(h) / (relief * iso.st * scale)).clamp(EXAG_MIN, EXAG_MAX)
                    } else {
                        1.0
                    };
                } else {
                    iso.scale = scale;
                    iso.ox = pad + (aw - (b[2] - b[0]) * scale) / 2.0 - b[0] * scale;
                    iso.oy = pad + (ah - (b[3] - b[1]) * scale) / 2.0 - b[1] * scale;
                }
            }
            // a small preference for little rotation keeps maps close to their usual orientation
            let score = iso.scale * (1.0 - 0.0012 * deg.abs());
            if best.as_ref().map_or(true, |(s, _)| score > *s + 1e-12) {
                best = Some((score, iso));
            }
            deg += 5.0;
        }
        best.map(|b| b.1).unwrap_or_else(|| Iso::raw(0.0))
    }

    /// Unit-scale bounds [min_x, min_y, max_x, max_y], including each point's ground footprint.
    fn bounds(&self, pts: &[(f64, f64, f64)]) -> [f64; 4] {
        let mut b = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
        for &(x, y, z) in pts {
            for zz in [0.0, z] {
                let (u, v) = self.unit(x, y, zz);
                b = [b[0].min(u), b[1].min(v), b[2].max(u), b[3].max(v)];
            }
        }
        if b[0] > b[2] {
            [0.0, 0.0, 1.0, 1.0]
        } else {
            b
        }
    }

    /// World → screen (CSS px).
    pub fn p(&self, x: f64, y: f64, z: f64) -> (f64, f64) {
        let (u, v) = self.unit(x, y, z);
        (self.ox + u * self.scale, self.oy + v * self.scale)
    }

    /// Depth along the view: larger is nearer the viewer (lower on screen). Sort ascending to paint far → near.
    pub fn depth(&self, x: f64, y: f64) -> f64 {
        -(self.sin * x + self.cos * y)
    }

    /// The ground direction pointing at the viewer, in world x/y.
    pub fn toward_viewer(&self) -> (f64, f64) {
        (-self.sin, -self.cos)
    }
}

/// Elevation along the lap: z at each outline point, looked up by distance.
#[derive(Clone, Debug, Default)]
pub struct Profile {
    s: Vec<f64>,
    pub z: Vec<f64>,
    pub len: f64,
}

impl Profile {
    pub fn new(outline: &[[f64; 2]], z: &[f64]) -> Profile {
        let n = outline.len();
        let z: Vec<f64> = if z.len() == n { z.to_vec() } else { vec![0.0; n] };
        let mut s = Vec::with_capacity(n);
        let mut acc = 0.0;
        for i in 0..n {
            if i > 0 {
                acc += dist(outline[i - 1], outline[i]);
            }
            s.push(acc);
        }
        let len = if n > 1 { acc + dist(outline[n - 1], outline[0]) } else { 0.0 };
        Profile { s, z, len }
    }

    pub fn relief(&self) -> f64 {
        self.z.iter().cloned().fold(0.0, f64::max)
    }

    /// z at `d` metres along the lap (wraps).
    pub fn at(&self, d: f64) -> f64 {
        let n = self.z.len();
        if n < 2 || self.len <= 0.0 {
            return 0.0;
        }
        let u = d.rem_euclid(self.len);
        let i = match self.s.binary_search_by(|v| v.partial_cmp(&u).unwrap_or(std::cmp::Ordering::Less)) {
            Ok(i) => i,
            Err(i) => i.saturating_sub(1),
        }
        .min(n - 1);
        let end = if i + 1 < n { self.s[i + 1] } else { self.len };
        let f = ((u - self.s[i]) / (end - self.s[i]).max(1e-9)).clamp(0.0, 1.0);
        self.z[i] + (self.z[(i + 1) % n] - self.z[i]) * f
    }
}

fn dist(a: [f64; 2], b: [f64; 2]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt()
}

/// A hillshade grid of the land around a circuit (0..=255 per cell, row-major from `x0, y0` in `step` metres).
#[derive(Clone, Debug, Default)]
pub struct Ground {
    pub x0: f64,
    pub y0: f64,
    pub step: f64,
    pub w: usize,
    pub h: usize,
    pub shade: Vec<u8>,
}

/// Standard base64 (with or without padding) → bytes. Invalid characters are skipped.
pub fn b64(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        } as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ring(z: impl Fn(f64) -> f64) -> Vec<(f64, f64, f64)> {
        (0..72)
            .map(|i| {
                let a = i as f64 / 72.0 * std::f64::consts::TAU;
                (a.cos() * 900.0, a.sin() * 400.0, z(a))
            })
            .collect()
    }

    #[test]
    fn fit_keeps_every_point_and_its_lift_inside_the_box() {
        for (w, h) in [(412.0, 915.0), (820.0, 1180.0), (1180.0, 820.0)] {
            let pts = ring(|a| 20.0 + 20.0 * a.sin());
            let iso = Iso::fit(&pts, w, h, 20.0);
            for &(x, y, z) in &pts {
                for zz in [0.0, z] {
                    let (sx, sy) = iso.p(x, y, zz);
                    assert!((19.0..=w - 19.0).contains(&sx) && (19.0..=h - 19.0).contains(&sy), "{w}x{h}: {sx},{sy}");
                }
            }
        }
    }

    #[test]
    fn higher_points_draw_higher_and_relief_is_exaggerated_to_read() {
        let pts = ring(|a| if a < 1.0 { 3.0 } else { 0.0 });
        let iso = Iso::fit(&pts, 800.0, 600.0, 20.0);
        let (_, lo) = iso.p(0.0, 0.0, 0.0);
        let (_, hi) = iso.p(0.0, 0.0, 3.0);
        assert!(hi < lo, "up is up on screen");
        assert!(iso.exag > 1.0 && iso.exag <= EXAG_MAX);
        assert!(lo - hi >= 3.0 * iso.st * iso.scale * EXAG_MIN - 1e-9);
    }

    #[test]
    fn wide_tracks_pick_a_yaw_that_fills_a_portrait_box() {
        let pts = ring(|_| 0.0);
        let land = Iso::fit(&pts, 1180.0, 820.0, 20.0);
        let port = Iso::fit(&pts, 412.0, 915.0, 20.0);
        assert!(port.yaw_deg.abs() >= 60.0, "portrait turns the long axis upright: {}", port.yaw_deg);
        assert!(port.yaw_deg.abs() > land.yaw_deg.abs(), "{} vs {}", port.yaw_deg, land.yaw_deg);
        assert_eq!(Iso::fit(&pts, 1180.0, 820.0, 20.0), land, "deterministic");
    }

    #[test]
    fn near_points_have_greater_depth_and_sit_lower_on_screen() {
        let iso = Iso::fit(&ring(|_| 0.0), 800.0, 600.0, 20.0);
        let (a, b) = ((0.0, -300.0), (0.0, 300.0));
        let (da, db) = (iso.depth(a.0, a.1), iso.depth(b.0, b.1));
        let (ya, yb) = (iso.p(a.0, a.1, 0.0).1, iso.p(b.0, b.1, 0.0).1);
        assert_eq!(da > db, ya > yb);
    }

    #[test]
    fn profile_interpolates_and_wraps() {
        let o = [[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]];
        let p = Profile::new(&o, &[0.0, 10.0, 20.0, 10.0]);
        assert_eq!(p.len, 400.0);
        assert!((p.at(50.0) - 5.0).abs() < 1e-9);
        assert!((p.at(350.0) - 5.0).abs() < 1e-9);
        assert!((p.at(450.0) - 5.0).abs() < 1e-9);
        assert_eq!(p.relief(), 20.0);
        assert_eq!(Profile::new(&o, &[]).at(10.0), 0.0);
    }

    #[test]
    fn base64_round_trip() {
        assert_eq!(b64("AAEC/w=="), vec![0, 1, 2, 255]);
        assert_eq!(b64("TWFu"), b"Man".to_vec());
    }
}
