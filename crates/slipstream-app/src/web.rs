//! Web shell: DOM, canvas 2D, Twitch IRC over WebSocket, fetch and localStorage, via web-sys only.

use crate::model::{App, Options, Req, View};
use crate::platform::{Align, HttpCall, Painter, Storage};
use crate::{scene, view};
use slipstream_core::chat::{backoff_ms, handshake, parse_irc, Irc, IRC_URL};
use slipstream_core::livery::Livery;
use slipstream_core::rng::Rng;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::{spawn_local, JsFuture};
use web_sys::{CanvasRenderingContext2d, Document, Element, HtmlCanvasElement, HtmlDialogElement, HtmlElement, HtmlInputElement, MessageEvent, WebSocket, Window};

fn win() -> Window {
    web_sys::window().expect("window")
}
fn doc() -> Document {
    win().document().expect("document")
}
fn by_id(id: &str) -> Option<Element> {
    doc().get_element_by_id(id)
}
fn now() -> f64 {
    win().performance().map(|p| p.now()).unwrap_or(0.0)
}

struct LocalStore;
impl Storage for LocalStore {
    fn get(&self, k: &str) -> Option<String> {
        win().local_storage().ok().flatten()?.get_item(k).ok().flatten()
    }
    fn set(&self, k: &str, v: &str) {
        if let Some(s) = win().local_storage().ok().flatten() {
            let _ = s.set_item(k, v);
        }
    }
    fn remove(&self, k: &str) {
        if let Some(s) = win().local_storage().ok().flatten() {
            let _ = s.remove_item(k);
        }
    }
}

struct CanvasPainter {
    ctx: CanvasRenderingContext2d,
    w: f64,
    h: f64,
}

impl CanvasPainter {
    /// Size the backing store to the element's CSS size × devicePixelRatio.
    fn for_canvas(c: &HtmlCanvasElement, fixed: Option<(f64, f64)>) -> Option<CanvasPainter> {
        let dpr = win().device_pixel_ratio().clamp(1.0, 3.0);
        let (w, h) = match fixed {
            Some(s) => s,
            None => (c.client_width() as f64, c.client_height() as f64),
        };
        if w < 2.0 || h < 2.0 {
            return None;
        }
        let (bw, bh) = ((w * dpr).round() as u32, (h * dpr).round() as u32);
        if c.width() != bw || c.height() != bh {
            c.set_width(bw);
            c.set_height(bh);
        }
        let ctx: CanvasRenderingContext2d = c.get_context("2d").ok()??.dyn_into().ok()?;
        let _ = ctx.set_transform(dpr, 0.0, 0.0, dpr, 0.0, 0.0);
        ctx.set_line_join("round");
        ctx.set_line_cap("round");
        Some(CanvasPainter { ctx, w, h })
    }
    fn path(&self, pts: &[(f64, f64)], closed: bool) {
        self.ctx.begin_path();
        for (i, &(x, y)) in pts.iter().enumerate() {
            if i == 0 {
                self.ctx.move_to(x, y)
            } else {
                self.ctx.line_to(x, y)
            }
        }
        if closed {
            self.ctx.close_path();
        }
    }
}

impl Painter for CanvasPainter {
    fn size(&self) -> (f64, f64) {
        (self.w, self.h)
    }
    fn clear(&mut self, color: &str) {
        self.ctx.set_global_alpha(1.0);
        self.ctx.set_fill_style_str(color);
        self.ctx.fill_rect(0.0, 0.0, self.w, self.h);
    }
    fn alpha(&mut self, a: f64) {
        self.ctx.set_global_alpha(a);
    }
    fn fill_rect(&mut self, x: f64, y: f64, w: f64, h: f64, color: &str) {
        self.ctx.set_fill_style_str(color);
        self.ctx.fill_rect(x, y, w, h);
    }
    fn fill_poly(&mut self, pts: &[(f64, f64)], color: &str) {
        self.path(pts, true);
        self.ctx.set_fill_style_str(color);
        self.ctx.fill();
    }
    fn stroke_poly(&mut self, pts: &[(f64, f64)], closed: bool, color: &str, width: f64) {
        self.path(pts, closed);
        self.ctx.set_stroke_style_str(color);
        self.ctx.set_line_width(width);
        self.ctx.stroke();
    }
    fn circle(&mut self, x: f64, y: f64, r: f64, fill: Option<&str>, stroke: Option<(&str, f64)>) {
        self.ctx.begin_path();
        let _ = self.ctx.arc(x, y, r.max(0.1), 0.0, std::f64::consts::TAU);
        if let Some(f) = fill {
            self.ctx.set_fill_style_str(f);
            self.ctx.fill();
        }
        if let Some((c, w)) = stroke {
            self.ctx.set_stroke_style_str(c);
            self.ctx.set_line_width(w);
            self.ctx.stroke();
        }
    }
    fn text(&mut self, x: f64, y: f64, s: &str, color: &str, size: f64, weight: u16, align: Align) {
        self.ctx.set_font(&format!("{weight} {size:.1}px Saira, system-ui, sans-serif"));
        self.ctx.set_text_align(match align {
            Align::Left => "left",
            Align::Center => "center",
            Align::Right => "right",
        });
        self.ctx.set_fill_style_str(color);
        let _ = self.ctx.fill_text(s, x, y);
    }
    fn backdrop(&mut self, inner: &str, outer: &str) {
        let (cx, cy) = (self.w / 2.0, self.h / 2.0);
        let r = (cx * cx + cy * cy).sqrt();
        match self.ctx.create_radial_gradient(cx, cy * 0.9, 0.0, cx, cy, r) {
            Ok(g) => {
                let _ = g.add_color_stop(0.0, inner);
                let _ = g.add_color_stop(1.0, outer);
                self.ctx.set_global_alpha(1.0);
                self.ctx.set_fill_style_canvas_gradient(&g);
                self.ctx.fill_rect(0.0, 0.0, self.w, self.h);
            }
            Err(_) => self.clear(outer),
        }
    }
    fn image(&mut self, w: usize, h: usize, rgba: &[u8], m: [f64; 6]) {
        let Some(c) = doc().create_element("canvas").ok().and_then(|e| e.dyn_into::<HtmlCanvasElement>().ok()) else { return };
        c.set_width(w as u32);
        c.set_height(h as u32);
        let Some(cx) = c.get_context("2d").ok().flatten().and_then(|x| x.dyn_into::<CanvasRenderingContext2d>().ok()) else { return };
        let Ok(img) = web_sys::ImageData::new_with_u8_clamped_array_and_sh(wasm_bindgen::Clamped(rgba), w as u32, h as u32) else { return };
        let _ = cx.put_image_data(&img, 0.0, 0.0);
        self.ctx.save();
        let _ = self.ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
        self.ctx.set_image_smoothing_enabled(true);
        let _ = self.ctx.draw_image_with_html_canvas_element(&c, 0.0, 0.0);
        self.ctx.restore();
    }
    fn cached(&mut self, key: &str, draw: &mut dyn FnMut(&mut dyn Painter)) {
        // key includes the device pixel ratio so moving between screens (or zooming) re-renders sharply
        let key = format!("{key}@{}", win().device_pixel_ratio());
        let hit = MAP_LAYER.with(|m| m.borrow().as_ref().map(|(k, _)| *k == key).unwrap_or(false));
        if !hit {
            let canvas: Option<HtmlCanvasElement> = doc().create_element("canvas").ok().and_then(|e| e.dyn_into().ok());
            let Some(canvas) = canvas else {
                draw(self);
                return;
            };
            match CanvasPainter::for_canvas(&canvas, Some((self.w, self.h))) {
                Some(mut off) => draw(&mut off),
                None => {
                    draw(self);
                    return;
                }
            }
            MAP_LAYER.with(|m| *m.borrow_mut() = Some((key, canvas)));
        }
        MAP_LAYER.with(|m| {
            if let Some((_, c)) = m.borrow().as_ref() {
                self.ctx.set_global_alpha(1.0);
                let _ = self.ctx.draw_image_with_html_canvas_element_and_dw_and_dh(c, 0.0, 0.0, self.w, self.h);
            }
        });
    }
}

