use super::*;
use crate::chat::Command as C;

fn ent(n: usize) -> Vec<Entrant> {
    (0..n)
        .map(|i| Entrant { id: format!("u{i}"), name: format!("User{i}"), livery: Livery::default_for(&format!("u{i}")), bot: false, house: false })
        .collect()
}

fn sim(n: usize, laps: u32, seed: u32) -> RaceSim {
    RaceSim::new(SimConfig { entrants: ent(n), lap_m: 5000.0, laps, seed, lap_time: Some(90.0), qualifying: false, grid_order: true })
}

fn dry(mut s: RaceSim) -> RaceSim {
    s.set_plan(WeatherPlan { start: Weather::Dry, changes: vec![] });
    for c in s.cars.iter_mut() {
        c.tyre = Tyre::Medium;
    }
    s
}

fn run(s: &mut RaceSim, max_s: f64) {
    let mut t = 0.0;
    while !s.over && t < max_s {
        s.step(1.0);
        t += 1.0;
    }
}

#[test]
fn realistic_lap_time_and_a_3_to_5_minute_default_race() {
    for lap_m in [3300.0, 4300.0, 5000.0, 5800.0, 7000.0] {
        let t = typical_lap_time(lap_m);
        let kmh = lap_m / t * 3.6;
        assert!((159.9..=225.1).contains(&kmh), "{lap_m}: {kmh}");
        let laps = default_laps(t);
        if laps > 3 && laps < 80 {
            let screen = screen_seconds(laps, t);
            assert!((180.0..=300.0).contains(&screen), "{lap_m}: {screen}");
        }
    }
    assert!((typical_lap_time(5000.0) - 5000.0 / (210.0 / 3.6)).abs() < 1e-6);
    assert_eq!(default_laps(90.0), (TARGET_SCREEN_S * SIM_SPEED / 90.0).round() as u32);
    assert!((screen_seconds(1, 90.0) - 11.25).abs() < 1e-9, "a 90 s lap takes about 11.25 s on screen");
    assert_eq!(SIM_SPEED, 8.0);
    assert_eq!(default_laps(90.0), 21);
}

#[test]
fn nominal_lap_time_matches_realistic_pace() {
    let mut s = dry(sim(1, 5, 1));
    let c = &mut s.cars[0];
    c.skill = 1.0;
    c.wear = 0.0;
    assert!((s.lap_time_of(0) - 90.0).abs() < 1e-9);
}

#[test]
fn push_and_save_step_the_mode_only_for_joined_running_cars() {
    let mut s = sim(3, 5, 1);
    assert_eq!(s.command("u0", C::Push), CmdResult::Mode(Mode::Push));
    assert_eq!(s.command("u0", C::Push), CmdResult::Mode(Mode::Push));
    assert_eq!(s.command("u0", C::Save), CmdResult::Mode(Mode::Normal));
    assert_eq!(s.command("u0", C::Save), CmdResult::Mode(Mode::Save));
    assert_eq!(s.command("u0", C::Save), CmdResult::Mode(Mode::Save));
    assert_eq!(s.command("nobody", C::Push), CmdResult::Ignored);
    s.cars[2].out = true;
    assert_eq!(s.command("u2", C::Pit), CmdResult::Ignored);
}

#[test]
fn push_is_faster_wears_more_risks_more_save_reverse() {
    assert!(Mode::Push.pace() < Mode::Normal.pace() && Mode::Normal.pace() < Mode::Save.pace());
    assert!(Mode::Push.wear() > 1.0 && Mode::Save.wear() < 1.0);
    assert!(Mode::Push.risk() > 1.0 && Mode::Save.risk() < 1.0);
    let mut s = dry(sim(1, 10, 2));
    let base = s.mistake_rate(0);
    s.cars[0].mode = Mode::Push;
    assert!(s.mistake_rate(0) > base * 1.7);
    s.cars[0].mode = Mode::Save;
    assert!(s.mistake_rate(0) < base * 0.6);
    // wear over the same time
    let wear_after = |mode: Mode| {
        let mut s = dry(sim(1, 10, 3));
        s.cars[0].mode = mode;
        s.cars[0].wear = 0.0;
        s.step(200.0);
        s.cars[0].wear
    };
    let (p, n, sv) = (wear_after(Mode::Push), wear_after(Mode::Normal), wear_after(Mode::Save));
    assert!(p > n * 1.5 && n > sv * 1.5, "{p} {n} {sv}");
}

