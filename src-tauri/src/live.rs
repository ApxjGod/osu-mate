//! Plays as soon as they're over. osu!lazer saves a replay of every pass among its files, and those are watched:
//! a replay says which chart it is, what was hit and with which mods. Nothing of the running game is touched for it.
//!
//! The plays are kept, so that a session is still there after a restart.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use rusqlite::{named_params, params, Connection, OptionalExtension, Row, ToSql};
use serde::Serialize;
use serde_json::{json, Value};

use crate::error::Result;
use crate::history::Player;
use crate::lazer::now_ms;
use crate::osu_scores::mods_of;
use crate::replay::{self, Header};
use crate::stable_data;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LivePlay {
    /// the name of the replay's file
    pub id: String,
    pub md5: String,
    pub mode: u8,
    pub player: String,
    /// ms since 1970
    pub date: i64,
    /// of 1
    pub accuracy: f64,
    /// a letter as lazer writes it, like "SH"
    pub rank: Option<String>,
    pub score: i64,
    pub combo: i64,
    pub mods: Vec<String>,
    /// unless it's 1
    pub rate: Option<f64>,
    /// how many of each judgement there were, and how many there could be
    pub statistics: Value,
    pub maximum_statistics: Value,
    /// how good the player was there until then
    pub best_before: Option<f64>,
    #[serde(flatten)]
    pub on: Difficulty,
}

/// What the library knows of what was played. Nothing if it isn't there.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Difficulty {
    pub map: Option<String>,
    pub set: Option<String>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub version: Option<String>,
    /// the key of its background
    pub bg: Option<String>,
    /// osu!'s numbers
    pub beatmap: Option<i64>,
    pub set_online: Option<i64>,
    pub status: Option<i64>,
    pub stars: Option<f64>,
    /// ms, without mods
    pub length: Option<f64>,
}

// ── from a replay ──────────────────────────────────────────────────────────

/// How much a judgement counts for lazer's accuracy. Those that aren't here, like spinner bonus, don't.
fn weight(mode: u8, judgement: &str) -> f64 {
    match (judgement, mode) {
        ("perfect", 3) => 305.0,
        ("perfect", _) => 315.0,
        ("great", _) | ("large_tick_hit" | "small_tick_hit", 2) => 300.0,
        ("good", _) => 200.0,
        ("ok", 1) | ("slider_tail_hit", _) => 150.0,
        ("ok", _) => 100.0,
        ("meh", _) => 50.0,
        ("large_tick_hit", _) => 30.0,
        ("small_tick_hit", _) => 10.0,
        _ => 0.0,
    }
}

/// None if there was nothing to hit.
pub fn accuracy(mode: u8, hits: &Value, most: &Value) -> Option<f64> {
    let worth = |counts: &Value| -> f64 {
        let counts = counts.as_object().into_iter().flatten();
        counts.map(|(name, count)| weight(mode, &name.to_ascii_lowercase()) * count.as_f64().unwrap_or_default()).sum()
    };
    let most = worth(most);
    (most > 0.0).then(|| (worth(hits) / most).clamp(0.0, 1.0))
}

/// From the worst to the best. lazer has numbers for them, too, from -1.
const RANKS: [&str; 9] = ["F", "D", "C", "B", "A", "S", "SH", "X", "XH"];

fn rank_of(rank: &Value) -> Option<String> {
    let known = match rank {
        Value::String(name) => RANKS.iter().find(|rank| *rank == name),
        _ => RANKS.get(usize::try_from(rank.as_i64()? + 1).ok()?),
    };
    known.map(|rank| rank.to_string())
}

/// What a replay says. Those of lazer have more to say than osu!stable's counts.
pub fn play_of(id: &str, replay: &Header) -> LivePlay {
    let as_stable = || stable_data::Play { mode: replay.mode, hits: replay.counts, mods: replay.mods, ..Default::default() };
    let counts = |name: &str| replay.lazer.as_ref().map(|lazer| lazer[name].clone()).filter(Value::is_object);
    let lazer = |name: &str| replay.lazer.as_ref().map_or(&Value::Null, |lazer| &lazer[name]);
    let statistics = counts("statistics").unwrap_or_else(|| as_stable().statistics());
    let maximum_statistics = counts("maximum_statistics").unwrap_or_default();
    let mods = if lazer("mods").is_array() { lazer("mods").clone() } else { as_stable().mods() };
    let (mods, rate) = mods_of(&mods.to_string());
    LivePlay {
        id: id.into(),
        md5: replay.beatmap_md5.clone(),
        mode: replay.mode,
        player: replay.player.clone(),
        date: replay.date,
        accuracy: accuracy(replay.mode, &statistics, &maximum_statistics).unwrap_or_else(|| as_stable().accuracy()),
        rank: if replay.lazer.is_some() { rank_of(lazer("rank")) } else { rank_of(&as_stable().grade().into()) },
        score: lazer("total_score").as_i64().unwrap_or(replay.score.into()),
        combo: replay.combo.into(),
        mods,
        rate,
        statistics,
        maximum_statistics,
        best_before: None,
        on: Difficulty::default(),
    }
}

