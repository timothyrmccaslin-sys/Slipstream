//! Pure view functions: state → small HTML fragments. All dynamic text goes through [`esc`].

use crate::fmt;
use crate::model::{App, View};
use slipstream_core::game::{Phase, Stage, COUNTDOWN_MAX, COUNTDOWN_MIN};
use slipstream_core::livery::{ink_on, Livery};
use slipstream_core::sim::{circle_letters, displayed_wear, forecast_text, RaceSim};
use std::fmt::Write;

pub fn esc(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            '\'' => o.push_str("&#39;"),
            c => o.push(c),
        }
    }
    o
}

/// Only `#rrggbb` reaches a style attribute.
fn col(c: &str) -> &str {
    if slipstream_core::livery::is_hex_color(c) { c } else { "#a3afc2" }
}

pub fn badge(name: &str, l: &Livery, cls: &str) -> String {
    format!(
        "<span class=\"badge {cls}\" style=\"--p:{};--s:{};--i:{}\" aria-hidden=\"true\">{}</span>",
        col(&l.primary),
        col(&l.secondary),
        ink_on(&l.primary),
        esc(&circle_letters(name))
    )
}

fn btn(act: &str, label: &str, cls: &str) -> String {
    format!("<button type=\"button\" class=\"btn {cls}\" data-act=\"{act}\">{label}</button>")
}

fn toggle(act: &str, label: &str, on: bool) -> String {
    format!("<button type=\"button\" class=\"tog\" role=\"switch\" aria-checked=\"{on}\" data-act=\"{act}\"><span class=\"knob\"></span>{label}</button>")
}

pub fn nav(app: &App) -> String {
    let cur = |v: View| if app.view == v { " aria-current=\"page\"" } else { "" };
    let user = match &app.session {
        Some(s) => format!("<span class=\"who\">{}</span>", esc(&s.name)),
        None => btn("signin", "Sign in", "ghost small"),
    };
    format!(
        "<button type=\"button\" data-act=\"nav:race\"{}>Race</button><button type=\"button\" data-act=\"nav:leaderboard\"{}>Leaderboard</button>\
         <button type=\"button\" data-act=\"nav:car\"{}>My car</button>{user}",
        cur(View::Race),
        cur(View::Leaderboard),
        cur(View::Car)
    )
}

/// HUD across the top of the race view.
pub fn hud(app: &App) -> String {
    let g = &app.game;
    let track = esc(&g.track_name());
    let place = app.track_geom().map(|t| esc(&[t.place.as_str(), t.country.as_str()].iter().filter(|s| !s.is_empty()).cloned().collect::<Vec<_>>().join(", "))).unwrap_or_default();
    let mut s = format!("<div class=\"hud-track\"><b>{track}</b><span>{place}</span></div>");
    match (g.phase, &g.sim) {
        (Phase::Race, Some(sim)) => {
            let lead = sim.order.first().map(|&i| &sim.cars[i]);
            let lap = lead.map_or(0, |c| c.lap.min(sim.laps).max(1));
            let stage = if g.stage == Stage::Quali { format!("Qualifying · Heat {}/{}", g.heat_idx + 1, g.heats.len()) } else { "Race".into() };
            let _ = write!(s, "<div class=\"hud-stat\"><span>{stage}</span><b>Lap {lap}/{}</b></div>", sim.laps);
            let _ = write!(s, "<div class=\"hud-stat\"><span>Weather</span><b class=\"wx-{}\">{}</b></div>", sim.weather.name(), sim.weather.name());
            if let Some((to, laps)) = sim.forecast() {
                let _ = write!(s, "<div class=\"hud-fc\">{}</div>", esc(&forecast_text(sim.weather, to, laps)));
            }
        }
        (Phase::Lobby, _) => {
            let _ = write!(s, "<div class=\"hud-stat\"><span>Lobby</span><b>{} lap{}</b></div>", g.laps, if g.laps == 1 { "" } else { "s" });
            let _ = write!(s, "<div class=\"hud-stat\"><span>Drivers</span><b>{}</b></div>", g.entrants.len());
            if g.countdown_running {
                let _ = write!(s, "<div class=\"hud-stat live\"><span>Lights out in</span><b>{}s</b></div>", (g.countdown_left_ms / 1000.0).ceil().max(0.0));
            }
        }
        (Phase::HeatCard, _) => {
            let _ = write!(s, "<div class=\"hud-stat\"><span>Qualifying</span><b>Heat {} done</b></div>", g.heat_idx + 1);
        }
        (Phase::Results, _) => s.push_str("<div class=\"hud-stat\"><span>Race</span><b>Finished</b></div>"),
        _ => {}
    }
    s
}

