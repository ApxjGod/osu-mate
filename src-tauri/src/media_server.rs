//! Songs over HTTP, for Linux: WebKit plays them with GStreamer, which knows nothing of `osumate://`.
//!
//! It's on this computer only, and every address has a word in it that's made up at each start and
//! given to osu!mate's window alone. Without it a web page could ask for songs, too.

// the others play `osumate://` well
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::local_http::{Answer, Asked};
use crate::protocol::{kind_of, parse_range};
use crate::{remux, AppState};

type Find = dyn Fn(&str) -> Option<PathBuf> + Send + Sync;

static ADDRESS: OnceLock<String> = OnceLock::new();

/// What a file's address begins with, once there's a server.
pub fn base() -> Option<String> {
    ADDRESS.get().cloned()
}

/// If it doesn't work, the player gets its songs the slower way.
pub fn start(app: AppHandle) {
    if ADDRESS.get().is_some() {
        return;
    }
    let find = move |key: &str| {
        let state = app.try_state::<AppState>()?;
        remux::served(state.cache_dir(), key).or_else(|| state.files().path(key))
    };
    match serve(Arc::new(find)) {
        Ok(address) => drop(ADDRESS.set(address)),
        Err(error) => eprintln!("[media] no server: {error}"),
    }
}

fn serve(find: Arc<Find>) -> io::Result<String> {
    let server = TcpListener::bind("127.0.0.1:0")?;
    let port = server.local_addr()?.port();
    let mut random = [0; 16];
    getrandom::fill(&mut random).map_err(|error| io::Error::other(error.to_string()))?;
    let word = format!("{:032x}", u128::from_ne_bytes(random));
    let address = format!("http://127.0.0.1:{port}/{word}/");
    let before = format!("/{word}/file/");
    thread::spawn(move || {
        for caller in server.incoming().flatten() {
            let (find, before) = (find.clone(), before.clone());
            thread::spawn(move || answer(caller, &before, &*find));
        }
    });
    Ok(address)
}

fn answer(mut caller: TcpStream, before: &str, find: &Find) -> io::Result<()> {
    let Some(asked) = Asked::read(&mut caller, Duration::from_secs(10))? else { return Ok(()) };
    let answer = Answer::to(&asked, &mut caller).header("Access-Control-Allow-Origin", "*").header("Accept-Ranges", "bytes");
    if !asked.reads() {
        return answer.refuse(405);
    }
    let key = asked.path.strip_prefix(before).filter(|key| !key.is_empty() && !key.contains('/'));
    let Some(mut file) = key.and_then(find).and_then(|path| File::open(path).ok()) else { return answer.refuse(404) };
    let size = file.metadata()?.len();
    let kind = kind_of(&mut file)?;
    let (status, from, count) = match asked.header("range").map(|range| parse_range(range, size)) {
        None => (200, 0, size),
        Some(Some((from, to))) => (206, from, to + 1 - from),
        Some(None) => return answer.header("Content-Range", &format!("bytes */{size}")).refuse(416),
    };
    let mut answer = answer.header("Content-Length", &count.to_string());
    if status == 206 {
        answer = answer.header("Content-Range", &format!("bytes {from}-{}/{size}", from + count - 1));
    }
    let Some(caller) = answer.begin(status, kind)? else { return Ok(()) };
    file.seek(SeekFrom::Start(from))?;
    io::copy(&mut file.take(count), caller).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_http::ask;

    #[test]
    fn songs_for_those_who_know_the_word() {
        let song = std::env::temp_dir().join(format!("osu-mate-song-{}", std::process::id()));
        let bytes: Vec<u8> = b"OggS".iter().copied().chain((0..1000).map(|n| (n % 251) as u8)).collect();
        std::fs::write(&song, &bytes).unwrap();
        let path = song.clone();
        let address = serve(Arc::new(move |key| (key == "song").then(|| path.clone()))).unwrap();
        let (port, word) = address.trim_start_matches("http://127.0.0.1:").trim_end_matches('/').split_once('/').unwrap();
        let get = |first: &str, range: &str| ask(port.parse().unwrap(), &first.replace("WORD", word), &[("Range", range)][..usize::from(!range.is_empty())]);

        let (status, head, body) = get("GET /WORD/file/song?x=1", "");
        assert_eq!((status.as_str(), body.len()), ("200 OK", 1004));
        assert!(head.contains("Content-Type: audio/ogg") && head.contains("Access-Control-Allow-Origin: *"), "{head}");
        let (status, head, body) = get("GET /WORD/file/song", "bytes=10-19");
        assert_eq!((status.as_str(), &body[..]), ("206 Partial Content", &bytes[10..20]));
        assert!(head.contains("Content-Range: bytes 10-19/1004"), "{head}");
        let (status, head, body) = get("HEAD /WORD/file/song", "");
        assert!(status == "200 OK" && head.contains("Content-Length: 1004") && body.is_empty(), "{head}");
        assert_eq!(get("GET /WORD/file/song", "bytes=2000-").0, "416 Range Not Satisfiable");
        for bad in ["/other/file/song", "/WORD/file/none", "/WORD/file/", "/WORD/file/../song", "/WORD/thumb/song", "/"] {
            assert_eq!(get(&format!("GET {bad}"), "").0, "404 Not Found", "{bad}");
        }
        assert_eq!(get("POST /WORD/file/song", "").0, "405 Method Not Allowed");
        std::fs::remove_file(song).ok();
    }
}
