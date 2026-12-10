//! Slipstream core: everything about the chat race that does not touch a screen, a socket or a clock.
//!
//! * [`sim`]: the seeded race simulation (tyres, weather, mistakes, pit stops, hidden commands).
//! * [`game`]: the lobby / qualifying / race / results flow driven by chat and by the streamer's controls.
//! * [`chat`]: Twitch IRC parsing, chat-command parsing and per-user rate limiting.
//! * [`scoring`]: championship points and leaderboard aggregation.
//! * [`country`]: ISO country codes for driver flags and `!join <country>` parsing.
//! * [`livery`]: car and helmet colours, validation and the default livery for viewers without an account.
//! * [`track`]: circuit outline geometry (distance along the lap -> position and heading).
//! * [`api`]: the JSON shapes shared by the app and the Worker.
//!
//! All time inside the simulation is race time in seconds; the game runs it at [`sim::SIM_SPEED`]x real time.

pub mod api;
pub mod auto_mode;
pub mod chat;
pub mod country;
pub mod game;
pub mod livery;
pub mod records;
pub mod rng;
pub mod scoring;
pub mod sim;
pub mod track;