/// Bare command list, upper left of the race view.
pub fn commands(app: &App) -> String {
    let g = &app.game;
    let quali = g.stage == Stage::Quali && g.phase == Phase::Race;
    let mut s = String::from("<li>!join</li>");
    if quali {
        s.push_str("<li class=\"off\">commands off in qualifying</li>");
    } else {
        s.push_str("<li>!push</li><li>!save</li><li>!pit</li>");
    }
    s
}

/// Timing tower: one card per car, in race order (or entrants in the lobby).
pub fn tower(app: &App) -> String {
    let g = &app.game;
    let mut s = String::new();
    match (&g.sim, g.phase) {
        (Some(sim), Phase::Race | Phase::HeatCard | Phase::Results) if !(g.phase == Phase::Results && sim.cars.is_empty()) => {
            let rows = sim.standings();
            for r in rows {
                let c = &sim.cars[r.car];
                let gap = if r.pos == 1 {
                    if sim.qualifying { fmt::lap_time(c.best_lap_t) } else { format!("Lap {}", c.lap.min(sim.laps).max(1)) }
                } else if sim.qualifying {
                    if c.best_lap_t > 0.0 && !c.lap_times.is_empty() { fmt::lap_time(c.best_lap_t) } else { "no time".into() }
                } else if r.down > 0 {
                    format!("+{} lap{}", r.down, if r.down == 1 { "" } else { "s" })
                } else {
                    fmt::gap(r.gap_s)
                };
                let status = if c.out {
                    "<i class=\"st out\">OUT</i>".to_string()
                } else if c.pit.is_some() {
                    "<i class=\"st pit\">PIT</i>".to_string()
                } else if c.finished {
                    "<i class=\"st fin\">🏁</i>".to_string()
                } else {
                    format!("<i class=\"st ty ty-{}\">{}</i>", c.tyre.label(), &c.tyre.label()[..1].to_uppercase())
                };
                let mode = match c.mode.name() {
                    "push" => "<i class=\"md push\">▲</i>",
                    "save" => "<i class=\"md save\">▼</i>",
                    _ => "",
                };
                let sel = if app.selected.as_deref() == Some(c.id.as_str()) { " sel" } else { "" };
                let _ = write!(
                    s,
                    "<li><button type=\"button\" class=\"card{sel}{}\" data-act=\"card:{}\"><span class=\"pos\">{}</span>{}<span class=\"nm\">{}</span>{mode}<span class=\"gap\">{}</span>{status}</button></li>",
                    if c.out { " is-out" } else { "" },
                    esc(&c.id),
                    r.pos,
                    badge(&c.name, &c.livery, ""),
                    esc(&c.name),
                    esc(&gap)
                );
            }
        }
        _ => {
            for (i, e) in g.entrants.iter().enumerate() {
                let tag = if e.house { "<i class=\"st\">HOUSE</i>" } else if e.bot { "<i class=\"st\">BOT</i>" } else { "" };
                let _ = write!(
                    s,
                    "<li><button type=\"button\" class=\"card\" data-act=\"card:{}\"><span class=\"pos\">{}</span>{}<span class=\"nm\">{}</span><span class=\"gap\">#{}</span>{tag}</button></li>",
                    esc(&e.id),
                    i + 1,
                    badge(&e.name, &e.livery, ""),
                    esc(&e.name),
                    e.livery.number
                );
            }
        }
    }
    s
}

