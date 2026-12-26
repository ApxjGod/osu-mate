//! What osu! knows about the player: their best and latest scores, what they play most and their numbers.
//!
//! It's kept in tables of its own, that reading the games again doesn't touch. history.rs puts it together with
//! what's on this computer.

use std::collections::{BTreeMap, HashMap};

use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::error::Result;
use crate::lazer::now_ms;
use crate::osu_auth::{api_get, patiently, Account, Endpoints};
use crate::{dates, db};

/// osu!'s names for the modes, in order.
pub const RULESETS: [&str; 4] = ["osu", "taiko", "fruits", "mania"];

pub fn mode_of(name: &str) -> Option<i64> {
    (0..).zip(RULESETS).find(|(_, ruleset)| *ruleset == name).map(|(mode, _)| mode)
}

/// A letter as lazer counts them: 0 for D up to 7 for a silver SS, and -1 for a fail.
pub fn rank_of(letter: &str) -> i64 {
    let rank = match letter {
        "SSH" => Some(7),
        "SS" => Some(6),
        _ => ["D", "C", "B", "A", "S", "SH", "X", "XH"].iter().position(|name| *name == letter),
    };
    rank.map_or(-1, |rank| rank as i64)
}

// ── reading its answers ────────────────────────────────────────────────────

pub fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

/// A score of osu!'s.
#[derive(Clone, Debug, PartialEq)]
pub struct OsuScore {
    pub id: i64,
    /// from osu!stable's servers
    pub legacy_id: Option<i64>,
    pub beatmap_id: i64,
    pub mode: i64,
    /// ms since 1970
    pub date: i64,
    pub passed: bool,
    pub rank: i64,
    pub total_score: i64,
    pub accuracy: f64,
    pub max_combo: i64,
    pub pp: Option<f64>,
    /// as JSON like lazer has it, `[{"acronym": "DT", "settings": {…}}]`
    pub mods: String,
    /// how many of each judgement, as JSON
    pub statistics: String,
    /// where it is in the player's best ones of that mode, from 1
    pub best_pos: Option<i64>,
}

/// What osu! says about a difficulty.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct OsuMap {
    pub id: i64,
    pub set_id: Option<i64>,
    pub md5: Option<String>,
    pub mode: Option<i64>,
    pub version: String,
    pub sr: Option<f64>,
    /// ms
    pub length: Option<f64>,
    pub title: String,
    pub title_unicode: String,
    pub artist: String,
    pub artist_unicode: String,
    pub creator: String,
}

/// The mode in a score or difficulty: osu! has had three ways to say it.
fn mode_in(value: &Value) -> Option<i64> {
    let number = |name: &str| value[name].as_i64();
    number("ruleset_id").or_else(|| number("mode_int")).or_else(|| mode_of(value["mode"].as_str()?))
}

pub fn read_map(map: &Value, set: &Value) -> Option<OsuMap> {
    let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
    Some(OsuMap {
        id: map["id"].as_i64()?,
        set_id: map["beatmapset_id"].as_i64().or_else(|| set["id"].as_i64()),
        md5: Some(text(&map["checksum"])).filter(|md5| !md5.is_empty()),
        mode: mode_in(map),
        version: text(&map["version"]),
        sr: map["difficulty_rating"].as_f64(),
        length: map["total_length"].as_f64().map(|seconds| seconds * 1000.0),
        title: text(&set["title"]),
        title_unicode: text(&set["title_unicode"]),
        artist: text(&set["artist"]),
        artist_unicode: text(&set["artist_unicode"]),
        creator: text(&set["creator"]),
    })
}

