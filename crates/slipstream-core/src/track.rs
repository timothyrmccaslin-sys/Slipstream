//! Circuit geometry: a closed outline in metres. Distance along the lap maps to a point and heading.

#[derive(Clone, Debug)]
pub struct Track {
    pub id: String,
    pub name: String,
    pub outline: Vec<[f64; 2]>,
    /// Cumulative distance at each outline point.
    s: Vec<f64>,
    /// Lap length (closed outline), metres.
    pub len: f64,
    /// [min_x, min_y, max_x, max_y]
    pub bounds: [f64; 4],
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TrackPoint {
    pub x: f64,
    pub y: f64,
    pub heading: f64,
}

impl Track {
    pub fn new(id: &str, name: &str, outline: Vec<[f64; 2]>) -> Track {
        let mut s = Vec::with_capacity(outline.len());
        let mut acc = 0.0;
        let mut bounds = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
        for (i, p) in outline.iter().enumerate() {
            if i > 0 {
                let q = outline[i - 1];
                acc += ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2)).sqrt();
            }
            s.push(acc);
            bounds = [bounds[0].min(p[0]), bounds[1].min(p[1]), bounds[2].max(p[0]), bounds[3].max(p[1])];
        }
        let len = match (outline.first(), outline.last()) {
            (Some(a), Some(b)) => acc + ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt(),
            _ => 0.0,
        };
        if outline.is_empty() {
            bounds = [0.0, 0.0, 1.0, 1.0];
        }
        Track { id: id.into(), name: name.into(), outline, s, len, bounds }
    }

    /// Point and heading at `d` metres along the lap (wraps; negative = behind the line).
    pub fn at(&self, d: f64) -> TrackPoint {
        let n = self.outline.len();
        if n < 2 || self.len <= 0.0 {
            return TrackPoint { x: 0.0, y: 0.0, heading: 0.0 };
        }
        let u = d.rem_euclid(self.len);
        // binary search for the segment
        let (mut lo, mut hi) = (0usize, n - 1);
        while hi - lo > 1 {
            let m = (lo + hi) / 2;
            if self.s[m] <= u { lo = m } else { hi = m }
        }
        if u >= self.s[n - 1] {
            lo = n - 1;
        }
        let a = self.outline[lo];
        let b = self.outline[(lo + 1) % n];
        let seg_end = if lo + 1 < n { self.s[lo + 1] } else { self.len };
        let seg = (seg_end - self.s[lo]).max(1e-9);
        let f = ((u - self.s[lo]) / seg).clamp(0.0, 1.0);
        TrackPoint { x: a[0] + (b[0] - a[0]) * f, y: a[1] + (b[1] - a[1]) * f, heading: (b[1] - a[1]).atan2(b[0] - a[0]) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square() -> Track {
        Track::new("sq", "Square", vec![[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]])
    }

    #[test]
    fn length_and_bounds() {
        let t = square();
        assert!((t.len - 400.0).abs() < 1e-9);
        assert_eq!(t.bounds, [0.0, 0.0, 100.0, 100.0]);
    }

    #[test]
    fn distance_maps_to_points_and_wraps() {
        let t = square();
        let p = t.at(50.0);
        assert!((p.x - 50.0).abs() < 1e-9 && p.y.abs() < 1e-9);
        let q = t.at(350.0); // on the closing segment
        assert!(q.x.abs() < 1e-9 && (q.y - 50.0).abs() < 1e-9);
        let w = t.at(450.0);
        assert!((w.x - 50.0).abs() < 1e-9);
        let back = t.at(-50.0);
        assert!((back.x - 0.0).abs() < 1e-9 && (back.y - 50.0).abs() < 1e-9);
    }
}
