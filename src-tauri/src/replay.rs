//! Replays, for the playfield to play: lazer's own, and those osu! keeps of the player's scores. An `.osr`
//! says who played what and how, and then where the cursor was and which buttons were down, as text packed
//! with LZMA. What's read of it, and what isn't, is as in lazer (MIT, ppy Pty Ltd).

use std::io::{self, Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};

use crate::error::{Error, Result};
use crate::osu_auth::{self, Endpoints};
use crate::dates;
use crate::osu_scores::{mods_of, RULESETS};

/// A score of the library that has a replay.
#[derive(Debug, Serialize)]
pub struct ReplayEntry {
    pub id: String,
    pub user: Option<String>,
    /// ms since 1970, as all dates
    pub date: Option<i64>,
    pub accuracy: Option<f64>,
    pub score: Option<i64>,
    pub rank: Option<i64>,
    pub combo: Option<i64>,
    pub mods: Vec<String>,
    /// None is as fast as the song
    pub rate: Option<f64>,
    /// lazer's counts, as JSON
    pub statistics: Option<String>,
}

/// The replays of a map, the best first.
pub fn list(conn: &Connection, map: &str) -> Result<Vec<ReplayEntry>> {
    const FIND: &str = "SELECT scores.id, user, date, accuracy, total_score, rank, max_combo, mods, statistics
        FROM scores JOIN maps ON maps.md5 = scores.map_md5
        WHERE maps.id = ? AND replay IS NOT NULL ORDER BY total_score DESC LIMIT 100";
    let mut find = conn.prepare(FIND)?;
    let found = find.query_map([map], |row| {
        let (id, user, date, accuracy, score, rank, combo, mods, statistics) = row.try_into()?;
        let mods: Option<String> = mods;
        let (mods, rate) = mods_of(&mods.unwrap_or_default());
        Ok(ReplayEntry { id, user, date, accuracy, score, rank, combo, mods, rate, statistics })
    })?;
    Ok(found.collect::<rusqlite::Result<_>>()?)
}

/// A score on osu!.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineEntry {
    pub id: i64,
    pub user: Option<String>,
    pub date: i64,
    pub accuracy: f64,
    pub score: i64,
    pub rank: i64,
    pub combo: i64,
    pub mods: Vec<String>,
    pub rate: Option<f64>,
    /// osu! doesn't keep all of them
    pub has_replay: bool,
    /// it's here already
    pub cached: bool,
}

fn kept(data: &Path, score: i64) -> PathBuf {
    data.join("replays").join(format!("{score}.osr"))
}
fn not_on_osu() -> Error {
    Error::known("osu-not-found", "This difficulty isn't on osu!.")
}

/// The player's scores on osu! for a map, the best first, without those lazer has a replay of. The library
/// isn't held while osu! is asked.
pub fn online_list<'a>(library: impl Fn() -> MutexGuard<'a, Connection>, data: &Path, osu: &Endpoints, map: &str) -> Result<Vec<OnlineEntry>> {
    let find = "SELECT online_id, ruleset_id FROM maps WHERE id = ? AND online_id > 0";
    let found: Option<(i64, Option<i64>)> = library().query_row(find, [map], |row| row.try_into()).optional()?;
    let (map, mode) = found.ok_or_else(not_on_osu)?;
    let mode = mode.and_then(|mode| RULESETS.get(usize::try_from(mode).ok()?)).copied().unwrap_or("mania");
    let player = osu_auth::account(data).ok_or_else(|| Error::known("osu-logged-out", "Log in with osu! in Settings first."))?;
    let address = format!("beatmaps/{map}/scores/users/{}/all?ruleset={mode}", player.id);
    let answer = osu_auth::with_token(data, osu, |token| match osu_auth::api_get(osu, token, &address) {
        // that's osu!'s way to say there are none
        Err(Error::Known("osu-not-found", _)) => Ok(json!({})),
        answer => answer,
    })?;

    let library = library();
    let mut here = library.prepare("SELECT 1 FROM scores WHERE online_id = ? AND replay IS NOT NULL")?;
    let mut entries = Vec::new();
    for score in answer["scores"].as_array().into_iter().flatten() {
        let Some(id) = score["id"].as_i64() else { continue };
        if here.exists([id])? {
            continue;
        }
        let (mods, rate) = mods_of(&score["mods"].to_string());
        entries.push(OnlineEntry {
            id,
            user: Some(player.username.clone()),
            date: score["ended_at"].as_str().and_then(dates::read).unwrap_or(0),
            accuracy: score["accuracy"].as_f64().unwrap_or(0.0),
            score: score["total_score"].as_i64().unwrap_or(0),
            rank: -1,
            combo: score["max_combo"].as_i64().unwrap_or(0),
            mods,
            rate,
            has_replay: [&score["has_replay"], &score["replay"]].into_iter().find_map(Value::as_bool).unwrap_or(false),
            cached: kept(data, id).is_file(),
        });
    }
    entries.sort_by_key(|entry| std::cmp::Reverse(entry.score));
    Ok(entries)
}

