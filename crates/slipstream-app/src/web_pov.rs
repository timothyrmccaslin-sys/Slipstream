//! WebGL2 renderer for the driver point-of-view (web shell only). Meshes, poses and the camera come from
//! [`crate::pov`]; this file only owns GL objects and issues draw calls: sky (1), track (1), cars (1, instanced).

use crate::model::App;
use crate::pov::{self, CamMode};
use wasm_bindgen::JsCast;
use web_sys::{HtmlCanvasElement, WebGl2RenderingContext as GL, WebGlBuffer, WebGlProgram, WebGlUniformLocation, WebGlVertexArrayObject};

const INST: usize = 22; // mat4 + primary rgb + secondary rgb
const MAX_CARS: usize = 64;
const FOG: [f32; 3] = [0.071, 0.098, 0.141];
const SKY_TOP: [f32; 3] = [0.02, 0.027, 0.047];
const SUN: [f32; 3] = [-0.42, 0.48, 0.77];
const DPR_CAP: f64 = 2.0;

const CAR_VS: &str = r#"#version 300 es
layout(location=0) in vec3 p; layout(location=1) in vec3 n; layout(location=2) in float m;
layout(location=3) in vec4 c0; layout(location=4) in vec4 c1; layout(location=5) in vec4 c2; layout(location=6) in vec4 c3;
layout(location=7) in vec3 k1; layout(location=8) in vec3 k2;
uniform mat4 vp; uniform vec3 eye;
out vec3 vN; out vec3 vC; out float vD;
void main() {
  mat4 M = mat4(c0, c1, c2, c3);
  vec4 w = M * vec4(p, 1.0);
  vN = mat3(M) * n;
  vC = m < 0.5 ? k1 : m < 1.5 ? k2 : m < 2.5 ? vec3(0.06, 0.07, 0.085) : m < 3.5 ? vec3(0.03, 0.03, 0.035) : vec3(0.34, 0.37, 0.42);
  vD = distance(w.xyz, eye);
  gl_Position = vp * w;
}"#;
const CAR_FS: &str = r#"#version 300 es
precision mediump float;
in vec3 vN; in vec3 vC; in float vD;
uniform vec3 sun; uniform vec3 fogc; uniform float fogd;
out vec4 o;
void main() {
  vec3 N = normalize(vN);
  float l = max(dot(N, sun), 0.0);
  float hemi = 0.5 + 0.5 * N.z;
  vec3 c = vC * (0.22 + 0.3 * hemi + 0.8 * l);
  float f = 1.0 - exp(-vD * fogd);
  o = vec4(mix(c, fogc, f), 1.0);
}"#;
const TRK_VS: &str = r#"#version 300 es
layout(location=0) in vec3 p; layout(location=1) in vec3 c;
uniform mat4 vp; uniform vec3 eye;
out vec3 vC; out float vD;
void main() { vC = c; vD = distance(p, eye); gl_Position = vp * vec4(p, 1.0); }"#;
const TRK_FS: &str = r#"#version 300 es
precision mediump float;
in vec3 vC; in float vD;
uniform vec3 fogc; uniform float fogd;
out vec4 o;
void main() { float f = 1.0 - exp(-vD * fogd); o = vec4(mix(vC, fogc, f), 1.0); }"#;
const SKY_VS: &str = r#"#version 300 es
out float y;
void main() { vec2 q = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0; y = q.y; gl_Position = vec4(q, 0.999, 1.0); }"#;
const SKY_FS: &str = r#"#version 300 es
precision mediump float;
in float y;
uniform float hy; uniform vec3 fogc; uniform vec3 top;
out vec4 o;
void main() { float t = smoothstep(hy - 0.02, hy + 0.9, y); o = vec4(mix(fogc, top, t), 1.0); }"#;

struct Prog {
    p: WebGlProgram,
    vp: Option<WebGlUniformLocation>,
    eye: Option<WebGlUniformLocation>,
    fogc: Option<WebGlUniformLocation>,
    fogd: Option<WebGlUniformLocation>,
    sun: Option<WebGlUniformLocation>,
    hy: Option<WebGlUniformLocation>,
    top: Option<WebGlUniformLocation>,
}

pub struct PovGl {
    gl: GL,
    canvas: HtmlCanvasElement,
    car: Prog,
    trk: Prog,
    sky: Prog,
    car_vao: WebGlVertexArrayObject,
    car_verts: i32,
    inst_buf: WebGlBuffer,
    trk_vao: WebGlVertexArrayObject,
    trk_buf: WebGlBuffer,
    trk_verts: i32,
    trk_key: String,
    sky_vao: WebGlVertexArrayObject,
    inst: Vec<f32>,
    shown: Vec<f64>,
    shown_key: String,
    last_t: f64,
    pub reduce_motion: bool,
    pub tris_car: usize,
    pub tris_track: usize,
}

