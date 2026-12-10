//! Canvas scenes drawn through [`Painter`]: the race map, a stylised helmet and a top-down car preview.

use crate::model::App;
use crate::platform::{Align, Painter};
use slipstream_core::livery::{ink_on, Livery};
use slipstream_core::sim::circle_letters;
use slipstream_core::track::Track;
use std::f64::consts::PI;

pub const BG: &str = "#090c12";
pub const CYAN: &str = "#0edcf3";
pub const RED: &str = "#f2433d";
pub const WHITE: &str = "#fefefe";
pub const MUTED: &str = "#a3afc2";

/// World (metres, y up) → screen transform that fits a track into a box.
#[derive(Clone, Copy, Debug)]
pub struct Fit {
    pub scale: f64,
    pub ox: f64,
    pub oy: f64,
}

impl Fit {
    pub fn new(bounds: [f64; 4], x: f64, y: f64, w: f64, h: f64, pad: f64) -> Fit {
        let bw = (bounds[2] - bounds[0]).max(1.0);
        let bh = (bounds[3] - bounds[1]).max(1.0);
        let scale = ((w - 2.0 * pad) / bw).min((h - 2.0 * pad) / bh).max(0.0001);
        let cx = (bounds[0] + bounds[2]) / 2.0;
        let cy = (bounds[1] + bounds[3]) / 2.0;
        Fit { scale, ox: x + w / 2.0 - cx * scale, oy: y + h / 2.0 + cy * scale }
    }
    pub fn p(&self, wx: f64, wy: f64) -> (f64, f64) {
        (self.ox + wx * self.scale, self.oy - wy * self.scale)
    }
}

pub fn draw_track(p: &mut dyn Painter, t: &Track, half_w: f64, fit: &Fit) {
    let pts: Vec<(f64, f64)> = t.outline.iter().map(|q| fit.p(q[0], q[1])).collect();
    let w = (half_w * 2.0 * fit.scale).clamp(5.0, 26.0);
    p.stroke_poly(&pts, true, "#06080d", w + 8.0);
    p.stroke_poly(&pts, true, "#1e2738", w + 3.0);
    p.stroke_poly(&pts, true, "#2b3548", w);
    p.stroke_poly(&pts, true, "#3a465c", 1.2);
    // start/finish line
    let a = t.at(0.0);
    let (sx, sy) = fit.p(a.x, a.y);
    let (nx, ny) = (-(a.heading).sin(), -(a.heading).cos());
    let l = w * 0.75 + 3.0;
    p.stroke_poly(&[(sx - nx * l, sy - ny * l), (sx + nx * l, sy + ny * l)], false, WHITE, 3.0);
}

/// Area of the map canvas covered by overlays, in CSS pixels: open drawers on the sides, the header on top,
/// the lobby/results panel at the bottom. The track is fitted into what is left.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Insets {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

/// The race view's map: track plus cars.
pub fn draw_race(p: &mut dyn Painter, app: &App) {
    draw_race_in(p, app, Insets::default());
}

pub fn draw_race_in(p: &mut dyn Painter, app: &App, ins: Insets) {
    let (w, h) = p.size();
    p.clear(BG);
    let Some(geom) = app.track_geom() else { return };
    let t = &geom.track;
    let (mut l, mut r, mut top, mut b) = (ins.left, ins.right, ins.top, ins.bottom);
    // never squeeze the track below ~40% of the canvas on either axis
    if w - l - r < w * 0.4 {
        let k = (w * 0.6) / (l + r).max(1.0);
        l *= k;
        r *= k;
    }
    if h - top - b < h * 0.4 {
        let k = (h * 0.6) / (top + b).max(1.0);
        top *= k;
        b *= k;
    }
    let pad = ((w - l - r).min(h - top - b) * 0.07).clamp(14.0, 56.0);
    let fit = Fit::new(t.bounds, l, top, w - l - r, h - top - b, pad);
    draw_track(p, t, geom.half_w, &fit);
    let r = (w.min(h) / 70.0).clamp(5.0, 10.0);
    match &app.game.sim {
        Some(sim) => {
            let lap_m = sim.lap_m.max(1.0);
            // back of the field first so the leader is drawn on top
            for (rank, &i) in sim.order.iter().enumerate().rev() {
                let c = &sim.cars[i];
                if c.out {
                    continue;
                }
                let q = t.at(c.d / lap_m * t.len);
                let (x, y) = fit.p(q.x, q.y);
                let sel = app.selected.as_deref() == Some(c.id.as_str());
                p.alpha(if c.pit.is_some() { 0.45 } else { 1.0 });
                if sel {
                    p.circle(x, y, r + 5.0, None, Some((CYAN, 2.5)));
                }
                p.circle(x, y, r, Some(&c.livery.primary), Some((&c.livery.secondary, 2.0)));
                if rank == 0 || sel {
                    let label = circle_letters(&c.name);
                    p.text(x, y - r - 6.0, &label, if sel { CYAN } else { WHITE }, 11.0, 800, Align::Center);
                }
                p.alpha(1.0);
            }
        }
        None => {
            // lobby: line the grid up behind the start line
            for (k, e) in app.game.entrants.iter().take(24).enumerate() {
                let q = t.at(-(k as f64) * 9.0 - 6.0);
                let (x, y) = fit.p(q.x, q.y);
                p.circle(x, y, r * 0.8, Some(&e.livery.primary), Some((&e.livery.secondary, 1.5)));
            }
        }
    }
}

