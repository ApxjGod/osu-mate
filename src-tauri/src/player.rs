//! Somebody else's plays, to see their skills beside one's own. osu! says what they've played, and the charts come
//! from the library or the mirrors. From there on it's done as for one's own plays.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::Connection;
use serde::Serialize;
use serde_json::{json, Value};

use crate::error::{Error, Result};
use crate::kept_charts::KeptCharts;
use crate::osu_auth::{api_get, patiently, Endpoints};
use crate::osu_scores::{hits_of, list, mode_of, mods_of, read_map, read_score, OsuMap, OsuScore, RULESETS};
use crate::osu_std::{self, Asked, Pass};
use crate::paths::Files;
use crate::worth::{self, Worth};
use crate::{analysis, beatmap, chart, charts, local_http, msd, parallel, stars, vibro};

/// Charts from the mirrors at the same time. There are three of those.
pub const AT_ONCE: usize = 3;

/// How far it is, for the window.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Progress {
    /// "player", "scores" or "charts"
    pub stage: &'static str,
    pub done: usize,
    /// 0 if nobody knows
    pub total: usize,
}

pub fn unless_cancelled(cancel: &AtomicBool) -> Result<()> {
    if cancel.load(Ordering::Relaxed) { Err(Error::known("cancelled", "Cancelled")) } else { Ok(()) }
}

// ── what osu! knows ────────────────────────────────────────────────────────

/// A player with the scores in one mode that osu! has.
#[derive(Default)]
pub struct Found {
    user: Value,
    mode: i64,
    scores: Vec<OsuScore>,
    maps: HashMap<i64, OsuMap>,
}

impl Found {
    fn add(&mut self, score: &Value, place: Option<i64>) {
        let Some((score, map)) = read_score(score, self.mode, place) else { return };
        let converted = map.as_ref().and_then(|map| map.mode).is_some_and(|mode| mode != self.mode);
        if score.mode != self.mode || converted || self.scores.iter().any(|other| other.id == score.id) {
            return;
        }
        self.maps.extend(map.map(|map| (map.id, map)));
        self.scores.push(score);
    }

    fn about(&self) -> Value {
        let (user, numbers) = (&self.user, &self.user["statistics"]);
        without_nulls(json!({
            "id": user["id"], "name": user["username"], "avatar": user["avatar_url"], "country": user["country_code"],
            "rank": numbers["global_rank"], "countryRank": numbers["country_rank"], "pp": numbers["pp"], "playCount": numbers["play_count"],
            "accuracy": numbers["hit_accuracy"].as_f64().map(|percent| percent / 100.0),
        }))
    }
}

/// The window takes what isn't there as not known.
fn without_nulls(mut value: Value) -> Value {
    if let Some(fields) = value.as_object_mut() {
        fields.retain(|_, field| !field.is_null());
    }
    value
}

/// Asks osu! for one thing after the other, with a bit of time in between.
struct Asking<'a, T> {
    osu: &'a Endpoints,
    token: &'a str,
    cancel: &'a AtomicBool,
    asked: usize,
    /// about how many times in all
    planned: usize,
    tell: T,
}

impl<T: FnMut(Progress)> Asking<'_, T> {
    fn get(&mut self, path: &str) -> Result<Value> {
        const PAUSE: Duration = Duration::from_millis(if cfg!(test) { 0 } else { 350 });
        if self.asked > 0 {
            std::thread::sleep(PAUSE);
        }
        unless_cancelled(self.cancel)?;
        let answer = patiently(|| api_get(self.osu, self.token, path));
        self.asked += 1;
        (self.tell)(Progress { stage: "scores", done: self.asked, total: self.planned.max(self.asked) });
        answer
    }

    /// Up to so many pages of a list. `each` can say that it's enough.
    fn pages(&mut self, path: &str, most: usize, mut each: impl FnMut(usize, &Value) -> bool) -> Result<()> {
        const PAGE: usize = 100;
        for page in 0..most {
            let found = self.get(&format!("{path}limit={PAGE}&offset={}", page * PAGE))?;
            let found = list(&found);
            let go_on = found.iter().enumerate().all(|(at, one)| each(page * PAGE + at, one));
            if !go_on || found.len() < PAGE {
                self.planned -= most - page - 1;
                break;
            }
        }
        Ok(())
    }
}