/// A replay osu! has. It's downloaded once, and never two at a time.
pub fn online_load(data: &Path, osu: &Endpoints, score: i64) -> Result<Replay> {
    static TURN: Mutex<()> = Mutex::new(());
    let path = kept(data, score);
    let here = || parse(&std::fs::read(&path)?);
    here().or_else(|_| {
        let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
        let bytes = osu_auth::with_token(data, osu, |token| osu_auth::api_get_bytes(osu, token, &format!("scores/{score}/download")))?;
        let replay = parse(&bytes)?;
        std::fs::create_dir_all(data.join("replays"))?;
        std::fs::write(&path, bytes)?;
        Ok(replay)
    })
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Replay {
    pub mode: u8,
    pub player: String,
    pub beatmap_md5: String,
    /// `time, x, y, buttons` of each frame, in ms of the song. osu!mania has its columns in x, a bit each.
    pub frames: Vec<f64>,
}

/// The replay of a score in the library.
pub fn load(conn: &Connection, storage: &Path, score: &str) -> Result<Replay> {
    let missing = |why| Error::known("replay-missing", why);
    let key: Option<String> = conn.query_row("SELECT replay FROM scores WHERE id = ? AND replay IS NOT NULL", [score], |row| row.get(0)).optional()?;
    let path = key.and_then(|key| crate::paths::lazer_file(storage, &key)).ok_or_else(|| missing("lazer has no replay for this score."))?;
    parse(&std::fs::read(path).map_err(|_| missing("lazer doesn't have this replay any more. Update the library."))?)
}

pub fn parse(osr: &[u8]) -> Result<Replay> {
    let (Header { mode, player, beatmap_md5, .. }, packed) = split(osr).ok_or_else(unreadable)?;
    let text = unpack(packed).ok_or_else(unreadable)?;
    Ok(Replay { mode, player, beatmap_md5, frames: frames(&String::from_utf8_lossy(&text)) })
}

fn unreadable() -> Error {
    Error::known("replay-unreadable", "The replay file couldn't be read.")
}

/// All an `.osr` says about the score.
#[derive(Clone, Debug, PartialEq)]
pub struct Header {
    pub mode: u8,
    pub version: i32,
    pub beatmap_md5: String,
    pub player: String,
    /// 300, 100, 50, geki, katu and misses, as stable counts
    pub counts: [u16; 6],
    pub score: i32,
    pub combo: u16,
    /// stable's bits
    pub mods: i32,
    pub date: i64,
    /// what lazer has to add: mods with their settings, its own counts, the rank
    pub lazer: Option<Value>,
}

pub fn header(osr: &[u8]) -> Result<Header> {
    split(osr).map(|(header, _)| header).ok_or_else(unreadable)
}

/// What's left of a file. Numbers are written with the smallest part first.
struct Rest<'a>(&'a [u8]);