thread_local! {
    /// The race map's static layer (ground + raised track) at device-pixel resolution, keyed by track and size.
    static MAP_LAYER: RefCell<Option<(String, HtmlCanvasElement)>> = const { RefCell::new(None) };
}

struct Shell {
    app: App,
    store: LocalStore,
    html: HashMap<&'static str, String>,
    chat_last: u64,
    last_dom: f64,
    ws: Option<WebSocket>,
    irc_attempt: u32,
    rng: Rng,
    shown_card: Option<String>,
    /// WebGL2 driver point-of-view (created on first open); `pov_failed` = no WebGL2, use the old card.
    pov: Option<crate::web_pov::PovGl>,
    pov_failed: bool,
    car_key: String,
    /// Channel the chat socket is (being) joined to, and a generation that invalidates stale reconnects.
    irc_channel: Option<String>,
    irc_gen: u32,
}

type S = Rc<RefCell<Shell>>;

#[wasm_bindgen(start)]
pub fn start() {
    spawn_local(async {
        if let Err(e) = boot().await {
            let msg = e.as_string().unwrap_or_else(|| format!("{e:?}"));
            if let Some(b) = by_id("boot") {
                b.set_text_content(Some(&format!("Slipstream couldn't start: {msg}")));
                let _ = b.set_attribute("data-state", "error");
            }
        }
    });
}

async fn fetch_text(call: &HttpCall) -> (u16, String) {
    let run = async {
        let init = web_sys::RequestInit::new();
        init.set_method(call.method);
        init.set_mode(web_sys::RequestMode::Cors);
        init.set_credentials(web_sys::RequestCredentials::Omit);
        let h = web_sys::Headers::new()?;
        if let Some(b) = &call.body {
            h.set("Content-Type", "application/json")?;
            init.set_body(&JsValue::from_str(b));
        }
        if let Some(t) = &call.bearer {
            h.set("Authorization", &format!("Bearer {t}"))?;
        }
        init.set_headers(&h);
        let req = web_sys::Request::new_with_str_and_init(&call.url, &init)?;
        let resp: web_sys::Response = JsFuture::from(win().fetch_with_request(&req)).await?.dyn_into()?;
        let status = resp.status();
        let text = JsFuture::from(resp.text()?).await?.as_string().unwrap_or_default();
        Ok::<_, JsValue>((status, text))
    };
    run.await.unwrap_or((0, String::new()))
}

async fn boot() -> Result<(), JsValue> {
    let loc = win().location();
    let opts = Options::from_query(&loc.search()?);
    let tracks = fetch_text(&HttpCall { method: "GET", url: "tracks.json".into(), body: None, bearer: None }).await;
    if tracks.0 != 200 {
        return Err("couldn't load the track data".into());
    }
    let seed = (js_sys::Math::random() * 4294967295.0) as u32;
    let mut app = App::new(&tracks.1, &opts, seed).map_err(|e| JsValue::from_str(&e))?;
    let store = LocalStore;
    if app.boot_session(&store, &loc.hash()?) {
        let url = format!("{}{}", loc.pathname()?, loc.search()?);
        let _ = win().history()?.replace_state_with_url(&JsValue::NULL, "", Some(&url));
    }
    app.boot_drawers(&store, win().inner_width().ok().and_then(|v| v.as_f64()).unwrap_or(0.0), win().inner_height().ok().and_then(|v| v.as_f64()).unwrap_or(0.0));
    let shell: S = Rc::new(RefCell::new(Shell {
        app,
        store,
        html: HashMap::new(),
        chat_last: 0,
        last_dom: -1e9,
        ws: None,
        irc_attempt: 0,
        rng: Rng::new(seed ^ 0x9e37_79b9),
        shown_card: None,
        pov: None,
        pov_failed: false,
        car_key: String::new(),
        irc_channel: None,
        irc_gen: 0,
    }));
    wire_events(&shell)?;
    wire_account_menu()?;
    sync_irc(&shell);
    if let Some(b) = by_id("boot") {
        b.remove();
    }
    let _ = doc().document_element().map(|e| e.set_attribute("data-ready", "1"));
    start_loop(shell);
    Ok(())
}

fn set_drawer(drawer: &str, tab: &str, body: &str, open: bool) {
    let flag = if open { "true" } else { "false" };
    if let Some(d) = by_id(drawer) {
        if d.get_attribute("data-open").as_deref() != Some(flag) {
            let _ = d.set_attribute("data-open", flag);
        }
    }
    if let Some(t) = by_id(tab) {
        let _ = t.set_attribute("aria-expanded", flag);
    }
    // closed drawer content is not reachable by keyboard or screen readers
    if let Some(b) = by_id(body) {
        if b.has_attribute("inert") == open {
            let _ = b.toggle_attribute_with_force("inert", !open);
        }
    }
}

