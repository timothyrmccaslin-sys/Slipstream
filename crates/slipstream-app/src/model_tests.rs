use super::*;
use crate::view;
use slipstream_core::game::Phase;
use std::cell::RefCell;

const TRACKS: &str = include_str!("../../../web/app/tracks.json");

#[derive(Default)]
struct Mem(RefCell<HashMap<String, String>>);
impl Storage for Mem {
    fn get(&self, k: &str) -> Option<String> {
        self.0.borrow().get(k).cloned()
    }
    fn set(&self, k: &str, v: &str) {
        self.0.borrow_mut().insert(k.into(), v.into());
    }
    fn remove(&self, k: &str) {
        self.0.borrow_mut().remove(k);
    }
}

fn app(q: &str) -> App {
    App::new(TRACKS, &Options::from_query(q), 7).unwrap()
}

fn msg(login: &str, text: &str) -> ChatMessage {
    ChatMessage { login: login.into(), name: login.to_uppercase(), text: text.into(), channel: "#thir13n".into(), ..Default::default() }
}

#[test]
fn loads_all_tracks_and_opens_a_lobby() {
    let a = app("");
    assert_eq!(a.tracks.len(), 64);
    assert_eq!(a.game.phase, Phase::Lobby);
    assert!(a.track_geom().is_some());
    assert_eq!(a.api, DEFAULT_API);
}

#[test]
fn options_parse() {
    let o = Options::from_query("?simspeed=16&laps=2&api=http%3A%2F%2Flocalhost%3A8787&view=leaderboard&channel=Foo");
    assert_eq!(o.simspeed, Some(16.0));
    assert_eq!(o.laps, Some(2));
    assert_eq!(o.api.as_deref(), Some("http://localhost:8787"));
    let a = App::new(TRACKS, &o, 1).unwrap();
    assert_eq!(a.view, View::Leaderboard);
    assert_eq!(a.channel(), "foo");
    assert_eq!(a.game.laps, 2);
}

#[test]
fn joins_batch_car_lookups_and_apply_saved_liveries() {
    let mut a = app("");
    let st = Mem::default();
    a.take_requests();
    a.on_chat(&msg("alice", "!join"), 0.0);
    a.on_chat(&msg("bob", "!join"), 10.0);
    let reqs = a.take_requests();
    assert_eq!(reqs.len(), 1, "one bulk request");
    let (req, call) = &reqs[0];
    assert_eq!(call.url, format!("{DEFAULT_API}/cars?logins=alice,bob"));
    let mut l = Livery::default_for("x");
    l.number = 77;
    let body = serde_json::to_string(&CarsResponse { cars: vec![CarRecord { login: "bob".into(), display_name: "Bob".into(), livery: l.clone(), country: "JP".into() }] }).unwrap();
    a.on_response(req.clone(), 200, &body, &st);
    assert_eq!(a.game.entrant("bob").unwrap().livery, l);
    assert_eq!(a.game.entrant("bob").unwrap().country, "JP", "profile country");
    assert_ne!(a.game.entrant("alice").unwrap().livery.number, 0);
    assert_eq!(a.chat.len(), 2);
    assert_eq!(a.unread.badge(), "", "drawer starts open");
    a.act("chat:toggle", &st, "");
    a.on_chat(&msg("carol", "hi"), 20.0);
    assert_eq!(a.unread.badge(), "1");
}