fn ellipse(cx: f64, cy: f64, rx: f64, ry: f64, a0: f64, a1: f64, n: usize) -> Vec<(f64, f64)> {
    (0..=n).map(|i| {
        let a = a0 + (a1 - a0) * i as f64 / n as f64;
        (cx + rx * a.cos(), cy + ry * a.sin())
    }).collect()
}

/// A stylised side-view helmet in a square of size `s` at (x, y).
pub fn draw_helmet(p: &mut dyn Painter, l: &Livery, x: f64, y: f64, s: f64) {
    let cx = x + s * 0.5;
    let cy = y + s * 0.52;
    // shell
    let mut shell = ellipse(cx, cy, s * 0.42, s * 0.4, PI * 0.9, PI * 2.12, 48);
    shell.push((cx + s * 0.30, cy + s * 0.30));
    shell.push((cx - s * 0.28, cy + s * 0.34));
    p.fill_poly(&shell, &l.helmet_primary);
    p.stroke_poly(&shell, true, "#06080d", s * 0.02);
    // stripe over the crown
    let mut stripe = ellipse(cx, cy, s * 0.42, s * 0.4, PI * 1.25, PI * 1.62, 16);
    stripe.extend(ellipse(cx, cy, s * 0.28, s * 0.26, PI * 1.62, PI * 1.25, 16));
    p.fill_poly(&stripe, &l.helmet_secondary);
    // visor
    let visor = vec![
        (cx - s * 0.02, cy - s * 0.06),
        (cx + s * 0.40, cy - s * 0.10),
        (cx + s * 0.40, cy + s * 0.08),
        (cx + s * 0.04, cy + s * 0.08),
    ];
    p.fill_poly(&visor, "#0b1220");
    p.stroke_poly(&[(cx + s * 0.02, cy - s * 0.04), (cx + s * 0.36, cy - s * 0.07)], false, CYAN, s * 0.018);
    // chin + number
    p.circle(cx - s * 0.16, cy + s * 0.08, s * 0.11, Some(&l.helmet_secondary), None);
    p.text(cx - s * 0.16, cy + s * 0.12, &l.number.to_string(), ink_on(&l.helmet_secondary), s * 0.12, 800, Align::Center);
}