/// A score and its difficulty, if that comes with it. `mode` is for scores that don't say theirs. Those from before
/// lazer look a bit different.
pub fn read_score(score: &Value, mode: i64, best_pos: Option<i64>) -> Option<(OsuScore, Option<OsuMap>)> {
    let map = read_map(&score["beatmap"], &score["beatmapset"]);
    let rank = rank_of(score["rank"].as_str().unwrap_or_default());
    let number = |name: &str| score[name].as_i64();
    let mods = list(&score["mods"]).iter().filter_map(|one| match one {
        Value::String(acronym) => Some(json!({ "acronym": acronym })),
        _ => one["acronym"].is_string().then(|| one.clone()),
    });
    let read = OsuScore {
        id: number("id")?,
        legacy_id: number("legacy_score_id").filter(|id| *id > 0),
        beatmap_id: number("beatmap_id").or(map.as_ref().map(|map| map.id))?,
        mode: mode_in(score).unwrap_or(mode),
        date: ["ended_at", "created_at"].iter().find_map(|name| score[*name].as_str()).and_then(dates::read)?,
        passed: score["passed"].as_bool().unwrap_or(rank >= 0),
        rank,
        total_score: number("total_score").or_else(|| number("score")).unwrap_or_default(),
        accuracy: score["accuracy"].as_f64().unwrap_or_default(),
        max_combo: number("max_combo").unwrap_or_default(),
        pp: score["pp"].as_f64(),
        mods: Value::Array(mods.collect()).to_string(),
        statistics: Some(&score["statistics"]).filter(|counts| counts.is_object()).map_or_else(|| "{}".into(), Value::to_string),
        best_pos,
    };
    Some((read, map))
}

/// The acronyms in a score's mods, and how fast they make it if that's not as fast as ever.
pub fn mods_of(json: &str) -> (Vec<String>, Option<f64>) {
    let mods: Vec<Value> = serde_json::from_str(json).unwrap_or_default();
    let mut rate = 1.0;
    let mut acronyms = Vec::new();
    for one in &mods {
        let Some(acronym) = one.as_str().or_else(|| one["acronym"].as_str()) else { continue };
        let usual = match acronym {
            "DT" | "NC" => Some(1.5),
            "HT" | "DC" => Some(0.75),
            _ => None,
        };
        if let Some(usual) = usual {
            rate = one["settings"]["speed_change"].as_f64().unwrap_or(usual);
        }
        acronyms.push(acronym.to_string());
    }
    (acronyms, Some(rate).filter(|rate| (rate - 1.0).abs() > 1e-6))
}

/// How many of each judgement. Those there were none of are left out, but not a slider's: no ticks and ends hit
/// means they were missed, and nothing about them means that nobody knows.
pub fn hits_of(json: &str) -> Map<String, Value> {
    const SHOWN: [&str; 11] =
        ["perfect", "great", "good", "ok", "meh", "miss", "large_tick_hit", "large_tick_miss", "small_tick_hit", "small_tick_miss", "slider_tail_hit"];
    let counts: Value = serde_json::from_str(json).unwrap_or_default();
    let count = |name: &'static str| {
        let least = i64::from(!matches!(name, "large_tick_hit" | "slider_tail_hit"));
        counts[name].as_i64().filter(|count| *count >= least).map(|count| (name.to_string(), count.into()))
    };
    SHOWN.into_iter().filter_map(count).collect()
}

// ── asking for everything ──────────────────────────────────────────────────

/// osu! gives a hundred at a time, and has two hundred best scores of everyone.
const PAGE: usize = 100;
pub const BEST: usize = 200;

/// Goes through a list of osu!'s until its end, or until there are `most`. `each` also gets where something is in
/// the list, from 0.
pub fn all_of(osu: &Endpoints, token: &str, path: &str, most: usize, mut each: impl FnMut(usize, &Value)) -> Result<usize> {
    let and = if path.contains('?') { '&' } else { '?' };
    let mut so_far = 0;
    loop {
        let page = patiently(|| api_get(osu, token, &format!("{path}{and}limit={PAGE}&offset={so_far}")))?;
        let page = list(&page);
        page.iter().enumerate().for_each(|(at, one)| each(so_far + at, one));
        so_far += page.len();
        if page.len() < PAGE || so_far >= most {
            return Ok(so_far);
        }
    }
}