#[test]
fn bots_only_race_reaches_results_and_asks_to_sign_in() {
    let mut a = app("?simspeed=64&laps=2");
    let st = Mem::default();
    a.act("lobby:bots", &st, "");
    a.act("lobby:start", &st, "");
    assert_eq!(a.game.phase, Phase::Race);
    let mut t = 0.0;
    while a.game.phase != Phase::Results && t < 900_000.0 {
        t += 50.0;
        a.tick(t);
        if (t as u64) % 1000 == 0 {
            let mut p = crate::scene::test_painter();
            crate::scene::draw_race(&mut p, &a);
            assert!(!view::tower(&a).is_empty());
            assert!(view::hud(&a).contains("Lap"));
        }
    }
    assert_eq!(a.game.phase, Phase::Results);
    assert!(view::panel(&a).is_empty(), "results are no longer in the floating panel");
    let html = view::podium(&a);
    assert!(html.contains("Race results"));
    assert!(html.contains("New lobby"));
    let r = a.game.results.as_ref().unwrap();
    let scored = r.rows.iter().filter(|row| slipstream_core::scoring::points_for(row.pos as u32, !row.out) > 0).count();
    assert_eq!(html.matches("class=\"pd-slot p").count(), 3, "three podium slots, empty ones reserved");
    assert_eq!(html.matches("<li style=").count(), scored.saturating_sub(3.min(scored)), "only P4+ points finishers listed");
    assert!(a.post_status.contains("channel owner"));
    assert!(a.take_requests().iter().all(|(r, _)| !matches!(r, Req::PostResults(..))));
}

#[test]
fn purchased_owner_session_posts_results() {
    let mut a = app("?simspeed=64&laps=2");
    let st = Mem::default();
    // payload {"sub":"1","login":"thir13n","name":"THIR13N","exp":9999999999}
    let payload = "eyJzdWIiOiIxIiwibG9naW4iOiJ0aGlyMTNuIiwibmFtZSI6IlRISVIxM04iLCJleHAiOjk5OTk5OTk5OTl9";
    let tok = format!("v1.{payload}.sig");
    assert!(a.boot_session(&st, &format!("#session={tok}")));
    assert_eq!(st.get(SESSION_KEY).as_deref(), Some(tok.as_str()));
    assert_eq!(a.session.as_ref().unwrap().login, "thir13n");
    let reqs = a.take_requests();
    let me = reqs.iter().find(|(r, _)| *r == Req::Me).unwrap();
    assert_eq!(me.1.bearer.as_deref(), Some(tok.as_str()));
    assert_eq!(a.desired_channel(), None, "wait for /me before joining a chat");
    let body = serde_json::to_string(&Me { login: "thir13n".into(), display_name: "THIR13N".into(), broadcaster: true, car: None, purchased: true, country: "US".into() }).unwrap();
    a.on_response(Req::Me, 200, &body, &st);
    assert!(a.session.as_ref().unwrap().broadcaster);
    assert_eq!(a.desired_channel().as_deref(), Some("thir13n"));
    a.set_view(View::Race);
    a.on_chat(&msg("viewer1", "!join"), 0.0);
    a.act("lobby:start", &st, "");
    let mut t = 0.0;
    while a.game.phase != Phase::Results && t < 900_000.0 {
        t += 50.0;
        a.tick(t);
    }
    let reqs = a.take_requests();
    let (_, call) = reqs.iter().find(|(r, _)| matches!(r, Req::PostResults(..))).expect("posts");
    assert_eq!(call.method, "POST");
    assert!(call.url.ends_with("/results"));
    let rep: slipstream_core::api::RaceReport = serde_json::from_str(call.body.as_ref().unwrap()).unwrap();
    rep.check().unwrap();
    assert!(rep.entries.iter().any(|e| e.login == "viewer1" && !e.bot));
}

#[test]
fn auth_errors_and_sign_in_url() {
    let mut a = app("");
    let st = Mem::default();
    assert!(a.boot_session(&st, "#auth_error=not_configured"));
    assert_eq!(a.view, View::Car);
    assert!(a.auth_notice.as_ref().unwrap().contains("isn't switched on"));
    a.auth_configured = Some(true);
    let u = a.act("signin", &st, "https://timothyrmccaslin-sys.github.io/Slipstream/app/?view=car").unwrap();
    assert_eq!(u, format!("{DEFAULT_API}/auth/twitch/start?return=https%3A%2F%2Ftimothyrmccaslin-sys.github.io%2FSlipstream%2Fapp%2F%3Fview%3Dcar"));
    a.auth_configured = Some(false);
    assert!(a.act("signin", &st, "x").is_none());
}