/// Their best plays, first places and last passes, and the best on what they've played most.
pub fn fetch(osu: &Endpoints, token: &str, name: &str, mode: i64, cancel: &AtomicBool, mut tell: impl FnMut(Progress)) -> Result<Found> {
    const BEST_PAGES: usize = 2;
    const MOST_PLAYED_PAGES: usize = 3;
    /// osu! has to be asked for each of them
    const MOST_PLAYED: usize = 60;

    let nobody = |message: String| Error::known("player-not-found", message);
    let name = name.trim();
    if name.is_empty() {
        return Err(nobody("Type a player's name.".into()));
    }
    tell(Progress { stage: "player", done: 0, total: 0 });
    let mut osu = Asking { osu, token, cancel, asked: 0, planned: 3 + BEST_PAGES + MOST_PLAYED_PAGES, tell };
    let ruleset = RULESETS[mode as usize];
    let user = match osu.get(&format!("users/{}/{ruleset}?key=username", local_http::encoded(name))) {
        Err(error) if error.code() != "osu-not-found" => return Err(error),
        answer => answer.ok().filter(|user| user["id"].is_i64()).ok_or_else(|| nobody(format!("osu! has no player called {name}.")))?,
    };
    let id = user["id"].clone();
    let mut found = Found { user, mode, ..Found::default() };

    let scores = |of: &str| format!("users/{id}/scores/{of}?mode={ruleset}&include_fails=0&");
    osu.pages(&scores("best"), BEST_PAGES, |at, score| {
        found.add(score, Some(at as i64 + 1));
        true
    })?;
    for others in ["firsts", "recent"] {
        osu.pages(&scores(others), 1, |_, score| {
            found.add(score, None);
            true
        })?;
    }

    let known: HashSet<i64> = found.scores.iter().map(|score| score.beatmap_id).collect();
    let mut more = Vec::new();
    osu.pages(&format!("users/{id}/beatmapsets/most_played?"), MOST_PLAYED_PAGES, |_, played| {
        let map = &played["beatmap"];
        let its = map["mode_int"].as_i64().or_else(|| mode_of(map["mode"].as_str()?));
        if let Some(map) = read_map(map, &played["beatmapset"]).filter(|map| its == Some(mode) && !known.contains(&map.id)) {
            more.push(map.id);
            found.maps.insert(map.id, map);
        }
        more.len() < MOST_PLAYED
    })?;
    osu.planned += more.len();
    for map in more {
        match osu.get(&format!("beatmaps/{map}/scores/users/{id}?mode={ruleset}")) {
            Ok(best) => found.add(&best["score"], None),
            // it was never passed, or osu! keeps no scores there
            Err(error) if error.code() == "osu-not-found" => {}
            Err(error) => return Err(error),
        }
    }
    Ok(found)
}

// ── their charts ───────────────────────────────────────────────────────────

/// Where charts can come from.
pub struct Sources<'a> {
    pub files: &'a Files,
    pub kept: KeptCharts,
}

/// A difficulty that someone played.
struct Played<'f> {
    beatmap: i64,
    map: Option<&'f OsuMap>,
    /// the same one in the library: its id and the key of its file
    own: Option<(String, String)>,
    scores: Vec<&'f OsuScore>,
}

impl Played<'_> {
    fn md5(&self) -> Option<&str> {
        self.map?.md5.as_deref()
    }
    fn text(&self, sources: &Sources, nth: usize) -> Option<String> {
        let own = self.own.as_ref().and_then(|(_, key)| charts::read(sources.files, key).ok());
        own.or_else(|| sources.kept.get(self.beatmap, self.md5(), nth))
    }
    fn id(&self) -> String {
        format!("o{}", self.beatmap)
    }
}

fn played<'f>(db: &Connection, found: &'f Found) -> Result<Vec<Played<'f>>> {
    let mut by_md5 = HashMap::new();
    let mut by_number = HashMap::new();
    // of the same one twice, lazer's is taken
    let mut library = db.prepare(
        "SELECT m.id, m.hash, m.md5, m.online_id FROM maps m JOIN sets s ON s.id = m.set_id
         WHERE m.ruleset_id = ?1 AND m.hash IS NOT NULL ORDER BY s.source <> 'stable'",
    )?;
    let mut library = library.query([found.mode])?;
    while let Some(row) = library.next()? {
        let own: (String, String) = (row.get(0)?, row.get(1)?);
        if let Some(md5) = row.get::<_, Option<String>>(2)? {
            by_md5.insert(md5, own.clone());
        }
        if let Some(number) = row.get::<_, Option<i64>>(3)?.filter(|number| *number > 0) {
            by_number.insert(number, own);
        }
    }
    let mut scores: BTreeMap<i64, Vec<&OsuScore>> = BTreeMap::new();
    for score in &found.scores {
        scores.entry(score.beatmap_id).or_default().push(score);
    }
    let one = |(beatmap, scores)| {
        let map = found.maps.get(&beatmap);
        let same = map.and_then(|map| by_md5.get(map.md5.as_ref()?));
        Played { beatmap, map, own: same.or_else(|| by_number.get(&beatmap)).cloned(), scores }
    };
    Ok(scores.into_iter().map(one).collect())
}

