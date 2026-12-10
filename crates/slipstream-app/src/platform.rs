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