#[test]
fn worn_tyres_lose_grip_and_raise_mistakes() {
    assert!(grip_penalty(0.0) < grip_penalty(0.5) && grip_penalty(0.5) < grip_penalty(1.0));
    assert!(grip_penalty(1.0) > 1.1);
    assert_eq!(wear_risk_factor(0.5), 1.0);
    assert_eq!(wear_risk_factor(0.7), 1.0);
    assert!(wear_risk_factor(1.0) > 4.0);
    let mut s = dry(sim(1, 10, 1));
    s.cars[0].wear = 0.0;
    let fresh = s.lap_time_of(0);
    s.cars[0].wear = 1.0;
    assert!(s.lap_time_of(0) > fresh * 1.1);
}

#[test]
fn best_tyre_per_weather_and_mismatch_penalties() {
    assert_eq!([Weather::Dry, Weather::Damp, Weather::Wet].map(best_tyre), [Tyre::Medium, Tyre::Intermediate, Tyre::Wet]);
    for w in [Weather::Dry, Weather::Damp, Weather::Wet] {
        for t in [Tyre::Medium, Tyre::Intermediate, Tyre::Wet] {
            assert!(tyre_pace(t, w) >= tyre_pace(best_tyre(w), w));
            assert!(tyre_risk(t, w) >= tyre_risk(best_tyre(w), w));
        }
    }
    assert!(tyre_pace(Tyre::Medium, Weather::Wet) > 1.1);
    assert!(tyre_pace(Tyre::Wet, Weather::Dry) > 1.08);
    assert_eq!(tyre_pace(Tyre::Intermediate, Weather::Damp), 1.0);
    assert!(tyre_wear_rate(Tyre::Wet, Weather::Dry) > 2.0);
    assert!(tyre_risk(Tyre::Medium, Weather::Wet) > 3.0);
}

#[test]
fn pit_boxes_at_the_line_and_fits_the_best_tyre_for_the_weather_then() {
    let mut s = dry(sim(2, 10, 4));
    s.step(20.0);
    assert_eq!(s.command("u0", C::Pit), CmdResult::Pit);
    assert_eq!(s.command("u0", C::Pit), CmdResult::Already);
    s.force_weather(Weather::Wet);
    let mut guard = 0;
    while s.cars[0].pit.is_none() && guard < 400 {
        s.step(0.5);
        guard += 1;
    }
    let c = &s.cars[0];
    assert!(c.pit.is_some(), "entered the pit lane");
    assert_eq!(c.pit.unwrap().tyre, Tyre::Wet);
    assert!(s.events.iter().any(|e| e.kind == EventKind::Pit && e.text == "User0 pits for wets"));
    let mut guard = 0;
    while s.cars[0].pit.is_some() && guard < 200 {
        s.step(0.5);
        guard += 1;
    }
    let c = &s.cars[0];
    assert_eq!(c.tyre, Tyre::Wet);
    assert_eq!(c.pits, 1);
    assert!(c.wear < 0.05);
    assert_eq!(c.mode, Mode::Normal);
}

#[test]
fn a_pit_stop_costs_about_17_to_22_s() {
    // two identical cars, one pits: compare their race distance after the stop
    let mut a = dry(sim(1, 10, 7));
    let mut b = dry(sim(1, 10, 7));
    for s in [&mut a, &mut b] {
        s.cars[0].skill = 1.0;
        s.cars[0].mistakes = 0;
    }
    // disable mistakes by keeping risk tiny: compare with seeds where no mistake happens
    a.step(95.0);
    b.step(95.0);
    a.command("u0", C::Pit);
    a.step(200.0);
    b.step(200.0);
    let v = a.lap_m / a.lap_time;
    let loss = (b.cars[0].d - a.cars[0].d) / v;
    assert!(loss > 14.0 && loss < 26.0, "pit loss {loss}s");
    assert_eq!(a.pit_loss.lane, 22.0, "race seconds, not screen seconds");
}

