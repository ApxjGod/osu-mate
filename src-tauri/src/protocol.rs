//! `osumate://localhost/…`: how the webview gets files (on Windows it calls it `http://osumate.localhost`).
//!
//! | address                      | what                                                          |
//! |------------------------------|---------------------------------------------------------------|
//! | `file/<key>`                 | a file of the library, or a video made playable (remux.rs)      |
//! | `thumb/<width>/<key>`        | a picture of the library, small (thumbs.rs)                     |
//! | `sb/<chart>/<name>`          | a picture beside one of stable's charts (storyboard.rs)         |
//! | `skin/<skin>/<name>`         | from the skins that come with lazer (skins.rs)                  |
//! | `skin-preview/<skin>/<name>` | from a skin on the web (skin_preview.rs)                        |
//! | `skin-piece/<key>/<name>`    | from one, for one ruleset (skin_pieces.rs)                      |
//!
//! A key never stands for something else later, so the webview may keep what it got. Every origin may
//! read it, or a picture's colours couldn't be looked at.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use tauri::http::header::{ACCEPT_RANGES, ACCESS_CONTROL_ALLOW_ORIGIN, CACHE_CONTROL, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, RANGE};
use tauri::http::{Request, Response, StatusCode};
use tauri::{AppHandle, Manager};

use crate::error::Error;
use crate::{remux, skin_pieces, skin_preview, skins, storyboard, thumbs, AppState};

const MIB: u64 = 1 << 20;
/// "From here on" gets this much, so that it starts at once.
const FIRST_BITE: u64 = 2 * MIB;
/// The most in one answer: it's all in memory, and a video is long.
const BITE: u64 = 8 * MIB;
/// Files up to here are sent whole if that's what was asked for.
const WHOLE: u64 = 64 * MIB;

type Answer = Response<Vec<u8>>;

pub fn handle(app: &AppHandle, asked: &Request<Vec<u8>>) -> Answer {
    let range = asked.headers().get(RANGE).and_then(|value| value.to_str().ok());
    let found = find(app, asked.uri().path()).and_then(|path| serve(&path, range).map_err(|_| StatusCode::NOT_FOUND));
    found.unwrap_or_else(|status| {
        let mut nothing = Response::new(Vec::new());
        *nothing.status_mut() = status;
        nothing.headers_mut().insert(ACCESS_CONTROL_ALLOW_ORIGIN, "*".parse().expect("a header"));
        nothing
    })
}

fn find(app: &AppHandle, address: &str) -> Result<PathBuf, StatusCode> {
    let state = app.try_state::<AppState>().ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    let cache = &state.cache_dir;
    let parts: Vec<&str> = address.trim_matches('/').split('/').collect();
    let path = match parts[..] {
        ["file", key] => remux::served(cache, key).or_else(|| state.files().path(key)),
        ["sb", chart, name] => storyboard::served(&state.files(), chart, name),
        ["skin", skin, name] => skins::builtin_file(cache, skin, name),
        ["skin-preview", skin, name] => skin_preview::file(cache, skin, name),
        ["skin-piece", key, name] => skin_pieces::file(cache, key, name),
        ["thumb", width, key] => {
            let width = width.parse().map_err(|_| StatusCode::BAD_REQUEST)?;
            let source = state.files().path(key).filter(|path| path.is_file()).ok_or(StatusCode::NOT_FOUND)?;
            return thumbs::get_or_create(&state.thumbs_dir(), &source, key, width).map_err(|error| match error {
                // a card that's still in sight asks again
                Error::Known("busy", _) => StatusCode::SERVICE_UNAVAILABLE,
                _ => StatusCode::UNPROCESSABLE_ENTITY,
            });
        }
        _ => None,
    };
    path.ok_or(StatusCode::NOT_FOUND)
}

fn serve(path: &Path, range: Option<&str>) -> io::Result<Answer> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let answer = Response::builder().header(ACCESS_CONTROL_ALLOW_ORIGIN, "*").header(ACCEPT_RANGES, "bytes");
    let (part, status) = match range.map(|range| parse_range(range, size)) {
        Some(Some((from, to))) => (from..(to + 1).min(from + BITE), StatusCode::PARTIAL_CONTENT),
        Some(None) => {
            let refused = answer.status(StatusCode::RANGE_NOT_SATISFIABLE).header(CONTENT_RANGE, format!("bytes */{size}"));
            return refused.body(Vec::new()).map_err(io::Error::other);
        }
        None if size > WHOLE => (0..BITE, StatusCode::PARTIAL_CONTENT),
        None => (0..size, StatusCode::OK),
    };
    let kind = kind_of(&mut file)?;
    file.seek(SeekFrom::Start(part.start))?;
    let mut bytes = Vec::with_capacity((part.end - part.start) as usize);
    file.take(part.end - part.start).read_to_end(&mut bytes)?;

    let mut answer = answer.status(status).header(CONTENT_TYPE, kind).header(CONTENT_LENGTH, bytes.len()).header(CACHE_CONTROL, "public, max-age=31536000, immutable");
    if status == StatusCode::PARTIAL_CONTENT {
        answer = answer.header(CONTENT_RANGE, format!("bytes {}-{}/{size}", part.start, part.end - 1));
    }
    answer.body(bytes).map_err(io::Error::other)
}