fn set_html(sh: &mut Shell, id: &'static str, html: String) {
    if sh.html.get(id) == Some(&html) {
        return;
    }
    if let Some(el) = by_id(id) {
        // keep the scroll position of lists that scroll on their own (drivers drawer)
        el.set_inner_html(&html);
    }
    sh.html.insert(id, html);
}

fn set_text(root: &Element, sel: &str, text: &str) {
    if let Some(e) = root.query_selector(sel).ok().flatten() {
        if e.text_content().as_deref() != Some(text) {
            e.set_text_content(Some(text));
        }
    }
}

fn set_class(e: &Element, cls: &str) {
    if e.get_attribute("class").as_deref() != Some(cls) {
        let _ = e.set_attribute("class", cls);
    }
}

fn set_class_at(root: &Element, sel: &str, cls: &str) {
    if let Some(e) = root.query_selector(sel).ok().flatten() {
        set_class(&e, cls);
    }
}

/// Update the timing tower in place: existing rows keep their nodes (and flags) and only changed text or classes
/// are touched; reorders move the existing nodes, sliding them with a transform-only animation.
fn patch_tower(rows: &[view::TowerRow]) {
    let Some(list) = by_id("tower") else { return };
    let before = row_tops(&list);
    let mut existing: HashMap<String, Element> = HashMap::new();
    if let Ok(nodes) = list.query_selector_all("li[data-id]") {
        for i in 0..nodes.length() {
            if let Some(e) = nodes.item(i).and_then(|n| n.dyn_into::<Element>().ok()) {
                if let Some(id) = e.get_attribute("data-id") {
                    existing.insert(id, e);
                }
            }
        }
    }
    let scroll = list.scroll_top();
    let mut order_changed = false;
    for (k, r) in rows.iter().enumerate() {
        let li = match existing.remove(&r.id) {
            Some(li) if li.get_attribute("data-c").as_deref() == Some(r.country.as_str()) => {
                if let Some(b) = li.first_element_child() {
                    set_class(&b, &r.button_class());
                    if b.get_attribute("title").as_deref() != Some(r.name.as_str()) {
                        let _ = b.set_attribute("title", &r.name);
                    }
                    set_text(&b, ".pos", &r.pos.to_string());
                    set_text(&b, ".code", &view::driver_code(&r.name));
                    set_class_at(&b, ".int", &r.int_class());
                    set_text(&b, ".int", &r.int);
                    set_text(&b, ".gap", &r.gap);
                    set_class_at(&b, ".ty", &r.tyre_class());
                    set_text(&b, ".ty", r.tyre_text());
                    set_class_at(&b, ".pb", r.pit_class());
                }
                li
            }
            other => {
                let li = doc().create_element("li").expect("li");
                let _ = li.set_attribute("data-id", &r.id);
                let _ = li.set_attribute("data-c", &r.country);
                li.set_inner_html(&r.inner_html());
                if let Some(old) = other {
                    let _ = list.replace_child(&li, &old);
                }
                li
            }
        };
        // keep DOM order = race order, moving only nodes that are out of place
        let at = list.children().item(k as u32);
        if at.as_ref() != Some(&li) {
            let _ = list.insert_before(&li, at.as_ref().map(|e| e.as_ref()));
            order_changed = true;
        }
    }
    for (_, gone) in existing {
        gone.remove();
    }
    while list.children().length() as usize > rows.len() {
        if let Some(last) = list.last_element_child() {
            last.remove();
        }
    }
    if list.scroll_top() != scroll {
        list.set_scroll_top(scroll);
    }
    if order_changed && !before.is_empty() {
        flip_rows(&list, &before);
    }
}

/// Screen top of each tower row, by driver id.
fn row_tops(list: &Element) -> HashMap<String, f64> {
    let mut m = HashMap::new();
    if let Ok(rows) = list.query_selector_all("li[data-id]") {
        for i in 0..rows.length() {
            if let Some(e) = rows.item(i).and_then(|n| n.dyn_into::<Element>().ok()) {
                if let Some(id) = e.get_attribute("data-id") {
                    m.insert(id, e.get_bounding_client_rect().top());
                }
            }
        }
    }
    m
}

fn reduced_motion() -> bool {
    win().match_media("(prefers-reduced-motion: reduce)").ok().flatten().is_some_and(|q| q.matches())
}

/// Reorders slide (transform only, so row boxes and layout never change); skipped for reduced motion.
fn flip_rows(list: &Element, before: &HashMap<String, f64>) {
    if reduced_motion() {
        return;
    }
    let Ok(rows) = list.query_selector_all("li[data-id]") else { return };
    let mut moved = vec![];
    for i in 0..rows.length() {
        let Some(e) = rows.item(i).and_then(|n| n.dyn_into::<HtmlElement>().ok()) else { continue };
        let Some(old) = e.get_attribute("data-id").and_then(|id| before.get(&id).copied()) else { continue };
        let dy = old - e.get_bounding_client_rect().top();
        if dy.abs() > 0.5 && dy.abs() < 2000.0 {
            let st = e.style();
            let _ = st.set_property("transition", "none");
            let _ = st.set_property("transform", &format!("translateY({dy:.1}px)"));
            moved.push(e);
        }
    }
    if moved.is_empty() {
        return;
    }
    let _ = list.client_height(); // flush styles so the transition starts from the old place
    for e in moved {
        let st = e.style();
        let _ = st.set_property("transition", "transform .35s cubic-bezier(.2,.7,.2,1)");
        let _ = st.remove_property("transform");
    }
}

fn show(id: &str, on: bool) {
    if let Some(el) = by_id(id).and_then(|e| e.dyn_into::<HtmlElement>().ok()) {
        el.set_hidden(!on);
    }
}

fn livery_for(app: &App, key: &str) -> Option<Livery> {
    if key == "draft" {
        return Some(app.car_draft.clone());
    }
    if key == "driver" {
        return Some(crate::model::driver_livery(app));
    }
    if let Some(s) = &app.game.sim {
        if let Some(i) = s.car_index(key) {
            return Some(s.cars[i].livery.clone());
        }
    }
    app.game.entrant(key).map(|e| e.livery.clone())
}