// ── kept ───────────────────────────────────────────────────────────────────

/// False if it's there already.
pub fn store(db: &Connection, play: &LivePlay) -> Result<bool> {
    let added = db.execute(
        "INSERT OR IGNORE INTO live_plays (id, md5, mode, player, date, accuracy, rank, score, combo, mods, rate, statistics, maximum_statistics)
         VALUES (:id, :md5, :mode, :player, :date, :accuracy, :rank, :score, :combo, :mods, :rate, :hits, :most)",
        named_params! {
            ":id": play.id, ":md5": play.md5, ":mode": play.mode, ":player": play.player, ":date": play.date, ":accuracy": play.accuracy, ":rank": play.rank,
            ":score": play.score, ":combo": play.combo, ":mods": json!(play.mods).to_string(), ":rate": play.rate, ":hits": play.statistics.to_string(),
            ":most": play.maximum_statistics.to_string(),
        },
    )?;
    Ok(added > 0)
}

fn kept(row: &Row) -> rusqlite::Result<LivePlay> {
    let counts = |name: &str| Ok::<_, rusqlite::Error>(serde_json::from_str(&row.get::<_, String>(name)?).unwrap_or_default());
    Ok(LivePlay {
        id: row.get("id")?,
        md5: row.get("md5")?,
        mode: row.get("mode")?,
        player: row.get("player")?,
        date: row.get("date")?,
        accuracy: row.get("accuracy")?,
        rank: row.get("rank")?,
        score: row.get("score")?,
        combo: row.get("combo")?,
        mods: serde_json::from_str(&row.get::<_, String>("mods")?).unwrap_or_default(),
        rate: row.get("rate")?,
        statistics: counts("statistics")?,
        maximum_statistics: counts("maximum_statistics")?,
        best_before: None,
        on: Difficulty::default(),
    })
}

fn find(db: &Connection, which: &str, param: impl ToSql) -> Result<Vec<LivePlay>> {
    let mut plays = db.prepare(&format!("SELECT * FROM live_plays WHERE {which} ORDER BY date DESC LIMIT 500"))?;
    let plays = plays.query_map([param], kept)?.collect::<rusqlite::Result<Vec<_>>>()?;
    plays.into_iter().map(|play| with_library(db, play)).collect()
}

/// The last ones first, with what the library knows.
pub fn since(db: &Connection, date: i64) -> Result<Vec<LivePlay>> {
    find(db, "date >= ?1", date)
}

pub fn get(db: &Connection, id: &str) -> Result<Option<LivePlay>> {
    Ok(find(db, "id = ?1", id)?.pop())
}

/// A chart that both games have is lazer's.
fn difficulty(db: &Connection, md5: &str) -> Result<Difficulty> {
    let mut found = db.prepare_cached(
        "SELECT m.id, m.set_id, s.title, s.artist, m.version, m.bg, nullif(max(m.online_id, 0), 0) AS beatmap, nullif(max(s.online_id, 0), 0) AS set_online, m.status, m.sr, m.length
         FROM maps m JOIN sets s ON s.id = m.set_id WHERE m.md5 = ?1 ORDER BY s.source = 'stable' LIMIT 1",
    )?;
    let found = found.query_row([md5], |row| {
        Ok(Difficulty {
            map: row.get("id")?,
            set: row.get("set_id")?,
            title: row.get("title")?,
            artist: row.get("artist")?,
            version: row.get("version")?,
            bg: row.get("bg")?,
            beatmap: row.get("beatmap")?,
            set_online: row.get("set_online")?,
            status: row.get("status")?,
            stars: row.get("sr")?,
            length: row.get("length")?,
        })
    });
    Ok(found.optional()?.unwrap_or_default())
}