/// What osu! told about a player.
#[derive(Debug, Default)]
pub struct Fetched {
    pub user_id: i64,
    pub scores: BTreeMap<i64, OsuScore>,
    pub maps: HashMap<i64, OsuMap>,
    /// difficulties with how often they were played, the most played one first
    pub playcounts: Vec<(i64, i64)>,
    /// their numbers in each mode, by its name
    pub stats: Map<String, Value>,
    /// the modes they've played
    pub modes: Vec<i64>,
}

impl Fetched {
    fn add(&mut self, score: &Value, mode: i64, best_pos: Option<i64>) {
        let Some((score, map)) = read_score(score, mode, best_pos) else { return };
        self.maps.extend(map.map(|map| (map.id, map)));
        // the best ones come first, and the latest ones can be among them
        self.scores.entry(score.id).or_insert(score);
    }
}

/// Everything about a player. Of their latest plays osu! has those of a day, failed ones as well.
pub fn fetch(osu: &Endpoints, token: &str, account: &Account) -> Result<Fetched> {
    let id = account.id;
    let mut fetched = Fetched { user_id: id as i64, ..Fetched::default() };
    let mut modes: Vec<_> = (0..).zip(RULESETS).collect();
    modes.sort_by_key(|(_, name)| account.mode.as_deref() != Some(name));
    for (mode, name) in modes {
        let numbers = numbers_of(&patiently(|| api_get(osu, token, &format!("users/{id}/{name}")))?);
        let played = numbers["playCount"].as_i64() > Some(0);
        fetched.stats.insert(name.into(), numbers);
        if played {
            fetched.modes.push(mode);
            all_of(osu, token, &format!("users/{id}/scores/best?mode={name}"), BEST, |at, score| fetched.add(score, mode, Some(at as i64 + 1)))?;
            all_of(osu, token, &format!("users/{id}/scores/recent?mode={name}&include_fails=1"), PAGE, |_, score| fetched.add(score, mode, None))?;
        }
    }
    all_of(osu, token, &format!("users/{id}/beatmapsets/most_played"), PAGE, |_, played| {
        let Some(map) = played["beatmap_id"].as_i64() else { return };
        fetched.playcounts.push((map, played["count"].as_i64().unwrap_or_default()));
        if let Some(about) = read_map(&played["beatmap"], &played["beatmapset"]) {
            // with a score there's more about it
            fetched.maps.entry(about.id).or_insert(about);
        }
    })?;
    Ok(fetched)
}

/// The numbers of a player that the history shows.
fn numbers_of(user: &Value) -> Value {
    let numbers = &user["statistics"];
    let months = list(&user["monthly_playcounts"]).iter().map(|month| json!([month["start_date"], month["count"]]));
    json!({
        "pp": numbers["pp"],
        "rank": numbers["global_rank"],
        "countryRank": numbers["country_rank"],
        "accuracy": numbers["hit_accuracy"].as_f64().map(|percent| percent / 100.0),
        "playCount": numbers["play_count"],
        // seconds
        "playTime": numbers["play_time"],
        "maxCombo": numbers["maximum_combo"],
        "grades": numbers["grade_counts"],
        // of the last 90 days, 0 for one without a rank
        "rankHistory": user["rank_history"]["data"],
        // these are of all modes
        "monthlyPlays": months.collect::<Vec<_>>(),
    })
}

/// All that osu! has of the player on one difficulty, in these modes.
pub fn fetch_map(osu: &Endpoints, token: &str, user_id: u64, beatmap_id: i64, modes: &[i64]) -> Result<Vec<OsuScore>> {
    let mut scores = Vec::new();
    for mode in modes {
        let Some(name) = usize::try_from(*mode).ok().and_then(|at| RULESETS.get(at)) else { continue };
        match api_get(osu, token, &format!("beatmaps/{beatmap_id}/scores/users/{user_id}/all?ruleset={name}")) {
            Ok(found) => scores.extend(list(&found["scores"]).iter().filter_map(|score| read_score(score, *mode, None)).map(|(score, _)| score)),
            Err(error) if error.code() == "osu-not-found" => {}
            Err(error) => return Err(error),
        }
    }
    scores.retain(|score| score.beatmap_id == beatmap_id);
    Ok(scores)
}