/// The panel below/over the map: lobby controls, heat card or results.
pub fn panel(app: &App) -> String {
    let g = &app.game;
    match g.phase {
        Phase::Lobby => {
            let mut s = String::from("<h2>Lobby</h2>");
            let _ = write!(s, "<p class=\"lede\">Viewers type <b>!join</b> in <b>{}</b>'s chat to take a seat. ", esc(&g.house_id().to_uppercase()));
            s.push_str("Up to 24 race; more and there are 5-lap qualifying heats first.</p>");
            if !g.notice.is_empty() {
                let _ = write!(s, "<p class=\"notice\" role=\"status\">{}</p>", esc(&g.notice));
            }
            s.push_str("<div class=\"row\">");
            if g.countdown_running {
                s.push_str(&btn("lobby:cancel", "Cancel countdown", "ghost"));
            } else {
                s.push_str(&btn("lobby:countdown", &format!("Start countdown · {}s", g.settings.countdown_s), "primary"));
            }
            s.push_str(&btn("lobby:start", "Start race now", ""));
            s.push_str(&btn("lobby:bots", "Add bots", ""));
            if !g.countdown_running {
                s.push_str(&btn("lobby:track", "New track", "ghost"));
            }
            s.push_str("</div><div class=\"row\">");
            let _ = write!(
                s,
                "<span class=\"stepper\"><button type=\"button\" data-act=\"cd:-\" aria-label=\"Shorter countdown\"{}>−</button><span>{}s</span><button type=\"button\" data-act=\"cd:+\" aria-label=\"Longer countdown\"{}>+</button></span>",
                if g.settings.countdown_s <= COUNTDOWN_MIN { " disabled" } else { "" },
                g.settings.countdown_s,
                if g.settings.countdown_s >= COUNTDOWN_MAX { " disabled" } else { "" }
            );
            s.push_str(&toggle("tog:house", &format!("{} drives", esc(&g.house_id().to_uppercase())), g.settings.house_on));
            s.push_str(&toggle("tog:fill", "Fill with bots", g.settings.fill_on));
            s.push_str(&toggle("tog:auto", "Auto", g.settings.auto_on));
            s.push_str("</div>");
            s
        }
        Phase::HeatCard => {
            let mut s = format!("<h2>Heat {} of {} complete</h2><ol class=\"qt\">", g.heat_idx + 1, g.heats.len());
            for r in g.quali_table().iter().take(30) {
                let cut = if r.pos == 24 { " class=\"cut\"" } else { "" };
                let _ = write!(s, "<li{cut}><span class=\"pos\">{}</span>{}<span class=\"nm\">{}</span><span class=\"gap\">{}</span></li>", r.pos, badge(&r.name, &r.livery, "sm"), esc(&r.name), r.best.map(fmt::lap_time).unwrap_or_else(|| "no time".into()));
            }
            s.push_str("</ol><div class=\"row\">");
            let label = if g.last_heat() { "Start the race" } else { "Next heat" };
            let _ = write!(s, "{}<span class=\"muted\">Continues in {}s</span></div>", btn("heat:next", label, "primary"), g.heat_left_s.ceil().max(0.0));
            s
        }
        Phase::Results => results(app),
        _ => String::new(),
    }
}

fn results(app: &App) -> String {
    let g = &app.game;
    let Some(r) = &g.results else { return String::new() };
    let mut s = format!("<h2>Results · {}</h2>", esc(&r.track_name));
    if let Some(n) = &r.no_race {
        let _ = write!(s, "<p class=\"lede\">{}</p>", esc(n));
    } else {
        s.push_str("<table class=\"res\"><thead><tr><th>Pos</th><th>Driver</th><th>Time</th><th>Best</th><th>Pits</th><th>Pts</th></tr></thead><tbody>");
        let win_t = r.rows.first().and_then(|w| w.time);
        for (row, liv) in r.rows.iter().zip(&r.liveries) {
            let time = if row.out {
                "DNF".to_string()
            } else {
                match (row.time, win_t, row.pos) {
                    (Some(t), _, 1) => fmt::race_time(t),
                    (Some(t), Some(w), _) => fmt::gap(t - w),
                    _ => format!("{} laps", row.laps),
                }
            };
            let pts = slipstream_core::scoring::points_for(row.pos as u32, !row.out);
            let _ = write!(
                s,
                "<tr><td>{}</td><td><span class=\"drv\">{}{}{}</span></td><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                row.pos,
                badge(&row.name, liv, "sm"),
                esc(&row.name),
                if row.bot { " <i class=\"st\">BOT</i>" } else { "" },
                esc(&time),
                row.best.map(fmt::lap_time).unwrap_or_else(|| "—".into()),
                row.pits,
                if pts > 0 { pts.to_string() } else { String::new() }
            );
        }
        s.push_str("</tbody></table>");
    }
    if !app.post_status.is_empty() {
        let _ = write!(s, "<p class=\"muted\" role=\"status\">{}</p>", esc(&app.post_status));
    }
    s.push_str("<div class=\"row\">");
    s.push_str(&btn("results:new", "New lobby", "primary"));
    if g.auto.pending() {
        let _ = write!(s, "{}<span class=\"muted\">Auto: next lobby in {}s</span>", btn("results:skip", "Skip wait", "ghost"), g.auto.left);
    }
    s.push_str(&btn("nav:leaderboard", "Leaderboard", "ghost"));
    s.push_str("</div>");
    s
}

