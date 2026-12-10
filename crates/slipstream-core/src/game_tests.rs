use super::*;

fn tracks() -> Vec<TrackMeta> {
    vec![
        TrackMeta { id: "a".into(), name: "Alpha Ring".into(), lap_m: 5000.0 },
        TrackMeta { id: "b".into(), name: "Beta Park".into(), lap_m: 4300.0 },
    ]
}

fn msg(login: &str, text: &str) -> ChatMessage {
    ChatMessage { login: login.into(), name: login.to_uppercase(), text: text.into(), channel: "#thir13n".into(), ..Default::default() }
}

fn fast(s: Settings) -> Settings {
    Settings { speed: 64.0, laps: Some(3), ..s }
}

/// Run the game clock until `f` holds (or give up).
fn until(g: &mut Game, mut f: impl FnMut(&Game) -> bool, max_ms: f64) -> bool {
    let mut t = 0.0;
    while t < max_ms {
        if f(g) {
            return true;
        }
        g.advance(100.0);
        t += 100.0;
    }
    f(g)
}

#[test]
fn lobby_opens_with_house_driver_first_and_a_track() {
    let mut g = Game::new(1, tracks(), Settings::default());
    g.open_lobby();
    assert_eq!(g.phase, Phase::Lobby);
    assert!(g.track.is_some());
    assert_eq!(g.entrants.len(), 1);
    assert!(g.entrants[0].house);
    assert_eq!(g.entrants[0].name, "THIR13N");
    let out = g.drain();
    assert!(out.contains(&Out::FetchCars(vec!["thir13n".into()])));
    assert!(out.iter().any(|o| matches!(o, Out::TrackChanged(_))));
}

#[test]
fn chat_join_with_rate_limit_and_fetch_request() {
    let mut g = Game::new(1, tracks(), Settings { house_on: false, ..Settings::default() });
    g.open_lobby();
    g.drain();
    g.on_chat(&msg("viewer1", "!join"), 0.0);
    g.on_chat(&msg("viewer1", "!join"), 100.0);
    g.on_chat(&msg("viewer2", "hello"), 100.0);
    assert_eq!(g.entrants.len(), 1);
    assert_eq!(g.drain(), vec![Out::FetchCars(vec!["viewer1".into()])]);
    g.apply_livery("viewer1", Livery { number: 44, ..Livery::default_for("z") });
    assert_eq!(g.entrants[0].livery.number, 44);
}

#[test]
fn countdown_is_manual_and_starts_the_race_at_zero() {
    let mut g = Game::new(2, tracks(), fast(Settings::default()));
    g.open_lobby();
    g.advance(120_000.0);
    assert_eq!(g.phase, Phase::Lobby, "no automatic countdown");
    g.start_countdown();
    assert!(g.countdown_running);
    g.advance(30_000.0);
    g.cancel_countdown();
    assert!(!g.countdown_running);
    assert!(g.notice.contains("cancelled"));
    g.start_countdown();
    for _ in 0..61 {
        g.advance(1000.0);
    }
    assert_ne!(g.phase, Phase::Lobby);
    assert_eq!(g.entrants.len(), 24, "filled to 24 with bots");
}

#[test]
fn countdown_setting_steps_and_clamps() {
    let mut g = Game::new(2, tracks(), Settings::default());
    g.set_countdown(-10);
    assert_eq!(g.settings.countdown_s, COUNTDOWN_MIN);
    g.set_countdown(100);
    assert_eq!(g.settings.countdown_s, COUNTDOWN_MAX);
}

#[test]
fn without_fill_a_race_needs_two_drivers() {
    let mut g = Game::new(3, tracks(), Settings { house_on: false, fill_on: false, ..Settings::default() });
    g.open_lobby();
    assert!(!g.start_race());
    g.join("a", "A", false);
    assert!(!g.start_race());
    g.start_countdown();
    g.advance(61_000.0);
    assert_eq!(g.phase, Phase::Lobby);
    assert!(g.notice.contains("fewer than 2"));
    g.join("b", "B", false);
    assert!(g.start_race());
    assert_eq!(g.entrants.len(), 2);
}

#[test]
fn add_bots_to_next_multiple_of_24_capped_at_480() {
    let mut g = Game::new(4, tracks(), Settings::default());
    g.open_lobby();
    assert_eq!(g.entrants.len(), 1);
    g.add_bots();
    assert_eq!(g.entrants.len(), 24);
    g.add_bots();
    assert_eq!(g.entrants.len(), 48);
    for _ in 0..30 {
        g.add_bots();
    }
    assert_eq!(g.entrants.len(), 480);
    assert!(!g.join("late", "Late", false), "ceiling");
    let mut ids: Vec<&str> = g.entrants.iter().map(|e| e.id.as_str()).collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 480);
}