// ── keeping it ─────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummary {
    /// how many scores are new, and how many there are now
    pub added: usize,
    pub total: i64,
    /// ms since 1970
    pub at: i64,
}

/// Keeps what osu! told. Which scores are the best ones is new each time.
pub fn store(db: &mut Connection, fetched: &Fetched) -> Result<SyncSummary> {
    let change = db.transaction()?;
    set_user(&change, fetched.user_id)?;
    for mode in &fetched.modes {
        change.execute("UPDATE osu_scores SET best_pos = NULL WHERE mode = ?1", [mode])?;
    }
    keep_maps(&change, fetched.maps.values())?;
    let added = keep_scores(&change, fetched.user_id, fetched.scores.values())?;
    change.execute("DELETE FROM osu_playcounts", [])?;
    let mut played = db::Rows::into(&change, "IGNORE", "osu_playcounts", &["beatmap_id", "count", "position"])?;
    for (position, (map, count)) in (1_i64..).zip(&fetched.playcounts) {
        played.put(params![map, count, position])?;
    }
    drop(played);
    let at = now_ms();
    db::set_meta(&change, "osu.stats", &serde_json::to_string(&fetched.stats)?)?;
    db::set_meta(&change, "osu.lastSync", &at.to_string())?;
    let total = change.query_row("SELECT count(*) FROM osu_scores", [], |row| row.get(0))?;
    change.commit()?;
    Ok(SyncSummary { added, total, at })
}

/// Keeps the scores on one difficulty, and says how many were new.
pub fn store_map(db: &mut Connection, user_id: i64, scores: &[OsuScore]) -> Result<usize> {
    let change = db.transaction()?;
    set_user(&change, user_id)?;
    let added = keep_scores(&change, user_id, scores)?;
    change.commit()?;
    Ok(added)
}

/// What to do with a row that's there: all of these are as they come now, but where nothing comes the old
/// value stays.
fn update(columns: &[&str]) -> String {
    let set = |column: &&str| format!("{column} = coalesce(nullif(excluded.{column}, ''), {column})");
    format!("ON CONFLICT (id) DO UPDATE SET {}", columns.iter().map(set).collect::<Vec<_>>().join(", "))
}

fn keep_scores<'s>(db: &Connection, user_id: i64, scores: impl IntoIterator<Item = &'s OsuScore>) -> Result<usize> {
    let count = || db.query_row("SELECT count(*) FROM osu_scores", [], |row| row.get::<_, i64>(0));
    let before = count()?;
    let change = update(&["total_score", "accuracy", "max_combo", "rank", "pp", "passed", "mods", "statistics", "legacy_id", "best_pos"]);
    let mut keep = db.prepare(&format!(
        "INSERT INTO osu_scores (id, legacy_id, user_id, beatmap_id, mode, date, passed, rank, total_score, accuracy, max_combo, pp, mods, statistics, best_pos)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) {change}"
    ))?;
    for OsuScore { id, legacy_id, beatmap_id, mode, date, passed, rank, total_score, accuracy, max_combo, pp, mods, statistics, best_pos } in scores {
        keep.execute(params![id, legacy_id, user_id, beatmap_id, mode, date, passed, rank, total_score, accuracy, max_combo, pp, mods, statistics, best_pos])?;
    }
    Ok((count()? - before) as usize)
}