/// Big driver card (inside the `<dialog>`).
pub fn big_card(app: &App) -> String {
    let Some(id) = &app.selected else { return String::new() };
    let g = &app.game;
    let car = g.sim.as_ref().and_then(|s| s.car_index(id).map(|i| (s, i)));
    let (name, liv) = match (car, g.entrant(id)) {
        (Some((s, i)), _) => (s.cars[i].name.clone(), s.cars[i].livery.clone()),
        (None, Some(e)) => (e.name.clone(), e.livery.clone()),
        _ => return String::new(),
    };
    let mut s = format!(
        "<div class=\"bc-head\" style=\"--p:{};--s:{}\"><canvas class=\"helmet\" width=\"160\" height=\"160\" data-helmet=\"{}\"></canvas><div><span class=\"bc-num\">#{}</span><h2>{}</h2></div></div>",
        col(&liv.primary),
        col(&liv.secondary),
        esc(id),
        liv.number,
        esc(&name)
    );
    if let Some((sim, i)) = car {
        s.push_str(&car_stats(sim, i));
    } else {
        s.push_str("<p class=\"muted\">On the grid for the next race.</p>");
    }
    s.push_str("<form method=\"dialog\"><button class=\"btn ghost\" value=\"close\">Close</button></form>");
    s
}

fn car_stats(sim: &RaceSim, i: usize) -> String {
    let c = &sim.cars[i];
    let pos = sim.order.iter().position(|&x| x == i).map_or(0, |p| p + 1);
    let state = if c.out { "Retired" } else if c.finished { "Finished" } else if c.pit.is_some() { "In the pits" } else { "Running" };
    let mut s = String::from("<dl class=\"stats\">");
    for (k, v) in [
        ("Position", fmt::ordinal(pos as u32)),
        ("Lap", format!("{}/{}", c.lap.min(sim.laps).max(1), sim.laps)),
        ("Best lap", fmt::lap_time(c.best_lap_t)),
        ("Last lap", fmt::lap_time(c.last_lap_t)),
        ("Tyres", format!("{} · {}% worn", c.tyre.label(), displayed_wear(c.wear))),
        ("Mode", { let m = c.mode.name(); format!("{}{}", m[..1].to_uppercase(), &m[1..]) }),
        ("Pit stops", c.pits.to_string()),
        ("Status", state.to_string()),
    ] {
        let _ = write!(s, "<div><dt>{k}</dt><dd>{}</dd></div>", esc(&v));
    }
    s.push_str("</dl>");
    s
}

pub fn chat(app: &App, from_id: u64) -> String {
    let mut s = String::new();
    for l in app.chat.iter().filter(|l| l.id > from_id) {
        let _ = write!(s, "<li data-id=\"{}\"><b style=\"color:{}\">{}</b> {}</li>", l.id, col(&l.color), esc(&l.name), esc(&l.text));
    }
    s
}