fn draw_previews(app: &App, root: &Element) {
    if let Ok(list) = root.query_selector_all("canvas[data-helmet],canvas[data-car]") {
        for i in 0..list.length() {
            let Some(c) = list.item(i).and_then(|n| n.dyn_into::<HtmlCanvasElement>().ok()) else { continue };
            let helmet = c.get_attribute("data-helmet");
            let key = helmet.clone().or_else(|| c.get_attribute("data-car")).unwrap_or_default();
            let Some(l) = livery_for(app, &key) else { continue };
            let (w, h) = if helmet.is_some() { (160.0, 160.0) } else { (320.0, 200.0) };
            if let Some(mut p) = CanvasPainter::for_canvas(&c, Some((w, h))) {
                p.ctx.clear_rect(0.0, 0.0, w, h);
                if helmet.is_some() {
                    scene::draw_helmet(&mut p, &l, 0.0, 0.0, w);
                } else {
                    scene::draw_car(&mut p, &l, 6.0, 10.0, w - 12.0, h - 20.0);
                }
            }
        }
    }
}

fn update_dom(sh: &mut Shell) {
    let v = sh.app.view;
    show("view-race", v == View::Race);
    show("view-leaderboard", v == View::Leaderboard);
    show("view-car", v == View::Car);
    show("view-driver", v == View::Driver);
    show("view-dashboard", v == View::Dashboard);
    show("view-buy", v == View::Buy);
    let nav = view::nav(&sh.app);
    set_html(sh, "nav", nav);
    let am = view::account_menu_panel(&sh.app);
    set_html(sh, "acct-menu-slot", am);
    if v == View::Race {
        let (h, c, p) = (view::hud(&sh.app), view::commands(&sh.app), view::panel(&sh.app));
        set_html(sh, "hud", h);
        set_html(sh, "cmds", c);
        let th = view::tower_head(&sh.app);
        set_html(sh, "tower-head", th);
        let rows = view::tower_rows(&sh.app);
        patch_tower(&rows);
        let empty = p.is_empty();
        set_html(sh, "panel", p);
        show("panel", !empty);
        let _ = by_id("view-race").map(|e| e.set_attribute("data-phase", &format!("{:?}", sh.app.game.phase).to_lowercase()));
    } else if v == View::Leaderboard {
        let lb = view::leaderboard(&sh.app);
        set_html(sh, "view-leaderboard", lb);
    } else if v == View::Buy {
        let b = view::buy_page(&sh.app);
        set_html(sh, "view-buy", b);
    } else if v == View::Dashboard {
        let d = view::dashboard(&sh.app);
        let changed = sh.html.get("view-dashboard") != Some(&d);
        set_html(sh, "view-dashboard", d);
        if changed {
            if let Some(el) = by_id("view-dashboard") {
                draw_previews(&sh.app, &el);
            }
        }
    } else if v == View::Driver {
        let a = &sh.app;
        let key = format!("drv|{}|{}|{:?}|{:?}|{:?}", a.driver_form_rev, a.driver_status, a.auth_notice, a.auth_configured, a.session.as_ref().map(|s| &s.login));
        if key != sh.car_key {
            sh.car_key = key;
            let html = view::driver_page(&sh.app);
            if let Some(el) = by_id("view-driver") {
                let list_top = el.query_selector(".clist").ok().flatten().map(|l| l.scroll_top());
                el.set_inner_html(&html);
                if let (Some(t), Some(l)) = (list_top, el.query_selector(".clist").ok().flatten()) {
                    l.set_scroll_top(t);
                }
                filter_countries(&sh.app.country_q.clone());
            }
        }
        if let Some(el) = by_id("view-driver") {
            draw_previews(&sh.app, &el);
        }
    } else {
        let a = &sh.app;
        let key = format!("car|{}|{}|{:?}|{:?}|{:?}", a.car_form_rev, a.car_status, a.auth_notice, a.auth_configured, a.session.as_ref().map(|s| &s.login));
        if key != sh.car_key {
            sh.car_key = key;
            let html = view::car_page(&sh.app);
            if let Some(el) = by_id("view-car") {
                el.set_inner_html(&html);
            }
        }
        if let Some(el) = by_id("view-car") {
            draw_previews(&sh.app, &el);
        }
    }
    // chat: append only new lines
    if let Some(list) = by_id("chat-list") {
        let more = view::chat(&sh.app, sh.chat_last);
        if !more.is_empty() {
            let stick = list.scroll_height() - list.scroll_top() - list.client_height() < 40;
            let _ = list.insert_adjacent_html("beforeend", &more);
            while list.child_element_count() as usize > crate::model::CHAT_KEEP {
                if let Some(f) = list.first_element_child() {
                    f.remove();
                }
            }
            if stick {
                list.set_scroll_top(list.scroll_height());
            }
        }
        sh.chat_last = sh.app.chat.back().map_or(0, |l| l.id);
    }
    let badge = sh.app.unread.badge();
    if let Some(b) = by_id("chat-badge") {
        b.set_text_content(Some(&badge));
        let _ = b.toggle_attribute_with_force("hidden", badge.is_empty());
    }
    set_drawer("chat", "chat-toggle", "chat-body", sh.app.unread.open);
    set_drawer("drivers", "drivers-toggle", "drivers-body", sh.app.drivers_open);
    // the drivers and chat drawers only make sense on the race view
    show("drivers", v == View::Race);
    show("chat", v == View::Race);
    let st = sh.app.chat_status.clone();
    if let Some(s) = by_id("chat-status") {
        if s.text_content().unwrap_or_default() != st {
            s.set_text_content(Some(&st));
        }
    }
    // driver point-of-view (WebGL2), or the old big card where WebGL2 isn't available
    let want = sh.app.selected.is_some();
    if want && sh.pov.is_none() && !sh.pov_failed {
        let made = by_id("pov-gl").and_then(|e| e.dyn_into::<HtmlCanvasElement>().ok()).and_then(|c| crate::web_pov::PovGl::new(&c));
        match made {
            Some(p) => sh.pov = Some(p),
            None => sh.pov_failed = true,
        }
    }
    let use_pov = !sh.pov_failed;
    if let Some(dlg) = by_id("pov").and_then(|e| e.dyn_into::<HtmlDialogElement>().ok()) {
        if want && use_pov {
            set_html(sh, "pov-info", view::pov_info(&sh.app));
            if let Some(i) = by_id("pov-info").and_then(|e| e.dyn_into::<HtmlElement>().ok()) {
                let c = view::pov_color(&sh.app);
                if i.style().get_property_value("--p").ok().as_deref() != Some(c.as_str()) {
                    let _ = i.style().set_property("--p", &c);
                }
            }
            if let Some(b) = by_id("pov-cam") {
                let chase = sh.app.pov_cam == crate::pov::CamMode::Chase;
                let v = if chase { "true" } else { "false" };
                if b.get_attribute("aria-pressed").as_deref() != Some(v) {
                    let _ = b.set_attribute("aria-pressed", v);
                }
            }
            if !dlg.open() {
                if let Some(p) = sh.pov.as_mut() {
                    p.reduce_motion = reduced_motion();
                    p.reset_clock();
                }
                let _ = dlg.show_modal();
            }
            sh.shown_card = sh.app.selected.clone();
        } else if dlg.open() {
            dlg.close();
        }
    }
    if let Some(dlg) = by_id("card").and_then(|e| e.dyn_into::<HtmlDialogElement>().ok()) {
        if want && !use_pov {
            let body = view::big_card(&sh.app);
            set_html(sh, "card-body", body);
            if let Some(b) = by_id("card-body") {
                draw_previews(&sh.app, &b);
            }
            if !dlg.open() {
                let _ = dlg.show_modal();
            }
            sh.shown_card = sh.app.selected.clone();
        } else if dlg.open() {
            dlg.close();
        }
    }
    // finish overlay: a modal <dialog> in the top layer while the race view shows its results
    if let Some(dlg) = by_id("podium").and_then(|e| e.dyn_into::<HtmlDialogElement>().ok()) {
        let want = sh.app.view == View::Race && sh.app.game.phase == slipstream_core::game::Phase::Results;
        if want {
            let body = view::podium(&sh.app);
            set_html(sh, "podium-body", body);
            if !dlg.open() {
                let _ = dlg.show_modal();
                if let Some(b) = by_id("podium-body").and_then(|e| e.query_selector("[data-act='results:new']").ok().flatten()).and_then(|e| e.dyn_into::<HtmlElement>().ok()) {
                    let _ = b.focus();
                }
            }
        } else if dlg.open() {
            dlg.close();
        }
    }
    if sh.app.url_dirty {
        sh.app.url_dirty = false;
        if let Ok(search) = win().location().search() {
            let mut parts: Vec<String> = search.trim_start_matches('?').split('&').filter(|p| !p.is_empty() && !p.starts_with("view=")).map(String::from).collect();
            if sh.app.view != View::Race {
                parts.push(format!("view={}", sh.app.view.param()));
            }
            let q = if parts.is_empty() { String::new() } else { format!("?{}", parts.join("&")) };
            let path = win().location().pathname().unwrap_or_default();
            let _ = win().history().map(|h| h.replace_state_with_url(&JsValue::NULL, "", Some(&format!("{path}{q}"))));
        }
        doc().set_title(sh.app.view.title());
    }
}

