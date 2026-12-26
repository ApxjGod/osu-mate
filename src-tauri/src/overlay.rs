//! The pages for OBS, on `http://127.0.0.1:<port>/`:
//!
//! - `/`: a match's scoreboard. It asks for `/state` every second.
//! - `/obs/<page>`: the visualizer, the live overlay and the cards (src/obs). `/obs/events` tells them
//!   what's new, part by part, as it happens.
//!
//! The window says what's in both. The backgrounds and songs it names are there to load, and nothing
//! else of the library is. Other computers don't get here, and neither do web pages: they may call
//! 127.0.0.1 by a name of theirs, which isn't answered.

use std::collections::{BTreeMap, HashSet};
use std::io::{self, Write};
use std::net::{TcpListener, TcpStream};
use std::ops::RangeInclusive;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

use serde_json::Value;

use crate::error::{Error, Result};
use crate::local_http::{Answer, Asked};
use crate::protocol::sniff;

/// The first one that's free is taken, so that the address in OBS stays right.
pub const PORTS: RangeInclusive<u16> = 24180..=24189;
const PARTS: [&str; 9] = ["config", "map", "tries", "player", "session", "cue", "keymap", "keys", "heart"];
const PAGES: [&str; 4] = ["stage", "hud", "card", "session"];
const ART_WIDTHS: [u32; 3] = [320, 640, 1280];
const LONGEST: usize = 512 * 1024;
/// pages that listen at a time
const LISTENERS: usize = 24;
/// how often a page that has nothing to hear is written to, to see if it's still there
const STILL_THERE: Duration = Duration::from_secs(15);

const HTML: &str = "text/html; charset=utf-8";
const SCOREBOARD: &str = include_str!("../overlay/overlay.html");
const FONTS: [(&str, &[u8]); 2] = [
    ("/fonts/instrument-sans-latin.woff2", include_bytes!("../../public/fonts/instrument-sans-latin.woff2")),
    ("/fonts/instrument-sans-latin-ext.woff2", include_bytes!("../../public/fonts/instrument-sans-latin-ext.woff2")),
];

/// Where the things are that aren't its own.
pub struct Sources {
    /// a background, by its key and how wide it should be
    pub art: Box<dyn Fn(&str, u32) -> Option<PathBuf> + Send + Sync>,
    /// a file of the library, by its key
    pub file: Box<dyn Fn(&str) -> Option<PathBuf> + Send + Sync>,
    /// one of the app's own files, and what kind it is
    pub asset: Box<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>,
    /// where Vite is while osu!mate is worked on: the pages come from there, and may read from here
    pub dev: Option<String>,
}

/// Something the window said, and which files go with it.
#[derive(Clone, Default, PartialEq)]
struct Said {
    json: String,
    art: HashSet<String>,
    songs: HashSet<String>,
}

impl Said {
    fn new(value: &Value, art: Vec<String>, songs: Vec<String>) -> Result<Said> {
        let json = value.to_string();
        if json.len() > LONGEST {
            return Err(Error::known("overlay-state", "That's too much for the overlay."));
        }
        let keys = |all: Vec<String>| all.into_iter().filter(|key| is_key(key)).collect();
        Ok(Said { json, art: keys(art), songs: keys(songs) })
    }
}

fn is_key(text: &str) -> bool {
    (32..=64).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[derive(Default)]
struct News {
    scoreboard: Said,
    /// with when it was said: the count then
    parts: BTreeMap<&'static str, (u64, Said)>,
    count: u64,
    listeners: usize,
    over: bool,
}

struct Server {
    port: u16,
    sources: Sources,
    news: Mutex<News>,
    more: Condvar,
}

static SERVER: Mutex<Option<Arc<Server>>> = Mutex::new(None);

fn hold<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}
fn running() -> Option<Arc<Server>> {
    hold(&SERVER).clone()
}

pub fn port() -> Option<u16> {
    running().map(|server| server.port)
}

/// Switches it on, if it isn't yet, and says where it is.
pub fn start(sources: Sources) -> Result<u16> {
    start_on(PORTS, sources)
}