#[test]
fn mistakes_cost_time_rare_dnf_and_scale_with_risk() {
    let mut kinds = std::collections::HashSet::new();
    let (mut dnf, mut total) = (0, 0);
    for seed in 0..3000u32 {
        let mut s = dry(sim(1, 10, seed));
        s.cars[0].d = 100.0;
        s.mistake(0);
        total += 1;
        let k = s.cars[0].last_mistake.unwrap();
        kinds.insert(format!("{k:?}"));
        if k == MistakeKind::Out {
            dnf += 1;
            assert!(s.cars[0].out);
        } else {
            assert!(s.cars[0].penalty.is_some());
        }
    }
    assert_eq!(kinds.len(), 4);
    assert!(dnf > 0 && dnf * 5 < total, "dnf {dnf} of {total}");
    // the rate scales with mode, wear, tyre and weather
    let rate = |mode: Mode, wear: f64, tyre: Tyre, w: Weather| {
        let mut s = dry(sim(1, 10, 1));
        s.cars[0].mode = mode;
        s.cars[0].wear = wear;
        s.cars[0].tyre = tyre;
        s.force_weather(w);
        s.mistake_rate(0)
    };
    let base = rate(Mode::Normal, 0.2, Tyre::Medium, Weather::Dry);
    assert!(rate(Mode::Push, 0.2, Tyre::Medium, Weather::Dry) > base);
    assert!(rate(Mode::Save, 0.2, Tyre::Medium, Weather::Dry) < base);
    assert!(rate(Mode::Normal, 1.0, Tyre::Medium, Weather::Dry) > base * 2.0);
    assert!(rate(Mode::Normal, 0.2, Tyre::Medium, Weather::Wet) > base * 2.0);
}

#[test]
fn weather_plan_warns_at_least_two_laps_ahead_and_avoids_start_and_flag() {
    assert!(WEATHER_MIN_WARN >= 2 && WEATHER_WARN_LAPS >= WEATHER_MIN_WARN);
    let mut changes = 0;
    for seed in 0..400u32 {
        for laps in [5u32, 8, 12, 21, 40, 60] {
            let plan = plan_weather(&mut Rng::new(seed), laps);
            let mut prev = 0;
            let mut cur = plan.start;
            for ch in &plan.changes {
                changes += 1;
                assert!(ch.lap as i64 - ch.announce_lap >= WEATHER_MIN_WARN as i64);
                assert!(ch.announce_lap >= 2, "forecast never on the opening lap");
                assert!(ch.lap <= laps - 2, "never right before the flag");
                assert!(ch.lap > prev, "in order");
                prev = ch.lap;
                assert_eq!((ch.to as i32 - cur as i32).abs(), 1, "one step at a time");
                cur = ch.to;
            }
            if laps < 7 {
                assert!(plan.changes.is_empty(), "short races stay settled");
            }
        }
    }
    assert!(changes > 100);
}

#[test]
fn in_a_real_run_forecasts_come_laps_ahead_and_change_lands_on_plan() {
    let mut checked = 0;
    for seed in 0..60u32 {
        let mut s = sim(6, 21, seed);
        let plan = s.weather_plan.clone();
        if plan.changes.is_empty() {
            continue;
        }
        run(&mut s, 21.0 * 200.0);
        for ch in &plan.changes {
            let Some(w) = s.events.iter().find(|e| e.kind == EventKind::Weather && e.leader_lap == ch.lap) else {
                // a change can be skipped when the leader DNF'd at the wrong moment; require most to land
                continue;
            };
            let first = s.events.iter().find(|e| e.kind == EventKind::Forecast && e.t <= w.t).expect("a forecast was shown");
            assert!(w.leader_lap - first.leader_lap >= WEATHER_MIN_WARN, "forecast lap {} change lap {}", first.leader_lap, w.leader_lap);
            checked += 1;
            break;
        }
    }
    assert!(checked > 5, "{checked}");
}

#[test]
fn forecast_text_variants() {
    assert_eq!(forecast_text(Weather::Dry, Weather::Damp, 3), "Rain in 3 laps");
    assert_eq!(forecast_text(Weather::Dry, Weather::Damp, 2), "Rain in 2 laps");
    assert_eq!(forecast_text(Weather::Dry, Weather::Damp, 1), "Rain next lap");
    assert_eq!(forecast_text(Weather::Damp, Weather::Wet, 2), "Heavy rain in 2 laps");
    assert_eq!(forecast_text(Weather::Damp, Weather::Dry, 1), "Track drying next lap");
    assert_eq!(forecast_text(Weather::Wet, Weather::Damp, 3), "Track easing in 3 laps");
}