/// Country picker search: show only matching rows (no re-render, so the search box keeps focus).
fn filter_countries(q: &str) {
    let Some(list) = by_id("clist") else { return };
    let Ok(rows) = list.query_selector_all("li[data-c]") else { return };
    let mut any = false;
    for i in 0..rows.length() {
        let Some(e) = rows.item(i).and_then(|n| n.dyn_into::<HtmlElement>().ok()) else { continue };
        let c = e.get_attribute("data-c").unwrap_or_default();
        let on = slipstream_core::country::matches(&c, q);
        any |= on;
        if e.hidden() == on {
            e.set_hidden(!on);
        }
    }
    if let Some(n) = doc().query_selector(".cnone").ok().flatten().and_then(|e| e.dyn_into::<HtmlElement>().ok()) {
        n.set_hidden(any);
    }
}

fn run_requests(shell: &S) {
    let reqs = shell.borrow_mut().app.take_requests();
    for (req, call) in reqs {
        let s = shell.clone();
        spawn_local(async move {
            let (status, body) = fetch_text(&call).await;
            let mut sh = s.borrow_mut();
            let sh = &mut *sh;
            let req2: Req = req;
            sh.app.on_response(req2, status, &body, &sh.store);
            sh.last_dom = -1e9;
        });
    }
}

fn rect(id: &str) -> Option<web_sys::DomRect> {
    let el = by_id(id)?;
    if el.has_attribute("hidden") {
        return None;
    }
    Some(el.get_bounding_client_rect())
}

fn set_var(name: &str, px: f64) {
    if let Some(h) = doc().document_element().and_then(|e| e.dyn_into::<HtmlElement>().ok()) {
        let _ = h.style().set_property(name, &format!("{px:.1}px"));
    }
}

thread_local! {
    static NARROW: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// A press on a driver row: (card action, x, y). Resolved on pointerup so a swipe can scroll the list.
    static CARD_PRESS: std::cell::RefCell<Option<(String, i32, i32)>> = const { std::cell::RefCell::new(None) };
}

/// Header height and how far the drawers (or their tab handles) reach in from each side, as CSS variables, so the
/// HUD, command list, lobby panel and pages stay clear of them. Transitions move the overlays along with the drawers.
fn layout_vars() {
    let top = rect("top").map_or(0.0, |r| r.bottom());
    set_var("--top-h", top);
    let vw = win().inner_width().ok().and_then(|v| v.as_f64()).unwrap_or(0.0);
    NARROW.with(|n| n.set(vw < 900.0));
    let left = match (by_id("drivers"), rect("drivers-body")) {
        (Some(d), Some(r)) if !d.has_attribute("hidden") => {
            if d.get_attribute("data-open").as_deref() == Some("true") { r.width() } else { 0.0 }
        }
        _ => 0.0,
    };
    let tab = rect("chat-toggle").map_or(41.6, |r| r.width());
    let dtab = rect("drivers-toggle").filter(|_| !by_id("drivers").is_some_and(|d| d.has_attribute("hidden"))).map_or(0.0, |r| r.width());
    let right = match (by_id("chat"), rect("chat-body")) {
        (Some(c), Some(r)) => {
            if c.get_attribute("data-open").as_deref() == Some("true") { r.width() } else { 0.0 }
        }
        _ => 0.0,
    };
    let _ = vw;
    set_var("--left-inset", left + dtab);
    set_var("--right-inset", right + tab);
    // The lobby / results panel sits above the drawers at the bottom, on narrow screens it covers their lower part.
    // Pad the drawer lists by that overlap so every row can be scrolled up into view.
    let overlap = match (rect("panel"), rect("drivers-body").or_else(|| rect("chat-body"))) {
        (Some(pr), Some(db)) => (db.bottom() - pr.top() + 8.0).max(0.0),
        _ => 0.0,
    };
    set_var("--panel-overlap", overlap);
    // Narrow screens: the HUD bar sits under the header and the drawers start below it.
    let hud_h = if vw < 900.0 {
        match rect("race-top") {
            Some(r) => (r.bottom() - top).max(0.0),
            None => 0.0,
        }
    } else {
        0.0
    };
    set_var("--hud-h", hud_h);
}