#[test]
fn car_form_edits_validate_and_need_a_session() {
    let mut a = app("");
    let st = Mem::default();
    a.input("primary", "#FF0000");
    a.input("number", "120");
    assert_eq!(a.car_draft.primary, "#ff0000");
    assert_eq!(a.car_draft.number, 99);
    a.act("car:save", &st, "");
    assert!(a.car_status.contains("Sign in"));
    let html = view::car_page(&a);
    assert!(html.contains("value=\"#ff0000\""));
}

#[test]
fn chat_text_is_escaped_in_views() {
    let mut a = app("");
    a.on_chat(&msg("eve", "<img src=x onerror=alert(1)>"), 0.0);
    let h = view::chat(&a, 0);
    assert!(!h.contains("<img"));
    assert!(h.contains("&lt;img"));
    a.on_chat(&msg("ev\"il", "!join"), 0.0);
    assert!(!view::tower(&a).contains("ev\"il"));
}

#[test]
fn leaderboard_view_renders_rows_and_errors() {
    let mut a = app("?view=leaderboard");
    let st = Mem::default();
    assert!(a.take_requests().iter().any(|(r, _)| *r == Req::Leaderboard));
    a.on_response(Req::Leaderboard, 0, "", &st);
    assert!(view::leaderboard(&a).contains("reach the Slipstream server"));
    let lb = Leaderboard { races: 3, rows: vec![slipstream_core::scoring::Standing { login: "a".into(), name: "Ann".into(), points: 43, wins: 1, podiums: 2, starts: 3, best: Some(1) }] };
    a.on_response(Req::Leaderboard, 200, &serde_json::to_string(&lb).unwrap(), &st);
    let h = view::leaderboard(&a);
    assert!(h.contains("Ann") && h.contains("<b>43</b>") && h.contains("3 races"));
}

fn signed_in(login_payload: &str, purchased: bool, q: &str) -> (App, Mem) {
    let mut a = app(q);
    let st = Mem::default();
    let tok = format!("v1.{login_payload}.sig");
    a.boot_session(&st, &format!("#session={tok}"));
    let login = a.session.as_ref().unwrap().login.clone();
    let body = serde_json::to_string(&Me { login: login.clone(), display_name: login, broadcaster: false, car: None, purchased, country: "BR".into() }).unwrap();
    a.on_response(Req::Me, 200, &body, &st);
    (a, st)
}

const ALICE: &str = "eyJzdWIiOiIyIiwibG9naW4iOiJhbGljZSIsIm5hbWUiOiJBbGljZSIsImV4cCI6OTk5OTk5OTk5OX0";
const BOBBY: &str = "eyJzdWIiOiIzIiwibG9naW4iOiJib2JieSIsIm5hbWUiOiJCb2JieSIsImV4cCI6OTk5OTk5OTk5OX0";

#[test]
fn logged_out_nav_has_race_and_no_dashboard() {
    let a = app("?view=dashboard");
    assert_eq!(a.view, View::Dashboard, "until boot_session runs");
    let mut a = a;
    a.boot_session(&Mem::default(), "");
    assert_eq!(a.view, View::Race);
    let n = view::nav(&a);
    assert!(n.contains("nav:race") && !n.contains("nav:buy") && !n.contains("nav:dashboard"));
    assert!(n.contains("My Car") && n.contains("My Driver"));
    assert_eq!(a.desired_channel().as_deref(), Some("thir13n"));
}