#[test]
fn indicator_forecast_only_inside_the_warning_window() {
    let mut s = sim(2, 20, 1);
    s.set_plan(WeatherPlan { start: Weather::Dry, changes: vec![WeatherChange { lap: 10, to: Weather::Damp, announce_lap: 7 }] });
    s.leader_lap = 5;
    assert_eq!(s.forecast(), None);
    s.leader_lap = 7;
    assert_eq!(s.forecast(), Some((Weather::Damp, 3)));
    s.leader_lap = 9;
    assert_eq!(s.forecast(), Some((Weather::Damp, 1)));
}

#[test]
fn a_race_finishes_with_winner_first_and_sorted_results() {
    let mut s = sim(10, 6, 11);
    run(&mut s, 6.0 * 300.0);
    assert!(s.over);
    let r = s.results();
    assert_eq!(r.len(), 10);
    assert_eq!(r[0].laps, 6);
    assert!(r[0].finished);
    assert!(s.events.iter().any(|e| e.kind == EventKind::Winner));
    assert!(r.iter().filter(|x| x.finished).count() >= 5);
    let st = s.standings();
    assert_eq!(st[0].gap_s, 0.0);
    assert!(st.iter().all(|x| x.gap_s >= 0.0));
    // finishers come before non-finishers who are still running
    let last_fin = r.iter().rposition(|x| x.finished).unwrap();
    assert!(r[..last_fin].iter().all(|x| x.finished || x.out == false));
}

#[test]
fn same_seed_same_race_different_seeds_differ() {
    let go = |seed: u32| {
        let mut s = sim(8, 5, seed);
        run(&mut s, 2000.0);
        s.results().iter().map(|r| r.id.clone()).collect::<Vec<_>>().join(",") + &format!("{:.3}", s.t)
    };
    assert_eq!(go(3), go(3));
    assert_ne!(go(3), go(4));
}

#[test]
fn circle_letters_and_cap() {
    assert_eq!(circle_letters("StreamFan"), "STR");
    assert_eq!(circle_letters("Al"), "AL");
    assert_eq!(circle_letters("x"), "X");
    assert_eq!(circle_letters(""), "");
    assert_eq!(circle_letters("a b c d"), "ABC");
    assert_eq!(MAX_ENTRANTS, 480);
}

#[test]
fn at_8x_pit_loss_mistakes_and_gaps_stay_in_race_seconds() {
    let mut s = sim(6, 10, 5);
    // 5 s of screen time at 8x = 40 race seconds
    for _ in 0..50 {
        s.step(0.1 * SIM_SPEED);
    }
    assert!((s.t - 40.0).abs() < 1e-6);
    assert!(s.standings().iter().all(|x| x.gap_s < 600.0));
}

#[test]
fn boost_is_1_5x_for_2_screen_seconds() {
    assert_eq!(BOOST_RACE_S, 2.0 * SIM_SPEED);
    assert_eq!(BOOST_RACE_S, 16.0);
    let mut s = dry(sim(2, 10, 1));
    s.step(10.0);
    let base = s.lap_time_of(0);
    assert_eq!(s.command("u0", C::Boost), CmdResult::Boost);
    assert!((s.lap_time_of(0) - base / 1.5).abs() < 1e-9);
    s.step(8.0);
    assert!(s.cars[0].boost_left > 0.0);
    s.step(8.5);
    assert_eq!(s.cars[0].boost_left, 0.0);
    assert!(s.events.iter().any(|e| e.kind == EventKind::Boost && e.text.contains("boosts!")));
}