impl<'a> Rest<'a> {
    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let (taken, rest) = self.0.split_at_checked(count)?;
        self.0 = rest;
        Some(taken)
    }
    fn bytes<const N: usize>(&mut self) -> Option<[u8; N]> {
        self.take(N)?.try_into().ok()
    }
    fn byte(&mut self) -> Option<u8> {
        self.bytes().map(|[byte]| byte)
    }
    fn short(&mut self) -> Option<u16> {
        self.bytes().map(u16::from_le_bytes)
    }
    fn int(&mut self) -> Option<i32> {
        self.bytes().map(i32::from_le_bytes)
    }
    fn long(&mut self) -> Option<i64> {
        self.bytes().map(i64::from_le_bytes)
    }
    /// Its length first, in front of it.
    fn packed(&mut self) -> Option<&'a [u8]> {
        let length = self.int()?;
        self.take(usize::try_from(length).ok().filter(|length| *length > 0)?)
    }
    /// 0 is no text. 11 is, and then comes its length, seven bits to a byte as long as the eighth is set.
    fn text(&mut self) -> Option<String> {
        match self.byte()? {
            0 => return Some(String::new()),
            11 => {}
            _ => return None,
        }
        let mut length = 0;
        for shift in (0..35).step_by(7) {
            let byte = self.byte()?;
            length |= usize::from(byte & 127) << shift;
            if byte < 128 {
                return Some(String::from_utf8_lossy(self.take(length)?).into_owned());
            }
        }
        None
    }
}

/// The header, and the frames as they're packed.
fn split(osr: &[u8]) -> Option<(Header, &[u8])> {
    /// lazer's versions begin here
    const LAZER: i32 = 30_000_001;
    const TARGET_PRACTICE: i32 = 1 << 23;
    let mut rest = Rest(osr);
    let (mode, version, beatmap_md5, player) = (rest.byte()?, rest.int()?, rest.text()?, rest.text()?);
    // its own checksum
    rest.text()?;
    let mut counts = [0; 6];
    for count in &mut counts {
        *count = rest.short()?;
    }
    let (score, combo, _perfect, mods) = (rest.int()?, rest.short()?, rest.byte()?, rest.int()?);
    // how the health went
    rest.text()?;
    // .NET counts tenths of microseconds since the year 1
    let date = (rest.long()? - 621_355_968_000_000_000) / 10_000;
    let frames = rest.packed()?;
    let mut lazer = None;
    if version >= LAZER {
        // the score's number on osu!, and after it stable has the accuracy in target practice
        rest.long()?;
        if mods & TARGET_PRACTICE != 0 {
            rest.long()?;
        }
        lazer = rest.packed().and_then(unpack).and_then(|text| serde_json::from_slice(&text).ok());
    }
    Some((Header { mode, version, beatmap_md5, player, counts, score, combo, mods, date, lazer }, frames))
}

/// More than any replay is. Something small can be packed so that it never ends.
const MOST: usize = 64 << 20;

struct UpTo(Vec<u8>);