/// Top-down car preview filling (w × h) at (x, y), nose to the right.
pub fn draw_car(p: &mut dyn Painter, l: &Livery, x: f64, y: f64, w: f64, h: f64) {
    let cy = y + h / 2.0;
    let u = (w / 10.0).min(h / 5.0);
    let x0 = x + (w - u * 10.0) / 2.0;
    let px = |k: f64| x0 + k * u;
    let tyre = "#11151c";
    for (tx, ty) in [(1.2, -1.55), (1.2, 1.55), (7.0, -1.45), (7.0, 1.45)] {
        p.fill_rect(px(tx) - u * 0.55, cy + ty * u - u * 0.38, u * 1.1, u * 0.76, tyre);
    }
    // rear wing, sidepods, body, nose, front wing
    p.fill_rect(px(0.1), cy - u * 1.3, u * 0.6, u * 2.6, &l.secondary);
    let body = vec![
        (px(0.6), cy - u * 0.55),
        (px(2.6), cy - u * 1.05),
        (px(5.2), cy - u * 0.95),
        (px(6.0), cy - u * 0.4),
        (px(9.0), cy - u * 0.22),
        (px(9.4), cy),
        (px(9.0), cy + u * 0.22),
        (px(6.0), cy + u * 0.4),
        (px(5.2), cy + u * 0.95),
        (px(2.6), cy + u * 1.05),
        (px(0.6), cy + u * 0.55),
    ];
    p.fill_poly(&body, &l.primary);
    p.stroke_poly(&body, true, "#06080d", 1.5);
    p.fill_rect(px(1.0), cy - u * 0.16, u * 8.2, u * 0.32, &l.secondary);
    p.fill_rect(px(8.6), cy - u * 1.35, u * 0.5, u * 2.7, &l.secondary);
    // cockpit + helmet dot
    p.fill_poly(&ellipse(px(4.4), cy, u * 0.75, u * 0.42, 0.0, 2.0 * PI, 20), "#0b1220");
    p.circle(px(4.3), cy, u * 0.3, Some(&l.helmet_primary), Some((&l.helmet_secondary, u * 0.08)));
    // number roundel
    p.circle(px(2.4), cy, u * 0.55, Some(WHITE), None);
    p.text(px(2.4), cy + u * 0.2, &l.number.to_string(), "#090c12", u * 0.6, 800, Align::Center);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Records calls so scenes can be checked without a canvas.
    #[derive(Default)]
    pub struct Rec {
        pub ops: Vec<String>,
    }
    impl Painter for Rec {
        fn size(&self) -> (f64, f64) {
            (800.0, 600.0)
        }
        fn clear(&mut self, c: &str) {
            self.ops.push(format!("clear {c}"));
        }
        fn alpha(&mut self, _a: f64) {}
        fn fill_rect(&mut self, _x: f64, _y: f64, _w: f64, _h: f64, c: &str) {
            self.ops.push(format!("rect {c}"));
        }
        fn fill_poly(&mut self, pts: &[(f64, f64)], c: &str) {
            assert!(pts.iter().all(|p| p.0.is_finite() && p.1.is_finite()));
            self.ops.push(format!("poly {c}"));
        }
        fn stroke_poly(&mut self, pts: &[(f64, f64)], _cl: bool, c: &str, _w: f64) {
            assert!(pts.iter().all(|p| p.0.is_finite() && p.1.is_finite()));
            self.ops.push(format!("stroke {c}"));
        }
        fn circle(&mut self, x: f64, y: f64, _r: f64, f: Option<&str>, _s: Option<(&str, f64)>) {
            assert!((0.0..=800.0).contains(&x) && (0.0..=600.0).contains(&y), "circle on screen: {x},{y}");
            self.ops.push(format!("circle {}", f.unwrap_or("-")));
        }
        fn text(&mut self, _x: f64, _y: f64, s: &str, _c: &str, _z: f64, _w: u16, _a: Align) {
            self.ops.push(format!("text {s}"));
        }
    }

    #[test]
    fn fit_keeps_track_inside_the_box() {
        let f = Fit::new([-100.0, -50.0, 100.0, 50.0], 0.0, 0.0, 400.0, 300.0, 20.0);
        let (x0, y0) = f.p(-100.0, 50.0);
        let (x1, y1) = f.p(100.0, -50.0);
        assert!(x0 >= 19.9 && x1 <= 380.1 && y0 >= 0.0 && y1 <= 300.0);
        assert!(y0 < y1, "world y up is screen y down");
    }

    #[test]
    fn helmet_and_car_draw_with_livery_colours() {
        let l = Livery::default_for("viewer");
        let mut r = Rec::default();
        draw_helmet(&mut r, &l, 0.0, 0.0, 160.0);
        draw_car(&mut r, &l, 0.0, 0.0, 320.0, 200.0);
        assert!(r.ops.contains(&format!("poly {}", l.helmet_primary)));
        assert!(r.ops.contains(&format!("poly {}", l.primary)));
        assert!(r.ops.contains(&format!("text {}", l.number)));
    }

    pub fn rec() -> Rec {
        Rec::default()
    }
}

#[cfg(test)]
pub use tests::rec as test_painter;