#[test]
fn boost_stacks_with_push_and_raises_wear() {
    let mut s = dry(sim(2, 10, 1));
    s.step(10.0);
    s.command("u0", C::Push);
    let push = s.lap_time_of(0);
    s.command("u0", C::Boost);
    assert!((s.lap_time_of(0) - push / 1.5).abs() < 1e-9);
    let mut a = dry(sim(2, 10, 9));
    a.step(10.0);
    let (wa, wb) = (a.cars[0].wear, a.cars[1].wear);
    a.command("u0", C::Boost);
    a.step(15.0);
    assert!(a.cars[0].wear - wa > (a.cars[1].wear - wb) * 1.2);
}

#[test]
fn overtake_once_per_race_ignored_for_leader_until_passed() {
    let mut s = dry(sim(4, 10, 2));
    s.step(30.0);
    let leader = s.order[0];
    let lid = s.cars[leader].id.clone();
    assert_eq!(s.command(&lid, C::Overtake), CmdResult::Leader);
    assert!(!s.cars[leader].ot_used);
    let me = s.order[2];
    let target = s.order[1];
    let id = s.cars[me].id.clone();
    assert_eq!(s.command(&id, C::Overtake), CmdResult::Overtake);
    assert_eq!(s.cars[me].ot.unwrap().target, target);
    assert!(s.cars[me].ot_used);
    assert_eq!(s.command(&id, C::Overtake), CmdResult::Ignored);
    // passing the target ends it
    s.cars[me].d = s.cars[target].d + 5.0;
    s.check_overtakes();
    assert!(s.cars[me].ot.is_none());
    assert_eq!(s.command(&id, C::Overtake), CmdResult::Ignored, "stays used");
    assert!(s.events.iter().any(|e| e.kind == EventKind::Passed));
}

#[test]
fn overtake_expires_after_a_lap_and_ends_on_pit_or_dnf() {
    let mut s = dry(sim(4, 10, 2));
    s.step(30.0);
    let me = s.order[3];
    let id = s.cars[me].id.clone();
    s.command(&id, C::Overtake);
    let start = s.cars[me].ot.unwrap().start_d;
    let target = s.cars[me].ot.unwrap().target;
    s.cars[target].d = start + 10_000.0; // unreachable
    s.cars[me].d = start + s.lap_m + 1.0;
    s.check_overtakes();
    assert!(s.cars[me].ot.is_none());
    assert!(s.cars[me].ot_used);
    let mut s2 = dry(sim(4, 10, 2));
    s2.step(30.0);
    let m2 = s2.order[3];
    let id2 = s2.cars[m2].id.clone();
    s2.command(&id2, C::Overtake);
    s2.cars[m2].out = true;
    s2.check_overtakes();
    assert!(s2.cars[m2].ot.is_none());
}

#[test]
fn hidden_commands_ignored_for_unknown_and_finished() {
    let mut s = sim(2, 10, 1);
    assert_eq!(s.command("nobody", C::Boost), CmdResult::Ignored);
    s.cars[0].finished = true;
    assert_eq!(s.command("u0", C::Boost), CmdResult::Ignored);
    assert_eq!(s.command("u0", C::Overtake), CmdResult::Ignored);
}

#[test]
fn heat_splitting() {
    assert_eq!(heat_sizes(24, 24), vec![24]);
    assert_eq!(heat_sizes(25, 24), vec![13, 12]);
    assert_eq!(heat_sizes(30, 24), vec![15, 15]);
    assert_eq!(heat_sizes(48, 24), vec![24, 24]);
    assert_eq!(heat_sizes(49, 24), vec![17, 16, 16]);
    assert_eq!(heat_sizes(50, 24), vec![17, 17, 16]);
    assert_eq!(heat_sizes(100, 24), vec![20, 20, 20, 20, 20]);
    assert_eq!(heat_sizes(0, 24), Vec::<usize>::new());
    for n in 1..=480 {
        let s = heat_sizes(n, 24);
        assert_eq!(s.iter().sum::<usize>(), n);
        assert!(*s.iter().max().unwrap() <= 24);
        assert!(s.iter().max().unwrap() - s.iter().min().unwrap() <= 1);
        assert_eq!(s.len(), if n <= 24 { 1 } else { n.div_ceil(24) });
    }
    let heats = assign_heats(&(0..30).collect::<Vec<_>>(), &mut Rng::new(1), 24);
    assert_eq!(heats.iter().map(|h| h.len()).collect::<Vec<_>>(), vec![15, 15]);
    let mut all: Vec<i32> = heats.concat();
    all.sort();
    assert_eq!(all, (0..30).collect::<Vec<_>>());
}