#[test]
fn signed_in_without_purchase_sees_buy_instead_of_race() {
    let (mut a, st) = signed_in(ALICE, false, "");
    assert_eq!(a.view, View::Dashboard, "sign-in lands on the dashboard");
    let n = view::nav(&a);
    assert!(n.contains("nav:buy") && !n.contains("nav:race") && n.contains("nav:dashboard"));
    a.act("nav:race", &st, "");
    assert_eq!(a.view, View::Buy);
    let buy = view::buy_page(&a);
    let text: String = buy.split('<').map(|p| p.split_once('>').map_or(p, |x| x.1)).collect();
    assert_eq!(text, "In Early Development - Check Back Soon");
    assert_eq!(a.channel(), "thir13n", "not purchased: no own channel");
    // the Race URL is redirected too
    let (a, _) = signed_in(ALICE, false, "?view=race");
    assert_eq!(a.view, View::Buy);
}

#[test]
fn purchased_session_races_on_its_own_channel() {
    let (mut a, st) = signed_in(BOBBY, true, "?view=race");
    assert_eq!(a.view, View::Race);
    assert_eq!(a.desired_channel().as_deref(), Some("bobby"));
    assert!(view::panel(&a).contains("BOBBY"));
    assert!(view::nav(&a).contains("nav:race"));
    a.act("signout", &st, "");
    assert_eq!(a.channel(), "thir13n", "back to the public channel");
    // ?channel= still wins for testing
    let (a, _) = signed_in(BOBBY, true, "?channel=somebody");
    assert_eq!(a.channel(), "somebody");
}

#[test]
fn dashboard_requests_and_renders_history_and_records() {
    let (mut a, st) = signed_in(ALICE, false, "");
    let reqs = a.take_requests();
    let hist = reqs.iter().find(|(r, _)| *r == Req::History).expect("history");
    assert!(hist.1.url.ends_with("/me/history?limit=50") && hist.1.bearer.is_some());
    assert!(reqs.iter().any(|(r, _)| *r == Req::Records));
    let row = slipstream_core::api::HistoryRow { race_id: "r1".into(), at: 1_796_947_199, track_id: "monza".into(), track_name: "Monza".into(), channel: "thir13n".into(), grid: Some(7), pos: 2, classified: true, entrants: 24, best_lap_s: Some(81.234), points: 18, season: "2026-12".into() };
    let recs = slipstream_core::records::compute(&[row.clone()], 1_796_947_199);
    a.on_response(Req::History, 200, &serde_json::to_string(&History { rows: vec![row] }).unwrap(), &st);
    a.on_response(Req::Records, 200, &serde_json::to_string(&recs).unwrap(), &st);
    let h = view::dashboard(&a);
    for want in ["My Car", "My Driver", "Brazil", "10 Dec 2026", "Monza", "THIR13N", "7 → <b>2nd</b>", "1:21.234", "Personal records", "December 2026", "Most wins in a season"] {
        assert!(h.contains(want), "{want} missing");
    }
}

#[test]
fn driver_page_picks_a_country_and_saves_helmet() {
    let (mut a, st) = signed_in(ALICE, false, "?view=driver");
    assert_eq!(a.view, View::Driver);
    assert_eq!(a.driver_draft.country, "BR");
    a.input("country_q", "usa");
    let h = view::driver_page(&a);
    assert!(h.contains("data-c=\"US\"><button") && h.contains("data-c=\"FR\" hidden"));
    a.act("country:US", &st, "");
    a.input("helmet_primary", "#123456");
    assert_eq!(a.driver_draft.country, "US");
    a.act("country:ZZ", &st, "");
    assert_eq!(a.driver_draft.country, "US", "unknown codes ignored");
    a.take_requests();
    a.act("drv:save", &st, "");
    let reqs = a.take_requests();
    let (_, call) = reqs.iter().find(|(r, _)| matches!(r, Req::PutDriver(_))).expect("put driver");
    assert!(call.url.ends_with("/me/driver") && call.method == "PUT");
    assert!(call.body.as_ref().unwrap().contains("\"country\":\"US\"") && call.body.as_ref().unwrap().contains("#123456"));
    // the car page no longer edits the helmet
    assert!(!view::car_page(&a).contains("helmet_primary"));
}