fn frame(shell: &S, t: f64) {
    {
        let mut sh = shell.borrow_mut();
        sh.app.tick(t);
        if sh.app.view == View::Race {
            if let Some(c) = by_id("map").and_then(|e| e.dyn_into::<HtmlCanvasElement>().ok()) {
                if let Some(mut p) = CanvasPainter::for_canvas(&c, None) {
                    scene::draw_race(&mut p, &sh.app);
                }
            }
        }
        if sh.app.selected.is_some() && !doc().hidden() {
            let open = by_id("pov").and_then(|e| e.dyn_into::<HtmlDialogElement>().ok()).is_some_and(|d| d.open());
            if open {
                let lost = sh.pov.as_ref().is_some_and(|p| p.lost());
                if lost {
                    // context lost (GPU reset, backgrounded tab): rebuild on a later frame once it's restored
                    sh.pov = None;
                } else {
                    let sh = &mut *sh;
                    if let Some(p) = sh.pov.as_mut() {
                        p.render(&sh.app, t, win().device_pixel_ratio());
                    }
                }
            }
        }
        if t - sh.last_dom > 150.0 {
            sh.last_dom = t;
            update_dom(&mut sh);
            layout_vars();
        }
    }
    sync_irc(shell);
    run_requests(shell);
}

fn start_loop(shell: S) {
    let f: Rc<RefCell<Option<Closure<dyn FnMut(f64)>>>> = Rc::new(RefCell::new(None));
    let g = f.clone();
    *g.borrow_mut() = Some(Closure::new(move |t: f64| {
        frame(&shell, t);
        if let Some(cb) = f.borrow().as_ref() {
            let _ = win().request_animation_frame(cb.as_ref().unchecked_ref());
        }
    }));
    if let Some(cb) = g.borrow().as_ref() {
        let _ = win().request_animation_frame(cb.as_ref().unchecked_ref());
    };
}

fn act(shell: &S, a: &str) {
    let here = win().location().href().unwrap_or_default();
    let here = here.split('#').next().unwrap_or("").to_string();
    let nav = {
        let mut sh = shell.borrow_mut();
        let sh = &mut *sh;
        sh.app.narrow = NARROW.with(|n| n.get());
        let r = sh.app.act(a, &sh.store, &here);
        sh.last_dom = -1e9;
        r
    };
    if let Some(u) = nav {
        let _ = win().location().assign(&u);
    }
}

// ---- Account menu (popover anchored to the account button) ---------------------------------------------------

fn acct_menu() -> Option<HtmlElement> {
    by_id("acct-menu").and_then(|e| e.dyn_into::<HtmlElement>().ok())
}

fn call0(el: &Element, name: &str) -> JsValue {
    match js_sys::Reflect::get(el, &JsValue::from_str(name)).ok().and_then(|f| f.dyn_into::<js_sys::Function>().ok()) {
        Some(f) => f.call0(el).unwrap_or(JsValue::UNDEFINED),
        None => JsValue::UNDEFINED,
    }
}

fn acct_items(menu: &Element) -> Vec<HtmlElement> {
    let Ok(list) = menu.query_selector_all("[role='menuitem']") else { return vec![] };
    (0..list.length()).filter_map(|i| list.item(i).and_then(|n| n.dyn_into::<HtmlElement>().ok())).collect()
}

fn focus_el(el: Option<Element>) {
    if let Some(h) = el.and_then(|e| e.dyn_into::<HtmlElement>().ok()) {
        let _ = h.focus();
    }
}

thread_local! {
    /// Set while a keyboard-initiated open should move focus into the menu on `toggle`.
    static ACCT_ENTER: std::cell::Cell<i8> = const { std::cell::Cell::new(0) };
}

/// Browsers without CSS anchor positioning centre a popover: put it under the button, right-aligned, inside the viewport.
fn acct_fallback_position() {
    if win().match_media("(position-area: block-end)").ok().flatten().is_some_and(|m| m.matches()) {
        return;
    }
    let (Some(btn), Some(menu)) = (by_id("acct-btn"), acct_menu()) else { return };
    let b = btn.get_bounding_client_rect();
    let m = menu.get_bounding_client_rect();
    let vw = win().inner_width().ok().and_then(|v| v.as_f64()).unwrap_or(0.0);
    let left = (b.right() - m.width()).max(8.0).min((vw - m.width() - 8.0).max(8.0));
    let st = menu.style();
    let _ = st.set_property("position", "fixed");
    let _ = st.set_property("inset", "auto");
    let _ = st.set_property("margin", "0");
    let _ = st.set_property("left", &format!("{left:.1}px"));
    let _ = st.set_property("top", &format!("{:.1}px", b.bottom() + 6.0));
}

fn wire_account_menu() -> Result<(), JsValue> {
    let d = doc();
    // ArrowDown / ArrowUp on the account button open the menu and enter it.
    let kd = Closure::<dyn FnMut(web_sys::KeyboardEvent)>::new(move |e: web_sys::KeyboardEvent| {
        let Some(t) = e.target().and_then(|t| t.dyn_into::<Element>().ok()) else { return };
        let key = e.key();
        if t.id() == "acct-btn" {
            if key == "ArrowDown" || key == "ArrowUp" {
                e.prevent_default();
                ACCT_ENTER.with(|c| c.set(if key == "ArrowUp" { -1 } else { 1 }));
                if let Some(m) = acct_menu() {
                    if !m.matches(":popover-open").unwrap_or(false) {
                        call0(&m, "showPopover");
                    } else {
                        let items = acct_items(&m);
                        focus_el(if key == "ArrowUp" { items.last() } else { items.first() }.cloned().map(Into::into));
                        ACCT_ENTER.with(|c| c.set(0));
                    }
                }
            }
            return;
        }
        let Some(menu) = t.closest("#acct-menu").ok().flatten() else { return };
        let items = acct_items(&menu);
        if items.is_empty() {
            return;
        }
        let cur = items.iter().position(|i| i.is_same_node(Some(&t))).unwrap_or(0);
        let next = match key.as_str() {
            "ArrowDown" => (cur + 1) % items.len(),
            "ArrowUp" => (cur + items.len() - 1) % items.len(),
            "Home" => 0,
            "End" => items.len() - 1,
            "Tab" => {
                call0(&menu, "hidePopover");
                return;
            }
            _ => return,
        };
        e.prevent_default();
        let _ = items[next].focus();
    });
    d.add_event_listener_with_callback("keydown", kd.as_ref().unchecked_ref())?;
    kd.forget();

    // `toggle`: keep aria-expanded in sync, position the fallback, move focus in on keyboard opens.
    let tg = Closure::<dyn FnMut(web_sys::Event)>::new(move |e: web_sys::Event| {
        let Some(t) = e.target().and_then(|t| t.dyn_into::<Element>().ok()) else { return };
        if t.id() != "acct-menu" {
            return;
        }
        let open = js_sys::Reflect::get(&e, &JsValue::from_str("newState")).ok().and_then(|v| v.as_string()).as_deref() == Some("open");
        if let Some(b) = by_id("acct-btn") {
            let _ = b.set_attribute("aria-expanded", if open { "true" } else { "false" });
        }
        if open {
            acct_fallback_position();
            let enter = ACCT_ENTER.with(|c| c.replace(0));
            if enter != 0 {
                let items = acct_items(&t);
                focus_el(if enter < 0 { items.last() } else { items.first() }.cloned().map(Into::into));
            }
        }
    });
    // `toggle` does not bubble: listen in the capture phase.
    d.add_event_listener_with_callback_and_bool("toggle", tg.as_ref().unchecked_ref(), true)?;
    tg.forget();

    // Choosing an item closes the menu; the delegated [data-act] handler then runs the action.
    let cl = Closure::<dyn FnMut(web_sys::MouseEvent)>::new(move |e: web_sys::MouseEvent| {
        let Some(t) = e.target().and_then(|t| t.dyn_into::<Element>().ok()) else { return };
        if t.closest("#acct-menu [role='menuitem']").ok().flatten().is_some() {
            if let Some(m) = acct_menu() {
                call0(&m, "hidePopover");
            }
        }
    });
    d.add_event_listener_with_callback("click", cl.as_ref().unchecked_ref())?;
    cl.forget();
    Ok(())
}