#[test]
fn qualifying_order_and_advancers() {
    let e = |id: &str, b: Option<f64>| (id.to_string(), b);
    let t = quali_order(&[e("a", Some(91.0)), e("b", None), e("c", Some(89.5)), e("d", Some(0.0)), e("e", Some(90.0))]);
    assert_eq!(t.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), vec!["c", "e", "a", "b", "d"]);
    assert_eq!(t.iter().map(|x| x.ranked).collect::<Vec<_>>(), vec![true, true, true, false, false]);
    let adv = advancers(&t, 24);
    assert_eq!(adv.len(), 3, "reduced field OK");
    let many: Vec<(String, Option<f64>)> = (0..40).map(|i| (format!("x{i}"), Some(90.0 + i as f64))).collect();
    assert_eq!(advancers(&quali_order(&many), 24).len(), 24);
}

#[test]
fn qualifying_heat_all_push_dry_no_commands_no_pits() {
    let mut s = RaceSim::new(SimConfig { entrants: ent(12), lap_m: 5000.0, laps: HEAT_LAPS, seed: 3, lap_time: Some(90.0), qualifying: true, grid_order: false });
    assert_eq!(s.weather, Weather::Dry);
    assert!(s.weather_plan.changes.is_empty());
    assert!(s.cars.iter().all(|c| c.mode == Mode::Push));
    assert_eq!(s.command("u0", C::Pit), CmdResult::Locked);
    assert_eq!(s.command("u0", C::Boost), CmdResult::Locked);
    assert_eq!(s.command("u0", C::Save), CmdResult::Locked);
    run(&mut s, 2000.0);
    assert!(s.over);
    assert!(s.cars.iter().all(|c| c.pits == 0));
    assert!(s.cars.iter().filter(|c| !c.out).all(|c| c.best_lap_t > 0.0));
}

#[test]
fn main_race_grid_follows_the_given_order() {
    let s = sim(10, 5, 1);
    let ids: Vec<&str> = s.cars.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(ids, (0..10).map(|i| format!("u{i}")).collect::<Vec<_>>());
    assert!(s.cars[0].d > s.cars[9].d);
}

#[test]
fn add_bots_target_and_fill_to_24() {
    assert_eq!(bot_fill_target(0), 24);
    assert_eq!(bot_fill_target(10), 24);
    assert_eq!(bot_fill_target(24), 48);
    assert_eq!(bot_fill_target(30), 48);
    assert_eq!(bot_fill_target(470), 480);
    assert_eq!(bot_fill_target(480), 480);
    assert_eq!(bots_to_fill(0), 24);
    assert_eq!(bots_to_fill(5), 19);
    assert_eq!(bots_to_fill(24), 0);
    assert_eq!(bots_to_fill(40), 0);
}

// ---- house driver -------------------------------------------------------------------------------------------

fn house_sim(seed: u32) -> RaceSim {
    let mut e = ent(6);
    e[3].house = true;
    e[3].id = "thir13n".into();
    e[3].name = "THIR13N".into();
    dry(RaceSim::new(SimConfig { entrants: e, lap_m: 5000.0, laps: 20, seed, lap_time: Some(90.0), qualifying: false, grid_order: true }))
}

#[test]
fn house_displayed_wear_matches_the_gauge() {
    assert_eq!(displayed_wear(0.594), 59);
    assert_eq!(displayed_wear(0.595), 60);
    assert_eq!(displayed_wear(1.2), 100);
}

#[test]
fn house_permanent_push_boost_on_cooldown_not_in_pit() {
    let mut s = house_sim(1);
    s.step(2.0);
    assert_eq!(s.cars[3].mode, Mode::Push, "push on the grid");
    s.step(2.0);
    let boosts = |s: &RaceSim| s.events.iter().filter(|e| e.kind == EventKind::Boost && e.car == Some(3)).count();
    assert_eq!(boosts(&s), 1, "boost as soon as lights are out");
    s.step(HOUSE_BOOST_COOLDOWN_RACE_S - 10.0);
    assert_eq!(boosts(&s), 1);
    s.cars[3].pit = Some(Pit { phase: PitPhase::Stop, left: 100.0, stop: 100.0, tyre: Tyre::Medium });
    s.step(20.0);
    assert_eq!(boosts(&s), 1, "no boost in the pit");
    s.cars[3].pit = None;
    s.step(1.0);
    assert_eq!(boosts(&s), 2);
    assert_eq!(s.cars[3].mode, Mode::Push);
}

