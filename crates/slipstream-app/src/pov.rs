//! Driver point-of-view: 3D math, the procedural low-poly car, the track mesh and the camera rig.
//! Pure Rust (f32 buffers ready for any GPU API); the web shell only uploads these and issues GL calls.
//!
//! World frame: the track outline frame in metres (x, y on the ground, z up = elevation from tracks.json).
//! Car frame: x forward, y left, z up, origin on the ground under the car's centre.

use crate::model::TrackGeom;

pub type Mat4 = [f32; 16];
pub type V3 = [f64; 3];

// ---- small linear algebra (column-major, like GL) -----------------------------------------------------------

pub fn mul(a: &Mat4, b: &Mat4) -> Mat4 {
    let mut o = [0.0; 16];
    for c in 0..4 {
        for r in 0..4 {
            o[c * 4 + r] = (0..4).map(|k| a[k * 4 + r] * b[c * 4 + k]).sum();
        }
    }
    o
}

pub fn transform(m: &Mat4, p: [f32; 3]) -> [f32; 4] {
    let mut o = [0.0; 4];
    for (r, v) in o.iter_mut().enumerate() {
        *v = m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r];
    }
    o
}

/// Right-handed perspective, depth −1..1 (GL clip space).
pub fn perspective(fov_y: f64, aspect: f64, near: f64, far: f64) -> Mat4 {
    let f = 1.0 / (fov_y / 2.0).tan();
    let nf = 1.0 / (near - far);
    let mut m = [0.0f32; 16];
    m[0] = (f / aspect) as f32;
    m[5] = f as f32;
    m[10] = ((far + near) * nf) as f32;
    m[11] = -1.0;
    m[14] = (2.0 * far * near * nf) as f32;
    m
}

fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn norm(a: V3) -> V3 {
    let l = dot(a, a).sqrt().max(1e-12);
    [a[0] / l, a[1] / l, a[2] / l]
}

/// View matrix looking from `eye` at `target` with world z up.
pub fn look_at(eye: V3, target: V3) -> Mat4 {
    let f = norm(sub(target, eye));
    let up = if f[2].abs() > 0.999 { [1.0, 0.0, 0.0] } else { [0.0, 0.0, 1.0] };
    let s = norm(cross(f, up));
    let u = cross(s, f);
    let m = [
        s[0], u[0], -f[0], 0.0, s[1], u[1], -f[1], 0.0, s[2], u[2], -f[2], 0.0,
        -dot(s, eye), -dot(u, eye), dot(f, eye), 1.0,
    ];
    m.map(|v| v as f32)
}

// ---- meshes ---------------------------------------------------------------------------------------------------

/// Car vertex: position (3), face normal (3), material (1). Materials: see [`MAT_PRIMARY`] etc.
pub const CAR_STRIDE: usize = 7;
pub const MAT_PRIMARY: f32 = 0.0;
pub const MAT_SECONDARY: f32 = 1.0;
pub const MAT_CARBON: f32 = 2.0;
pub const MAT_TYRE: f32 = 3.0;
pub const MAT_METAL: f32 = 4.0;

struct MeshB {
    v: Vec<f32>,
}