fn keep_maps<'m>(db: &Connection, maps: impl IntoIterator<Item = &'m OsuMap>) -> Result<()> {
    const COLUMNS: [&str; 11] = ["set_id", "md5", "mode", "version", "sr", "length", "title", "title_unicode", "artist", "artist_unicode", "creator"];
    let columns = COLUMNS.join(", ");
    let mut keep = db.prepare(&format!("INSERT INTO osu_beatmaps (id, {columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) {}", update(&COLUMNS)))?;
    for OsuMap { id, set_id, md5, mode, version, sr, length, title, title_unicode, artist, artist_unicode, creator } in maps {
        keep.execute(params![id, set_id, md5, mode, version, sr, length, title, title_unicode, artist, artist_unicode, creator])?;
    }
    Ok(())
}

/// Whose scores these are. Those of someone who was logged in before are forgotten.
pub fn set_user(db: &Connection, user_id: i64) -> Result<()> {
    if user(db)?.is_some_and(|before| before != user_id) {
        clear(db)?;
    }
    db.execute("DELETE FROM osu_scores WHERE user_id <> ?1", [user_id])?;
    db::set_meta(db, "osu.user", &user_id.to_string())
}

pub fn user(db: &Connection) -> Result<Option<i64>> {
    Ok(db::get_meta(db, "osu.user")?.and_then(|id| id.parse().ok()))
}

pub fn last_sync(db: &Connection) -> Result<Option<i64>> {
    Ok(db::get_meta(db, "osu.lastSync")?.and_then(|at| at.parse().ok()))
}

