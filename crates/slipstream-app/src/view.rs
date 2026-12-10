//! Pure view functions: state → small HTML fragments. All dynamic text goes through [`esc`].

use crate::fmt;
use crate::model::{App, View, BUY_TEXT};
use slipstream_core::game::{Phase, Stage, COUNTDOWN_MAX, COUNTDOWN_MIN};
use slipstream_core::livery::{ink_on, Livery};
use slipstream_core::country;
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
    // Short labels on phones (CSS swaps them) so the whole nav fits.
    let b = |act: &str, v: View, long: &str, short: &str| {
        if long == short {
            format!("<button type=\"button\" data-act=\"{act}\"{}>{long}</button>", cur(v))
        } else {
            format!("<button type=\"button\" data-act=\"{act}\"{} aria-label=\"{long}\"><span class=\"l-long\">{long}</span><span class=\"l-short\" aria-hidden=\"true\">{short}</span></button>", cur(v))
        }
    };
    let mut s = String::new();
    if app.session.is_some() {
        // Also in the account menu; hidden on phones so the nav fits without sideways scrolling.
        s.push_str(&b("nav:dashboard", View::Dashboard, "Dashboard", "Home").replacen("<button ", "<button class=\"nav-dash\" ", 1));
    }
    if app.gated() {
        s.push_str(&b("nav:buy", View::Buy, "Buy", "Buy"));
    } else {
        s.push_str(&b("nav:race", View::Race, "Race", "Race"));
    }
    s.push_str(&b("nav:leaderboard", View::Leaderboard, "Leaderboard", "Board"));
    s.push_str(&b("nav:car", View::Car, "My Car", "Car"));
    s.push_str(&b("nav:driver", View::Driver, "My Driver", "Driver"));
    match &app.session {
        Some(se) => s.push_str(&account_menu(&se.name)),
        None => s.push_str(&btn("signin", "Sign in", "ghost small")),
    }
    s
}


/// The account popover menu. Rendered at the end of `<body>`, not inside the header: the header's
/// backdrop-filter makes it the containing block for fixed-position descendants, which would offset an
/// anchored popover. `popovertarget` on the button still links and anchors it by id.
pub fn account_menu_panel(app: &App) -> String {
    let Some(se) = &app.session else { return String::new() };
    let name = &se.name;
    let initial = name.chars().find(|c| c.is_alphanumeric()).map(|c| c.to_uppercase().to_string()).unwrap_or_else(|| "?".into());
    let item = |act: &str, label: &str, cls: &str| {
        format!("<button type=\"button\" role=\"menuitem\" tabindex=\"-1\" class=\"am-item {cls}\" data-act=\"{act}\">{label}</button>")
    };
    let mut s = String::new();
    s.push_str("<div id=\"acct-menu\" class=\"acct-menu\" popover=\"auto\" role=\"menu\" aria-labelledby=\"acct-btn\">");
    let _ = write!(s, "<p class=\"am-head\"><span class=\"acct-av\" aria-hidden=\"true\">{}</span><span class=\"am-who\">{}</span></p><hr aria-hidden=\"true\">", esc(&initial), esc(name));
    s.push_str(&item("nav:dashboard", "Dashboard", ""));
    s.push_str(&item("nav:driver", "My Driver", ""));
    s.push_str("<hr aria-hidden=\"true\">");
    s.push_str(&item("signout", "Sign out", "am-out"));
    s.push_str("</div>");
    s
}

/// Account button (avatar initial + Twitch name); `popovertarget` opens the menu from [`account_menu_panel`].
fn account_menu(name: &str) -> String {
    let initial = name.chars().find(|c| c.is_alphanumeric()).map(|c| c.to_uppercase().to_string()).unwrap_or_else(|| "?".into());
    format!(
        "<button type=\"button\" id=\"acct-btn\" class=\"acct\" popovertarget=\"acct-menu\" aria-haspopup=\"menu\" aria-expanded=\"false\" aria-label=\"Account: {}\"><span class=\"acct-av\" aria-hidden=\"true\">{}</span><span class=\"acct-name\">{}</span><svg class=\"acct-caret\" viewBox=\"0 0 10 6\" width=\"10\" height=\"6\" aria-hidden=\"true\"><path d=\"M1 1l4 4 4-4\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linecap=\"round\"/></svg></button>",
        esc(name),
        esc(&initial),
        esc(name)
    )
}