pub fn with_library(db: &Connection, mut play: LivePlay) -> Result<LivePlay> {
    // lazer's own copy of this play has about the same date
    let player = Player::detect(db)?;
    let mut best = db.prepare_cached(&format!(
        "SELECT max(accuracy) FROM (
             SELECT accuracy FROM scores WHERE map_md5 = ?2 AND date < ?3 - 2000 AND {}
             UNION ALL SELECT accuracy FROM live_plays WHERE md5 = ?2 AND date < ?3 AND id <> ?4)",
        player.sql()
    ))?;
    play.best_before = best.query_row(params![player.param(), play.md5, play.date, play.id], |row| row.get(0))?;
    play.on = difficulty(db, &play.md5)?;
    Ok(play)
}

// ── a collection to work through, in the companion window ──────────────────

#[derive(Debug, Serialize)]
pub struct PoolChoice {
    /// "f:" and the id of one of osu!mate's collections, or "l:" and one of the games'
    id: String,
    name: String,
    /// "osumate", "lazer" or "stable"
    source: String,
    count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolRow {
    md5: String,
    map: Option<String>,
    title: Option<String>,
    version: Option<String>,
    stars: Option<f64>,
    /// how often it was passed in this session, and how well at best
    plays: i64,
    best_now: Option<f64>,
    best: Option<f64>,
}

/// Smart collections aren't there, as they have no order.
pub fn pool_choices(db: &Connection) -> Result<Vec<PoolChoice>> {
    let mut all = db.prepare(
        "SELECT 'f:' || id, name, 'osumate', (SELECT count(*) FROM collection_items WHERE collection_id = c.id), 0 AS nth, position, created FROM collections c WHERE query IS NULL
         UNION ALL
         SELECT 'l:' || id, name, source, (SELECT count(*) FROM lazer_collection_items WHERE collection_id = c.id), 1 + (source = 'stable'), position, 0 FROM lazer_collections c
         ORDER BY nth, position, created",
    )?;
    let all = all.query_map([], |row| Ok(PoolChoice { id: row.get(0)?, name: row.get(1)?, source: row.get(2)?, count: row.get(3)? }))?;
    Ok(all.collect::<rusqlite::Result<_>>()?)
}

/// What's in one of them, and how it went since then.
pub fn pool(db: &Connection, id: &str, since: i64) -> Result<Vec<PoolRow>> {
    let (table, order, id) = match id.split_once(':') {
        Some(("f", id)) => ("collection_items", "added, rowid", id),
        Some(("l", id)) => ("lazer_collection_items", "position", id),
        _ => return Ok(Vec::new()),
    };
    let mut charts = db.prepare(&format!("SELECT md5 FROM {table} WHERE collection_id = ?1 ORDER BY {order}"))?;
    let charts = charts.query_map([id], |row| row.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    // the same play can be in both tables, so they aren't added up
    let player = Player::detect(db)?;
    let how = "max(accuracy) AS best, ifnull(sum(date >= ?3), 0) AS plays, max(iif(date >= ?3, accuracy, NULL)) AS now";
    let mut went = db.prepare(&format!(
        "SELECT max(plays), max(now), max(best) FROM (
             SELECT {how} FROM scores WHERE map_md5 = ?2 AND {} UNION ALL SELECT {how} FROM live_plays WHERE md5 = ?2)",
        player.sql()
    ))?;
    let row = |md5: String| {
        let (plays, best_now, best) = went.query_row(params![player.param(), md5, since], |row| row.try_into())?;
        let Difficulty { map, title, version, stars, .. } = difficulty(db, &md5)?;
        Ok(PoolRow { md5, map, title, version, stars, plays, best_now, best })
    };
    charts.into_iter().map(row).collect()
}

// ── new files of lazer's ───────────────────────────────────────────────────

/// What turned up among lazer's files.
#[derive(Debug)]
pub enum New {
    Play(Box<LivePlay>),
    /// a difficulty was imported or edited
    Map,
}

/// lazer's files are called by their SHA-256. While they're written they have other names.
fn is_a_file_of_lazers(path: &Path) -> bool {
    path.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.len() == 64 && name.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

/// A replay begins with its mode, the date of the game's version and a text.
fn begins_like_a_replay(start: &[u8]) -> bool {
    matches!(*start, [0..=3, a, b, c, d, 0 | 0x0b, ..] if (20_000_000..40_000_000).contains(&i32::from_le_bytes([a, b, c, d])))
}

fn begins_like_a_chart(start: &[u8]) -> bool {
    start.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(start).trim_ascii_start().starts_with(b"osu file format v")
}

fn look_at(path: &Path) -> Option<New> {
    /// ms. Replays that are older were imported or downloaded.
    const JUST_NOW: i64 = 10 * 60_000;
    const LARGEST: u64 = 64 << 20;

    let mut start = Vec::new();
    let mut file = File::open(path).ok()?;
    file.by_ref().take(64).read_to_end(&mut start).ok()?;
    if begins_like_a_chart(&start) {
        return Some(New::Map);
    }
    if !begins_like_a_replay(&start) || file.metadata().ok()?.len() > LARGEST {
        return None;
    }
    file.read_to_end(&mut start).ok()?;
    let replay = replay::header(&start).ok()?;
    let id = path.file_name()?.to_str()?.to_ascii_lowercase();
    ((now_ms() - replay.date).abs() <= JUST_NOW).then(|| New::Play(play_of(&id, &replay).into()))
}

/// Tells of everything new until what's returned is dropped. None without a folder that can be watched.
pub fn watch(storage: &Path, tell: impl Fn(New) + Send + 'static) -> Option<RecommendedWatcher> {
    /// A file is finished when it hasn't grown for that long.
    const QUIET: Duration = Duration::from_millis(700);

    let (send, changed) = mpsc::channel::<PathBuf>();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let Ok(event) = event else { return };
        if matches!(event.kind, EventKind::Create(_) | EventKind::Modify(_)) {
            event.paths.into_iter().filter(|path| is_a_file_of_lazers(path)).for_each(|path| drop(send.send(path)));
        }
    })
    .ok()?;
    watcher.watch(&storage.join("files"), RecursiveMode::Recursive).ok()?;