/// Forgets everything of osu!'s.
pub fn clear(db: &Connection) -> Result<()> {
    let tables = ["osu_scores", "osu_beatmaps", "osu_playcounts", "meta WHERE key LIKE 'osu.%'"];
    Ok(db.execute_batch(&tables.map(|table| format!("DELETE FROM {table};")).concat())?)
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::test_http::mock;

    #[test]
    fn letters_mods_and_judgements() {
        assert_eq!(["F", "D", "A", "S", "SH", "X", "SS", "XH", "SSH", "?"].map(rank_of), [-1, 0, 3, 4, 5, 6, 6, 7, 7, -1]);
        assert_eq!(["osu", "mania", "x"].map(mode_of), [Some(0), Some(3), None]);
        for (json, mods, rate) in [
            ("", "", None),
            (r#"[{"acronym":"HD"},{"acronym":"DT"}]"#, "HD DT", Some(1.5)),
            (r#"[{"acronym":"HT","settings":{"speed_change":0.9}}]"#, "HT", Some(0.9)),
            (r#"[{"acronym":"DT","settings":{"speed_change":1.0}}]"#, "DT", None),
            (r#"["NC","HR",3]"#, "NC HR", Some(1.5)),
        ] {
            assert_eq!(mods_of(json), (mods.split_whitespace().map(String::from).collect(), rate), "{json}");
        }
        for (json, hits) in [
            (r#"{"great":305,"ok":0,"miss":76,"ignore_hit":3,"perfect":396}"#, json!({ "perfect": 396, "great": 305, "miss": 76 })),
            (r#"{"slider_tail_hit":0,"large_tick_hit":0,"ok":0}"#, json!({ "slider_tail_hit": 0, "large_tick_hit": 0 })),
            ("", json!({})),
        ] {
            assert_eq!(Value::Object(hits_of(json)), hits, "{json}");
        }
    }

    pub fn a_score(id: i64, map: i64) -> Value {
        json!({
            "id": id, "beatmap_id": map, "ruleset_id": 3, "ended_at": "2024-05-29T12:34:56Z", "passed": true, "rank": "S", "legacy_score_id": null,
            "total_score": 912_345, "accuracy": 0.9712, "max_combo": 801, "pp": 123.4, "statistics": { "perfect": 900, "miss": 2 },
            "mods": [{ "acronym": "DT", "settings": { "speed_change": 1.2 } }],
            "beatmap": { "id": map, "beatmapset_id": map / 10, "checksum": format!("md5-{map}"), "mode": "mania", "version": "Insane", "difficulty_rating": 4.56, "total_length": 95 },
            "beatmapset": { "id": map / 10, "title": "Song", "title_unicode": "曲", "artist": "Artist", "artist_unicode": "Artist", "creator": "Mapper" },
        })
    }

    #[test]
    fn scores() {
        let (score, map) = read_score(&a_score(7, 50), 0, Some(1)).unwrap();
        assert_eq!((score.id, score.beatmap_id, score.mode, score.rank, score.best_pos, score.legacy_id), (7, 50, 3, 4, Some(1), None));
        assert_eq!((score.date, score.mods.as_str()), (1_716_986_096_000, r#"[{"acronym":"DT","settings":{"speed_change":1.2}}]"#));
        let map = map.unwrap();
        assert_eq!((map.id, map.set_id, map.md5.as_deref(), map.mode, map.length), (50, Some(5), Some("md5-50"), Some(3), Some(95_000.0)));
        assert_eq!((map.title.as_str(), map.title_unicode.as_str()), ("Song", "曲"));

        // one from before lazer, and what isn't a score
        let old = json!({ "id": 8, "beatmap": { "id": 51 }, "score": 1000, "rank": "F", "mods": ["HD"], "created_at": "2020-01-01T00:00:00+00:00" });
        let (score, _) = read_score(&old, 1, None).unwrap();
        assert_eq!((score.mode, score.total_score, score.passed, score.rank), (1, 1000, false, -1));
        assert_eq!((score.mods.as_str(), score.statistics.as_str()), (r#"[{"acronym":"HD"}]"#, "{}"));
        assert_eq!(read_score(&json!({ "beatmap_id": 1, "ended_at": "2020-01-01T00:00:00Z" }), 0, None), None);
        assert_eq!(read_score(&json!({ "id": 1, "beatmap_id": 1 }), 0, None), None);
    }

    #[test]
    fn everything_from_osu() {
        let asked = Arc::new(Mutex::new(Vec::new()));
        let log = asked.clone();
        let osu = mock(Box::new(move |_, address, token, _| {
            if token != "Bearer t" {
                return (401, String::new());
            }
            log.lock().unwrap().push(address.to_string());
            let (path, query) = address.strip_prefix("/api/v2/").unwrap().split_once('?').unwrap_or((address.strip_prefix("/api/v2/").unwrap(), ""));
            let answer = match path {
                "users/2/mania" => json!({
                    "statistics": { "play_count": 10, "pp": 500.5, "hit_accuracy": 97.5 },
                    "rank_history": { "data": [9, 8, 7] }, "monthly_playcounts": [{ "start_date": "2026-07-01", "count": 939 }],
                }),
                "users/2/osu" | "users/2/taiko" | "users/2/fruits" => json!({ "statistics": { "play_count": 0 } }),
                "users/2/scores/best" if query.contains("offset=0") => (0..100).map(|n| a_score(100 + n, 1000 + n)).collect(),
                "users/2/scores/best" => json!([a_score(200, 2000)]),
                "users/2/scores/recent" => json!([a_score(100, 1000), a_score(300, 3000)]),
                "users/2/beatmapsets/most_played" => json!([
                    { "beatmap_id": 1000, "count": 30, "beatmap": { "id": 1000, "version": "V" }, "beatmapset": { "title": "T" } },
                    { "beatmap_id": 4000, "count": 2, "beatmap": { "id": 4000 }, "beatmapset": { "id": 400, "title": "U" } },
                ]),
                "beatmaps/1000/scores/users/2/all" => json!({ "scores": [a_score(100, 1000), a_score(500, 1000), a_score(501, 1001)] }),
                _ => return (404, String::new()),
            };
            (200, answer.to_string())
        }));
        let osu = Endpoints { site: String::new(), osu };
        let account = Account { id: 2, username: "Me".into(), mode: Some("mania".into()), avatar: None, country: None, rank: None, country_rank: None, pp: None };
        let fetched = fetch(&osu, "t", &account).unwrap();
        // what they play most comes first, and what they don't play isn't asked about
        let asked = asked.lock().unwrap().clone();
        assert!(asked[0].starts_with("/api/v2/users/2/mania") && !asked.iter().any(|address| address.contains("mode=osu")), "{asked:?}");
        assert_eq!((fetched.modes.as_slice(), fetched.scores.len()), ([3].as_slice(), 102));
        assert_eq!([100, 200, 300].map(|id| fetched.scores[&id].best_pos), [Some(1), Some(101), None]);
        assert_eq!(fetched.playcounts, [(1000, 30), (4000, 2)]);
        assert_eq!((fetched.maps[&1000].md5.as_deref(), fetched.maps[&4000].title.as_str()), (Some("md5-1000"), "U"));
        let numbers = &fetched.stats["mania"];
        assert_eq!([&numbers["accuracy"], &numbers["rankHistory"], &numbers["monthlyPlays"]], [&json!(0.975), &json!([9, 8, 7]), &json!([["2026-07-01", 939]])]);
        assert_eq!((&fetched.stats["osu"]["playCount"], &fetched.stats["osu"]["monthlyPlays"]), (&json!(0), &json!([])));

        let on_map = |map: i64| fetch_map(&osu, "t", 2, map, &[3, -1, 7]).unwrap().iter().map(|score| score.id).collect::<Vec<_>>();
        assert_eq!([on_map(1000), on_map(9)], [vec![100, 500], vec![]]);
        assert_eq!(fetch(&osu, "old", &account).unwrap_err().code(), "osu-logged-out");
    }

    #[test]
    fn kept() {
        let mut db = db::open(":memory:".as_ref()).unwrap();
        let score = |id: i64, best_pos| read_score(&a_score(id, id * 10), 3, best_pos).unwrap();
        let some = |scores: Vec<(OsuScore, Option<OsuMap>)>| Fetched {
            user_id: 2,
            modes: vec![3],
            maps: scores.iter().filter_map(|(_, map)| Some((map.as_ref()?.id, map.clone()?))).collect(),
            scores: scores.into_iter().map(|(score, _)| (score.id, score)).collect(),
            playcounts: vec![(70, 40), (70, 2)],
            ..Fetched::default()
        };
        let best = |db: &Connection| {
            let mut all = db.prepare("SELECT id, best_pos, pp FROM osu_scores ORDER BY id").unwrap();
            let all = all.query_map([], |row| row.try_into()).unwrap().collect::<rusqlite::Result<Vec<(i64, Option<i64>, Option<f64>)>>>();
            all.unwrap()
        };
        let first = store(&mut db, &some(vec![score(7, Some(1)), score(8, Some(2)), score(9, None)])).unwrap();
        assert_eq!((first.added, first.total, last_sync(&db).unwrap()), (3, 3, Some(first.at)));
        // one that's better now, and one that osu! says less about
        let (mut less, _) = score(9, Some(1));
        less.pp = None;
        let again = store(&mut db, &some(vec![(less, Some(OsuMap { id: 90, sr: Some(5.0), ..OsuMap::default() }))])).unwrap();
        assert_eq!((again.added, again.total), (0, 3));
        assert_eq!(best(&db), [(7, None, Some(123.4)), (8, None, Some(123.4)), (9, Some(1), Some(123.4))]);
        let map: (String, String, f64) = db.query_row("SELECT md5, title, sr FROM osu_beatmaps WHERE id = 90", [], |row| row.try_into()).unwrap();
        assert_eq!(map, ("md5-90".into(), "Song".into(), 5.0));
        // a single difficulty doesn't say which ones are the best
        assert_eq!(store_map(&mut db, 2, &[score(9, None).0, score(10, None).0]).unwrap(), 1);
        assert_eq!(best(&db)[2..], [(9, Some(1), Some(123.4)), (10, None, Some(123.4))]);

        set_user(&db, 5).unwrap();
        assert!(best(&db).is_empty() && last_sync(&db).unwrap().is_none() && user(&db).unwrap() == Some(5));
        clear(&db).unwrap();
        assert_eq!(user(&db).unwrap(), None);
    }
}