pub fn leaderboard(app: &App) -> String {
    let mut s = String::from("<header class=\"page-head\"><h1>Leaderboard</h1>");
    s.push_str(&btn("lb:refresh", "Refresh", "ghost small"));
    s.push_str("</header><p class=\"lede\">Points from every saved main race: 25-18-15-12-10-8-6-4-2-1 for the top ten. Bots don't score.</p>");
    if let Some(e) = &app.leaderboard_error {
        let _ = write!(s, "<p class=\"notice\" role=\"status\">{}</p>", esc(e));
    }
    match &app.leaderboard {
        None if app.leaderboard_error.is_none() => s.push_str("<p class=\"muted\">Loading…</p>"),
        None => {}
        Some(lb) if lb.rows.is_empty() => s.push_str("<p class=\"empty\" data-loaded=\"1\">No races saved yet. Results appear here after the first race the broadcaster runs while signed in.</p>"),
        Some(lb) => {
            let _ = write!(s, "<p class=\"muted\" data-loaded=\"1\">{} race{} counted</p>", lb.races, if lb.races == 1 { "" } else { "s" });
            s.push_str("<table class=\"res lb\"><thead><tr><th>#</th><th>Driver</th><th>Pts</th><th>Wins</th><th>Podiums</th><th>Starts</th><th>Best</th></tr></thead><tbody>");
            for (i, r) in lb.rows.iter().enumerate() {
                let liv = app.livery_of(&r.login);
                let _ = write!(
                    s,
                    "<tr><td>{}</td><td><span class=\"drv\">{}{}</span></td><td><b>{}</b></td><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                    i + 1,
                    badge(&r.name, &liv, "sm"),
                    esc(&r.name),
                    r.points,
                    r.wins,
                    r.podiums,
                    r.starts,
                    r.best.map(fmt::ordinal).unwrap_or_else(|| "—".into())
                );
            }
            s.push_str("</tbody></table>");
        }
    }
    s
}

fn color_field(field: &str, label: &str, v: &str) -> String {
    format!("<label class=\"field\"><span>{label}</span><input type=\"color\" data-field=\"{field}\" value=\"{}\"></label>", col(v))
}

pub fn car_page(app: &App) -> String {
    let d = &app.car_draft;
    let mut s = String::from("<header class=\"page-head\"><h1>My car</h1></header>");
    if let Some(n) = &app.auth_notice {
        let _ = write!(s, "<p class=\"notice\" role=\"status\">{}</p>", esc(n));
    }
    match &app.session {
        Some(sess) => {
            let _ = write!(
                s,
                "<p class=\"lede\">Signed in as <b>{}</b>. When you type <b>!join</b> in chat, this is the car you race.</p>",
                esc(&sess.name)
            );
        }
        None => {
            s.push_str("<p class=\"lede\">Link your Twitch account to save a livery, number and helmet. Whenever you <b>!join</b>, Slipstream pulls your car onto the grid.</p>");
            if app.auth_configured == Some(false) {
                s.push_str("<p class=\"muted\">Twitch sign-in isn't switched on yet. You can still design a car here; saving opens up once it is.</p>");
            }
            s.push_str(&format!("<div class=\"row\">{}</div>", btn("signin", "Sign in with Twitch", "primary")));
        }
    }
    s.push_str("<div class=\"car-grid\"><div class=\"preview\"><canvas class=\"carview\" width=\"320\" height=\"200\" data-car=\"draft\"></canvas><canvas class=\"helmet\" width=\"160\" height=\"160\" data-helmet=\"draft\"></canvas></div><fieldset class=\"form\"><legend>Livery</legend>");
    s.push_str(&color_field("primary", "Primary", &d.primary));
    s.push_str(&color_field("secondary", "Secondary", &d.secondary));
    let _ = write!(s, "<label class=\"field\"><span>Number</span><input type=\"number\" inputmode=\"numeric\" min=\"1\" max=\"99\" data-field=\"number\" value=\"{}\"></label>", d.number);
    s.push_str(&color_field("helmet_primary", "Helmet", &d.helmet_primary));
    s.push_str(&color_field("helmet_secondary", "Helmet stripe", &d.helmet_secondary));
    s.push_str("<div class=\"row\">");
    s.push_str(&btn("car:save", "Save car", "primary"));
    s.push_str(&btn("car:reset", "Reset", "ghost"));
    if app.session.is_some() {
        s.push_str(&btn("signout", "Sign out", "ghost"));
    }
    s.push_str("</div>");
    if !app.car_status.is_empty() {
        let _ = write!(s, "<p class=\"muted\" role=\"status\">{}</p>", esc(&app.car_status));
    }
    s.push_str("</fieldset></div>");
    s
}
