//! Twitch chat: anonymous read-only IRC (`justinfan` nick; never posts), IRC line parsing, game-command parsing,
//! per-user cooldowns and reconnect backoff. The socket itself lives in the platform layer.

use crate::rng::Rng;
use std::collections::HashMap;

pub const IRC_URL: &str = "wss://irc-ws.chat.twitch.tv:443";
pub const DEFAULT_CHANNEL: &str = "thir13n";

/// Public commands, listed on screen.
pub const CHAT_COMMANDS: [&str; 4] = ["join", "push", "save", "pit"];
/// Hidden commands: they work in a race but are never listed.
pub const HIDDEN_COMMANDS: [&str; 2] = ["boost", "overtake"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Command {
    Join,
    Push,
    Save,
    Pit,
    Boost,
    Overtake,
}

impl Command {
    pub fn name(self) -> &'static str {
        match self {
            Command::Join => "join",
            Command::Push => "push",
            Command::Save => "save",
            Command::Pit => "pit",
            Command::Boost => "boost",
            Command::Overtake => "overtake",
        }
    }
    pub fn hidden(self) -> bool {
        matches!(self, Command::Boost | Command::Overtake)
    }
    /// Cooldown per user, real seconds.
    pub fn cooldown_s(self) -> f64 {
        match self {
            Command::Join => 2.0,
            Command::Push | Command::Save => 3.0,
            Command::Pit => 12.0,
            Command::Boost => 60.0,
            Command::Overtake => 1.0,
        }
    }
}

fn command_word(text: &str) -> Option<String> {
    let t = text.trim_start();
    let rest = t.strip_prefix('!')?;
    let word: String = rest.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    if word.is_empty() {
        return None;
    }
    // the word must end the message or be followed by whitespace ("!pit soft" = "!pit", "!pitstop" = nothing)
    match rest[word.len()..].chars().next() {
        None => Some(word.to_ascii_lowercase()),
        Some(c) if c.is_whitespace() => Some(word.to_ascii_lowercase()),
        _ => None,
    }
}

/// `!join <country>`: the country a viewer typed after `!join`, if it parses (alpha-2 code). Unknown text → None.
pub fn join_country(text: &str) -> Option<&'static str> {
    if parse_command(text) != Some(Command::Join) {
        return None;
    }
    let rest = text.trim_start().strip_prefix('!')?;
    let rest = rest[4..].trim();
    if rest.is_empty() {
        return None;
    }
    crate::country::parse(rest)
}

/// Public game command in a chat message (case-insensitive, trailing text ignored).
pub fn parse_command(text: &str) -> Option<Command> {
    match command_word(text)?.as_str() {
        "join" => Some(Command::Join),
        "push" => Some(Command::Push),
        "save" => Some(Command::Save),
        "pit" => Some(Command::Pit),
        _ => None,
    }
}

/// Like [`parse_command`] but also recognises the hidden commands. Game logic only; never for display.
pub fn parse_any_command(text: &str) -> Option<Command> {
    parse_command(text).or_else(|| match command_word(text)?.as_str() {
        "boost" => Some(Command::Boost),
        "overtake" => Some(Command::Overtake),
        _ => None,
    })
}

/// Normalise what a streamer pastes ("#Channel", "twitch.tv/channel", a URL) to a login, or None.
pub fn normalize_channel(raw: &str) -> Option<String> {
    let mut s = raw.trim().to_ascii_lowercase();
    for p in ["https://", "http://"] {
        if let Some(r) = s.strip_prefix(p) {
            s = r.to_string();
        }
    }
    for p in ["www.twitch.tv/", "m.twitch.tv/", "twitch.tv/"] {
        if let Some(r) = s.strip_prefix(p) {
            s = r.to_string();
            break;
        }
    }
    let s = s.trim_start_matches('#');
    let s = s.split(['/', '?', '#']).next().unwrap_or("").trim();
    let ok = (3..=25).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
    ok.then(|| s.to_string())
}

