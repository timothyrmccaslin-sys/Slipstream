//! Canvas scenes drawn through [`Painter`]: the race map, a stylised helmet and a top-down car preview.

use crate::iso::Iso;
use crate::model::{App, TrackGeom};
use crate::platform::{Align, Painter};
use slipstream_core::livery::{ink_on, Livery};
use slipstream_core::sim::circle_letters;
use std::f64::consts::PI;

pub const BG: &str = "#090c12";
pub const CYAN: &str = "#0edcf3";
pub const RED: &str = "#f2433d";
pub const WHITE: &str = "#fefefe";
pub const MUTED: &str = "#a3afc2";

/// Isometric view of one track in one viewport: the projection plus the ribbon half-width in world metres.
#[derive(Clone, Copy, Debug)]
pub struct MapView {
    pub iso: Iso,
    pub hw: f64,
}

impl MapView {
    pub fn new(geom: &TrackGeom, w: f64, h: f64) -> MapView {
        let pad = (w.min(h) * 0.07).clamp(14.0, 56.0);
        let pts: Vec<(f64, f64, f64)> =
            geom.track.outline.iter().zip(geom.profile.z.iter().chain(std::iter::repeat(&0.0))).map(|(q, &z)| (q[0], q[1], z)).collect();
        let iso = Iso::fit(&pts, w, h, pad);
        // a touch wider than life so the ribbon reads; never thinner than ~5 px or wider than ~20 px on screen
        let hw = (geom.half_w * 1.4).max(2.6 / iso.scale).min(10.0 / iso.scale);
        MapView { iso, hw }
    }
    /// Screen point on the ribbon surface `frac` of a lap past the line.
    pub fn car(&self, geom: &TrackGeom, frac: f64) -> (f64, f64) {
        let q = geom.track.at(frac * geom.track.len);
        self.iso.p(q.x, q.y, geom.profile.at(frac * geom.profile.len))
    }
}

pub const MAP_BG: &str = "#0b0c10";
const EDGE_LO: (f64, f64, f64) = (14.0, 220.0, 243.0);
const EDGE_HI: (f64, f64, f64) = (255.0, 176.0, 58.0);
const ASPHALT: (f64, f64, f64) = (19.0, 24.0, 33.0);

fn rgb(c: (f64, f64, f64)) -> String {
    format!("rgb({},{},{})", c.0.round().clamp(0.0, 255.0), c.1.round().clamp(0.0, 255.0), c.2.round().clamp(0.0, 255.0))
}
fn mix(a: (f64, f64, f64), b: (f64, f64, f64), f: f64) -> (f64, f64, f64) {
    let f = f.clamp(0.0, 1.0);
    (a.0 + (b.0 - a.0) * f, a.1 + (b.1 - a.1) * f, a.2 + (b.2 - a.2) * f)
}

