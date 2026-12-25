//! The phone page: this session, the last play and the play-later list on a phone in the same home
//! network. Off until the player switches it on, and off again with osu!mate.
//!
//! It listens on this computer's address in the home network only, answers private addresses only,
//! and only under a path with a random code that's made anew each time it's switched on. It reads:
//! there is nothing to press, and it answers GET with what the window last gave it ([`set`]).

use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use serde::Serialize;

use crate::error::{Error, Result};

const MAX_STATE: usize = 256 * 1024;
const MAX_CLIENTS: usize = 8;
const PAGE: &str = include_str!("../overlay/phone.html");
/// no 0/o, 1/l/i: it may have to be typed
const LETTERS: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";

struct Shared {
    code: String,
    state: RwLock<String>,
    stop: AtomicBool,
    open: AtomicUsize,
    url: String,
}

static RUNNING: Mutex<Option<Arc<Shared>>> = Mutex::new(None);

#[derive(Debug, Clone, Serialize)]
pub struct Phone {
    pub url: String,
    /// the address as a QR code (SVG)
    pub qr: String,
}

fn lock() -> std::sync::MutexGuard<'static, Option<Arc<Shared>>> {
    RUNNING.lock().unwrap_or_else(|e| e.into_inner())
}

/// This computer's address in the home network: the one it would send from (nothing is sent).
fn home_address() -> Option<Ipv4Addr> {
    let s = UdpSocket::bind(("0.0.0.0", 0)).ok()?;
    s.connect(("192.0.2.1", 9)).ok()?;
    match s.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if ip.is_private() => Some(ip),
        _ => None,
    }
}

fn new_code() -> Result<String> {
    let mut out = String::new();
    while out.len() < 12 {
        let mut b = [0u8; 32];
        getrandom::fill(&mut b).map_err(|e| Error::known("internal", format!("No random numbers: {e}")))?;
        // every letter equally likely
        let fair = (256 / LETTERS.len() * LETTERS.len()) as u16;
        out.extend(b.iter().filter(|x| u16::from(**x) < fair).map(|x| LETTERS[*x as usize % LETTERS.len()] as char));
    }
    out.truncate(12);
    Ok(out)
}

fn described(s: &Shared) -> Result<Phone> {
    let code = qrcode::QrCode::new(s.url.as_bytes()).map_err(|e| Error::known("internal", e.to_string()))?;
    let qr = code.render::<qrcode::render::svg::Color>().min_dimensions(180, 180).dark_color(qrcode::render::svg::Color("#000")).light_color(qrcode::render::svg::Color("#fff")).build();
    Ok(Phone { url: s.url.clone(), qr })
}

pub fn status() -> Result<Option<Phone>> {
    lock().as_ref().map(|s| described(s)).transpose()
}

pub fn start() -> Result<Phone> {
    let ip = home_address().ok_or_else(|| Error::known("phone-network", "This PC isn't in a home network."))?;
    start_on(ip)
}

fn start_on(ip: Ipv4Addr) -> Result<Phone> {
    let mut running = lock();
    if let Some(s) = running.as_ref() {
        return described(s);
    }
    let listener = TcpListener::bind((ip, 0))?;
    listener.set_nonblocking(true)?;
    let code = new_code()?;
    let url = format!("http://{}/{code}", listener.local_addr()?);
    let s = Arc::new(Shared { code, state: RwLock::new("{}".into()), stop: AtomicBool::new(false), open: AtomicUsize::new(0), url });
    let served = s.clone();
    std::thread::Builder::new().name("phone".into()).spawn(move || serve(listener, served))?;
    let out = described(&s)?;
    *running = Some(s);
    Ok(out)
}

pub fn stop() {
    if let Some(s) = lock().take() {
        s.stop.store(true, Ordering::SeqCst);
    }
}