/// Twitch login check (used for lookups and results).
pub fn is_login(s: &str) -> bool {
    (1..=25).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

pub fn anon_nick(rng: &mut Rng) -> String {
    format!("justinfan{}", 10000 + (rng.next_f64() * 89999.0) as u32)
}

/// Reconnect delay: 1, 2, 4, 8, 16, then 30 s, with up to 20% jitter.
pub fn backoff_ms(attempt: u32, rng: &mut Rng) -> u64 {
    let base = (2f64.powi(attempt.min(10) as i32)).min(30.0) * 1000.0;
    (base * (1.0 + rng.next_f64() * 0.2)).round() as u64
}

#[derive(Clone, Debug, PartialEq)]
pub enum Irc {
    Ping(String),
    Privmsg(ChatMessage),
    Join { login: String, channel: String },
    Notice(String),
    Reconnect,
    Other(String),
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct ChatMessage {
    pub channel: String,
    pub login: String,
    pub name: String,
    pub text: String,
    pub id: String,
    /// `color` tag, if the viewer set one.
    pub color: String,
}

fn unescape_tag(v: &str) -> String {
    let mut out = String::with_capacity(v.len());
    let mut it = v.chars();
    while let Some(c) = it.next() {
        if c == '\\' {
            match it.next() {
                Some('s') => out.push(' '),
                Some(':') => out.push(';'),
                Some('\\') => out.push('\\'),
                Some('r') => out.push('\r'),
                Some('n') => out.push('\n'),
                Some(o) => out.push(o),
                None => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Parse one IRC line (no trailing CRLF needed). None for a blank line.
pub fn parse_irc(line: &str) -> Option<Irc> {
    let mut s = line.trim_end_matches(['\r', '\n']);
    if s.is_empty() {
        return None;
    }
    let mut tags: HashMap<String, String> = HashMap::new();
    if let Some(rest) = s.strip_prefix('@') {
        let (t, r) = rest.split_once(' ').unwrap_or((rest, ""));
        for kv in t.split(';') {
            match kv.split_once('=') {
                Some((k, v)) => tags.insert(k.to_string(), unescape_tag(v)),
                None => tags.insert(kv.to_string(), String::new()),
            };
        }
        s = r;
    }
    let mut prefix = "";
    if let Some(rest) = s.strip_prefix(':') {
        let (p, r) = rest.split_once(' ').unwrap_or((rest, ""));
        prefix = p;
        s = r;
    }
    let (cmd, rest) = s.split_once(' ').unwrap_or((s, ""));
    let nick = prefix.split('!').next().unwrap_or("").to_ascii_lowercase();
    Some(match cmd {
        "PING" => Irc::Ping(rest.trim_start_matches(':').to_string()),
        "PRIVMSG" => {
            let Some((channel, text)) = rest.split_once(" :") else { return Some(Irc::Other(cmd.into())) };
            if !channel.starts_with('#') {
                return Some(Irc::Other(cmd.into()));
            }
            let display = tags.get("display-name").map(|d| d.trim().to_string()).unwrap_or_default();
            Irc::Privmsg(ChatMessage {
                channel: channel.to_string(),
                name: if display.is_empty() { nick.clone() } else { display },
                login: nick,
                text: text.to_string(),
                id: tags.get("id").cloned().unwrap_or_default(),
                color: tags.get("color").cloned().unwrap_or_default(),
            })
        }
        "JOIN" => Irc::Join { login: nick, channel: rest.to_string() },
        "NOTICE" => Irc::Notice(rest.split_once(" :").map(|x| x.1).unwrap_or(rest).to_string()),
        "RECONNECT" => Irc::Reconnect,
        other => Irc::Other(other.to_string()),
    })
}

/// The lines an anonymous read-only client sends after the socket opens.
pub fn handshake(channel: &str, rng: &mut Rng) -> [String; 3] {
    ["CAP REQ :twitch.tv/tags twitch.tv/commands".into(), format!("NICK {}", anon_nick(rng)), format!("JOIN #{channel}")]
}

/// Strip /me framing (\x01ACTION text\x01).
pub fn clean_text(text: &str) -> &str {
    match text.strip_prefix("\u{1}ACTION ") {
        Some(r) => r.strip_suffix('\u{1}').unwrap_or(r),
        None => text,
    }
}

const TWITCH_DEFAULTS: [&str; 15] = [
    "#ff0000", "#0000ff", "#008000", "#b22222", "#ff7f50", "#9acd32", "#ff4500", "#2e8b57", "#daa520", "#d2691e",
    "#5f9ea0", "#1e90ff", "#ff69b4", "#8a2be2", "#00ff7f",
];

/// Name colour: the IRC colour tag, else a stable Twitch default by login.
pub fn name_color(tag: &str, login: &str) -> String {
    if crate::livery::is_hex_color(tag.trim()) {
        return tag.trim().to_ascii_lowercase();
    }
    let mut h: u32 = 0;
    for ch in login.chars() {
        h = h.wrapping_mul(31).wrapping_add(ch as u32);
    }
    TWITCH_DEFAULTS[(h % TWITCH_DEFAULTS.len() as u32) as usize].to_string()
}

/// Lighten a colour until it reads on the dark drawer.
pub fn readable_on_dark(hex: &str) -> String {
    let (mut r, mut g, mut b) = crate::livery::parse_hex(hex).map(|(r, g, b)| (r as f64, g as f64, b as f64)).unwrap_or((255.0, 255.0, 255.0));
    let lum = |r: f64, g: f64, b: f64| (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0;
    let mut mix = 0.0;
    while lum(r, g, b) < 0.42 && mix < 0.85 {
        mix += 0.1;
        r = (r + (255.0 - r) * 0.1).round();
        g = (g + (255.0 - g) * 0.1).round();
        b = (b + (255.0 - b) * 0.1).round();
    }
    format!("#{:02x}{:02x}{:02x}", r as u8, g as u8, b as u8)
}

/// Per-user, per-command cooldowns in real milliseconds.
#[derive(Default, Debug, Clone)]
pub struct RateLimiter {
    last: HashMap<(String, Command), f64>,
}

impl RateLimiter {
    /// True if allowed now; records the use.
    pub fn allow(&mut self, user: &str, cmd: Command, now_ms: f64) -> bool {
        if !self.ready(user, cmd, now_ms) {
            return false;
        }
        self.last.insert((user.to_string(), cmd), now_ms);
        true
    }
    /// Like allow() without recording.
    pub fn ready(&self, user: &str, cmd: Command, now_ms: f64) -> bool {
        match self.last.get(&(user.to_string(), cmd)) {
            Some(prev) => now_ms - prev >= cmd.cooldown_s() * 1000.0,
            None => true,
        }
    }
    pub fn record(&mut self, user: &str, cmd: Command, now_ms: f64) {
        self.last.insert((user.to_string(), cmd), now_ms);
    }
    pub fn reset(&mut self) {
        self.last.clear();
    }
}

/// Unread counter for the chat drawer: counts while closed, resets on open.
#[derive(Default, Debug, Clone)]
pub struct Unread {
    pub open: bool,
    pub count: u32,
}

impl Unread {
    pub fn message(&mut self) {
        if !self.open {
            self.count = self.count.saturating_add(1);
        }
    }
    pub fn set_open(&mut self, open: bool) {
        self.open = open;
        if open {
            self.count = 0;
        }
    }
    /// Badge text ("" when nothing unread; "99+" cap).
    pub fn badge(&self) -> String {
        match self.count {
            0 => String::new(),
            n if n > 99 => "99+".into(),
            n => n.to_string(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_names_are_normalised() {
        assert_eq!(normalize_channel("THIR13N").as_deref(), Some("thir13n"));
        assert_eq!(normalize_channel("#thir13n").as_deref(), Some("thir13n"));
        assert_eq!(normalize_channel("https://www.twitch.tv/thir13n?x=1").as_deref(), Some("thir13n"));
        assert_eq!(normalize_channel("twitch.tv/some_one/videos").as_deref(), Some("some_one"));
        assert_eq!(normalize_channel("ab"), None);
        assert_eq!(normalize_channel("bad name!"), None);
    }

    #[test]
    fn anonymous_nicks_are_justinfan_digits() {
        let mut r = Rng::new(3);
        for _ in 0..20 {
            let n = anon_nick(&mut r);
            assert!(n.starts_with("justinfan"));
            let d = &n[9..];
            assert!(d.len() == 5 && d.bytes().all(|b| b.is_ascii_digit()), "{n}");
        }
        let hs = handshake("thir13n", &mut r);
        assert_eq!(hs[2], "JOIN #thir13n");
        assert!(hs[1].starts_with("NICK justinfan"));
        assert!(hs.iter().all(|l| !l.starts_with("PRIVMSG") && !l.starts_with("PASS")), "never posts, never authenticates");
    }

    #[test]
    fn irc_lines_parse() {
        let l = "@badge-info=;color=#1E90FF;display-name=Viewer\\sOne;id=abc-1 :viewer1!viewer1@viewer1.tmi.twitch.tv PRIVMSG #thir13n :!join please\r\n";
        match parse_irc(l) {
            Some(Irc::Privmsg(m)) => {
                assert_eq!(m.login, "viewer1");
                assert_eq!(m.name, "Viewer One");
                assert_eq!(m.channel, "#thir13n");
                assert_eq!(m.text, "!join please");
                assert_eq!(m.id, "abc-1");
                assert_eq!(m.color, "#1E90FF");
            }
            o => panic!("{o:?}"),
        }
        assert_eq!(parse_irc("PING :tmi.twitch.tv"), Some(Irc::Ping("tmi.twitch.tv".into())));
        assert_eq!(
            parse_irc(":justinfan123!justinfan123@justinfan123.tmi.twitch.tv JOIN #thir13n"),
            Some(Irc::Join { login: "justinfan123".into(), channel: "#thir13n".into() })
        );
        assert_eq!(parse_irc(":tmi.twitch.tv RECONNECT"), Some(Irc::Reconnect));
        assert_eq!(parse_irc(":tmi.twitch.tv 001 justinfan1 :Welcome"), Some(Irc::Other("001".into())));
        assert_eq!(parse_irc(""), None);
        // a message without display-name falls back to the login; colons inside the text survive
        match parse_irc(":bob!bob@bob PRIVMSG #c :time: 12:30") {
            Some(Irc::Privmsg(m)) => {
                assert_eq!(m.name, "bob");
                assert_eq!(m.text, "time: 12:30");
            }
            o => panic!("{o:?}"),
        }
    }

    #[test]
    fn chat_commands_parse() {
        assert_eq!(parse_command("!join"), Some(Command::Join));
        assert_eq!(parse_command("!join USA"), Some(Command::Join));
        assert_eq!(join_country("!join USA"), Some("US"));
        assert_eq!(join_country("!JOIN united states"), Some("US"));
        assert_eq!(join_country("  !join China"), Some("CN"));
        assert_eq!(join_country("!join England"), Some("GB"));
        assert_eq!(join_country("!join"), None);
        assert_eq!(join_country("!join narnia"), None);
        assert_eq!(join_country("!push USA"), None);
        assert_eq!(parse_command("  !PUSH now"), Some(Command::Push));
        assert_eq!(parse_command("!save"), Some(Command::Save));
        assert_eq!(parse_command("!pit soft"), Some(Command::Pit));
        assert_eq!(parse_command("!pitstop"), None);
        assert_eq!(parse_command("join"), None);
        assert_eq!(parse_command("hello !join"), None);
    }

    #[test]
    fn hidden_commands_parse_for_the_game_not_for_display() {
        assert_eq!(parse_command("!boost"), None);
        assert_eq!(parse_command("!overtake"), None);
        assert_eq!(parse_any_command("!Boost"), Some(Command::Boost));
        assert_eq!(parse_any_command("!overtake now"), Some(Command::Overtake));
        assert_eq!(parse_any_command("!join"), Some(Command::Join));
        assert!(Command::Boost.hidden() && !Command::Pit.hidden());
    }

    #[test]
    fn rate_limiter_per_user_and_command() {
        let mut r = RateLimiter::default();
        assert!(r.allow("a", Command::Push, 0.0));
        assert!(!r.allow("a", Command::Push, 2999.0));
        assert!(r.allow("a", Command::Save, 100.0));
        assert!(r.allow("b", Command::Push, 100.0));
        assert!(r.allow("a", Command::Push, 3000.0));
        assert!(r.ready("a", Command::Boost, 0.0));
        r.record("a", Command::Boost, 0.0);
        assert!(!r.ready("a", Command::Boost, 59_999.0));
        assert!(r.ready("a", Command::Boost, 60_000.0));
        r.reset();
        assert!(r.ready("a", Command::Push, 3001.0));
    }

    #[test]
    fn reconnect_backoff_doubles_to_a_30s_cap() {
        let mut r = Rng::new(9);
        let base: Vec<u64> = (0..8).map(|a| backoff_ms(a, &mut r)).collect();
        let expect = [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000];
        for (b, e) in base.iter().zip(expect) {
            assert!(*b >= e && *b <= e + e / 5, "{b} vs {e}");
        }
    }

    #[test]
    fn name_colours_and_readability() {
        assert_eq!(name_color("#1E90FF", "x"), "#1e90ff");
        assert_eq!(name_color("", "viewer"), name_color("", "viewer"));
        assert!(TWITCH_DEFAULTS.contains(&name_color("bogus", "viewer").as_str()));
        let dark = readable_on_dark("#0000ff");
        assert_ne!(dark, "#0000ff");
        assert_eq!(readable_on_dark("#ffff00"), "#ffff00");
    }

    #[test]
    fn me_actions_lose_their_framing() {
        assert_eq!(clean_text("\u{1}ACTION waves\u{1}"), "waves");
        assert_eq!(clean_text("plain"), "plain");
    }

    #[test]
    fn unread_counts_while_closed_and_resets_on_open() {
        let mut u = Unread::default();
        u.message();
        u.message();
        assert_eq!(u.badge(), "2");
        u.set_open(true);
        assert_eq!(u.badge(), "");
        u.message();
        assert_eq!(u.count, 0);
        u.set_open(false);
        for _ in 0..150 {
            u.message();
        }
        assert_eq!(u.badge(), "99+");
    }
}