// ── osu!mania ──────────────────────────────────────────────────────────────

/// What the window has to know of an osu!mania chart. The same as for the library's.
fn describe(beatmap: i64, text: &str, map: Option<&OsuMap>, own: Option<&str>) -> Option<(chart::Chart, Value)> {
    let chart = chart::parse(text);
    if chart.mode != 3 || chart.keys == 0 {
        return None;
    }
    let about = beatmap::metadata(text);
    let written = |name: &str| about.get(name).copied().unwrap_or_default().to_string();
    let or_written = |from: fn(&OsuMap) -> &String, name: &str| map.map(from).filter(|text| !text.is_empty()).cloned().unwrap_or_else(|| written(name));
    let some = |text: String| Some(text).filter(|text| !text.is_empty());
    let stars = |rate: f64| f64::from(stars::round2(stars::mania(&chart, rate)));
    let patterns = serde_json::to_string(&analysis::analyse(&chart).patterns).ok()?;
    let msd = msd::all_rates(&chart).map(|rates| rates.iter().map(|msd| msd.to_array()).collect::<Vec<_>>());
    let described = json!({
        "id": format!("o{beatmap}"),
        "beatmapId": beatmap,
        "setId": map.and_then(|map| map.set_id).or_else(|| written("BeatmapSetID").parse().ok().filter(|id| *id > 0)),
        "mode": 3,
        "cs": chart.keys,
        "sr": map.and_then(|map| map.sr).filter(|stars| *stars > 0.0).unwrap_or_else(|| stars(1.0)),
        "srHt": stars(0.75),
        "srDt": stars(1.5),
        "shares": analysis::shares_percent(&patterns),
        "msdRates": msd,
        "notesKey": msd::notes_key(&chart),
        "vibro": Some(vibro::check(&chart, 1.0).code()).filter(|found| *found > 0),
        "version": or_written(|map| &map.version, "Version"),
        "title": or_written(|map| &map.title, "Title"),
        "titleUnicode": some(or_written(|map| &map.title_unicode, "TitleUnicode")),
        "artist": or_written(|map| &map.artist, "Artist"),
        "artistUnicode": some(or_written(|map| &map.artist_unicode, "ArtistUnicode")),
        "creator": or_written(|map| &map.creator, "Creator"),
        "library": own,
    });
    Some((chart, without_nulls(described)))
}

/// A play as the window has them from one's own history. Without a pass there's nothing it could be worth.
fn play(score: &OsuScore, chart: &chart::Chart) -> Value {
    let (mods, rate) = mods_of(&score.mods);
    let passed = score.passed && score.rank >= 0;
    let wife = passed.then(|| worth::wife_of(&hits_of(&score.statistics), chart.od, &mods, false)).flatten();
    let speed = (rate.unwrap_or(1.0) * 100.0).round() as u32;
    let worth = wife.and_then(|wife| worth::of(chart, [(speed, wife)]).next()).unwrap_or(Worth { ssr: None, vibro: 0 });
    without_nulls(json!({
        "id": score.id,
        "source": "osu",
        "map": format!("o{}", score.beatmap_id),
        "beatmapId": score.beatmap_id,
        "mode": score.mode,
        "date": score.date,
        "rank": score.rank,
        "acc": score.accuracy,
        "score": score.total_score,
        "pp": score.pp,
        "combo": score.max_combo,
        "mods": Some(mods).filter(|mods| !mods.is_empty()),
        "rate": rate,
        "failed": (!passed).then_some(true),
        "sr": worth::odd_rate(rate).map(|rate| worth::stars_at(chart, rate)),
        "wife": wife,
        "ssr": worth.ssr,
        "vibro": vibro::Verdict::label(worth.vibro),
        "top": score.best_pos,
    }))
}