/// A self-hosted SVG flag (`app/flags/<a2>.svg`), or an empty slot of the same size so nothing shifts.
pub fn flag(a2: &str, cls: &str) -> String {
    match country::name(a2) {
        Some(n) => format!(
            "<img class=\"flag {cls}\" src=\"flags/{}.svg\" alt=\"{}\" title=\"{}\" width=\"20\" height=\"15\" decoding=\"async\">",
            a2.to_ascii_lowercase(),
            esc(n),
            esc(n)
        ),
        None => format!("<span class=\"flag {cls} none\" aria-hidden=\"true\"></span>"),
    }
}

/// Bold three-letter tower code from a display name (`THIR13N` → `THI`).
pub fn driver_code(name: &str) -> String {
    let c: String = name.chars().filter(|c| c.is_alphanumeric()).take(3).collect::<String>().to_uppercase();
    if c.is_empty() { "???".into() } else { c }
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

/// How long a new personal best stays up in green in the INT column (sim seconds).
const PB_SHOW_S: f64 = 6.0;

/// One timing-tower row. Every slot is always rendered (empty ones are `visibility: hidden`), so rows and columns
/// never change size as the text changes. The web shell patches existing rows in place from these fields.
#[derive(Clone, Debug, PartialEq)]
pub struct TowerRow {
    pub id: String,
    pub name: String,
    pub pos: usize,
    pub country: String,
    pub int: String,
    /// Extra class on the INT cell (` pb-time` = new personal best, ` num` = car number in the lobby).
    pub int_cls: &'static str,
    pub gap: String,
    pub tyre: Option<&'static str>,
    pub pit: bool,
    /// Extra row class (` is-out`, ` is-fin`, ` sel`).
    pub cls: String,
}

impl TowerRow {
    pub fn button_class(&self) -> String {
        format!("card trow{}", self.cls)
    }
    pub fn int_class(&self) -> String {
        format!("t int{}", self.int_cls)
    }
    pub fn tyre_class(&self) -> String {
        match self.tyre {
            Some(t) => format!("ty ty-{t}"),
            None => "ty off".into(),
        }
    }
    pub fn tyre_text(&self) -> &'static str {
        self.tyre.unwrap_or("M")
    }
    pub fn pit_class(&self) -> &'static str {
        if self.pit { "pb" } else { "pb off" }
    }
    /// Inner HTML of the row's `<li>`.
    pub fn inner_html(&self) -> String {
        format!(
            "<button type=\"button\" class=\"{}\" data-act=\"card:{}\" title=\"{}\"><span class=\"pos\">{}</span>{}<span class=\"code\">{}</span>\
             <span class=\"{}\">{}</span><span class=\"t gap\">{}</span><i class=\"{}\" aria-hidden=\"true\">{}</i><i class=\"{}\" aria-hidden=\"true\">P</i></button>",
            self.button_class(),
            esc(&self.id),
            esc(&self.name),
            self.pos,
            flag(&self.country, ""),
            esc(&driver_code(&self.name)),
            self.int_class(),
            esc(&self.int),
            esc(&self.gap),
            self.tyre_class(),
            self.tyre_text(),
            self.pit_class(),
        )
    }
    pub fn html(&self) -> String {
        format!("<li data-id=\"{}\" data-c=\"{}\">{}</li>", esc(&self.id), esc(&self.country), self.inner_html())
    }
}