fn shader(gl: &GL, kind: u32, src: &str) -> Option<web_sys::WebGlShader> {
    let s = gl.create_shader(kind)?;
    gl.shader_source(&s, src);
    gl.compile_shader(&s);
    if gl.get_shader_parameter(&s, GL::COMPILE_STATUS).as_bool() != Some(true) {
        web_sys::console::warn_1(&gl.get_shader_info_log(&s).unwrap_or_default().into());
        return None;
    }
    Some(s)
}

fn program(gl: &GL, vs: &str, fs: &str) -> Option<Prog> {
    let p = gl.create_program()?;
    gl.attach_shader(&p, &shader(gl, GL::VERTEX_SHADER, vs)?);
    gl.attach_shader(&p, &shader(gl, GL::FRAGMENT_SHADER, fs)?);
    gl.link_program(&p);
    if gl.get_program_parameter(&p, GL::LINK_STATUS).as_bool() != Some(true) {
        web_sys::console::warn_1(&gl.get_program_info_log(&p).unwrap_or_default().into());
        return None;
    }
    let u = |n: &str| gl.get_uniform_location(&p, n);
    Some(Prog { vp: u("vp"), eye: u("eye"), fogc: u("fogc"), fogd: u("fogd"), sun: u("sun"), hy: u("hy"), top: u("top"), p })
}

/// Upload `data` into the bound ARRAY_BUFFER without copying it into a fresh JS array.
fn upload(gl: &GL, data: &[f32], usage: u32) {
    // SAFETY: the view is used immediately, before any Rust allocation can move wasm memory.
    unsafe {
        let view = js_sys::Float32Array::view(data);
        gl.buffer_data_with_array_buffer_view(GL::ARRAY_BUFFER, &view, usage);
    }
}

impl PovGl {
    pub fn new(canvas: &HtmlCanvasElement) -> Option<PovGl> {
        let opts = js_sys::Object::new();
        let _ = js_sys::Reflect::set(&opts, &"antialias".into(), &true.into());
        let _ = js_sys::Reflect::set(&opts, &"alpha".into(), &false.into());
        let _ = js_sys::Reflect::set(&opts, &"powerPreference".into(), &"high-performance".into());
        let gl: GL = canvas.get_context_with_context_options("webgl2", &opts).ok()??.dyn_into().ok()?;
        let car = program(&gl, CAR_VS, CAR_FS)?;
        let trk = program(&gl, TRK_VS, TRK_FS)?;
        let sky = program(&gl, SKY_VS, SKY_FS)?;
        // car: shared mesh + per-instance matrix and colours
        let mesh = pov::car_mesh();
        let car_vao = gl.create_vertex_array()?;
        gl.bind_vertex_array(Some(&car_vao));
        let vb = gl.create_buffer()?;
        gl.bind_buffer(GL::ARRAY_BUFFER, Some(&vb));
        upload(&gl, &mesh, GL::STATIC_DRAW);
        let st = (pov::CAR_STRIDE * 4) as i32;
        for (loc, size, off) in [(0u32, 3, 0), (1, 3, 12), (2, 1, 24)] {
            gl.enable_vertex_attrib_array(loc);
            gl.vertex_attrib_pointer_with_i32(loc, size, GL::FLOAT, false, st, off);
        }
        let inst_buf = gl.create_buffer()?;
        gl.bind_buffer(GL::ARRAY_BUFFER, Some(&inst_buf));
        gl.buffer_data_with_i32(GL::ARRAY_BUFFER, (MAX_CARS * INST * 4) as i32, GL::DYNAMIC_DRAW);
        let ist = (INST * 4) as i32;
        for (loc, size, off) in [(3u32, 4, 0), (4, 4, 16), (5, 4, 32), (6, 4, 48), (7, 3, 64), (8, 3, 76)] {
            gl.enable_vertex_attrib_array(loc);
            gl.vertex_attrib_pointer_with_i32(loc, size, GL::FLOAT, false, ist, off);
            gl.vertex_attrib_divisor(loc, 1);
        }
        // track
        let trk_vao = gl.create_vertex_array()?;
        gl.bind_vertex_array(Some(&trk_vao));
        let trk_buf = gl.create_buffer()?;
        gl.bind_buffer(GL::ARRAY_BUFFER, Some(&trk_buf));
        let ts = (pov::TRACK_STRIDE * 4) as i32;
        for (loc, size, off) in [(0u32, 3, 0), (1, 3, 12)] {
            gl.enable_vertex_attrib_array(loc);
            gl.vertex_attrib_pointer_with_i32(loc, size, GL::FLOAT, false, ts, off);
        }
        let sky_vao = gl.create_vertex_array()?;
        gl.bind_vertex_array(None);
        Some(PovGl {
            tris_car: pov::triangles(&mesh, pov::CAR_STRIDE),
            car_verts: (mesh.len() / pov::CAR_STRIDE) as i32,
            gl,
            canvas: canvas.clone(),
            car,
            trk,
            sky,
            car_vao,
            inst_buf,
            trk_vao,
            trk_buf,
            trk_verts: 0,
            trk_key: String::new(),
            sky_vao,
            inst: Vec::with_capacity(MAX_CARS * INST),
            shown: Vec::with_capacity(MAX_CARS),
            shown_key: String::new(),
            last_t: 0.0,
            reduce_motion: false,
            tris_track: 0,
        })
    }