#[test]
fn chat_join_country_shows_a_flag_in_the_tower() {
    let mut a = app("");
    a.on_chat(&msg("viewer", "!join Germany"), 0.0);
    assert_eq!(a.game.entrant("viewer").unwrap().country, "DE");
    let t = view::tower(&a);
    assert!(t.contains("flags/de.svg") && t.contains("<span class=\"code\">VIE</span>"));
}

#[test]
fn tower_rows_always_have_the_same_slots() {
    let mut a = app("?simspeed=8&laps=3");
    let st = Mem::default();
    a.act("lobby:bots", &st, "");
    a.act("lobby:start", &st, "");
    let mut t = 0.0;
    let mut checked = 0;
    while a.game.phase != Phase::Results && t < 900_000.0 {
        t += 100.0;
        a.tick(t);
        if (t as u64) % 500 == 0 {
            let html = view::tower(&a);
            for row in html.split("<li ").skip(1) {
                // pos, flag, code, int, gap, tyre, pit: 7 slots in every row
                assert_eq!(row.matches("class=\"pos\"").count(), 1);
                assert_eq!(row.matches("class=\"flag").count(), 1);
                assert_eq!(row.matches("class=\"code\"").count(), 1);
                assert_eq!(row.matches("class=\"t int").count(), 1);
                assert_eq!(row.matches("class=\"t gap").count(), 1);
                assert_eq!(row.matches("class=\"ty").count(), 1);
                assert_eq!(row.matches("class=\"pb").count(), 1);
                checked += 1;
            }
            assert!(view::tower_head(&a).contains("LAP"));
        }
    }
    assert!(checked > 100, "checked {checked} t {t} {:?}", a.game.phase);
}

#[test]
fn pit_badge_shows_only_while_in_the_pit() {
    let mut a = app("?simspeed=1&laps=6");
    let st = Mem::default();
    a.act("lobby:bots", &st, "");
    a.act("lobby:start", &st, "");
    let id = a.game.sim.as_ref().unwrap().cars[5].id.clone();
    let badge = |a: &crate::model::App| view::tower_rows(a).into_iter().find(|r| r.id == id).map(|r| r.pit).unwrap();
    let in_pit = |a: &crate::model::App| a.game.sim.as_ref().unwrap().cars.iter().find(|c| c.id == id).unwrap().pit.is_some();
    let mut t = 0.0;
    // let the race get going, then ask that car to pit
    while a.game.sim.as_ref().unwrap().cars.iter().find(|c| c.id == id).unwrap().lap < 2 && t < 900_000.0 {
        t += 100.0;
        a.tick(t);
    }
    assert_eq!(a.game.phase, Phase::Race);
    assert!(!badge(&a), "no badge before pitting");
    let r = a.game.sim.as_mut().unwrap().command(&id, slipstream_core::chat::Command::Pit);
    assert!(!matches!(r, slipstream_core::sim::CmdResult::Ignored), "pit accepted: {r:?}");
    let (mut saw_in, mut saw_out_after) = (false, false);
    while a.game.phase == Phase::Race && t < 900_000.0 {
        t += 100.0;
        a.tick(t);
        if a.game.phase != Phase::Race {
            break;
        }
        let (b, p) = (badge(&a), in_pit(&a));
        assert_eq!(b, p, "badge follows the pit state exactly (t={t})");
        if p {
            saw_in = true;
        } else if saw_in {
            saw_out_after = true;
            // still racing after rejoining: the badge stays off for the rest of the lap
            for _ in 0..50 {
                t += 100.0;
                a.tick(t);
                if a.game.phase != Phase::Race {
                    break;
                }
                assert!(!badge(&a) || in_pit(&a), "badge cleared after rejoining");
            }
            break;
        }
    }
    assert!(saw_in && saw_out_after, "the car pitted and rejoined");
    // the slot is reserved either way (hidden with visibility, same markup)
    assert!(view::tower(&a).contains("pb off"));
}