/// The first and last byte wanted in `bytes=…`. Of several ranges the first is enough for every
/// player there is.
pub fn parse_range(range: &str, size: u64) -> Option<(u64, u64)> {
    let last = size.checked_sub(1)?;
    let first_range = range.trim().strip_prefix("bytes=")?.split(',').next()?;
    let (from, to) = first_range.split_once('-')?;
    let number = |text: &str| text.trim().parse::<u64>().ok();
    let (from, to) = match (from.trim(), to.trim()) {
        ("", "0") => return None,
        ("", count) => (size.saturating_sub(number(count)?), last),
        (from, "") => (number(from)?, number(from)?.saturating_add(FIRST_BITE - 1)),
        (from, to) => (number(from)?, number(to)?),
    };
    (from <= to && from <= last).then(|| (from, to.min(last)))
}

pub fn kind_of(file: &mut File) -> io::Result<&'static str> {
    let mut start = [0; 16];
    let n = file.read(&mut start)?;
    Ok(sniff(&start[..n]))
}

/// What a file is for a browser, by how it begins.
pub fn sniff(start: &[u8]) -> &'static str {
    let is = |mark: &[u8]| start.starts_with(mark);
    let then = |at: usize, mark: &[u8]| start.get(at..).is_some_and(|rest| rest.starts_with(mark));
    match start {
        _ if is(b"\xFF\xD8\xFF") => "image/jpeg",
        _ if is(b"\x89PNG") => "image/png",
        _ if is(b"GIF8") => "image/gif",
        _ if is(b"BM") => "image/bmp",
        _ if is(b"RIFF") && then(8, b"WEBP") => "image/webp",
        _ if is(b"RIFF") && then(8, b"WAVE") => "audio/wav",
        _ if is(b"OggS") => "audio/ogg",
        _ if is(b"fLaC") => "audio/flac",
        _ if is(b"ID3") => "audio/mpeg",
        // an MP3 without anything before the music: eleven bits
        [0xFF, second, ..] if *second >= 0xE0 => "audio/mpeg",
        _ if then(4, b"ftyp") => "video/mp4",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_range_is_kept_within_the_file() {
        for (range, wanted) in [
            ("bytes=0-99", Some((0, 99))),
            ("bytes=900-", Some((900, 999))),
            ("bytes=-100", Some((900, 999))),
            ("bytes=-5000", Some((0, 999))),
            ("bytes=10-5000, 20-30", Some((10, 999))),
            ("bytes=1000-", None),
            ("bytes=5-1", None),
            ("bytes=-0", None),
            ("items=0-1", None),
            ("bytes=a-b", None),
        ] {
            assert_eq!(parse_range(range, 1000), wanted, "{range}");
        }
        assert_eq!(parse_range("bytes=0-", BITE), Some((0, FIRST_BITE - 1)));
        assert_eq!(parse_range("bytes=18446744073709551615-", 10), None);
        assert_eq!(parse_range("bytes=0-1", 0), None);
    }

    #[test]
    fn files_are_known_by_their_start() {
        for (start, kind) in [
            (&b"\xFF\xD8\xFF\xE0"[..], "image/jpeg"),
            (b"\x89PNG\r\n", "image/png"),
            (b"RIFF\0\0\0\0WEBPVP8", "image/webp"),
            (b"RIFF\0\0\0\0WAVEfmt", "audio/wav"),
            (b"\0\0\0\x20ftypisom", "video/mp4"),
            (b"\xFF\xFB\x90", "audio/mpeg"),
            (b"OggS\0", "audio/ogg"),
            (b"??", "application/octet-stream"),
            (b"", "application/octet-stream"),
        ] {
            assert_eq!(sniff(start), kind);
        }
    }

    #[test]
    fn a_file_is_sent_whole_or_in_part() {
        let path = std::env::temp_dir().join(format!("osu-mate-served-{}", std::process::id()));
        std::fs::write(&path, b"OggS0123456789").unwrap();
        let get = |range| {
            let answer = serve(&path, range).unwrap();
            let about = |name| answer.headers().get(name).map(|value: &tauri::http::HeaderValue| value.to_str().unwrap().to_string());
            (answer.status().as_u16(), about(CONTENT_RANGE), String::from_utf8(answer.body().clone()).unwrap())
        };
        assert_eq!(get(None), (200, None, "OggS0123456789".into()));
        assert_eq!(get(Some("bytes=4-6")), (206, Some("bytes 4-6/14".into()), "012".into()));
        assert_eq!(get(Some("bytes=14-")), (416, Some("bytes */14".into()), String::new()));
        std::fs::write(&path, b"").unwrap();
        assert_eq!(get(None), (200, None, String::new()));
        std::fs::remove_file(path).ok();
    }
}