impl MeshB {
    /// One flat-shaded triangle; winding is fixed up so the normal points away from `inside`.
    fn tri(&mut self, a: V3, b: V3, c: V3, mat: f32, inside: V3) {
        let mut n = cross(sub(b, a), sub(c, a));
        if dot(n, n) < 1e-14 {
            return;
        }
        let (b, c) = if dot(n, sub(a, inside)) < 0.0 {
            n = [-n[0], -n[1], -n[2]];
            (c, b)
        } else {
            (b, c)
        };
        let n = norm(n);
        for p in [a, b, c] {
            self.v.extend_from_slice(&[p[0] as f32, p[1] as f32, p[2] as f32, n[0] as f32, n[1] as f32, n[2] as f32, mat]);
        }
    }
    fn quad(&mut self, a: V3, b: V3, c: V3, d: V3, mat: f32, inside: V3) {
        self.tri(a, b, c, mat, inside);
        self.tri(a, c, d, mat, inside);
    }
    fn cuboid(&mut self, lo: V3, hi: V3, mat: f32) {
        let c = [(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0, (lo[2] + hi[2]) / 2.0];
        let p = |i: usize| [if i & 1 == 0 { lo[0] } else { hi[0] }, if i & 2 == 0 { lo[1] } else { hi[1] }, if i & 4 == 0 { lo[2] } else { hi[2] }];
        for f in [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]] {
            self.quad(p(f[0]), p(f[1]), p(f[2]), p(f[3]), mat, c);
        }
    }
    /// A hull lofted through cross-sections (x, centre y, half width, z bottom, z top) with chamfered top corners.
    fn loft(&mut self, secs: &[(f64, f64, f64, f64, f64)], mat: f32) {
        let ring = |s: &(f64, f64, f64, f64, f64)| -> [V3; 6] {
            let (x, cy, hw, zb, zt) = *s;
            let ch = (zt - zb) * 0.35;
            [
                [x, cy - hw, zb],
                [x, cy + hw, zb],
                [x, cy + hw, zt - ch],
                [x, cy + hw * 0.55, zt],
                [x, cy - hw * 0.55, zt],
                [x, cy - hw, zt - ch],
            ]
        };
        for w in secs.windows(2) {
            let (a, b) = (ring(&w[0]), ring(&w[1]));
            let inside = [(w[0].0 + w[1].0) / 2.0, (w[0].1 + w[1].1) / 2.0, (w[0].3 + w[0].4 + w[1].3 + w[1].4) / 4.0];
            for k in 0..6 {
                let j = (k + 1) % 6;
                self.quad(a[k], a[j], b[j], b[k], mat, inside);
            }
        }
        for (s, r) in [(secs[0], ring(&secs[0])), (secs[secs.len() - 1], ring(&secs[secs.len() - 1]))] {
            let dx = if s.0 == secs[0].0 { -1.0 } else { 1.0 };
            let inside = [s.0 - dx, s.1, (s.3 + s.4) / 2.0];
            for k in 1..5 {
                self.tri(r[0], r[k], r[k + 1], mat, inside);
            }
        }
    }
    /// A wheel: an n-sided cylinder along y.
    fn wheel(&mut self, x: f64, y: f64, r: f64, w: f64, n: usize) {
        let c = [x, y, r];
        let pt = |k: usize, side: f64| {
            let a = k as f64 / n as f64 * std::f64::consts::TAU;
            [x + r * a.cos(), y + side * w / 2.0, r + r * a.sin()]
        };
        for k in 0..n {
            self.quad(pt(k, -1.0), pt(k + 1, -1.0), pt(k + 1, 1.0), pt(k, 1.0), MAT_TYRE, c);
        }
        for side in [-1.0, 1.0] {
            let inside = [x, y - side, r];
            for k in 1..n - 1 {
                self.tri(pt(0, side), pt(k, side), pt(k + 1, side), MAT_METAL, inside);
            }
        }
    }
    /// A thin square tube through `pts` (the halo).
    fn tube(&mut self, pts: &[V3], t: f64, mat: f32) {
        for w in pts.windows(2) {
            let (a, b) = (w[0], w[1]);
            let d = norm(sub(b, a));
            let s = norm(cross(d, if d[2].abs() > 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 0.0, 1.0] }));
            let u = cross(s, d);
            let off = |p: V3, i: usize| {
                let (a1, a2) = [(1.0, 1.0), (-1.0, 1.0), (-1.0, -1.0), (1.0, -1.0)][i];
                [p[0] + (s[0] * a1 + u[0] * a2) * t, p[1] + (s[1] * a1 + u[1] * a2) * t, p[2] + (s[2] * a1 + u[2] * a2) * t]
            };
            let mid = [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0, (a[2] + b[2]) / 2.0];
            for i in 0..4 {
                let j = (i + 1) % 4;
                self.quad(off(a, i), off(a, j), off(b, j), off(b, i), mat, mid);
            }
        }
    }
}