    std::thread::spawn(move || {
        let size = |path: &Path| fs::metadata(path).map_or(0, |about| about.len());
        // how large they were, and when
        let mut growing: HashMap<PathBuf, (u64, Instant)> = HashMap::new();
        loop {
            match changed.recv_timeout(QUIET / 3) {
                Ok(path) => {
                    let now = (size(&path), Instant::now());
                    growing.insert(path, now);
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            let quiet = growing.extract_if(|_, (_, at)| at.elapsed() >= QUIET).collect::<Vec<_>>();
            for (path, (before, _)) in quiet {
                match size(&path) {
                    now if now != before => drop(growing.insert(path, (now, Instant::now()))),
                    _ => look_at(&path).into_iter().for_each(&tell),
                }
            }
        }
    });
    Some(watcher)
}

#[cfg(test)]
mod tests {
    use lzma_rs::lzma_compress;

    use super::*;

    fn packed(bytes: &[u8]) -> Vec<u8> {
        let mut packed = Vec::new();
        lzma_compress(&mut &bytes[..], &mut packed).unwrap();
        [(packed.len() as i32).to_le_bytes().to_vec(), packed].concat()
    }
    /// A replay as lazer saves them, with the hits and how many there could be.
    fn osr(md5: &str, date: i64, hits: Value, most: Value) -> Vec<u8> {
        let text = |text: &str| [&[0x0b, text.len() as u8], text.as_bytes()].concat();
        let more = json!({ "mods": [{ "acronym": "DT", "settings": { "speed_change": 1.2 } }], "statistics": hits, "maximum_statistics": most, "rank": "S" });
        [
            vec![3],
            30_000_016_i32.to_le_bytes().to_vec(),
            text(md5),
            text("Someone"),
            vec![0; 13], // no MD5 and no counts
            900_000_i32.to_le_bytes().to_vec(),
            321_u16.to_le_bytes().to_vec(),
            vec![0; 6], // no full combo, no mods, no health
            (date * 10_000 + 621_355_968_000_000_000).to_le_bytes().to_vec(),
            packed(b"0|0|0|0,10|1|0|0,"),
            vec![0; 8], // no number at osu!
            packed(more.to_string().as_bytes()),
        ]
        .concat()
    }
    fn played(id: &str, md5: &str, date: i64) -> LivePlay {
        play_of(id, &replay::header(&osr(md5, date, json!({ "perfect": 9, "great": 1 }), json!({ "perfect": 10 }))).unwrap())
    }

    #[test]
    fn how_files_begin() {
        assert!([&b"osu file format v14\r\n"[..], b"\xEF\xBB\xBFosu file format v128", b"\r\n  osu file format v3"].into_iter().all(begins_like_a_chart));
        assert!(![&b"[Events]"[..], b"", b"\x03\x10\x2e"].into_iter().any(begins_like_a_chart));
        assert!(begins_like_a_replay(&osr("a", 0, json!({}), json!({}))) && ![&b"\x89PNG\r\n\x1a\n"[..], b"osu file", b"\x03"].into_iter().any(begins_like_a_replay));
        let named = |name: &str| is_a_file_of_lazers(&Path::new("files/a/ab").join(name));
        assert!(named(&"ab".repeat(32)) && !named(&format!("{}.tmp", "ab".repeat(32))) && !named("abab"));
    }

    #[test]
    fn accuracy_as_lazer_counts() {
        let of = |mode: u8, hits: Value, most: Value| accuracy(mode, &hits, &most);
        assert_eq!(of(3, json!({ "perfect": 8, "great": 2, "miss": 0 }), json!({ "perfect": 10 })), Some(3040.0 / 3050.0));
        assert_eq!(of(1, json!({ "great": 1, "ok": 1 }), json!({ "great": 2 })), Some(0.75));
        assert_eq!(of(2, json!({ "great": 1, "large_tick_hit": 1, "small_tick_miss": 2 }), json!({ "great": 1, "large_tick_hit": 1, "small_tick_hit": 2 })), Some(0.5));
        assert_eq!(of(0, json!({ "great": 2, "large_bonus": 5 }), json!({ "great": 2, "large_bonus": 5 })), Some(1.0));
        assert_eq!(of(0, json!({}), Value::Null), None);
    }

    #[test]
    fn what_a_replay_says() {
        let play = played("f00d", "abc", 1_790_000_000_000);
        assert_eq!((play.md5.as_str(), play.player.as_str(), play.date, play.score, play.combo), ("abc", "Someone", 1_790_000_000_000, 900_000, 321));
        assert_eq!((play.rank.as_deref(), play.mods.concat().as_str(), play.rate, play.accuracy), (Some("S"), "DT", Some(1.2), 3045.0 / 3050.0));
        assert_eq!([json!("SH"), json!(5), json!(-1), json!("?"), json!(8), json!(null)].map(|rank| rank_of(&rank)), [Some("SH"), Some("SH"), Some("F"), None, None, None].map(|rank| rank.map(String::from)));
        // osu!stable: 9 Perfect and a miss, with Nightcore and Hidden
        let mut replay = replay::header(&osr("abc", 0, json!({}), json!({}))).unwrap();
        (replay.lazer, replay.counts, replay.mods) = (None, [0, 0, 0, 9, 0, 1], 64 | 512 | 8);
        let play = play_of("x", &replay);
        assert_eq!((play.accuracy, play.rank.as_deref(), play.rate, play.mods.join(" ")), (0.9, Some("B"), Some(1.5), "HD NC CL".into()));
        assert_eq!(play.statistics, json!({ "perfect": 9, "miss": 1 }));
    }

    #[test]
    fn sessions_and_pools() {
        let db = crate::db::open(":memory:".as_ref()).unwrap();
        db.execute_batch(
            "INSERT INTO sets (id, source, title, artist) VALUES ('st', 'stable', 'Song', 'Band'), ('s', 'lazer', 'Song', 'Band');
             INSERT INTO maps (id, set_id, md5, version, sr, online_id) VALUES ('mst', 'st', 'aaa', 'Hard', 4.5, 5), ('m', 's', 'aaa', 'Hard', 4.5, -1), ('m2', 's', 'bbb', 'Easy', 2.0, 6);
             INSERT INTO scores (id, map_md5, accuracy, date, user_id) VALUES ('x', 'aaa', 0.95, 1000, 7), ('y', 'aaa', 1, 1000, 8);
             INSERT INTO meta (key, value) VALUES ('osu.user', '7');
             INSERT INTO collections (id, name, created, position, query) VALUES ('c', 'Pool', 1, 0, NULL), ('smart', 'All', 1, 1, 'stars>1');
             INSERT INTO collection_items (collection_id, md5, added) VALUES ('c', 'aaa', 1), ('c', 'bbb', 2), ('c', 'zzz', 3);
             INSERT INTO lazer_collections (id, name, source, position) VALUES ('2', 'Theirs', 'stable', 0), ('1', 'Mine', 'lazer', 1);",
        )
        .unwrap();
        let play = played("p", "aaa", 5000);
        assert_eq!([store(&db, &play).unwrap(), store(&db, &play).unwrap(), store(&db, &played("q", "zzz", 6000)).unwrap()], [true, false, true]);
        let plays = since(&db, 5000).unwrap();
        assert_eq!(plays.iter().map(|play| play.id.as_str()).collect::<Vec<_>>(), ["q", "p"]);
        assert_eq!((plays[0].on.clone(), plays[0].best_before), (Difficulty::default(), None));
        assert_eq!((plays[1].on.map.as_deref(), plays[1].on.title.as_deref(), plays[1].on.beatmap, plays[1].best_before), (Some("m"), Some("Song"), None, Some(0.95)));
        assert_eq!(LivePlay { best_before: None, on: Difficulty::default(), ..plays[1].clone() }, play);
        assert_eq!((get(&db, "p").unwrap().as_ref(), get(&db, "?").unwrap(), since(&db, 6001).unwrap().len()), (Some(&plays[1]), None, 0));
        let json = serde_json::to_value(&plays[1]).unwrap();
        assert!(json["stars"] == 4.5 && json["bestBefore"] == 0.95 && json["setOnline"].is_null() && json.get("on").is_none());

        assert_eq!(pool_choices(&db).unwrap().iter().map(|one| (one.id.as_str(), one.count)).collect::<Vec<_>>(), [("f:c", 3), ("l:1", 0), ("l:2", 0)]);
        let went = |since: i64| pool(&db, "f:c", since).unwrap().into_iter().map(|row| (row.md5, row.map, row.plays, row.best_now)).collect::<Vec<_>>();
        let accuracy = Some(play.accuracy);
        assert_eq!(went(4000), [("aaa".into(), Some("m".into()), 1, accuracy), ("bbb".into(), Some("m2".into()), 0, None), ("zzz".into(), None, 1, accuracy)]);
        assert_eq!((went(9000)[0].2, pool(&db, "f:c", 9000).unwrap()[0].best, pool(&db, "x", 0).unwrap().len()), (0, accuracy, 0));
    }

    #[test]
    fn new_files() {
        let storage = std::env::temp_dir().join(format!("osu-mate-live-{}", crate::entry::id()));
        let folder = storage.join("files/a/ab");
        assert!(watch(&storage, |_| {}).is_none());
        fs::create_dir_all(&folder).unwrap();
        let (send, news) = mpsc::channel();
        let watcher = watch(&storage, move |new| drop(send.send(new))).unwrap();
        let write = |name: &str, bytes: &[u8]| fs::write(folder.join(name.repeat(64)), bytes).unwrap();
        // an old replay, a picture and a play
        write("a", &osr("old", now_ms() - 3_600_000, json!({}), json!({})));
        write("b", &[&b"\x89PNG"[..], &[0; 80]].concat());
        write("c", &osr("new", now_ms(), json!({ "perfect": 1 }), json!({ "perfect": 1 })));
        let next = |wait: u64| news.recv_timeout(Duration::from_millis(wait));
        assert!(matches!(next(10_000), Ok(New::Play(play)) if play.md5 == "new" && play.id == "c".repeat(64)));
        assert!(next(1500).is_err());
        write("d", b"osu file format v14\r\n");
        assert!(matches!(next(10_000), Ok(New::Map)));
        drop(watcher);
        fs::remove_dir_all(storage).unwrap();
    }

    /// Accuracy and rank of the newest scores in the library beside what their replays say.
    #[test]
    #[ignore = "needs a copy of a library: OSU_MATE_LIBRARY"]
    fn as_lazer_says() {
        let db = Connection::open(std::env::var("OSU_MATE_LIBRARY").unwrap()).unwrap();
        let storage = crate::paths::default_lazer_dir().and_then(|dir| crate::paths::inspect_lazer(&dir)).unwrap().storage;
        let mut scores = db.prepare("SELECT accuracy, rank, date, replay FROM scores WHERE replay IS NOT NULL ORDER BY date DESC LIMIT 600").unwrap();
        let scores: Vec<(f64, i64, i64, String)> = scores.query_map([], |row| row.try_into()).unwrap().flatten().collect();
        let mut same = [0; 4];
        for (accuracy, rank, date, file) in &scores {
            let Some(bytes) = crate::paths::lazer_file(storage.as_ref(), file).and_then(|file| fs::read(file).ok()) else { continue };
            let play = play_of("x", &replay::header(&bytes).unwrap());
            let checks = [true, (play.accuracy - accuracy).abs() < 0.00005, play.rank == rank_of(&json!(rank)), (play.date - date).abs() < 120_000];
            same.iter_mut().zip(checks).for_each(|(count, same)| *count += usize::from(same));
        }
        println!("{same:?} replays read, with the same accuracy, rank and date");
    }
}