/// Someone's plays in osu!mania with their charts. Plays whose chart is nowhere to be found are left out.
pub fn mania(db: &Mutex<Connection>, sources: &Sources, found: &Found, cancel: &AtomicBool, tell: impl Fn(Progress) + Sync) -> Result<Value> {
    let played: Vec<_> = played(&db.lock().unwrap_or_else(|broken| broken.into_inner()), found)?.into_iter().enumerate().collect();
    let done = AtomicUsize::new(0);
    let tell = |done| tell(Progress { stage: "charts", done, total: played.len() });
    tell(0);
    let mut all = parallel::map(&played, AT_ONCE, |(nth, one)| {
        unless_cancelled(cancel).ok()?;
        let text = one.text(sources, *nth);
        let described = text.and_then(|text| describe(one.beatmap, &text, one.map, one.own.as_ref().map(|(id, _)| id.as_str())));
        let with_plays = described.map(|(chart, described)| (*nth, described, one.scores.iter().map(|score| (score.date, play(score, &chart))).collect::<Vec<_>>()));
        tell(done.fetch_add(1, Ordering::Relaxed) + 1);
        with_plays
    });
    unless_cancelled(cancel)?;
    all.sort_by_key(|(nth, ..)| *nth);
    let (charts, plays): (Vec<_>, Vec<_>) = all.into_iter().map(|(_, chart, plays)| (chart, plays)).unzip();
    let mut plays: Vec<_> = plays.into_iter().flatten().collect();
    plays.sort_by_key(|(date, _)| std::cmp::Reverse(*date));
    let plays: Vec<Value> = plays.into_iter().map(|(_, play)| play).collect();
    Ok(json!({ "player": found.about(), "unreadable": played.len() - charts.len(), "charts": charts, "plays": plays }))
}

/// Some of osu!'s difficulties, described like those of a player. Any that no mirror has aren't there.
pub fn rate(kept: &KeptCharts, beatmaps: &[i64]) -> Vec<Value> {
    const MOST: usize = 120;
    let wanted: BTreeSet<i64> = beatmaps.iter().take(MOST).copied().collect();
    let wanted: Vec<_> = wanted.into_iter().enumerate().collect();
    let mut rated = parallel::map(&wanted, AT_ONCE, |(nth, beatmap)| Some((*nth, describe(*beatmap, &kept.get(*beatmap, None, *nth)?, None, None)?.1)));
    rated.sort_by_key(|(nth, _)| *nth);
    rated.into_iter().map(|(_, chart)| chart).collect()
}

// ── osu! ───────────────────────────────────────────────────────────────────