fn start_on(mut ports: RangeInclusive<u16>, sources: Sources) -> Result<u16> {
    let mut slot = hold(&SERVER);
    if let Some(server) = &*slot {
        return Ok(server.port);
    }
    let listener = ports.find_map(|port| TcpListener::bind(("127.0.0.1", port)).ok());
    let listener = listener.ok_or_else(|| Error::known("overlay-port", "The overlay needs one of the ports 24180 to 24189, but other programs use all of them."))?;
    let news = News { scoreboard: Said { json: r#"{"on":false}"#.into(), ..Said::default() }, ..News::default() };
    let server = Arc::new(Server { port: listener.local_addr()?.port(), sources, news: news.into(), more: Condvar::new() });
    listener.set_nonblocking(true)?;
    let serving = server.clone();
    thread::Builder::new().name("overlay".into()).spawn(move || serving.serve(&listener))?;
    Ok(slot.insert(server).port)
}

pub fn stop() {
    let Some(server) = hold(&SERVER).take() else { return };
    hold(&server.news).over = true;
    server.more.notify_all();
}

/// The match on stream.
pub fn set_state(state: &Value, art: Vec<String>) -> Result<()> {
    let said = Said::new(state, art, Vec::new())?;
    if let Some(server) = running() {
        hold(&server.news).scoreboard = said;
    }
    Ok(())
}

/// One part of what the other pages show. They're only told if it's something else than before.
pub fn set_obs(part: &str, value: &Value, art: Vec<String>, songs: Vec<String>) -> Result<()> {
    let part = PARTS.into_iter().find(|known| *known == part);
    let part = part.ok_or_else(|| Error::known("overlay-state", "The overlay doesn't know that part."))?;
    let said = Said::new(value, art, songs)?;
    let Some(server) = running() else { return Ok(()) };
    let mut news = hold(&server.news);
    if news.parts.get(part).is_none_or(|(_, before)| *before != said) {
        news.count += 1;
        let now = news.count;
        news.parts.insert(part, (now, said));
        server.more.notify_all();
    }
    Ok(())
}

impl Server {
    fn serve(self: Arc<Self>, listener: &TcpListener) {
        while !hold(&self.news).over {
            let Ok((caller, _)) = listener.accept() else {
                thread::sleep(Duration::from_millis(40));
                continue;
            };
            let server = self.clone();
            // a page that's gone in the middle of it is no matter
            drop(thread::Builder::new().name("overlay-request".into()).spawn(move || server.answer(caller)));
        }
    }

    fn answer(&self, mut caller: TcpStream) -> io::Result<()> {
        let Some(asked) = Asked::read(&mut caller, Duration::from_secs(5))? else { return Ok(()) };
        let mut answer = Answer::to(&asked, &mut caller);
        let dev = self.sources.dev.as_deref().map(|dev| dev.trim_end_matches('/'));
        if let Some(origin) = asked.header("origin").filter(|origin| dev.is_some_and(|dev| dev.eq_ignore_ascii_case(origin))) {
            answer = answer.header("Access-Control-Allow-Origin", origin).header("Vary", "Origin");
        }
        let host = asked.header("host").and_then(|host| host.rsplit_once(':'));
        if !host.is_some_and(|(name, port)| matches!(name.to_ascii_lowercase().as_str(), "127.0.0.1" | "localhost") && port == self.port.to_string()) {
            return answer.refuse(421);
        }
        if !asked.reads() {
            return answer.refuse(405);
        }
        let parts: Vec<&str> = asked.path.split('/').skip(1).collect();
        match (&parts[..], dev) {
            (["obs", "events"], _) => return self.tell(answer),
            // the page itself is Vite's, and has to know where the rest is
            (["obs", page], Some(dev)) if PAGES.contains(page) => {
                let and = if asked.query.is_empty() { "" } else { "&" };
                let there = format!("{dev}/obs.html?view={page}&osumate={}{and}{}", self.port, asked.query);
                return answer.header("Location", &there).refuse(302);
            }
            _ => {}
        }
        match self.find(&asked.path, &parts) {
            Some((kind, bytes)) => answer.send(200, &kind, &bytes),
            None => answer.refuse(404),
        }
    }

    fn find(&self, path: &str, parts: &[&str]) -> Option<(String, Vec<u8>)> {
        let of = |kind: &str, bytes: &[u8]| Some((kind.to_string(), bytes.to_vec()));
        match parts {
            ["" | "index.html"] => of(HTML, SCOREBOARD.as_bytes()),
            ["state"] => of("application/json", hold(&self.news).scoreboard.json.as_bytes()),
            ["fonts", _] => FONTS.iter().find(|(name, _)| *name == path).and_then(|(_, font)| of("font/woff2", font)),
            ["art", key] => self.art(key, 640),
            ["obs", "art", width, key] => self.art(key, width.parse().ok().filter(|width| ART_WIDTHS.contains(width))?),
            ["obs", "audio", key] => {
                hold(&self.news).parts.values().find(|(_, said)| said.songs.contains(*key))?;
                let song = std::fs::read((self.sources.file)(key)?).ok()?;
                Some((sniff(&song).to_string(), song))
            }
            ["obs", page] if PAGES.contains(page) => (self.sources.asset)("obs.html").map(|(bytes, _)| (HTML.to_string(), bytes)),
            ["assets", name] if !name.starts_with('.') && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte)) => {
                // for a file it doesn't have, the app gives its own page
                let (bytes, kind) = (self.sources.asset)(path.trim_start_matches('/')).filter(|(_, kind)| !kind.starts_with("text/html"))?;
                Some((kind, bytes))
            }
            _ => None,
        }
    }

    fn art(&self, key: &str, width: u32) -> Option<(String, Vec<u8>)> {
        let named = {
            let news = hold(&self.news);
            let in_a_part = news.parts.values().any(|(_, said)| said.art.contains(key));
            in_a_part || news.scoreboard.art.contains(key)
        };
        let path = named.then(|| (self.sources.art)(key, width))??;
        Some(("image/jpeg".into(), std::fs::read(path).ok()?))
    }

    /// Tells a page all there is, and then what changes, for as long as it listens.
    fn tell(&self, answer: Answer) -> io::Result<()> {
        let mut news = hold(&self.news);
        if news.listeners >= LISTENERS {
            drop(news);
            return answer.refuse(503);
        }
        news.listeners += 1;
        drop(news);
        let end = answer.begin(200, "text/event-stream").and_then(|page| page.map_or(Ok(()), |page| self.keep_telling(page)));
        hold(&self.news).listeners -= 1;
        end
    }

    fn keep_telling(&self, page: &mut TcpStream) -> io::Result<()> {
        let mut told = 0;
        // after how long it's to come back if osu!mate was gone
        let mut words = "retry: 1500\n\n".to_string();
        loop {
            page.write_all(words.as_bytes())?;
            page.flush()?;
            let news = hold(&self.news);
            let nothing = |news: &mut News| !news.over && news.count <= told;
            let (news, _) = self.more.wait_timeout_while(news, STILL_THERE, nothing).unwrap_or_else(PoisonError::into_inner);
            if news.over {
                return Ok(());
            }
            words = news.parts.iter().filter(|(_, (when, _))| *when > told).map(|(part, (_, said))| format!("event: {part}\ndata: {}\n\n", said.json)).collect();
            if words.is_empty() {
                words = ": nothing new\n\n".into();
            }
            told = news.count;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_http::ask;
    use serde_json::json;
    use std::io::{BufRead, BufReader};

    /// The ones for tests, so that a running osu!mate doesn't matter.
    const OTHERS: RangeInclusive<u16> = 24190..=24199;

    fn sources(folder: &std::path::Path, dev: Option<&str>) -> Sources {
        let (art, song) = (folder.join("art.jpg"), folder.join("song.mp3"));
        Sources {
            art: Box::new(move |_, _| Some(art.clone())),
            file: Box::new(move |_| Some(song.clone())),
            asset: Box::new(|name| {
                let (text, kind) = match name {
                    "obs.html" => ("<html>obs", "text/html"),
                    "assets/obs-1.js" => ("js", "text/javascript"),
                    _ => ("<html>the app", "text/html"),
                };
                Some((text.into(), kind.into()))
            }),
            dev: dev.map(str::to_string),
        }
    }

    // there's one server, so all of it is one test
    #[test]
    fn only_what_is_on_stream_can_be_had() {
        let folder = std::env::temp_dir().join(format!("osu-mate-overlay-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("art.jpg"), "jpeg").unwrap();
        std::fs::write(folder.join("song.mp3"), "ID3song").unwrap();
        let port = start_on(OTHERS, sources(&folder, None)).unwrap();
        assert_eq!((start_on(OTHERS, sources(&folder, None)).unwrap(), super::port()), (port, Some(port)));
        let host = format!("127.0.0.1:{port}");
        let get = |path: &str| {
            let (status, _, body) = ask(port, &format!("GET {path}"), &[("Host", &host)]);
            (status, String::from_utf8_lossy(&body).into_owned())
        };
        let gone = |path: &str| assert_eq!(get(path).0, "404 Not Found", "{path}");
        let ok = |body: &str| ("200 OK".to_string(), body.to_string());

        // the scoreboard
        assert!(get("/").1.contains("<html"));
        assert_eq!(get("/state"), ok(r#"{"on":false}"#));
        let [cover, other, song] = ["ab".repeat(16), "cd".repeat(16), "ef".repeat(32)];
        set_state(&json!({ "on": true }), vec![cover.clone(), "../../secret".into()]).unwrap();
        assert_eq!(get("/state?t=1"), ok(r#"{"on":true}"#));
        assert_eq!(get(&format!("/art/{cover}")), ok("jpeg"));
        gone(&format!("/art/{other}"));
        gone("/art/../../secret");

        // who may ask, and for what
        assert_eq!(ask(port, "GET /state", &[("Host", &format!("LOCALHOST:{port}"))]).0, "200 OK");
        for stranger in ["evil.example", "evil.example:80", "127.0.0.1", "127.0.0.1:1"] {
            assert_eq!(ask(port, "GET /state", &[("Host", stranger)]).0, "421 Misdirected Request");
        }
        assert_eq!(ask(port, "GET /state", &[]).0, "421 Misdirected Request");
        assert_eq!(ask(port, "POST /state", &[("Host", &host)]).0, "405 Method Not Allowed");
        let (status, head, body) = ask(port, "HEAD /fonts/instrument-sans-latin.woff2", &[("Host", &host)]);
        assert!(status == "200 OK" && body.is_empty() && !head.contains("Content-Length: 0"));

        // the other pages and the app's files
        assert_eq!(get("/obs/hud"), ok("<html>obs"));
        assert_eq!(get("/assets/obs-1.js"), ok("js"));
        for path in ["/obs/elsewhere", "/obs", "/assets/missing.js", "/assets/../secret", "/fonts/other.woff2"] {
            gone(path);
        }
        gone(&format!("/obs/audio/{song}"));
        set_obs("map", &json!({ "title": "A" }), vec![other.clone()], vec![song.clone()]).unwrap();
        let (_, head, body) = ask(port, &format!("GET /obs/audio/{song}"), &[("Host", &host), ("Origin", "https://evil.example")]);
        assert!(head.contains("Content-Type: audio/mpeg") && !head.contains("Allow-Origin") && body == b"ID3song");
        assert_eq!(get(&format!("/obs/art/1280/{other}")), ok("jpeg"));
        gone(&format!("/obs/art/999/{other}"));
        assert!(set_obs("elsewhere", &json!({}), vec![], vec![]).is_err());
        assert!(set_obs("map", &json!("x".repeat(LONGEST)), vec![], vec![]).is_err());

        // what's new
        let mut page = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(page, "GET /obs/events HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
        page.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut lines = BufReader::new(page).lines().map_while(io::Result::ok).filter(|line| line.starts_with("event:") || line.starts_with("data:"));
        let mut heard = || [lines.next().unwrap(), lines.next().unwrap()].join(" ");
        assert_eq!(heard(), r#"event: map data: {"title":"A"}"#);
        for n in [7, 7, 8] {
            set_obs("tries", &json!(n), vec![], vec![]).unwrap();
            if n == 7 {
                thread::sleep(Duration::from_millis(50));
            }
        }
        assert_eq!([heard(), heard()], ["event: tries data: 7", "event: tries data: 8"]);
        stop();
        assert!(lines.next().is_none(), "it ends with the server");
        assert_eq!(super::port(), None);

        // while it's worked on
        let port = start_on(OTHERS, sources(&folder, Some("http://localhost:1430/"))).unwrap();
        let host = format!("127.0.0.1:{port}");
        let (status, head, _) = ask(port, "GET /obs/stage?bg=none", &[("Host", &host)]);
        assert_eq!(status, "302 Found");
        assert!(head.contains(&format!("Location: http://localhost:1430/obs.html?view=stage&osumate={port}&bg=none\r\n")), "{head}");
        for (origin, may) in [("http://localhost:1430", true), ("https://evil.example", false)] {
            let (_, head, _) = ask(port, "GET /state", &[("Host", &host), ("Origin", origin)]);
            assert_eq!(head.contains(&format!("Access-Control-Allow-Origin: {origin}")), may);
        }
        stop();
        std::fs::remove_dir_all(folder).ok();
    }
}