/// What the page shows now.
pub fn set(state: &serde_json::Value) -> Result<()> {
    let text = serde_json::to_string(state)?;
    if text.len() > MAX_STATE {
        return Err(Error::known("overlay-state", "That's too much for the phone page."));
    }
    if let Some(s) = lock().as_ref() {
        *s.state.write().unwrap_or_else(|e| e.into_inner()) = text;
    }
    Ok(())
}

fn serve(listener: TcpListener, s: Arc<Shared>) {
    while !s.stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, from)) => {
                let near = matches!(from.ip(), IpAddr::V4(ip) if ip.is_private() || ip.is_loopback());
                if !near || s.open.load(Ordering::SeqCst) >= MAX_CLIENTS {
                    continue;
                }
                s.open.fetch_add(1, Ordering::SeqCst);
                let one = s.clone();
                let started = std::thread::Builder::new().name("phone-request".into()).spawn(move || {
                    let _ = answer(stream, &one);
                    one.open.fetch_sub(1, Ordering::SeqCst);
                });
                if started.is_err() {
                    s.open.fetch_sub(1, Ordering::SeqCst);
                }
            }
            _ => std::thread::sleep(Duration::from_millis(60)),
        }
    }
}

/// the same time whether the first letter is wrong or the last
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

fn answer(mut stream: TcpStream, s: &Shared) -> std::io::Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(4)))?;
    stream.set_write_timeout(Some(Duration::from_secs(4)))?;
    let mut head = Vec::new();
    let mut buf = [0u8; 1024];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = stream.read(&mut buf)?;
        if n == 0 || head.len() > 8192 {
            return Ok(());
        }
        head.extend_from_slice(&buf[..n]);
    }
    let head = String::from_utf8_lossy(&head);
    let mut first = head.lines().next().unwrap_or_default().split(' ');
    let (method, path) = (first.next().unwrap_or_default(), first.next().unwrap_or_default());
    let mut parts = path.trim_start_matches('/').splitn(2, '/');
    let (code, rest) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
    let (status, kind, body) = if method != "GET" {
        ("405 Method Not Allowed", "text/plain", String::new())
    } else if !same(code, &s.code) {
        // guessing gets nowhere fast
        std::thread::sleep(Duration::from_millis(400));
        ("404 Not Found", "text/plain", String::new())
    } else if rest.is_empty() {
        ("200 OK", "text/html; charset=utf-8", PAGE.to_string())
    } else if rest == "state" {
        ("200 OK", "application/json", s.state.read().unwrap_or_else(|e| e.into_inner()).clone())
    } else {
        ("404 Not Found", "text/plain", String::new())
    };
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get(url: &str, method: &str) -> String {
        let rest = url.strip_prefix("http://").unwrap();
        let (host, path) = rest.split_once('/').unwrap();
        let mut c = TcpStream::connect(host).unwrap();
        write!(c, "{method} /{path} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
        let mut out = String::new();
        c.read_to_string(&mut out).unwrap();
        out
    }

    #[test]
    fn only_the_code_opens_it_and_only_to_read() {
        let p = start_on(Ipv4Addr::LOCALHOST).unwrap();
        assert!(p.qr.contains("<svg"));
        set(&serde_json::json!({ "player": "Someone" })).unwrap();
        assert!(get(&p.url, "GET").contains("<!doctype html>"));
        assert!(get(&format!("{}/state", p.url), "GET").ends_with(r#"{"player":"Someone"}"#));
        assert!(get(&p.url, "POST").starts_with("HTTP/1.1 405"));
        assert!(get(&format!("{}/other", p.url), "GET").starts_with("HTTP/1.1 404"));
        let wrong = format!("{}x", &p.url[..p.url.len() - 1]);
        let answer = get(&format!("{wrong}/state"), "GET");
        assert!(answer.starts_with("HTTP/1.1 404") && !answer.contains("Someone"));
        // each time a new code
        let old = p.url.clone();
        stop();
        assert!(status().unwrap().is_none());
        let again = start_on(Ipv4Addr::LOCALHOST).unwrap();
        assert_ne!(old.rsplit('/').next(), again.url.rsplit('/').next());
        stop();
    }
}