/// The static part of the map: dark hillshaded ground, the ribbon's shadow, then the raised ribbon painted
/// far → near (side walls, asphalt, height-tinted edges) so nearer track overlaps farther track.
pub fn draw_map_static(p: &mut dyn Painter, geom: &TrackGeom, mv: &MapView) {
    let iso = &mv.iso;
    p.backdrop("#15171c", "#08090c");
    if let Some(g) = &geom.ground {
        // hillshade as a small image laid on the ground plane; the canvas interpolates it smoothly
        let edge = (g.w.min(g.h) as f64 * 0.22).max(1.0);
        let mut px = Vec::with_capacity(g.w * g.h * 4);
        for j in 0..g.h {
            for i in 0..g.w {
                let l = g.shade[j * g.w + i] as f64 / 255.0;
                let e = [i as f64, j as f64, (g.w - 1 - i) as f64, (g.h - 1 - j) as f64].iter().cloned().fold(f64::MAX, f64::min);
                let f = (e / edge).clamp(0.0, 1.0);
                let c = (12.0 + 46.0 * l, 13.0 + 49.0 * l, 17.0 + 56.0 * l);
                px.extend_from_slice(&[c.0 as u8, c.1 as u8, c.2 as u8, (f * f * (3.0 - 2.0 * f) * 255.0) as u8]);
            }
        }
        // pixel centres sit on grid nodes: pixel (u, v) covers world (x0 + (u − ½)·step, y0 + (v − ½)·step)
        let o0 = iso.p(g.x0 - g.step / 2.0, g.y0 - g.step / 2.0, 0.0);
        let ou = iso.p(g.x0 + g.step / 2.0, g.y0 - g.step / 2.0, 0.0);
        let ov = iso.p(g.x0 - g.step / 2.0, g.y0 + g.step / 2.0, 0.0);
        p.image(g.w, g.h, &px, [ou.0 - o0.0, ou.1 - o0.1, ov.0 - o0.0, ov.1 - o0.1, o0.0, o0.1]);
    }
    let o = &geom.track.outline;
    let n = o.len();
    if n < 3 {
        return;
    }
    let z = |i: usize| geom.profile.z.get(i % n).copied().unwrap_or(0.0);
    let relief = geom.profile.relief().max(0.01);
    let px_w = mv.hw * 2.0 * iso.scale;
    // soft shadow and glow where the ribbon meets the ground
    let foot: Vec<(f64, f64)> = o.iter().map(|q| iso.p(q[0], q[1], 0.0)).collect();
    p.alpha(0.08);
    p.stroke_poly(&foot, true, "#0edcf3", px_w + 26.0);
    p.alpha(0.5);
    p.stroke_poly(&foot, true, "#000000", px_w + 9.0);
    p.alpha(1.0);
    // ribbon edges in world space
    let mut left = Vec::with_capacity(n);
    let mut right = Vec::with_capacity(n);
    for i in 0..n {
        let (a, b) = (o[(i + n - 1) % n], o[(i + 1) % n]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let l = (dx * dx + dy * dy).sqrt().max(1e-9);
        let (nx, ny) = (-dy / l, dx / l);
        left.push((o[i][0] + nx * mv.hw, o[i][1] + ny * mv.hw));
        right.push((o[i][0] - nx * mv.hw, o[i][1] - ny * mv.hw));
    }
    let mut order: Vec<usize> = (0..n).collect();
    let key = |i: usize| {
        let j = (i + 1) % n;
        iso.depth((o[i][0] + o[j][0]) / 2.0, (o[i][1] + o[j][1]) / 2.0) + (z(i) + z(j)) * 0.25 * iso.exag
    };
    order.sort_by(|&a, &b| key(a).partial_cmp(&key(b)).unwrap_or(std::cmp::Ordering::Equal));
    let view = iso.toward_viewer();
    for &i in &order {
        let j = (i + 1) % n;
        let (zi, zj) = (z(i), z(j));
        // side walls that face the viewer, lit from the upper left of the screen
        if zi.max(zj) > 0.02 {
            for (e, sgn) in [(&left, 1.0), (&right, -1.0)] {
                let (a, b) = (e[i], e[j]);
                let (dx, dy) = (b.0 - a.0, b.1 - a.1);
                let l = (dx * dx + dy * dy).sqrt().max(1e-9);
                let (nx, ny) = (-dy / l * sgn, dx / l * sgn);
                if nx * view.0 + ny * view.1 <= 0.0 {
                    continue;
                }
                let sx = iso.cos * nx - iso.sin * ny; // outward normal, screen-right component
                let lam = (0.5 - 0.42 * sx).clamp(0.12, 1.0);
                let c = rgb((14.0 + 26.0 * lam, 19.0 + 36.0 * lam, 28.0 + 52.0 * lam));
                let q = [iso.p(a.0, a.1, zi), iso.p(b.0, b.1, zj), iso.p(b.0, b.1, 0.0), iso.p(a.0, a.1, 0.0)];
                p.fill_poly(&q, &c);
                p.stroke_poly(&q, true, &c, 0.7);
            }
        }
        let top = [iso.p(left[i].0, left[i].1, zi), iso.p(left[j].0, left[j].1, zj), iso.p(right[j].0, right[j].1, zj), iso.p(right[i].0, right[i].1, zi)];
        let tilt = ((zj - zi) / 8.0).clamp(-1.0, 1.0); // climbing segments a shade lighter
        let c = rgb(mix(ASPHALT, (34.0, 42.0, 56.0), 0.25 + 0.25 * tilt));
        p.fill_poly(&top, &c);
        p.stroke_poly(&top, true, &c, 0.8);
        let edge = mix(EDGE_LO, EDGE_HI, (zi + zj) / 2.0 / relief);
        // opaque, single-width edge lines: neighbouring segments join without beading
        let line = rgb(edge);
        let ew = (px_w * 0.13).clamp(1.0, 2.0);
        for (a, b) in [(top[0], top[1]), (top[3], top[2])] {
            p.stroke_poly(&[a, b], false, &line, ew);
        }
        if i == 0 {
            p.stroke_poly(&[top[0], top[3]], false, WHITE, (px_w * 0.22).clamp(2.0, 3.5));
        }
    }
}

/// The driver under a tap on the race map at (x, y) in a `w × h` canvas, if one is within reach.
pub fn car_at(app: &App, w: f64, h: f64, x: f64, y: f64) -> Option<String> {
    let geom = app.track_geom()?;
    let mv = MapView::new(geom, w, h);
    let r = (w.min(h) / 70.0).clamp(5.0, 10.0);
    let reach = (r + 14.0).powi(2);
    let mut best: Option<(f64, String)> = None;
    let mut try_one = |id: &str, frac: f64| {
        let (cx, cy) = mv.car(geom, frac);
        let d = (cx - x).powi(2) + (cy - r * 0.45 - y).powi(2);
        if d <= reach && best.as_ref().map_or(true, |b| d < b.0) {
            best = Some((d, id.to_string()));
        }
    };
    match &app.game.sim {
        Some(sim) => {
            for c in sim.cars.iter().filter(|c| !c.out) {
                try_one(&c.id, c.d / sim.lap_m.max(1.0));
            }
        }
        None => {
            for (k, e) in app.game.entrants.iter().take(24).enumerate() {
                try_one(&e.id, (-(k as f64) * 9.0 - 6.0) / geom.track.len.max(1.0));
            }
        }
    }
    best.map(|b| b.1)
}

/// The race view's map: an isometric, elevation-aware track plus cars sitting on it.
/// The map is fitted to the whole canvas (the full viewport). Overlays (header, HUD bar, drawers, lobby panel)
/// float on top and never move or rescale it; it only changes on an actual viewport resize / orientation change.
pub fn draw_race(p: &mut dyn Painter, app: &App) {
    let (w, h) = p.size();
    let Some(geom) = app.track_geom() else {
        p.clear(BG);
        return;
    };
    let mv = MapView::new(geom, w, h);
    let key = format!("{}|{w:.0}x{h:.0}", geom.track.id);
    p.cached(&key, &mut |q: &mut dyn Painter| draw_map_static(q, geom, &mv));
    let r = (w.min(h) / 70.0).clamp(5.0, 10.0);
    let lift = r * 0.45; // the marker sits on the surface rather than straddling it
    match &app.game.sim {
        Some(sim) => {
            let lap_m = sim.lap_m.max(1.0);
            // back of the field first so the leader is drawn on top
            for (rank, &i) in sim.order.iter().enumerate().rev() {
                let c = &sim.cars[i];
                if c.out {
                    continue;
                }
                let (x, y) = mv.car(geom, c.d / lap_m);
                let y = y - lift;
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
                let (x, y) = mv.car(geom, (-(k as f64) * 9.0 - 6.0) / geom.track.len.max(1.0));
                p.circle(x, y - lift * 0.8, r * 0.8, Some(&e.livery.primary), Some((&e.livery.secondary, 1.5)));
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
        fn backdrop(&mut self, _i: &str, o: &str) {
            self.ops.push(format!("backdrop {o}"));
        }
        fn image(&mut self, w: usize, h: usize, rgba: &[u8], m: [f64; 6]) {
            assert_eq!(rgba.len(), w * h * 4);
            assert!(m.iter().all(|v| v.is_finite()));
            self.ops.push(format!("image {w}x{h}"));
        }
        fn cached(&mut self, key: &str, draw: &mut dyn FnMut(&mut dyn Painter)) {
            self.ops.push(format!("cached {key}"));
            draw(self);
        }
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
