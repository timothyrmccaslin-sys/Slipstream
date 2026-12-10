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
    let body = serde_json::to_string(&CarsResponse { cars: vec![CarRecord { login: "bob".into(), display_name: "Bob".into(), livery: l.clone() }] }).unwrap();
    a.on_response(req.clone(), 200, &body, &st);
    assert_eq!(a.game.entrant("bob").unwrap().livery, l);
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
    a.act("tog:house", &st, "");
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
    let html = view::panel(&a);
    assert!(html.contains("Results"));
    assert!(html.contains("<table"));
    assert!(a.post_status.contains("THIR13N"));
    assert!(a.take_requests().iter().all(|(r, _)| !matches!(r, Req::PostResults(..))));
}

#[test]
fn broadcaster_session_posts_results() {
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
    let body = serde_json::to_string(&Me { login: "thir13n".into(), display_name: "THIR13N".into(), broadcaster: true, car: None }).unwrap();
    a.on_response(Req::Me, 200, &body, &st);
    assert!(a.session.as_ref().unwrap().broadcaster);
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
