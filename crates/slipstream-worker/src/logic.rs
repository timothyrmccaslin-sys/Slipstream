//! Pure helpers (no Workers runtime): base64url, HMAC tokens, CORS and return-URL policy. Unit-tested natively.

use hmac::{Hmac, Mac};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;

pub const SITE_ORIGIN: &str = "https://timothyrmccaslin-sys.github.io";
pub const SESSION_DAYS: u64 = 30;
pub const STATE_TTL_S: u64 = 600;

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

pub fn b64url(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |a, (i, &b)| a | (b as u32) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(B64[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

pub fn b64url_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        let v = B64.iter().position(|&x| x == c)? as u32;
        acc = acc << 6 | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

fn mac(key: &[u8], purpose: &str, msg: &str) -> Vec<u8> {
    let mut m = HmacSha256::new_from_slice(key).expect("hmac takes any key length");
    m.update(purpose.as_bytes());
    m.update(b"\n");
    m.update(msg.as_bytes());
    m.finalize().into_bytes().to_vec()
}

/// `v1.<payload>.<sig>`, where `sig = HMAC-SHA256(key, purpose \n payload)`.
pub fn sign<T: Serialize>(key: &[u8], purpose: &str, payload: &T) -> String {
    let body = b64url(&serde_json::to_vec(payload).unwrap());
    let sig = b64url(&mac(key, purpose, &body));
    format!("v1.{body}.{sig}")
}

pub fn verify<T: DeserializeOwned>(key: &[u8], purpose: &str, token: &str) -> Option<T> {
    let mut it = token.split('.');
    let (v, body, sig) = (it.next()?, it.next()?, it.next()?);
    if v != "v1" || it.next().is_some() {
        return None;
    }
    let sig = b64url_decode(sig)?;
    let mut m = HmacSha256::new_from_slice(key).ok()?;
    m.update(purpose.as_bytes());
    m.update(b"\n");
    m.update(body.as_bytes());
    m.verify_slice(&sig).ok()?; // constant time
    serde_json::from_slice(&b64url_decode(body)?).ok()
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Session {
    /// Twitch user id.
    pub sub: String,
    pub login: String,
    pub name: String,
    /// Expiry, unix seconds.
    pub exp: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OAuthState {
    /// Random nonce, also in the first-party `ss_state` cookie.
    pub n: String,
    /// Where to send the browser afterwards (allow-listed).
    pub r: String,
    pub exp: u64,
}

pub fn session_from_bearer(key: &[u8], header: Option<&str>, now_s: u64) -> Option<Session> {
    let tok = header?.strip_prefix("Bearer ")?.trim();
    let s: Session = verify(key, "session", tok)?;
    (s.exp > now_s).then_some(s)
}

/// Origins allowed to call the API from a browser.
pub fn origin_allowed(origin: &str) -> bool {
    if origin == SITE_ORIGIN {
        return true;
    }
    for pre in ["http://localhost", "http://127.0.0.1"] {
        if let Some(rest) = origin.strip_prefix(pre) {
            return rest.is_empty() || (rest.starts_with(':') && rest[1..].bytes().all(|b| b.is_ascii_digit()) && rest.len() <= 6);
        }
    }
    false
}

/// The origin part (`scheme://host[:port]`) of an absolute URL.
pub fn origin_of(url: &str) -> Option<&str> {
    let after = url.find("://")? + 3;
    let end = url[after..].find(['/', '?', '#']).map_or(url.len(), |i| after + i);
    let o = &url[..end];
    (!o.contains('@') && end > after).then_some(o)
}

/// A sign-in return address must be on an allowed origin and carry no fragment of its own.
pub fn return_allowed(url: &str) -> bool {
    !url.contains('#') && url.len() <= 512 && origin_of(url).is_some_and(origin_allowed) && url.bytes().all(|b| b > 0x20 && b < 0x7f)
}

/// Percent-decoding for query values.
pub fn pct_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        match b[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < b.len() && hex(b[i + 1]).is_some() && hex(b[i + 2]).is_some() => {
                out.push((hex(b[i + 1]).unwrap() * 16 + hex(b[i + 2]).unwrap()) as u8);
                i += 2;
            }
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn pct_encode(s: &str) -> String {
    let mut o = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            o.push(b as char);
        } else {
            o.push_str(&format!("%{b:02X}"));
        }
    }
    o
}

pub fn query_param(query: &str, name: &str) -> Option<String> {
    query.trim_start_matches('?').split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
        (pct_decode(k) == name).then(|| pct_decode(v))
    })
}

pub fn cookie(header: Option<&str>, name: &str) -> Option<String> {
    header?.split(';').find_map(|c| {
        let (k, v) = c.trim().split_once('=')?;
        (k == name).then(|| v.to_string())
    })
}

/// `?logins=a,b,c` → valid, lower-cased, de-duplicated, at most 100.
pub fn parse_logins(raw: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for l in raw.split(',') {
        let l = l.trim().to_ascii_lowercase();
        if slipstream_core::chat::is_login(&l) && !out.contains(&l) {
            out.push(l);
        }
        if out.len() == 100 {
            break;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64url_round_trips() {
        for n in 0..40 {
            let d: Vec<u8> = (0..n).map(|i| (i * 37 + 11) as u8).collect();
            assert_eq!(b64url_decode(&b64url(&d)).unwrap(), d);
        }
        assert_eq!(b64url(b"hi?"), "aGk_");
        assert!(b64url_decode("a*").is_none());
    }

    #[test]
    fn tokens_verify_and_reject_tampering() {
        let k = b"0123456789abcdef0123456789abcdef";
        let s = Session { sub: "1".into(), login: "thir13n".into(), name: "THIR13N".into(), exp: 100 };
        let t = sign(k, "session", &s);
        assert_eq!(verify::<Session>(k, "session", &t), Some(s.clone()));
        assert_eq!(verify::<Session>(k, "state", &t), None, "purpose-bound");
        assert_eq!(verify::<Session>(b"other key", "session", &t), None);
        let mut bad = t.clone();
        bad.insert(5, 'x');
        assert_eq!(verify::<Session>(k, "session", &bad), None);
        let h = format!("Bearer {t}");
        assert!(session_from_bearer(k, Some(&h), 99).is_some());
        assert!(session_from_bearer(k, Some(&h), 100).is_none(), "expired");
        assert!(session_from_bearer(k, None, 0).is_none());
    }

    #[test]
    fn cors_and_return_allowlist() {
        assert!(origin_allowed("https://timothyrmccaslin-sys.github.io"));
        assert!(origin_allowed("http://localhost:8080"));
        assert!(origin_allowed("http://127.0.0.1"));
        assert!(!origin_allowed("http://localhost.evil.com"));
        assert!(!origin_allowed("https://timothyrmccaslin-sys.github.io.evil.com"));
        assert!(!origin_allowed("https://evil.github.io"));
        assert!(return_allowed("https://timothyrmccaslin-sys.github.io/Slipstream/app/#x") == false);
        assert!(return_allowed("https://timothyrmccaslin-sys.github.io/Slipstream/app/?view=car"));
        assert!(return_allowed("http://localhost:5173/app/"));
        assert!(!return_allowed("https://evil.com/"));
        assert!(!return_allowed("https://timothyrmccaslin-sys.github.io@evil.com/"));
        assert!(!return_allowed("javascript:alert(1)"));
    }

    #[test]
    fn query_cookie_and_logins() {
        assert_eq!(query_param("?a=1&return=https%3A%2F%2Fx.y%2F", "return").as_deref(), Some("https://x.y/"));
        assert_eq!(query_param("a=1", "b"), None);
        assert_eq!(pct_decode("100%"), "100%");
        assert_eq!(pct_encode("a b/c"), "a%20b%2Fc");
        assert_eq!(cookie(Some("x=1; ss_state=abc"), "ss_state").as_deref(), Some("abc"));
        assert_eq!(parse_logins("Foo,foo,bad login,bar_1,"), vec!["foo", "bar_1"]);
    }
}