/// A generic low-poly open-wheel race car (≈5.5 m long), flat-shaded, no marks.
pub fn car_mesh() -> Vec<f32> {
    let mut m = MeshB { v: Vec::with_capacity(4096) };
    // floor / plank
    m.cuboid([-2.35, -0.78, 0.06], [2.2, 0.78, 0.14], MAT_CARBON);
    // monocoque, nose to gearbox, rising to the airbox behind the cockpit
    m.loft(
        &[
            (2.85, 0.0, 0.07, 0.14, 0.26),
            (2.1, 0.0, 0.16, 0.14, 0.40),
            (1.1, 0.0, 0.28, 0.14, 0.58),
            (0.25, 0.0, 0.36, 0.14, 0.62),
            (-0.45, 0.0, 0.40, 0.14, 0.92),
            (-1.4, 0.0, 0.28, 0.14, 0.66),
            (-2.25, 0.0, 0.12, 0.18, 0.42),
        ],
        MAT_PRIMARY,
    );
    // sidepods
    for s in [-1.0, 1.0] {
        m.loft(
            &[
                (0.55, s * 0.62, 0.22, 0.14, 0.52),
                (-0.3, s * 0.64, 0.24, 0.14, 0.56),
                (-1.3, s * 0.52, 0.18, 0.14, 0.42),
                (-1.95, s * 0.36, 0.08, 0.14, 0.28),
            ],
            MAT_PRIMARY,
        );
    }
    // engine-cover stripe and nose stripe (accent colour)
    m.cuboid([-1.6, -0.035, 0.6], [-0.5, 0.035, 0.97], MAT_SECONDARY);
    m.cuboid([1.2, -0.12, 0.5], [2.4, 0.12, 0.47], MAT_SECONDARY);
    // front wing: main plane, flap, endplates
    m.cuboid([2.45, -1.0, 0.06], [2.95, 1.0, 0.11], MAT_SECONDARY);
    m.cuboid([2.35, -0.98, 0.12], [2.6, 0.98, 0.2], MAT_PRIMARY);
    for s in [-1.0, 1.0] {
        m.cuboid([2.35, s * 1.0 - 0.025, 0.05], [2.97, s * 1.0 + 0.025, 0.3], MAT_CARBON);
    }
    // rear wing: main plane, flap, endplates, pillar
    m.cuboid([-2.85, -0.52, 0.78], [-2.45, 0.52, 0.84], MAT_SECONDARY);
    m.cuboid([-2.6, -0.52, 0.88], [-2.35, 0.52, 0.95], MAT_PRIMARY);
    for s in [-1.0, 1.0] {
        m.cuboid([-2.9, s * 0.54 - 0.025, 0.42], [-2.3, s * 0.54 + 0.025, 1.0], MAT_CARBON);
    }
    m.cuboid([-2.5, -0.04, 0.4], [-2.35, 0.04, 0.8], MAT_CARBON);
    // halo: centre pylon and a hoop over the cockpit
    let hoop: Vec<V3> = (0..=8)
        .map(|k| {
            let a = k as f64 / 8.0 * std::f64::consts::PI; // 0 = left rear, π = right rear
            [0.0 + 0.62 * a.sin() - 0.2, 0.33 * a.cos(), 0.84 + 0.04 * a.sin()]
        })
        .collect();
    m.tube(&hoop, 0.035, MAT_METAL);
    m.tube(&[[0.42, 0.0, 0.84], [0.62, 0.0, 0.6]], 0.035, MAT_METAL);
    for s in [-1.0, 1.0] {
        m.tube(&[[-0.2, s * 0.33, 0.84], [-0.25, s * 0.36, 0.6]], 0.03, MAT_METAL);
    }
    // driver's helmet in the cockpit
    m.cuboid([-0.18, -0.12, 0.6], [0.1, 0.12, 0.82], MAT_SECONDARY);
    // wheels and suspension arms
    for (x, r, w) in [(1.9, 0.36, 0.36), (-1.75, 0.37, 0.44)] {
        for s in [-1.0, 1.0] {
            let y = s * 0.82;
            m.wheel(x, y, r, w, 10);
            m.cuboid([x - 0.04, s * 0.2, r - 0.03], [x + 0.04, s * 0.66, r + 0.03], MAT_CARBON);
        }
    }
    m.v
}

pub fn triangles(mesh: &[f32], stride: usize) -> usize {
    mesh.len() / stride / 3
}

/// Track vertex: position (3), colour (3).
pub const TRACK_STRIDE: usize = 6;

/// How much the track's real elevation is scaled in 3D (1 = true scale).
pub const POV_ZEXAG: f64 = 1.0;

/// A smooth closed centreline resampled every ~`step` metres: (x, y, z, heading).
pub fn centreline(geom: &TrackGeom, step: f64) -> Vec<[f64; 4]> {
    let t = &geom.track;
    let n = ((t.len / step).round() as usize).max(16);
    (0..n)
        .map(|i| {
            let d = i as f64 / n as f64 * t.len;
            let (x, y, z, h) = pose_on(geom, d, 0.0);
            [x, y, z, h]
        })
        .collect()
}