impl Write for UpTo {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if self.0.len() + bytes.len() > MOST {
            return Err(io::ErrorKind::OutOfMemory.into());
        }
        self.0.write(bytes)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn unpack(packed: &[u8]) -> Option<Vec<u8>> {
    let mut text = UpTo(Vec::new());
    lzma_rs::lzma_decompress(&mut Cursor::new(packed), &mut text).ok()?;
    Some(text.0)
}

/// `time since the last|x|y|buttons,` over and over.
fn frames(text: &str) -> Vec<f64> {
    let mut frames = Vec::new();
    let mut time = 0.0;
    for (n, frame) in text.split(',').enumerate() {
        let mut fields = frame.split('|').map(|field| field.trim().parse::<f64>().ok());
        let (Some(Some(since)), Some(Some(x)), Some(Some(y)), Some(buttons)) = (fields.next(), fields.next(), fields.next(), fields.next()) else { continue };
        // the last one is the seed of the random numbers
        if since == -12345.0 {
            continue;
        }
        time += since;
        // stable begins with two that are nowhere, and nothing goes back in time
        let nowhere = n < 2 && (x, y) == (256.0, -500.0);
        if !nowhere && since >= 0.0 {
            frames.extend([time, x, y, buttons.unwrap_or(0.0)]);
        }
    }
    frames
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pack(text: &[u8]) -> Vec<u8> {
        let mut packed = Vec::new();
        lzma_rs::lzma_compress(&mut Cursor::new(text), &mut packed).unwrap();
        [&(packed.len() as i32).to_le_bytes()[..], &packed].concat()
    }
    fn text(text: &str) -> Vec<u8> {
        [&[11, text.len() as u8], text.as_bytes()].concat()
    }
    fn osr(version: i32, frames: &[u8], after: &[u8]) -> Vec<u8> {
        let counts: Vec<u8> = (1..=6u16).flat_map(u16::to_le_bytes).collect();
        let date = 621_355_968_000_000_000i64 + 5_000 * 10_000;
        let begin = [&[3][..], &version.to_le_bytes(), &text("abc"), &text("player"), &[0], &counts, &1000i32.to_le_bytes(), &5u16.to_le_bytes(), &[1], &64i32.to_le_bytes(), &[0]].concat();
        [&begin[..], &date.to_le_bytes(), &pack(frames), &7i64.to_le_bytes(), after].concat()
    }

    #[test]
    fn a_whole_file() {
        let file = osr(20_240_101, b"0|256|-500|0,-1|256|-500|0,50|5|0|0,30|0|0|0,", &[]);
        assert_eq!(parse(&file).unwrap(), Replay { mode: 3, player: "player".into(), beatmap_md5: "abc".into(), frames: vec![49.0, 5.0, 0.0, 0.0, 79.0, 0.0, 0.0, 0.0] });
        let about = header(&file).unwrap();
        assert_eq!((about.counts, about.score, about.combo, about.mods, about.date, about.lazer), ([1, 2, 3, 4, 5, 6], 1000, 5, 64, 5_000, None));
        for length in [0, 1, 20, file.len() - 40] {
            assert_eq!(parse(&file[..length]).unwrap_err().code(), "replay-unreadable");
        }
        let lazers = header(&osr(30_000_016, b"0|0|0|0,", &pack(br#"{"rank":"S"}"#))).unwrap();
        assert_eq!(lazers.lazer, Some(json!({ "rank": "S" })));
        assert_eq!(header(&osr(30_000_001, b"0|0|0|0,", &[])).unwrap().lazer, None);
    }

    #[test]
    fn frames_that_do_not_count() {
        let found = frames("0|256|-500|0,-1|256|-500|0,100|1|0|0,20|0|0|0,-5|3|0|0,10|2|0|x,1|2|3,-12345|0|0|7,");
        // going back isn't shown, but the time goes on from there
        assert_eq!(found, [99.0, 1.0, 0.0, 0.0, 119.0, 0.0, 0.0, 0.0, 124.0, 2.0, 0.0, 0.0]);
    }

    #[test]
    fn it_does_not_unpack_forever() {
        assert!(unpack(&pack(&vec![0; MOST + (1 << 20)])[4..]).is_none());
    }

    /// Writes down all replays of a library, for src/lib/real-replays.test.mjs to judge them.
    #[test]
    #[ignore = "needs OSU_MATE_LIBRARY, a copy of library.db, and OSU_MATE_REPLAYS, a folder to write to"]
    fn write_down_all() {
        let [library, folder] = ["OSU_MATE_LIBRARY", "OSU_MATE_REPLAYS"].map(|name| PathBuf::from(std::env::var_os(name).unwrap()));
        let db = crate::db::open(&library).unwrap();
        let storage = PathBuf::from(crate::db::get_meta(&db, "lazer.storage").unwrap().unwrap());
        let files = crate::paths::Files::lazer(&storage);
        let mut maps = db.prepare("SELECT DISTINCT maps.id, hash, od FROM maps JOIN scores ON map_md5 = md5 WHERE replay IS NOT NULL AND hash IS NOT NULL").unwrap();
        let maps = maps.query_map([], |row| row.try_into()).unwrap().collect::<rusqlite::Result<Vec<(String, String, f64)>>>().unwrap();
        for (map, file, od) in maps {
            let Ok(text) = crate::charts::read(&files, &file) else { continue };
            for play in list(&db, &map).unwrap() {
                let has = |name: &str| play.mods.iter().any(|one| one == name);
                let mods = crate::mods::Mods { easy: has("EZ"), hard_rock: has("HR"), mirror: has("MR") };
                let chart: Value = serde_json::from_slice(&crate::charts::json(&text, mods).unwrap()).unwrap();
                let counts: Value = serde_json::from_str(play.statistics.as_deref().unwrap_or("{}")).unwrap();
                let replay = load(&db, &storage, &play.id).unwrap();
                let all = json!({ "od": od, "mods": play.mods, "rate": play.rate, "date": play.date, "accuracy": play.accuracy, "counts": counts, "frames": replay.frames, "chart": chart });
                std::fs::write(folder.join(&play.id).with_extension("json"), all.to_string()).unwrap();
            }
        }
    }
}