fn wire_events(shell: &S) -> Result<(), JsValue> {
    let d = doc();
    // Buttons: delegated clicks on [data-act]. Cards select on pointerdown (the tower re-renders often).
    let s = shell.clone();
    let click = Closure::<dyn FnMut(web_sys::Event)>::new(move |e: web_sys::Event| {
        let Some(t) = e.target().and_then(|t| t.dyn_into::<Element>().ok()) else { return };
        let Some(b) = t.closest("[data-act]").ok().flatten() else { return };
        let a = b.get_attribute("data-act").unwrap_or_default();
        if a.starts_with("card:") && e.type_() == "click" && a != "card:close" {
            return;
        }
        if a.starts_with("card:") && e.type_() == "pointerdown" {
            // Don't select yet and don't preventDefault: the same press may start a scroll of the
            // drivers list. Selection happens on pointerup, only if the pointer didn't move.
            if let Some(pe) = e.dyn_ref::<web_sys::MouseEvent>() {
                CARD_PRESS.with(|c| *c.borrow_mut() = Some((a.clone(), pe.client_x(), pe.client_y())));
            }
            return;
        }
        if !a.starts_with("card:") && e.type_() == "pointerdown" {
            return;
        }
        act(&s, &a);
    });
    d.add_event_listener_with_callback("click", click.as_ref().unchecked_ref())?;
    d.add_event_listener_with_callback("pointerdown", click.as_ref().unchecked_ref())?;
    click.forget();
    // Card tap: open on release if the pointer stayed put (a drag/swipe scrolls the list instead).
    let s = shell.clone();
    let up = Closure::<dyn FnMut(web_sys::MouseEvent)>::new(move |e: web_sys::MouseEvent| {
        let Some((a, x, y)) = CARD_PRESS.with(|c| c.take()) else { return };
        if e.type_() == "pointercancel" {
            return;
        }
        let moved = ((e.client_x() - x).pow(2) + (e.client_y() - y).pow(2)) as f64;
        if moved > 100.0 {
            return;
        }
        act(&s, &a);
    });
    d.add_event_listener_with_callback("pointerup", up.as_ref().unchecked_ref())?;
    d.add_event_listener_with_callback("pointercancel", up.as_ref().unchecked_ref())?;
    up.forget();
    // Keyboard activation of cards (Enter/Space fire click on buttons): handle card clicks with detail==0.
    let s = shell.clone();
    let kb = Closure::<dyn FnMut(web_sys::MouseEvent)>::new(move |e: web_sys::MouseEvent| {
        if e.detail() != 0 {
            return;
        }
        let Some(t) = e.target().and_then(|t| t.dyn_into::<Element>().ok()) else { return };
        if let Some(b) = t.closest("[data-act^='card:']").ok().flatten() {
            act(&s, &b.get_attribute("data-act").unwrap_or_default());
        }
    });
    d.add_event_listener_with_callback("click", kb.as_ref().unchecked_ref())?;
    kb.forget();
    // Car form fields.
    let s = shell.clone();
    let input = Closure::<dyn FnMut(web_sys::Event)>::new(move |e: web_sys::Event| {
        let Some(t) = e.target().and_then(|t| t.dyn_into::<HtmlInputElement>().ok()) else { return };
        let Some(f) = t.get_attribute("data-field") else { return };
        let mut sh = s.borrow_mut();
        sh.app.input(&f, &t.value());
        if f == "country_q" {
            filter_countries(&t.value());
            return;
        }
        for id in ["view-car", "view-driver"] {
            if let Some(el) = by_id(id) {
                draw_previews(&sh.app, &el);
            }
        }
    });
    d.add_event_listener_with_callback("input", input.as_ref().unchecked_ref())?;
    d.add_event_listener_with_callback("change", input.as_ref().unchecked_ref())?;
    input.forget();
    // Driver view closed (Esc / back gesture / close button): clear the selection. Arrow keys switch driver.
    if let Some(dlg) = by_id("pov") {
        let s = shell.clone();
        let close = Closure::<dyn FnMut()>::new(move || {
            let mut sh = s.borrow_mut();
            sh.app.selected = None;
            sh.shown_card = None;
        });
        dlg.add_event_listener_with_callback("close", close.as_ref().unchecked_ref())?;
        close.forget();
        let s = shell.clone();
        let keys = Closure::<dyn FnMut(web_sys::KeyboardEvent)>::new(move |e: web_sys::KeyboardEvent| {
            let a = match e.key().as_str() {
                "ArrowLeft" => "pov:prev",
                "ArrowRight" => "pov:next",
                "c" | "C" => "pov:cam",
                _ => return,
            };
            e.prevent_default();
            act(&s, a);
        });
        dlg.add_event_listener_with_callback("keydown", keys.as_ref().unchecked_ref())?;
        keys.forget();
    }
    if let Some(c) = by_id("pov-gl") {
        // let the browser restore a lost context; the next frame rebuilds the renderer
        let lost = Closure::<dyn FnMut(web_sys::Event)>::new(move |e: web_sys::Event| e.prevent_default());
        c.add_event_listener_with_callback("webglcontextlost", lost.as_ref().unchecked_ref())?;
        lost.forget();
    }
    // Tap a car on the race map to open its driver view.
    if let Some(m) = by_id("map") {
        let s = shell.clone();
        let tap = Closure::<dyn FnMut(web_sys::MouseEvent)>::new(move |e: web_sys::MouseEvent| {
            let Some(c) = e.current_target().and_then(|t| t.dyn_into::<Element>().ok()) else { return };
            let r = c.get_bounding_client_rect();
            let (x, y) = (e.client_x() as f64 - r.left(), e.client_y() as f64 - r.top());
            let hit = {
                let sh = s.borrow();
                scene::car_at(&sh.app, r.width(), r.height(), x, y)
            };
            if let Some(id) = hit {
                act(&s, &format!("card:{id}"));
            }
        });
        m.add_event_listener_with_callback("click", tap.as_ref().unchecked_ref())?;
        tap.forget();
    }
    // Dialog closed (Esc, backdrop, Close button).
    if let Some(dlg) = by_id("card") {
        let s = shell.clone();
        let close = Closure::<dyn FnMut()>::new(move || {
            let mut sh = s.borrow_mut();
            sh.app.selected = None;
            sh.shown_card = None;
            sh.html.remove("card-body");
        });
        dlg.add_event_listener_with_callback("close", close.as_ref().unchecked_ref())?;
        close.forget();
        // Light dismiss where `closedby` is unsupported: a click on the backdrop targets the dialog itself.
        let dl = dlg.clone();
        let backdrop = Closure::<dyn FnMut(web_sys::MouseEvent)>::new(move |e: web_sys::MouseEvent| {
            let on_dialog = e.target().and_then(|t| t.dyn_into::<Element>().ok()).is_some_and(|t| t == dl);
            if on_dialog {
                if let Ok(d) = dl.clone().dyn_into::<HtmlDialogElement>() {
                    d.close();
                }
            }
        });
        dlg.add_event_listener_with_callback("click", backdrop.as_ref().unchecked_ref())?;
        backdrop.forget();
    }
    // The finish overlay stays until one of its actions is used: no Esc / back-gesture dismissal
    // (`closedby="none"` where supported; this covers the rest).
    if let Some(dlg) = by_id("podium") {
        let cancel = Closure::<dyn FnMut(web_sys::Event)>::new(move |e: web_sys::Event| e.prevent_default());
        dlg.add_event_listener_with_callback("cancel", cancel.as_ref().unchecked_ref())?;
        cancel.forget();
    }
    Ok(())
}