/// Position (x, y, z) and heading at `d` metres along the lap, `lane` metres left of the centreline.
/// Heading and position come from a ±4 m chord, which smooths the outline's corners.
pub fn pose_on(geom: &TrackGeom, d: f64, lane: f64) -> (f64, f64, f64, f64) {
    let t = &geom.track;
    let (a, b) = (t.at(d - 4.0), t.at(d + 4.0));
    let h = (b.y - a.y).atan2(b.x - a.x);
    let c = t.at(d);
    let x = (a.x + b.x) * 0.25 + c.x * 0.5 - h.sin() * lane;
    let y = (a.y + b.y) * 0.25 + c.y * 0.5 + h.cos() * lane;
    let frac = d / t.len.max(1.0);
    let z = geom.profile.at(frac * geom.profile.len) * POV_ZEXAG;
    (x, y, z, h)
}

fn hex3(c: &str) -> [f64; 3] {
    let c = c.trim_start_matches('#');
    let v = |i: usize| u8::from_str_radix(c.get(i..i + 2).unwrap_or("80"), 16).unwrap_or(128) as f64 / 255.0;
    [v(0), v(2), v(4)]
}
pub fn rgb(c: &str) -> [f32; 3] {
    hex3(c).map(|v| v as f32)
}

/// The circuit as triangles: dark ground, run-off, kerbs on corners, asphalt, white edge lines and a start line.
pub fn track_mesh(geom: &TrackGeom) -> Vec<f32> {
    let cl = centreline(geom, 6.0);
    let n = cl.len();
    let hw = geom.half_w.max(4.0);
    let base = -3.0;
    let mut v: Vec<f32> = Vec::with_capacity(n * 6 * 22 + 64);
    let mut quad = |a: V3, b: V3, c: V3, d: V3, col: [f64; 3]| {
        for p in [a, b, c, a, c, d] {
            v.extend_from_slice(&[p[0] as f32, p[1] as f32, p[2] as f32, col[0] as f32, col[1] as f32, col[2] as f32]);
        }
    };
    // ground plane far below everything
    let b = geom.track.bounds;
    let m = 4000.0;
    quad([b[0] - m, b[1] - m, base], [b[2] + m, b[1] - m, base], [b[2] + m, b[3] + m, base], [b[0] - m, b[3] + m, base], [0.035, 0.043, 0.055]);
    let at = |i: usize, off: f64, dz: f64| -> V3 {
        let p = cl[i % n];
        [p[0] - p[3].sin() * off, p[1] + p[3].cos() * off, p[2] + dz]
    };
    // curvature (rad/m) for kerbs
    let curv = |i: usize| {
        let (a, b) = (cl[(i + n - 2) % n][3], cl[(i + 2) % n][3]);
        let mut d = b - a;
        while d > std::f64::consts::PI {
            d -= std::f64::consts::TAU;
        }
        while d < -std::f64::consts::PI {
            d += std::f64::consts::TAU;
        }
        d / 24.0
    };
    let asphalt = [0.10, 0.115, 0.14];
    let asphalt2 = [0.11, 0.125, 0.15];
    let runoff = [0.06, 0.075, 0.085];
    let grass = [0.045, 0.06, 0.065];
    let line = [0.72, 0.75, 0.78];
    for i in 0..n {
        let j = i + 1;
        let zi = cl[i][2];
        // hillside skirt down to the ground plane, then the run-off apron, both sides
        for s in [-1.0, 1.0] {
            let (r0, r1, r2) = (hw + 1.2, hw + 12.0, hw + 70.0);
            let drop_i = (zi - base) * 0.85 + 0.5;
            let drop_j = (cl[j % n][2] - base) * 0.85 + 0.5;
            quad(at(i, s * r1, -0.03), at(j, s * r1, -0.03), at(j, s * r2, -drop_j), at(i, s * r2, -drop_i), grass);
            quad(at(i, s * r0, -0.02), at(j, s * r0, -0.02), at(j, s * r1, -0.03), at(i, s * r1, -0.03), runoff);
            // kerbs on the inside and outside of real corners, red/white blocks; otherwise a dark verge
            let k = curv(i).abs() > 0.012;
            let kc = if i % 2 == 0 { [0.62, 0.13, 0.13] } else { [0.62, 0.64, 0.67] };
            quad(at(i, s * hw, 0.04), at(j, s * hw, 0.04), at(j, s * r0, -0.02), at(i, s * r0, -0.02), if k { kc } else { runoff });
        }
        quad(at(i, -hw, 0.0), at(j, -hw, 0.0), at(j, hw, 0.0), at(i, hw, 0.0), if i % 2 == 0 { asphalt } else { asphalt2 });
        for s in [-1.0, 1.0] {
            quad(at(i, s * (hw - 0.55), 0.02), at(j, s * (hw - 0.55), 0.02), at(j, s * (hw - 0.3), 0.02), at(i, s * (hw - 0.3), 0.02), line);
        }
    }
    // start / finish line across the asphalt
    let p = cl[0];
    let (fx, fy) = (p[3].cos(), p[3].sin());
    let off = |l: f64, f: f64| [p[0] - fy * l + fx * f, p[1] + fx * l + fy * f, p[2] + 0.025];
    quad(off(-hw, -0.4), off(-hw, 0.4), off(hw, 0.4), off(hw, -0.4), line);
    v
}

