//! What a platform shell provides. The web shell implements these with web-sys; a native shell can implement the
//! same traits later (e.g. a 2D vector renderer and a file store).

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Align {
    Left,
    Center,
    Right,
}

/// Minimal 2D drawing surface (canvas-2D-like). Coordinates in CSS pixels.
pub trait Painter {
    fn size(&self) -> (f64, f64);
    fn clear(&mut self, color: &str);
    fn alpha(&mut self, a: f64);
    fn fill_rect(&mut self, x: f64, y: f64, w: f64, h: f64, color: &str);
    fn fill_poly(&mut self, pts: &[(f64, f64)], color: &str);
    fn stroke_poly(&mut self, pts: &[(f64, f64)], closed: bool, color: &str, width: f64);
    fn circle(&mut self, x: f64, y: f64, r: f64, fill: Option<&str>, stroke: Option<(&str, f64)>);
    fn text(&mut self, x: f64, y: f64, s: &str, color: &str, size: f64, weight: u16, align: Align);
    /// Fill the whole surface with a radial gradient, `inner` at the centre to `outer` at the corners.
    fn backdrop(&mut self, inner: &str, outer: &str);
    /// Draw an RGBA image of `w × h` pixels through the affine map `m` = [a, b, c, d, e, f]
    /// (pixel (u, v) lands at (a·u + c·v + e, b·u + d·v + f)), smoothly interpolated.
    fn image(&mut self, w: usize, h: usize, rgba: &[u8], m: [f64; 6]);
    /// Draw a static layer once and reuse it while `key` is unchanged (the web shell keeps an offscreen canvas at
    /// device-pixel resolution). Implementations without a cache simply call `draw` on themselves.
    fn cached(&mut self, key: &str, draw: &mut dyn FnMut(&mut dyn Painter));
}

/// Key-value persistence (localStorage on the web).
pub trait Storage {
    fn get(&self, key: &str) -> Option<String>;
    fn set(&self, key: &str, value: &str);
    fn remove(&self, key: &str);
}

/// An HTTP call for the shell to perform; the response goes back to `App::on_response` with the same `req`.
#[derive(Clone, Debug, PartialEq)]
pub struct HttpCall {
    pub method: &'static str,
    pub url: String,
    pub body: Option<String>,
    pub bearer: Option<String>,
}