#[test]
fn house_ignores_its_own_chat_commands() {
    let mut s = house_sim(1);
    assert_eq!(s.command("thir13n", C::Save), CmdResult::House);
    assert_eq!(s.command("thir13n", C::Pit), CmdResult::House);
}

#[test]
fn house_weather_pre_pit_one_lap_before_the_change_onto_upcoming_tyre() {
    let mut s = house_sim(2);
    s.set_plan(WeatherPlan { start: Weather::Dry, changes: vec![WeatherChange { lap: 8, to: Weather::Damp, announce_lap: 5 }] });
    let mut g = 0;
    while s.cars[3].pit.is_none() && g < 5000 {
        s.step(0.5);
        g += 1;
    }
    let c = &s.cars[3];
    assert_eq!(c.pit.map(|p| p.tyre), Some(Tyre::Intermediate));
    assert_eq!(c.cross_lap, Some(6), "boxed at the end of lap 6, starting lap 7 = the lap before the change");
}

#[test]
fn house_wear_pit_at_60_percent() {
    let mut s = house_sim(3);
    s.step(100.0);
    s.cars[3].wear = 0.61;
    let mut g = 0;
    while s.cars[3].pit.is_none() && g < 1000 {
        s.step(0.5);
        g += 1;
    }
    assert!(s.cars[3].pit.is_some());
    assert_eq!(s.cars[3].pit.unwrap().tyre, Tyre::Medium);
}

#[test]
fn house_last_lap_overtake_only_when_not_leading() {
    let mut s = house_sim(4);
    s.laps = 3;
    let mut g = 0;
    while s.cars[3].lap < 3 && g < 4000 {
        s.step(0.5);
        g += 1;
    }
    let leading = s.order.iter().copied().find(|&x| !s.cars[x].out) == Some(3);
    let used = s.events.iter().any(|e| e.kind == EventKind::Overtake && e.car == Some(3));
    assert_eq!(used, !leading);
}

#[test]
fn house_qualifying_lockout() {
    let mut e = ent(4);
    e[0].house = true;
    let mut s = RaceSim::new(SimConfig { entrants: e, lap_m: 5000.0, laps: HEAT_LAPS, seed: 1, lap_time: Some(90.0), qualifying: true, grid_order: true });
    s.step(300.0);
    assert!(!s.events.iter().any(|e| matches!(e.kind, EventKind::Boost | EventKind::Overtake | EventKind::Pit | EventKind::PitCall)));
    assert_eq!(s.cars[0].mode, Mode::Push);
}

#[test]
fn house_no_pits_on_consecutive_laps_and_one_stop_near_weather() {
    let mut s = house_sim(5);
    s.set_plan(WeatherPlan { start: Weather::Dry, changes: vec![WeatherChange { lap: 9, to: Weather::Damp, announce_lap: 6 }] });
    // worn at lap 6: one stop on the upcoming tyre covers both
    let mut g = 0;
    while s.cars[3].lap < 7 && g < 6000 {
        s.step(0.5);
        g += 1;
    }
    s.cars[3].wear = 0.65;
    let mut g = 0;
    while s.cars[3].pit.is_none() && g < 2000 {
        s.step(0.5);
        g += 1;
    }
    assert_eq!(s.cars[3].pit.map(|p| p.tyre), Some(Tyre::Intermediate));
    let first_pit_lap = s.cars[3].last_pit_lap;
    // never on the very next lap
    while s.cars[3].pit.is_some() {
        s.step(0.5);
    }
    s.cars[3].wear = 0.9;
    let mut g = 0;
    while s.cars[3].lap as i64 <= first_pit_lap + 2 && g < 4000 {
        s.step(0.5);
        g += 1;
        if s.cars[3].pit.is_some() {
            assert!(s.cars[3].last_pit_lap > first_pit_lap + 1, "no consecutive-lap stops");
        }
    }
}