/// Someone's skills in osu! and the plays that show them.
pub fn standard(db: &Mutex<Connection>, sources: &Sources, found: &Found, cancel: &AtomicBool, tell: impl Fn(Progress) + Sync) -> Result<Value> {
    let played = played(&db.lock().unwrap_or_else(|broken| broken.into_inner()), found)?;
    // a chart that's in the library was looked at for one's own skills already
    let file = |one: &Played| one.own.as_ref().map(|(_, key)| key.as_str()).or(one.md5()).map_or_else(|| one.id(), String::from);
    let files: HashMap<String, (usize, &Played)> = played.iter().enumerate().map(|(nth, one)| (file(one), (nth, one))).collect();
    let mut passes = Vec::new();
    let mut plays = Vec::new();
    for one in &played {
        for score in &one.scores {
            let (mods, rate) = mods_of(&score.mods);
            let text = |of: fn(&OsuMap) -> &String| one.map.map(of).cloned().unwrap_or_default();
            plays.push(without_nulls(json!({
                "beatmapId": one.beatmap,
                "setId": one.map.and_then(|map| map.set_id),
                "title": text(|map| &map.title),
                "titleUnicode": text(|map| &map.title_unicode),
                "artist": text(|map| &map.artist),
                "artistUnicode": text(|map| &map.artist_unicode),
                "version": text(|map| &map.version),
                "mods": mods,
                "acc": score.accuracy,
                "date": score.date,
                "library": one.own.as_ref().map(|(id, _)| id),
            })));
            let hits = serde_json::from_str(&score.statistics).unwrap_or_default();
            // a failed one stays in the list, or their places wouldn't fit
            let hits = if score.passed { hits } else { HashMap::new() };
            passes.push(Pass { map: file(one), mods, rate, stable: score.legacy_id.is_some(), hits, date: score.date as f64 });
        }
    }
    let wanted = passes.iter().map(|pass| Asked::new(&pass.map, &pass.mods, pass.rate));
    let read = |file: &str| {
        unless_cancelled(cancel).ok()?;
        let (nth, one) = files.get(file)?;
        one.text(sources, *nth).map(String::into_bytes)
    };
    let charts = osu_std::look_at(db, wanted, read, AT_ONCE, |done, total| tell(Progress { stage: "charts", done, total }));
    unless_cancelled(cancel)?;
    let found_out = osu_std::skills(&passes, &charts, |pass| Some(&pass.map));
    Ok(json!({ "player": found.about(), "skills": found_out.skills, "overall": found_out.overall, "plays": plays }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pools::md5_of;

    const NEVER: AtomicBool = AtomicBool::new(false);

    fn score(id: i64, map: i64, mode: &str, more: Value) -> Value {
        let mut score = json!({
            "id": id, "beatmap_id": map, "ruleset_id": mode_of(mode), "passed": true, "rank": "S", "accuracy": 0.97, "total_score": 900_000, "max_combo": 400,
            "ended_at": format!("2026-10-{:02}T12:00:00Z", id), "mods": [], "statistics": { "perfect": 380, "great": 20 },
            "beatmap": { "id": map, "mode": mode, "checksum": md5_of(&mania_chart(map)), "version": "Hard", "difficulty_rating": 4.5, "beatmapset_id": 77 },
            "beatmapset": { "id": 77, "title": "Song", "artist": "Someone", "creator": "Mapper" },
        });
        score.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        score
    }
    fn mania_chart(map: i64) -> String {
        let notes: String = (0..400).map(|n| format!("{},192,{},1,0,0:0:0:0:\n", 64 + 128 * if n < 200 { [0, 2, 1, 3][n % 4] } else { n / 2 % 4 }, 1000 + n * 125)).collect();
        format!("osu file format v14\n[General]\nMode: 3\n[Metadata]\nTitle:Song {map}\nTitleUnicode:曲\nBeatmapSetID:78\n[Difficulty]\nCircleSize:4\nOverallDifficulty:8\n[TimingPoints]\n0,250,4,1,0,100,1,0\n[HitObjects]\n{notes}")
    }
    /// A folder with kept charts, and a library that's empty.
    fn sources(charts: &[(i64, String)]) -> (Mutex<Connection>, KeptCharts) {
        let folder = std::env::temp_dir().join(format!("osu-mate-player-{}", crate::entry::id()));
        std::fs::create_dir_all(&folder).unwrap();
        for (map, text) in charts {
            std::fs::write(folder.join(format!("{map}-{}.osu", md5_of(text))), text).unwrap();
        }
        (Mutex::new(crate::db::open(":memory:".as_ref()).unwrap()), KeptCharts::at(&folder))
    }
    const NO_FILES: fn() -> Files = || Files { lazer: None, stable: Default::default() };

    #[test]
    fn every_play_once() {
        let asked = std::sync::Arc::new(Mutex::new(Vec::new()));
        let paths = asked.clone();
        let site = crate::test_http::mock(Box::new(move |_, path, login, _| {
            assert_eq!(login, "Bearer t");
            paths.lock().unwrap().push(path.to_string());
            let played = |map: i64, mode: &str| json!({ "beatmap_id": map, "count": 9, "beatmap": { "id": map, "mode": mode }, "beatmapset": { "id": 77 } });
            let answer = match path.split('?').next().unwrap().trim_start_matches("/api/v2/") {
                "users/Some%20One/mania" => json!({ "id": 9, "username": "Some One", "statistics": { "hit_accuracy": 97.5, "global_rank": null } }),
                "users/9/scores/best" => json!([score(1, 100, "mania", json!({})), score(2, 101, "mania", json!({})), score(3, 102, "osu", json!({}))]),
                "users/9/scores/firsts" => json!([score(1, 100, "mania", json!({}))]),
                "users/9/scores/recent" => json!([score(4, 103, "mania", json!({}))]),
                "users/9/beatmapsets/most_played" => json!([played(100, "mania"), played(104, "mania"), played(105, "mania"), played(106, "osu")]),
                "beatmaps/104/scores/users/9" => json!({ "position": 3, "score": score(5, 104, "mania", json!({})) }),
                _ => return (404, "{}".into()),
            };
            (200, answer.to_string())
        }));
        let osu = Endpoints { site: site.clone(), osu: site };
        let mut steps = Vec::new();
        let found = fetch(&osu, "t", " Some One ", 3, &NEVER, |step| steps.push(step)).unwrap();
        assert_eq!(found.scores.iter().map(|score| (score.id, score.best_pos)).collect::<Vec<_>>(), [(1, Some(1)), (2, Some(2)), (4, None), (5, None)]);
        assert_eq!(found.about(), json!({ "id": 9, "name": "Some One", "accuracy": 0.975 }));
        // the user, three lists, the most played and two of those
        assert_eq!(asked.lock().unwrap().len(), 7);
        assert_eq!((steps[0].stage, *steps.last().unwrap()), ("player", Progress { stage: "scores", done: 7, total: 7 }));
        let fails = |name: &str, cancel: bool| fetch(&osu, "t", name, 3, &AtomicBool::new(cancel), |_| {}).err().unwrap().to_string();
        assert_eq!([fails(" ", false), fails("Nobody", false), fails("Some One", true)], ["Type a player's name.", "osu! has no player called Nobody.", "Cancelled"]);
    }

    #[test]
    fn mania_plays() {
        let (db, kept) = sources(&[(100, mania_chart(100)), (101, mania_chart(101))]);
        let mut found = Found { mode: 3, user: json!({ "id": 9, "username": "Some One" }), ..Found::default() };
        let faster = json!([{ "acronym": "DT", "settings": { "speed_change": 1.2 } }]);
        for (id, map, more) in [(1, 100, json!({})), (2, 101, json!({ "mods": faster })), (3, 101, json!({ "passed": false, "rank": "F" }))] {
            found.add(&score(id, map, "mania", more), None);
        }
        let steps = Mutex::new(Vec::new());
        let files = NO_FILES();
        let sources = Sources { files: &files, kept };
        let all = mania(&db, &sources, &found, &NEVER, |step| steps.lock().unwrap().push(step.done)).unwrap();
        steps.lock().unwrap().sort();
        assert_eq!(steps.into_inner().unwrap(), [0, 1, 2]);
        let chart = &all["charts"][0];
        assert_eq!(["id", "title", "titleUnicode", "cs", "sr", "setId", "library"].map(|name| chart[name].clone()), [json!("o100"), json!("Song"), json!("曲"), json!(4), json!(4.5), json!(77), json!(null)]);
        assert!(chart["srHt"].as_f64() < chart["srDt"].as_f64() && chart["msdRates"][0][0].as_f64() > Some(0.0) && chart["shares"][0].as_u64() > Some(0), "{chart}");
        let plays = &all["plays"];
        assert_eq!([0, 1, 2].map(|at| plays[at]["id"].as_i64().unwrap()), [3, 2, 1]);
        assert!(plays[0]["failed"] == true && plays[0]["wife"].is_null() && plays[1]["rate"] == 1.2 && plays[1]["sr"].as_f64() > chart["srHt"].as_f64());
        assert!(plays[2]["sr"].is_null() && plays[2]["mods"].is_null() && plays[2]["ssr"][0].as_f64() > Some(0.0) && plays[2]["ssr"][0].as_f64() < plays[1]["ssr"][0].as_f64());
        assert_eq!(rate(&sources.kept, &[101, 100, 100]).iter().map(|chart| chart["id"].as_str().unwrap()).collect::<Vec<_>>(), ["o100", "o101"]);
        assert_eq!(mania(&db, &sources, &found, &AtomicBool::new(true), |_| {}).unwrap_err().code(), "cancelled");
        assert_eq!(all["unreadable"], 0);
        std::fs::remove_dir_all(sources.kept.folder()).unwrap();
    }

    #[test]
    fn standard_plays() {
        let notes: String = (0..300).map(|n| format!("{},192,{},1,0\n", 100 + 100 * (n % 2), n * 100)).collect();
        let text = format!("osu file format v14\n[Difficulty]\nCircleSize:4\nOverallDifficulty:8\n[TimingPoints]\n0,300,4,1,0,100,1,0\n[HitObjects]\n{notes}");
        let (db, kept) = sources(&[(200, text.clone())]);
        let mut found = Found { user: json!({ "id": 9 }), ..Found::default() };
        let its = json!({ "statistics": { "great": 300 }, "beatmap": { "id": 200, "mode": "osu", "checksum": md5_of(&text) } });
        found.add(&score(1, 200, "osu", its.clone()), None);
        let files = NO_FILES();
        let all = standard(&db, &Sources { files: &files, kept }, &found, &NEVER, |_| {}).unwrap();
        let speed = &all["skills"][6];
        assert_eq!((&speed["id"], &speed["evidence"][0]["play"], &all["plays"][0]["beatmapId"]), (&json!("speed"), &json!(0), &json!(200)));
        assert!(speed["value"].as_f64() > Some(0.0) && all["overall"].as_f64() > Some(0.0), "{all}");
    }
}