    pub fn lost(&self) -> bool {
        self.gl.is_context_lost()
    }

    /// Draw one frame for the selected driver. `t` is the rAF timestamp (ms).
    pub fn render(&mut self, app: &App, t: f64, dpr: f64) {
        let Some(geom) = app.track_geom() else { return };
        let (cw, ch) = (self.canvas.client_width() as f64, self.canvas.client_height() as f64);
        if cw < 2.0 || ch < 2.0 {
            return;
        }
        let r = dpr.clamp(1.0, DPR_CAP);
        let (bw, bh) = ((cw * r).round() as u32, (ch * r).round() as u32);
        if self.canvas.width() != bw || self.canvas.height() != bh {
            self.canvas.set_width(bw);
            self.canvas.set_height(bh);
        }
        let gl = &self.gl;
        if self.trk_key != geom.track.id {
            let m = pov::track_mesh(geom);
            gl.bind_buffer(GL::ARRAY_BUFFER, Some(&self.trk_buf));
            upload(gl, &m, GL::STATIC_DRAW);
            self.trk_verts = (m.len() / pov::TRACK_STRIDE) as i32;
            self.tris_track = pov::triangles(&m, pov::TRACK_STRIDE);
            self.trk_key = geom.track.id.clone();
            let _ = self.canvas.set_attribute("data-tris", &format!("car {} x instances, track {}", self.tris_car, self.tris_track));
        }
        let dt = if self.last_t > 0.0 { ((t - self.last_t) / 1000.0).clamp(0.0, 0.25) } else { 1.0 };
        self.last_t = t;
        let len = geom.track.len.max(1.0);
        // cars: sim positions (eased between steps) or the grid in the lobby
        self.inst.clear();
        let sel = app.selected.as_deref();
        let mut focus: Option<(f64, f64)> = None;
        let race_key = app.game.sim.as_ref().map(|s| (s.cars.len(), s.laps, s.qualifying));
        let key_now = format!("{}{:?}", geom.track.id, race_key);
        if key_now != self.shown_key {
            self.shown.clear();
            self.shown_key = key_now;
        }
        let mut put = |inst: &mut Vec<f32>, shown: &mut Vec<f64>, k: usize, target: f64, ln: f64, prim: &str, sec: &str, id: &str| {
            if k >= MAX_CARS {
                return;
            }
            if shown.len() <= k {
                shown.resize(k + 1, target);
            }
            shown[k] = pov::follow(shown[k], target, len, dt);
            let d = shown[k];
            let (x, y, z, h) = pov::pose_on(geom, d, ln);
            let m = pov::car_matrix(x, y, z, h, pov::pitch_at(geom, d));
            inst.extend_from_slice(&m);
            inst.extend_from_slice(&pov::rgb(prim));
            inst.extend_from_slice(&pov::rgb(sec));
            if Some(id) == sel {
                focus = Some((d, ln));
            }
        };
        match &app.game.sim {
            Some(sim) => {
                let lap_m = sim.lap_m.max(1.0);
                for (k, c) in sim.cars.iter().enumerate() {
                    let ln = if c.pit.is_some() { -4.5 } else { pov::lane(k) };
                    put(&mut self.inst, &mut self.shown, k, c.d / lap_m * len, ln, &c.livery.primary, &c.livery.secondary, &c.id);
                }
            }
            None => {
                for (k, e) in app.game.entrants.iter().take(MAX_CARS).enumerate() {
                    let ln = if k % 2 == 0 { 2.2 } else { -2.2 };
                    put(&mut self.inst, &mut self.shown, k, -(k as f64) * 8.0 - 6.0, ln, &e.livery.primary, &e.livery.secondary, &e.id);
                }
            }
        }
        let (fd, fl) = focus.unwrap_or((0.0, 0.0));
        let aspect = cw / ch;
        let moving = app.game.sim.as_ref().is_some_and(|s| !s.over) && app.game.phase == slipstream_core::game::Phase::Race;
        let bob = if self.reduce_motion || !moving || app.pov_cam == CamMode::Chase { 0.0 } else { (t * 0.031).sin() * 0.012 + (t * 0.057).sin() * 0.006 };
        let cam = pov::camera(geom, fd, fl, app.pov_cam, aspect, bob);
        let proj = pov::perspective(cam.fov_y, aspect, 0.15, 2500.0);
        let view = pov::look_at(cam.eye, cam.target);
        let vp = pov::mul(&proj, &view);
        // horizon height on screen for the sky gradient
        let fx = cam.target[0] - cam.eye[0];
        let fy = cam.target[1] - cam.eye[1];
        let fl2 = (fx * fx + fy * fy).sqrt().max(1e-6);
        let far = [(cam.eye[0] + fx / fl2 * 2000.0) as f32, (cam.eye[1] + fy / fl2 * 2000.0) as f32, cam.eye[2] as f32];
        let hp = pov::transform(&vp, far);
        let hy = if hp[3] > 0.0 { (hp[1] / hp[3]).clamp(-1.5, 1.5) } else { -1.0 };
        let eye = [cam.eye[0] as f32, cam.eye[1] as f32, cam.eye[2] as f32];
        let fogd = 0.0016f32;

        gl.viewport(0, 0, bw as i32, bh as i32);
        gl.enable(GL::DEPTH_TEST);
        gl.depth_func(GL::LEQUAL);
        gl.disable(GL::CULL_FACE);
        gl.clear_color(FOG[0], FOG[1], FOG[2], 1.0);
        gl.clear(GL::COLOR_BUFFER_BIT | GL::DEPTH_BUFFER_BIT);
        // sky (no depth write)
        gl.depth_mask(false);
        gl.use_program(Some(&self.sky.p));
        gl.uniform1f(self.sky.hy.as_ref(), hy);
        gl.uniform3fv_with_f32_array(self.sky.fogc.as_ref(), &FOG);
        gl.uniform3fv_with_f32_array(self.sky.top.as_ref(), &SKY_TOP);
        gl.bind_vertex_array(Some(&self.sky_vao));
        gl.draw_arrays(GL::TRIANGLES, 0, 3);
        gl.depth_mask(true);
        // track
        gl.use_program(Some(&self.trk.p));
        gl.uniform_matrix4fv_with_f32_array(self.trk.vp.as_ref(), false, &vp);
        gl.uniform3fv_with_f32_array(self.trk.eye.as_ref(), &eye);
        gl.uniform3fv_with_f32_array(self.trk.fogc.as_ref(), &FOG);
        gl.uniform1f(self.trk.fogd.as_ref(), fogd);
        gl.bind_vertex_array(Some(&self.trk_vao));
        gl.draw_arrays(GL::TRIANGLES, 0, self.trk_verts);
        // cars, one instanced draw
        let n = (self.inst.len() / INST) as i32;
        if n > 0 {
            gl.use_program(Some(&self.car.p));
            gl.uniform_matrix4fv_with_f32_array(self.car.vp.as_ref(), false, &vp);
            gl.uniform3fv_with_f32_array(self.car.eye.as_ref(), &eye);
            gl.uniform3fv_with_f32_array(self.car.fogc.as_ref(), &FOG);
            gl.uniform1f(self.car.fogd.as_ref(), fogd);
            let s = SUN;
            let l = (s[0] * s[0] + s[1] * s[1] + s[2] * s[2]).sqrt();
            gl.uniform3f(self.car.sun.as_ref(), s[0] / l, s[1] / l, s[2] / l);
            gl.bind_vertex_array(Some(&self.car_vao));
            gl.bind_buffer(GL::ARRAY_BUFFER, Some(&self.inst_buf));
            // SAFETY: view used immediately, no allocation in between
            unsafe {
                let view = js_sys::Float32Array::view(&self.inst);
                gl.buffer_sub_data_with_i32_and_array_buffer_view(GL::ARRAY_BUFFER, 0, &view);
            }
            gl.draw_arrays_instanced(GL::TRIANGLES, 0, self.car_verts, n);
        }
        gl.bind_vertex_array(None);
    }

    /// Forget the frame clock so the next open doesn't ease from stale positions.
    pub fn reset_clock(&mut self) {
        self.last_t = 0.0;
    }
}