/// Timing tower rows: race order (or the entrants in the lobby), F1-TV style.
pub fn tower_rows(app: &App) -> Vec<TowerRow> {
    let g = &app.game;
    let sel = |id: &str| if app.selected.as_deref() == Some(id) { " sel" } else { "" };
    let mut out = vec![];
    match (&g.sim, g.phase) {
        (Some(sim), Phase::Race | Phase::HeatCard | Phase::Results) if !(g.phase == Phase::Results && sim.cars.is_empty()) => {
            let rows = sim.standings();
            let lead_best = rows.first().map(|r| sim.cars[r.car].best_lap_t).unwrap_or(0.0);
            for r in rows {
                let c = &sim.cars[r.car];
                let has_time = c.best_lap_t > 0.0 && !c.lap_times.is_empty();
                let fresh_pb = c.lap_times.last().is_some_and(|l| (l.dur - c.best_lap_t).abs() < 1e-9 && sim.t - l.t < PB_SHOW_S);
                let (int, gap, pb) = if c.out {
                    ("OUT".to_string(), "—".to_string(), false)
                } else if sim.qualifying {
                    let int = if has_time { fmt::lap_time(c.best_lap_t) } else { "NO TIME".into() };
                    let gap = if r.pos == 1 || !has_time || lead_best <= 0.0 { "—".into() } else { fmt::interval(c.best_lap_t - lead_best) };
                    (int, gap, fresh_pb)
                } else if r.pos == 1 {
                    if fresh_pb { (fmt::lap_time(c.last_lap_t), "—".into(), true) } else { ("Leader".into(), "—".into(), false) }
                } else {
                    let gap = if r.down > 0 { fmt::laps_down(r.down) } else { fmt::interval(r.gap_s) };
                    if fresh_pb { (fmt::lap_time(c.last_lap_t), gap, true) } else { (fmt::interval(r.int_s), gap, false) }
                };
                // Only while the car is actually in the pit lane or stopped; cleared as soon as it rejoins.
                let pit = !c.out && !sim.qualifying && c.pit.is_some();
                let state = if c.out { " is-out" } else if c.finished { " is-fin" } else { "" };
                out.push(TowerRow {
                    id: c.id.clone(),
                    name: c.name.clone(),
                    pos: r.pos,
                    country: c.country.clone(),
                    int,
                    int_cls: if pb { " pb-time" } else { "" },
                    gap,
                    tyre: (!c.out).then(|| c.tyre.letter()),
                    pit,
                    cls: format!("{state}{}", sel(&c.id)),
                });
            }
        }
        _ => {
            for (i, e) in g.entrants.iter().enumerate() {
                out.push(TowerRow {
                    id: e.id.clone(),
                    name: e.name.clone(),
                    pos: i + 1,
                    country: e.country.clone(),
                    int: format!("#{}", e.livery.number),
                    int_cls: " num",
                    gap: if e.bot { "BOT".into() } else { String::new() },
                    tyre: None,
                    pit: false,
                    cls: sel(&e.id).to_string(),
                });
            }
        }
    }
    out
}

/// The whole tower as HTML (first render and tests; the web shell patches rows in place after that).
pub fn tower(app: &App) -> String {
    tower_rows(app).iter().map(TowerRow::html).collect()
}

/// Header block over the tower: session, lap / clock, and the column labels.
pub fn tower_head(app: &App) -> String {
    let g = &app.game;
    let (sess, info, clock, cols) = match (&g.sim, g.phase) {
        (Some(sim), Phase::Race | Phase::HeatCard | Phase::Results) => {
            let lead = sim.order.first().map(|&i| &sim.cars[i]);
            let lap = lead.map_or(0, |c| c.lap.min(sim.laps).max(1));
            let sess = if sim.qualifying { format!("QUALI H{}/{}", g.heat_idx + 1, g.heats.len().max(1)) } else if g.phase == Phase::Results { "FINAL".into() } else { "RACE".into() };
            let cols = if sim.qualifying { ("BEST", "GAP") } else { ("INT", "GAP") };
            (sess, format!("LAP {lap}/{}", sim.laps), fmt::clock(sim.t), cols)
        }
        _ => ("LOBBY".to_string(), format!("{} DRIVER{}", g.entrants.len(), if g.entrants.len() == 1 { "" } else { "S" }), String::new(), ("NO.", "")),
    };
    format!(
        "<h2 class=\"tw-title\">Drivers</h2><div class=\"tw-top\"><b class=\"tw-sess\">{}</b><span class=\"tw-clock\">{}</span><span class=\"tw-lap\">{}</span></div>\
         <div class=\"tw-cols\" aria-hidden=\"true\"><span></span><span></span><span></span><span>{}</span><span>{}</span><span></span><span></span></div>",
        esc(&sess),
        esc(&clock),
        esc(&info),
        cols.0,
        cols.1
    )
}