#[test]
fn a_bots_only_race_runs_to_results_and_reports() {
    let mut g = Game::new(5, tracks(), fast(Settings { house_on: false, ..Settings::default() }));
    g.open_lobby();
    g.drain();
    assert!(g.start_race());
    assert!(until(&mut g, |g| g.phase == Phase::Results, 600_000.0));
    let r = g.results.as_ref().unwrap();
    assert_eq!(r.rows.len(), 24);
    let out = g.drain();
    let rep = out.iter().find_map(|o| if let Out::RaceFinished(r) = o { Some(r.clone()) } else { None }).unwrap();
    assert_eq!(rep.entries.len(), 24);
    assert!(rep.entries.iter().all(|e| e.bot));
    rep.check().unwrap();
}

#[test]
fn more_than_24_run_qualifying_heats_then_top_24_race() {
    let mut g = Game::new(6, tracks(), fast(Settings::default()));
    g.open_lobby();
    for i in 0..29 {
        g.join(&format!("v{i}"), &format!("V{i}"), false);
    }
    assert_eq!(g.entrants.len(), 30);
    assert!(g.start_race());
    assert_eq!(g.stage, Stage::Quali);
    assert_eq!(g.heats.iter().map(|h| h.len()).collect::<Vec<_>>(), vec![15, 15]);
    assert!(g.sim.as_ref().unwrap().qualifying);
    assert_eq!(g.sim.as_ref().unwrap().laps, HEAT_LAPS);
    // chat commands are locked in heats
    g.on_chat(&msg("v0", "!pit"), 0.0);
    assert!(g.sim.as_ref().unwrap().cars.iter().all(|c| !c.pit_req));
    assert!(until(&mut g, |g| g.phase == Phase::HeatCard, 600_000.0));
    assert!(!g.last_heat());
    g.next_from_heat_card();
    assert_eq!(g.heat_idx, 1);
    assert!(until(&mut g, |g| g.phase == Phase::HeatCard, 600_000.0));
    assert!(g.last_heat());
    // the heat card advances by itself after 10 s
    assert!(until(&mut g, |g| g.phase == Phase::Race && g.stage == Stage::Race, 11_000.0));
    let n = g.sim.as_ref().unwrap().cars.len();
    assert!(n <= 24 && n >= 2);
    assert!(!g.sim.as_ref().unwrap().qualifying);
    assert!(until(&mut g, |g| g.phase == Phase::Results, 600_000.0));
}

#[test]
fn hidden_commands_only_in_race_and_boost_once_a_minute() {
    let mut g = Game::new(7, tracks(), Settings { house_on: false, laps: Some(3), ..Settings::default() });
    g.open_lobby();
    g.on_chat(&msg("v1", "!join"), 0.0);
    g.on_chat(&msg("v1", "!boost"), 10.0);
    assert!(g.sim.is_none());
    g.start_race();
    g.advance(1000.0); // past the grid hold
    g.on_chat(&msg("v1", "!boost"), 2000.0);
    let boosts = |g: &Game| g.sim.as_ref().unwrap().events.iter().filter(|e| e.kind == EventKind::Boost).count();
    assert_eq!(boosts(&g), 1);
    g.on_chat(&msg("v1", "!boost"), 30_000.0);
    assert_eq!(boosts(&g), 1, "cooldown");
    g.on_chat(&msg("v1", "!boost"), 62_001.0);
    assert_eq!(boosts(&g), 2);
}

#[test]
fn house_driver_ignores_its_own_chat() {
    let mut g = Game::new(8, tracks(), fast(Settings::default()));
    g.open_lobby();
    g.start_race();
    g.advance(1000.0);
    let before = g.sim.as_ref().unwrap().cars.iter().find(|c| c.house).unwrap().mode;
    g.on_chat(&msg("thir13n", "!save"), 5000.0);
    assert_eq!(g.sim.as_ref().unwrap().cars.iter().find(|c| c.house).unwrap().mode, before);
}

#[test]
fn auto_mode_opens_a_new_lobby_on_a_new_track_and_starts_the_countdown() {
    let mut g = Game::new(9, tracks(), fast(Settings { auto_on: true, ..Settings::default() }));
    g.open_lobby();
    let first = g.track.clone().unwrap().id;
    g.start_race();
    assert!(until(&mut g, |g| g.phase == Phase::Results, 600_000.0));
    assert!(g.auto.pending());
    assert!(until(&mut g, |g| g.phase == Phase::Lobby, 16_000.0));
    assert!(g.countdown_running);
    assert_ne!(g.track.clone().unwrap().id, first);
    assert!(g.entrants[0].house);
}

#[test]
fn auto_toggle_in_idle_lobby_starts_countdown() {
    let mut g = Game::new(9, tracks(), Settings::default());
    g.open_lobby();
    g.set_auto(true);
    assert!(g.countdown_running);
}