// ---- Twitch chat (anonymous, read-only) ---------------------------------------------------------------------

/// Join the chat the app wants (once known), switching sockets when it changes (e.g. sign-in → own channel).
fn sync_irc(shell: &S) {
    let (want, have) = {
        let sh = shell.borrow();
        (sh.app.desired_channel(), sh.irc_channel.clone())
    };
    let Some(want) = want else { return };
    if have.as_deref() == Some(want.as_str()) {
        return;
    }
    {
        let mut sh = shell.borrow_mut();
        sh.irc_gen += 1;
        sh.irc_attempt = 0;
        sh.irc_channel = Some(want);
        if let Some(old) = sh.ws.take() {
            old.set_onclose(None);
            old.set_onmessage(None);
            old.set_onopen(None);
            let _ = old.close();
        }
    }
    connect_irc(shell);
}

fn connect_irc(shell: &S) {
    let gen = shell.borrow().irc_gen;
    let Ok(ws) = WebSocket::new(IRC_URL) else {
        schedule_reconnect(shell, gen);
        return;
    };
    let channel = shell.borrow().app.channel();
    {
        let mut sh = shell.borrow_mut();
        sh.app.chat_status = format!("Connecting to #{channel}…");
    }
    let s = shell.clone();
    let w = ws.clone();
    let onopen = Closure::<dyn FnMut()>::new(move || {
        let mut sh = s.borrow_mut();
        let lines = handshake(&channel, &mut sh.rng);
        for l in lines {
            let _ = w.send_with_str(&l);
        }
    });
    ws.set_onopen(Some(onopen.as_ref().unchecked_ref()));
    onopen.forget();
    let s = shell.clone();
    let w = ws.clone();
    let onmsg = Closure::<dyn FnMut(MessageEvent)>::new(move |e: MessageEvent| {
        let Some(text) = e.data().as_string() else { return };
        let t = now();
        for line in text.split("\r\n").filter(|l| !l.is_empty()) {
            match parse_irc(line) {
                Some(Irc::Ping(p)) => {
                    let _ = w.send_with_str(&format!("PONG :{p}"));
                }
                Some(Irc::Privmsg(m)) => s.borrow_mut().app.on_chat(&m, t),
                Some(Irc::Join { channel, .. }) => {
                    let mut sh = s.borrow_mut();
                    sh.irc_attempt = 0;
                    sh.app.chat_status = format!("Live: {} chat", channel.trim_start_matches('#').to_uppercase());
                }
                Some(Irc::Reconnect) => {
                    let _ = w.close();
                }
                _ => {}
            }
        }
    });
    ws.set_onmessage(Some(onmsg.as_ref().unchecked_ref()));
    onmsg.forget();
    let s = shell.clone();
    let onclose = Closure::<dyn FnMut()>::new(move || {
        if s.borrow().irc_gen != gen {
            return;
        }
        s.borrow_mut().app.chat_status = "Chat disconnected. Reconnecting…".into();
        schedule_reconnect(&s, gen);
    });
    ws.set_onclose(Some(onclose.as_ref().unchecked_ref()));
    onclose.forget();
    shell.borrow_mut().ws = Some(ws);
}

fn schedule_reconnect(shell: &S, gen: u32) {
    let ms = {
        let mut sh = shell.borrow_mut();
        sh.irc_attempt += 1;
        let a = sh.irc_attempt;
        backoff_ms(a, &mut sh.rng)
    };
    let s = shell.clone();
    let cb = Closure::once_into_js(move || {
        if s.borrow().irc_gen == gen {
            connect_irc(&s)
        }
    });
    let _ = win().set_timeout_with_callback_and_timeout_and_arguments_0(cb.unchecked_ref(), ms as i32);
}