/// The panel below/over the map: lobby controls, heat card or results.
pub fn panel(app: &App) -> String {
    let g = &app.game;
    match g.phase {
        Phase::Lobby => {
            let mut s = String::from("<h2>Lobby</h2>");
            let _ = write!(s, "<p class=\"lede\">Viewers type <b>!join</b> in <b>{}</b>'s chat to take a seat (add a country: <b>!join USA</b>). ", esc(&g.channel_login().to_uppercase()));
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
        // Results are the full-screen podium overlay (`podium`), not the floating panel.
        Phase::Results => String::new(),
        _ => String::new(),
    }
}

/// Full-screen finish overlay (a modal `<dialog>` in the top layer, above the map, drawers, HUD and nav):
/// the podium (P1–P3) and the other points finishers (P4–P10), with the result actions pinned at the bottom.
pub fn podium(app: &App) -> String {
    let g = &app.game;
    let Some(r) = &g.results else { return String::new() };
    let mut s = format!(
        "<header class=\"pd-head\"><p class=\"pd-kicker\">{}</p><h2 id=\"podium-title\">{}</h2></header>",
        if r.no_race.is_some() { "No race" } else { "Race results" },
        esc(&r.track_name)
    );
    s.push_str("<div class=\"pd-scroll\">");
    if let Some(n) = &r.no_race {
        let _ = write!(s, "<p class=\"lede\">{}</p>", esc(n));
    } else {
        let pts = |row: &slipstream_core::sim::RaceResult| slipstream_core::scoring::points_for(row.pos as u32, !row.out);
        let scored: Vec<_> = r.rows.iter().zip(&r.liveries).filter(|(row, _)| pts(row) > 0).collect();
        // Visual order 2 · 1 · 3 (P1 in the middle, tallest step).
        s.push_str("<ol class=\"podium\" aria-label=\"Podium\">");
        for slot in [2usize, 1, 3] {
            match scored.iter().find(|(row, _)| row.pos == slot) {
                Some((row, liv)) => {
                    let _ = write!(
                        s,
                        "<li class=\"pd-slot p{slot}\" style=\"--p:{};--s:{}\"><span class=\"pd-pos\">{slot}</span>{}<span class=\"pd-code\">{}</span><span class=\"pd-name\" title=\"{}\">{}{}</span><span class=\"pd-step\"><span class=\"pd-pts\">{}</span><span class=\"pd-pts-lbl\">PTS</span></span></li>",
                        col(&liv.primary),
                        col(&liv.secondary),
                        flag(&row.country, ""),
                        esc(&driver_code(&row.name)),
                        esc(&row.name),
                        esc(&row.name),
                        if row.bot { " <i class=\"st\">BOT</i>" } else { "" },
                        pts(row)
                    );
                }
                None => {
                    let _ = write!(s, "<li class=\"pd-slot p{slot} empty\" aria-hidden=\"true\"><span class=\"pd-pos\">{slot}</span><span class=\"pd-step\"></span></li>");
                }
            }
        }
        s.push_str("</ol>");
        let rest: Vec<_> = scored.iter().filter(|(row, _)| row.pos > 3).collect();
        if !rest.is_empty() {
            s.push_str("<ol class=\"pd-list\" aria-label=\"Points finishers\">");
            for (row, liv) in rest {
                let _ = write!(
                    s,
                    "<li style=\"--p:{};--s:{}\"><span class=\"pd-l-pos\">{}</span>{}<span class=\"pd-l-code\">{}</span><span class=\"pd-l-name\">{}{}</span><span class=\"pd-l-pts\">{}<small> PTS</small></span></li>",
                    col(&liv.primary),
                    col(&liv.secondary),
                    row.pos,
                    flag(&row.country, ""),
                    esc(&driver_code(&row.name)),
                    esc(&row.name),
                    if row.bot { " <i class=\"st\">BOT</i>" } else { "" },
                    pts(row)
                );
            }
            s.push_str("</ol>");
        }
    }
    s.push_str("</div>");
    s.push_str("<footer class=\"pd-actions\">");
    if !app.post_status.is_empty() {
        let _ = write!(s, "<p class=\"muted pd-status\" role=\"status\">{}</p>", esc(&app.post_status));
    }
    s.push_str("<div class=\"row\">");
    s.push_str(&btn("results:new", "New lobby", "primary"));
    if g.auto.pending() {
        let _ = write!(s, "{}<span class=\"muted pd-auto\">Auto: next lobby in {}s</span>", btn("results:skip", "Skip wait", "ghost"), g.auto.left);
    }
    s.push_str(&btn("nav:leaderboard", "Leaderboard", "ghost"));
    s.push_str("</div></footer>");
    s
}

/// Big driver card (inside the `<dialog>`).
/// Compact HUD over the driver point-of-view: position, flag, code, name, INT/GAP, tyre and lap.
pub fn pov_info(app: &App) -> String {
    let Some(id) = &app.selected else { return String::new() };
    let rows = tower_rows(app);
    let Some(r) = rows.iter().find(|r| &r.id == id) else { return String::new() };
    let g = &app.game;
    let car = g.sim.as_ref().and_then(|s| s.car_index(id).map(|i| (s, i)));
    let number = match (car, g.entrant(id)) {
        (Some((s, i)), _) => s.cars[i].livery.number,
        (None, Some(e)) => e.livery.number,
        _ => 0,
    };
    let mut s = format!(
        "<span class=\"pos\">P{}</span>{}<b class=\"code\">{}</b><span class=\"nm\">{}</span>",
        r.pos,
        flag(&r.country, ""),
        esc(&driver_code(&r.name)),
        esc(&r.name)
    );
    match car {
        Some((sim, i)) => {
            let c = &sim.cars[i];
            let (a, b) = if sim.qualifying { ("BEST", "GAP") } else { ("INT", "GAP") };
            let _ = write!(s, "<span class=\"stat\"><small>{a}</small><b>{}</b></span><span class=\"stat\"><small>{b}</small><b>{}</b></span>", esc(&r.int), esc(&r.gap));
            if let Some(t) = r.tyre {
                let _ = write!(s, "<i class=\"st ty ty-{t}\" title=\"Tyre\">{t}</i>");
            }
            let _ = write!(s, "<span class=\"stat\"><small>LAP</small><b>{}/{}</b></span>", c.lap.min(sim.laps).max(1), sim.laps);
            if r.pit {
                s.push_str("<span class=\"pitnow\">PIT</span>");
            }
        }
        None => {
            let _ = write!(s, "<span class=\"stat\"><small>NO.</small><b>#{}</b></span><span class=\"stat\"><small>GRID</small><b>{}</b></span>", number, ordinal_grid(r.pos));
        }
    }
    s
}

/// The selected driver's livery primary colour (accent stripe on the POV HUD).
pub fn pov_color(app: &App) -> String {
    let Some(id) = &app.selected else { return "#0edcf3".into() };
    let g = &app.game;
    let c = g.sim.as_ref().and_then(|s| s.car_index(id).map(|i| s.cars[i].livery.primary.clone())).or_else(|| g.entrant(id).map(|e| e.livery.primary.clone()));
    col(c.as_deref().unwrap_or("#0edcf3")).to_string()
}

fn ordinal_grid(p: usize) -> String {
    fmt::ordinal(p as u32)
}

pub fn big_card(app: &App) -> String {
    let Some(id) = &app.selected else { return String::new() };
    let g = &app.game;
    let car = g.sim.as_ref().and_then(|s| s.car_index(id).map(|i| (s, i)));
    let (name, liv, ctry) = match (car, g.entrant(id)) {
        (Some((s, i)), _) => (s.cars[i].name.clone(), s.cars[i].livery.clone(), s.cars[i].country.clone()),
        (None, Some(e)) => (e.name.clone(), e.livery.clone(), e.country.clone()),
        _ => return String::new(),
    };
    let mut s = format!(
        "<div class=\"bc-head\" style=\"--p:{};--s:{}\"><canvas class=\"helmet\" width=\"160\" height=\"160\" data-helmet=\"{}\"></canvas><div><span class=\"bc-num\">#{}</span><h2>{}</h2><p class=\"bc-ctry\">{}{}</p></div></div>",
        col(&liv.primary),
        col(&liv.secondary),
        esc(id),
        liv.number,
        esc(&name),
        flag(&ctry, ""),
        esc(country::name(&ctry).unwrap_or(""))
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
    let mut s = String::from("<header class=\"page-head\"><h1>My Car</h1></header>");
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
            s.push_str("<p class=\"lede\">Link your Twitch account to save a livery and number. Whenever you <b>!join</b>, Slipstream pulls your car onto the grid. Helmet and country live on <b>My Driver</b>.</p>");
            if app.auth_configured == Some(false) {
                s.push_str("<p class=\"muted\">Twitch sign-in isn't switched on yet. You can still design a car here; saving opens up once it is.</p>");
            }
            s.push_str(&format!("<div class=\"row\">{}</div>", btn("signin", "Sign in with Twitch", "primary")));
        }
    }
    s.push_str("<div class=\"car-grid\"><div class=\"preview\"><canvas class=\"carview\" width=\"320\" height=\"200\" data-car=\"draft\"></canvas></div><fieldset class=\"form\"><legend>Livery</legend>");
    s.push_str(&color_field("primary", "Primary", &d.primary));
    s.push_str(&color_field("secondary", "Secondary", &d.secondary));
    let _ = write!(s, "<label class=\"field\"><span>Number</span><input type=\"number\" inputmode=\"numeric\" min=\"1\" max=\"99\" data-field=\"number\" value=\"{}\"></label>", d.number);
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

fn signin_block(app: &App, what: &str) -> String {
    let mut s = format!("<p class=\"lede\">Link your Twitch account to save {what}. Whenever you <b>!join</b>, Slipstream brings it onto the grid.</p>");
    if app.auth_configured == Some(false) {
        s.push_str("<p class=\"muted\">Twitch sign-in isn't switched on yet. You can still try things here; saving opens up once it is.</p>");
    }
    let _ = write!(s, "<div class=\"row\">{}</div>", btn("signin", "Sign in with Twitch", "primary"));
    s
}

/// My Driver: helmet design and colours, and a searchable country picker.
pub fn driver_page(app: &App) -> String {
    let d = &app.driver_draft;
    let mut s = String::from("<header class=\"page-head\"><h1>My Driver</h1></header>");
    if let Some(n) = &app.auth_notice {
        let _ = write!(s, "<p class=\"notice\" role=\"status\">{}</p>", esc(n));
    }
    match &app.session {
        Some(sess) => {
            let _ = write!(s, "<p class=\"lede\">Signed in as <b>{}</b>. Your helmet and flag on the timing tower. Typing <b>!join &lt;country&gt;</b> in chat overrides the flag for that race.</p>", esc(&sess.name));
        }
        None => s.push_str(&signin_block(app, "a helmet and your country")),
    }
    let cname = country::name(&d.country).unwrap_or("Random each race");
    let _ = write!(
        s,
        "<div class=\"car-grid\"><div class=\"preview\"><canvas class=\"helmet big\" width=\"160\" height=\"160\" data-helmet=\"driver\"></canvas><p class=\"drv-flag\">{}<b>{}</b></p></div><div class=\"forms\"><fieldset class=\"form\"><legend>Helmet</legend>",
        flag(&d.country, "lg"),
        esc(cname)
    );
    s.push_str(&color_field("helmet_primary", "Helmet", &d.helmet_primary));
    s.push_str(&color_field("helmet_secondary", "Helmet stripe", &d.helmet_secondary));
    s.push_str("</fieldset><fieldset class=\"form\"><legend>Country</legend>");
    let _ = write!(
        s,
        "<label class=\"field search\"><span>Search</span><input type=\"search\" data-field=\"country_q\" placeholder=\"Name or code, e.g. USA\" autocomplete=\"off\" spellcheck=\"false\" aria-controls=\"clist\" value=\"{}\"></label><ul id=\"clist\" class=\"clist\" aria-label=\"Countries\">",
        esc(&app.country_q)
    );
    for (a2, a3, name) in country::COUNTRIES.iter() {
        let hidden = if country::matches(a2, &app.country_q) { "" } else { " hidden" };
        let _ = write!(
            s,
            "<li data-c=\"{a2}\"{hidden}><button type=\"button\" data-act=\"country:{a2}\" aria-pressed=\"{}\"><img class=\"flag\" src=\"flags/{}.svg\" alt=\"\" width=\"20\" height=\"15\" loading=\"lazy\" decoding=\"async\"><span>{}</span><small>{a3}</small></button></li>",
            d.country == *a2,
            a2.to_ascii_lowercase(),
            esc(name)
        );
    }
    s.push_str("</ul><p class=\"muted cnone\" hidden>No country matches.</p></fieldset><div class=\"row\">");
    s.push_str(&btn("drv:save", "Save driver", "primary"));
    s.push_str(&btn("drv:reset", "Reset", "ghost"));
    if app.session.is_some() {
        s.push_str(&btn("signout", "Sign out", "ghost"));
    }
    s.push_str("</div>");
    if !app.driver_status.is_empty() {
        let _ = write!(s, "<p class=\"muted\" role=\"status\">{}</p>", esc(&app.driver_status));
    }
    s.push_str("</div></div>");
    s
}

/// Buy: not on sale yet.
pub fn buy_page(_app: &App) -> String {
    // Same text as BUY_TEXT; the dash stays with "Check Back Soon" when the line wraps.
    let (head, tail) = BUY_TEXT.split_once(" - ").unwrap_or((BUY_TEXT, ""));
    format!("<div class=\"buy\"><h1>{head} <span class=\"nw\">- {tail}</span></h1></div>")
}

fn stat(label: &str, value: &str, sub: &str) -> String {
    format!("<div class=\"stat\"><dt>{}</dt><dd>{}</dd><small>{}</small></div>", esc(label), esc(value), esc(sub))
}

/// Signed-in home: Car and Driver cards, personal records and race history.
pub fn dashboard(app: &App) -> String {
    let Some(sess) = &app.session else { return String::new() };
    let mut s = String::from("<header class=\"page-head\"><h1>Dashboard</h1></header>");
    let _ = write!(s, "<p class=\"lede\">Welcome back, <b>{}</b>.</p>", esc(&sess.name));
    let d = &app.driver_draft;
    let car = &app.car_draft;
    let _ = write!(
        s,
        "<div class=\"dash-cards\"><button type=\"button\" class=\"dcard\" data-act=\"nav:car\" style=\"--p:{};--s:{}\"><canvas class=\"carview\" width=\"320\" height=\"200\" data-car=\"draft\"></canvas>\
         <span class=\"dc-k\">My Car</span><b class=\"dc-v\">#{}</b><span class=\"dc-go\">Livery and number →</span></button>\
         <button type=\"button\" class=\"dcard\" data-act=\"nav:driver\" style=\"--p:{};--s:{}\"><canvas class=\"helmet\" width=\"160\" height=\"160\" data-helmet=\"driver\"></canvas>\
         <span class=\"dc-k\">My Driver</span><b class=\"dc-v\">{}{}</b><span class=\"dc-go\">Helmet and country →</span></button></div>",
        col(&car.primary),
        col(&car.secondary),
        car.number,
        col(&d.helmet_primary),
        col(&d.helmet_secondary),
        flag(&d.country, ""),
        esc(country::name(&d.country).unwrap_or("—"))
    );
    if let Some(e) = &app.dash_error {
        let _ = write!(s, "<p class=\"notice\" role=\"status\">{}</p>", esc(e));
    }
    s.push_str("<section class=\"dash-sec\"><h2>Personal records</h2>");
    match &app.records {
        None => s.push_str("<p class=\"muted\">Loading…</p>"),
        Some(r) => {
            let lap = r.best_lap_s.map(fmt::lap_time).unwrap_or_else(|| "—".into());
            let ord = |p: Option<u32>| p.map(fmt::ordinal).unwrap_or_else(|| "—".into());
            s.push_str("<dl class=\"stats-grid\" data-loaded=\"1\">");
            s.push_str(&stat("Races", &r.races.to_string(), ""));
            s.push_str(&stat("Wins", &r.wins.to_string(), ""));
            s.push_str(&stat("Podiums", &r.podiums.to_string(), ""));
            s.push_str(&stat("Points", &r.points.to_string(), "all time"));
            s.push_str(&stat("Season points", &r.current_season_points.to_string(), &fmt::season(&r.current_season)));
            s.push_str(&stat("Best finish", &ord(r.best_finish), ""));
            s.push_str(&stat("Best lap", &lap, r.best_lap_track.as_deref().unwrap_or("")));
            s.push_str(&stat("Most wins in a season", &r.most_season_wins.to_string(), &r.most_season_wins_season.as_deref().map(fmt::season).unwrap_or_default()));
            s.push_str("</dl>");
            if !r.tracks.is_empty() {
                s.push_str("<div class=\"tbl\"><table class=\"res\"><thead><tr><th>Track</th><th>Races</th><th>Best finish</th><th>Best lap</th></tr></thead><tbody>");
                for t in &r.tracks {
                    let _ = write!(s, "<tr><td>{}</td><td>{}</td><td>{}</td><td class=\"num\">{}</td></tr>", esc(&t.track_name), t.races, ord(t.best_finish), t.best_lap_s.map(fmt::lap_time).unwrap_or_else(|| "—".into()));
                }
                s.push_str("</tbody></table></div>");
            }
        }
    }
    s.push_str("</section><section class=\"dash-sec\"><h2>Race history</h2>");
    match &app.history {
        None => s.push_str("<p class=\"muted\">Loading…</p>"),
        Some(h) if h.rows.is_empty() => s.push_str("<p class=\"empty\" data-loaded=\"1\">No races yet. Type <b>!join</b> in a Slipstream channel's chat to get on the grid.</p>"),
        Some(h) => {
            s.push_str("<div class=\"tbl\"><table class=\"res hist\" data-loaded=\"1\"><thead><tr><th>Date</th><th>Track</th><th>Channel</th><th>Grid → Finish</th><th>Best lap</th><th>Pts</th></tr></thead><tbody>");
            for r in &h.rows {
                let fin = if r.classified { fmt::ordinal(r.pos) } else { "DNF".into() };
                let grid = r.grid.map(|g| g.to_string()).unwrap_or_else(|| "—".into());
                let _ = write!(
                    s,
                    "<tr><td>{}</td><td>{}</td><td>{}</td><td class=\"num\">{} → <b>{}</b></td><td class=\"num\">{}</td><td class=\"num\">{}</td></tr>",
                    esc(&fmt::date(r.at)),
                    esc(&r.track_name),
                    esc(&r.channel.to_uppercase()),
                    esc(&grid),
                    esc(&fin),
                    r.best_lap_s.map(fmt::lap_time).unwrap_or_else(|| "—".into()),
                    r.points
                );
            }
            s.push_str("</tbody></table></div>");
        }
    }
    s.push_str("</section>");
    s
}
