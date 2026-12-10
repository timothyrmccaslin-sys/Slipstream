//! Slipstream app: platform-agnostic state, views and drawing, plus a thin web shell (wasm-bindgen + web-sys).
//!
//! Layering (no UI framework):
//! - [`model::App`]: all app state; driven by `tick`, chat lines, button actions and network responses.
//! - [`view`]: pure functions from state to small HTML fragments (escaped), diffed by the shell.
//! - [`scene`]: draws the track map, cars, helmet and car preview through the [`platform::Painter`] trait.
//! - [`platform`]: the traits a platform implements (painter, storage) and the HTTP request description.
//! - `web` (wasm32 only): DOM/canvas/WebSocket/fetch/localStorage glue.

pub mod fmt;
pub mod iso;
pub mod model;
pub mod platform;
pub mod pov;
pub mod scene;
pub mod view;

#[cfg(target_arch = "wasm32")]
mod web;
#[cfg(target_arch = "wasm32")]
mod web_pov;