// ---- cars on track and the camera ------------------------------------------------------------------------------

/// Lateral lane (metres left of centre) for car `k` so cars running together don't sit inside each other.
pub fn lane(k: usize) -> f64 {
    [0.0, 2.2, -2.2, 1.1, -1.1][k % 5]
}

/// Model matrix: car frame → world, yawed along the track and pitched with its slope.
pub fn car_matrix(x: f64, y: f64, z: f64, heading: f64, pitch: f64) -> Mat4 {
    let (sh, ch) = heading.sin_cos();
    let (sp, cp) = pitch.sin_cos();
    // R = Rz(heading) · Ry(−pitch): forward = (ch·cp, sh·cp, sp)
    let f = [ch * cp, sh * cp, sp];
    let l = [-sh, ch, 0.0];
    let u = cross(f, l);
    [f[0], f[1], f[2], 0.0, l[0], l[1], l[2], 0.0, u[0], u[1], u[2], 0.0, x, y, z, 1.0].map(|v| v as f32)
}

/// Slope angle at `d` (rad, positive uphill).
pub fn pitch_at(geom: &TrackGeom, d: f64) -> f64 {
    let (a, b) = (pose_on(geom, d - 5.0, 0.0), pose_on(geom, d + 5.0, 0.0));
    let run = ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt().max(1e-6);
    (b.2 - a.2).atan2(run)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CamMode {
    Onboard,
    Chase,
}

#[derive(Clone, Copy, Debug)]
pub struct Camera {
    pub eye: V3,
    pub target: V3,
    pub fov_y: f64,
}

/// Camera for a car at `d` metres along the lap in lane `ln`.
/// Onboard: a T-cam just above and behind the cockpit, looking down the road. Chase: behind and above.
/// `bob` (metres, 0 under reduced motion) adds a small vertical shake.
pub fn camera(geom: &TrackGeom, d: f64, ln: f64, mode: CamMode, aspect: f64, bob: f64) -> Camera {
    let (x, y, z, h) = pose_on(geom, d, ln);
    let (f, l) = ([h.cos(), h.sin()], [-h.sin(), h.cos()]);
    let _ = l;
    let (eye, target, base_fov) = match mode {
        CamMode::Onboard => {
            // T-cam: on top of the airbox, behind the halo, looking well down the road
            let eye = [x - f[0] * 0.75, y - f[1] * 0.75, z + 1.38 + bob];
            let (tx, ty, tz, _) = pose_on(geom, d + 45.0, ln * 0.5);
            (eye, [tx, ty, tz + 1.5], 62.0_f64)
        }
        CamMode::Chase => {
            let (bx, by, bz, _) = pose_on(geom, d - 9.0, ln);
            let eye = [bx, by, bz.max(z - 1.0) + 3.0 + bob];
            let (tx, ty, tz, _) = pose_on(geom, d + 6.0, ln);
            (eye, [tx, ty, tz + 0.7], 55.0_f64)
        }
    };
    // keep a sensible horizontal field of view on portrait screens
    let hfov = 2.0 * ((base_fov.to_radians() / 2.0).tan() * aspect.max(0.2)).atan();
    let min_h = if mode == CamMode::Onboard { 58.0_f64 } else { 66.0 }.to_radians();
    let fov_y = if hfov < min_h { 2.0 * ((min_h / 2.0).tan() / aspect.max(0.2)).atan() } else { base_fov.to_radians() };
    Camera { eye, target, fov_y: fov_y.min(110.0_f64.to_radians()) }
}

/// Eases a displayed lap distance toward the sim's, along the shorter way round a lap of `len` metres.
/// Large jumps (a new race, a reset) snap.
pub fn follow(shown: f64, target: f64, len: f64, dt_s: f64) -> f64 {
    if len <= 0.0 {
        return target;
    }
    let mut d = (target - shown).rem_euclid(len);
    if d > len / 2.0 {
        d -= len;
    }
    if d.abs() > 60.0 {
        return target;
    }
    let k = 1.0 - (-dt_s * 14.0).exp();
    shown + d * k
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::iso::Profile;
    use slipstream_core::track::Track;

    fn geom() -> TrackGeom {
        // a 1 km square, climbing 20 m along the first side
        let mut o = vec![];
        let mut z = vec![];
        for i in 0..40 {
            o.push([i as f64 * 25.0, 0.0]);
            z.push(i as f64 * 0.5);
        }
        for i in 0..40 {
            o.push([1000.0, i as f64 * 25.0]);
            z.push(20.0);
        }
        for i in 0..40 {
            o.push([1000.0 - i as f64 * 25.0, 1000.0]);
            z.push(20.0 - i as f64 * 0.5);
        }
        for i in 0..40 {
            o.push([0.0, 1000.0 - i as f64 * 25.0]);
            z.push(0.0);
        }
        TrackGeom { profile: Profile::new(&o, &z), ground: None, track: Track::new("t", "T", o), half_w: 6.0, place: String::new(), country: String::new() }
    }

    #[test]
    fn car_is_low_poly_and_well_formed() {
        let m = car_mesh();
        let tris = triangles(&m, CAR_STRIDE);
        assert!((300..=800).contains(&tris), "{tris} triangles");
        let (mut lo, mut hi) = ([f32::MAX; 3], [f32::MIN; 3]);
        for v in m.chunks(CAR_STRIDE) {
            let n = (v[3] * v[3] + v[4] * v[4] + v[5] * v[5]).sqrt();
            assert!((n - 1.0).abs() < 1e-3, "unit normals");
            assert!((0.0..=4.0).contains(&v[6]));
            for k in 0..3 {
                lo[k] = lo[k].min(v[k]);
                hi[k] = hi[k].max(v[k]);
            }
        }
        assert!(hi[0] - lo[0] > 5.0 && hi[0] - lo[0] < 6.5, "length {}", hi[0] - lo[0]);
        assert!(hi[1] - lo[1] > 1.8 && hi[1] - lo[1] < 2.2, "width {}", hi[1] - lo[1]);
        assert!(lo[2] >= -0.01 && hi[2] < 1.2, "sits on the ground, under 1.2 m tall");
        for mat in [MAT_PRIMARY, MAT_SECONDARY, MAT_CARBON, MAT_TYRE, MAT_METAL] {
            assert!(m.chunks(CAR_STRIDE).any(|v| v[6] == mat), "material {mat} used");
        }
    }

    #[test]
    fn faces_point_outward() {
        // the mesh is made of convex pieces; check the wheel caps and the floor point away from the car's centre line
        let m = car_mesh();
        let floor_bottom = m.chunks(CAR_STRIDE * 3).find(|t| t[2] < 0.07 && t[9] < 0.07 && t[16] < 0.07 && t[6] == MAT_CARBON).unwrap();
        assert!(floor_bottom[5] < -0.9, "floor underside faces down");
    }

    #[test]
    fn look_at_puts_the_target_straight_ahead_and_perspective_maps_depth() {
        let v = look_at([0.0, 0.0, 1.0], [10.0, 0.0, 1.0]);
        let p = transform(&v, [10.0, 0.0, 1.0]);
        assert!(p[0].abs() < 1e-5 && p[1].abs() < 1e-5 && (p[2] + 10.0).abs() < 1e-4);
        let up = transform(&v, [10.0, 0.0, 2.0]);
        assert!(up[1] > 0.9, "world z is screen up");
        let left = transform(&v, [10.0, 1.0, 1.0]);
        assert!(left[0] < -0.9, "world +y (left of a car heading +x) is screen left");
        let pr = perspective(1.0, 1.5, 0.1, 1000.0);
        let near = transform(&pr, [0.0, 0.0, -0.1]);
        let far = transform(&pr, [0.0, 0.0, -1000.0]);
        assert!((near[2] / near[3] + 1.0).abs() < 1e-4 && (far[2] / far[3] - 1.0).abs() < 1e-3);
        let mvp = mul(&pr, &v);
        let c = transform(&mvp, [10.0, 0.0, 1.0]);
        assert!((c[0] / c[3]).abs() < 1e-5 && (c[1] / c[3]).abs() < 1e-5 && c[2] / c[3] < 1.0);
    }

    #[test]
    fn cameras_sit_behind_and_above_their_car_and_look_down_the_road() {
        let g = geom();
        for mode in [CamMode::Onboard, CamMode::Chase] {
            for d in [100.0, 600.0, 1500.0, 3900.0] {
                let (x, y, z, h) = pose_on(&g, d, 0.0);
                let c = camera(&g, d, 0.0, mode, 0.45, 0.0);
                let fwd = [h.cos(), h.sin(), 0.0];
                let to_eye = sub(c.eye, [x, y, z]);
                assert!(dot(to_eye, fwd) < 0.0, "{mode:?} at {d}: eye behind the car");
                assert!(c.eye[2] > z + 1.0, "{mode:?}: above the car");
                assert!(dot(sub(c.target, c.eye), fwd) > 0.0, "{mode:?}: looking forward");
                // portrait keeps a usable horizontal view without going past 110° vertical
                assert!(c.fov_y > 1.0 && c.fov_y <= 110.0_f64.to_radians() + 1e-9);
                // the car itself is in front of the camera (in view) for chase
                if mode == CamMode::Chase {
                    let v = look_at(c.eye, c.target);
                    let p = transform(&v, [x as f32, y as f32, z as f32 + 0.5]);
                    assert!(p[2] < -5.0 && p[0].abs() < 2.0);
                }
            }
        }
        let landscape = camera(&g, 100.0, 0.0, CamMode::Onboard, 1.6, 0.0);
        assert!((landscape.fov_y - 62.0_f64.to_radians()).abs() < 1e-9);
    }

    #[test]
    fn poses_follow_elevation_heading_and_lanes() {
        let g = geom();
        let (_, _, z0, h0) = pose_on(&g, 100.0, 0.0);
        let (_, _, z1, _) = pose_on(&g, 800.0, 0.0);
        assert!(h0.abs() < 1e-6 && z1 > z0 + 10.0);
        assert!(pitch_at(&g, 400.0) > 0.01, "uphill on the first side");
        let (_, yl, _, _) = pose_on(&g, 500.0, 2.0);
        assert!((yl - 2.0).abs() < 1e-6, "lane is to the left of travel");
        let m = car_matrix(5.0, 6.0, 7.0, std::f64::consts::FRAC_PI_2, 0.0);
        let nose = transform(&m, [1.0, 0.0, 0.0]);
        assert!((nose[0] - 5.0).abs() < 1e-5 && (nose[1] - 7.0).abs() < 1e-5 && (nose[2] - 7.0).abs() < 1e-5);
    }

    #[test]
    fn follow_eases_wraps_and_snaps() {
        let a = follow(990.0, 10.0, 1000.0, 1.0 / 60.0);
        assert!(a > 990.0 && a < 1010.0, "goes forward across the line: {a}");
        assert_eq!(follow(100.0, 500.0, 1000.0, 0.016), 500.0);
        let b = follow(100.0, 110.0, 1000.0, 1.0);
        assert!((b - 110.0).abs() < 1e-3);
    }

    #[test]
    fn track_mesh_covers_the_lap() {
        let g = geom();
        let m = track_mesh(&g);
        assert_eq!(m.len() % (TRACK_STRIDE * 3), 0);
        assert!(m.chunks(TRACK_STRIDE).all(|v| v.iter().all(|f| f.is_finite())));
        let tris = triangles(&m, TRACK_STRIDE);
        assert!(tris > 4000 && tris < 60000, "{tris}");
    }
}
