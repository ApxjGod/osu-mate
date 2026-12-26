//! Looks for beatmaps on the mirrors, never on osu!'s own servers.
//!
//! osu.direct is asked first: it can sort, and narrow by keys and stars. If it can't answer,
//! catboy.best is asked, which only knows words, ruleset and one status. Neither is exact: osu.direct
//! takes a set when one difficulty has the keys and another one the stars. So every set is looked
//! through again here, and each of its difficulties says whether it's one that was looked for.

use std::time::Duration;

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use crate::mirrors::{self, Ask};
use crate::error::{Error, Result};

/// Sets asked for at a time.
const PAGE: usize = 50;
const LONGEST_ANSWER: u64 = 64 << 20;
const MANIA: u8 = 3;

// ── what's looked for ──────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Sort {
    /// what fits the words best; without words the newest ranked ones
    #[default]
    Relevance,
    Ranked,
    Plays,
    Favourites,
    /// easiest first
    Stars,
    /// changed last
    Newest,
}

/// Nothing set, nothing listed: anything will do.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    pub text: String,
    pub mode: Option<u8>,
    /// osu!mania's
    pub keys: Vec<u8>,
    pub sr_min: Option<f64>,
    pub sr_max: Option<f64>,
    /// osu!'s numbers, -2 (graveyard) to 4 (loved)
    pub status: Vec<i8>,
    pub sort: Sort,
    /// from 0
    pub page: usize,
}

impl Query {
    /// Key counts, where they mean something: only osu!mania has them.
    fn keys(&self) -> &[u8] {
        if self.mode.unwrap_or(MANIA) == MANIA { &self.keys } else { &[] }
    }

    fn wants(&self, map: &FoundMap) -> bool {
        // the mirrors round to two decimals
        let stars = self.sr_min.unwrap_or(f64::MIN) - 0.005..=self.sr_max.unwrap_or(f64::MAX) + 0.005;
        let keys = self.keys();
        stars.contains(&map.sr) && (keys.is_empty() || map.mode == MANIA && keys.contains(&(map.cs.round() as u8)))
    }
}

// ── what's found ───────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundMap {
    pub id: u32,
    pub mode: u8,
    pub version: String,
    pub sr: f64,
    pub cs: f64,
    pub ar: f64,
    pub od: f64,
    pub bpm: f64,
    /// seconds
    pub length: u32,
    /// notes and long notes in osu!mania; both 0 when the mirror doesn't say
    pub circles: u32,
    pub sliders: u32,
    /// one of those looked for
    pub matches: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundSet {
    pub id: u32,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title_unicode: Option<String>,
    pub artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist_unicode: Option<String>,
    pub creator: String,
    pub status: i8,
    /// unix milliseconds
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ranked: Option<i64>,
    pub plays: u64,
    pub favourites: u64,
    pub video: bool,
    /// the ruleset's, or all; easiest first
    pub maps: Vec<FoundMap>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub sets: Vec<FoundSet>,
    /// there's a next page
    pub more: bool,
    /// who answered
    pub mirror: &'static str,
    /// it can't sort or narrow by itself
    pub plain: bool,
}

// ── the mirrors' answers, in the words of osu!'s API ───────────────────────

/// Anything that isn't what it should be is as good as missing: no mirror is worth losing a set for.
fn lenient<'de, D: Deserializer<'de>, T: serde::de::DeserializeOwned + Default>(from: D) -> std::result::Result<T, D::Error> {
    Ok(serde_json::from_value(Value::deserialize(from)?).unwrap_or_default())
}

#[derive(Deserialize)]
struct RawSet {
    id: u32,
    beatmaps: Vec<Value>,
    #[serde(default)]
    status: Value,
    #[serde(default, deserialize_with = "lenient")]
    title: String,
    #[serde(default, deserialize_with = "lenient")]
    title_unicode: String,
    #[serde(default, deserialize_with = "lenient")]
    artist: String,
    #[serde(default, deserialize_with = "lenient")]
    artist_unicode: String,
    #[serde(default, deserialize_with = "lenient")]
    creator: String,
    #[serde(default, deserialize_with = "lenient")]
    ranked_date: String,
    #[serde(default, deserialize_with = "lenient")]
    play_count: u64,
    #[serde(default, deserialize_with = "lenient")]
    favourite_count: u64,
    #[serde(default, deserialize_with = "lenient")]
    video: bool,
}

#[derive(Deserialize)]
struct RawMap {
    id: u32,
    #[serde(default, deserialize_with = "lenient")]
    mode_int: Option<u8>,
    #[serde(default, deserialize_with = "lenient")]
    mode: String,
    #[serde(default, deserialize_with = "lenient")]
    version: String,
    #[serde(default, deserialize_with = "lenient")]
    difficulty_rating: f64,
    #[serde(default, deserialize_with = "lenient")]
    cs: f64,
    #[serde(default, deserialize_with = "lenient")]
    ar: f64,
    #[serde(default, deserialize_with = "lenient")]
    accuracy: f64,
    #[serde(default, deserialize_with = "lenient")]
    bpm: f64,
    #[serde(default, deserialize_with = "lenient")]
    total_length: u32,
    #[serde(default, deserialize_with = "lenient")]
    count_circles: u32,
    #[serde(default, deserialize_with = "lenient")]
    count_sliders: u32,
}

/// osu!'s number of a status, said as a number or by name.
fn status_number(status: &Value) -> i8 {
    const NAMES: [&str; 7] = ["graveyard", "wip", "pending", "ranked", "approved", "qualified", "loved"];
    let named = status.as_str().and_then(|name| NAMES.iter().position(|n| *n == name)).map(|at| at as i64 - 2);
    named.or(status.as_i64()).unwrap_or(0).clamp(-2, 4) as i8
}

impl RawMap {
    fn read(self) -> Option<FoundMap> {
        let named = u8::try_from(crate::library::ruleset_mode(None, Some(&self.mode))).ok();
        Some(FoundMap {
            id: self.id,
            mode: self.mode_int.or(named)?,
            version: self.version,
            sr: self.difficulty_rating,
            cs: self.cs,
            ar: self.ar,
            od: self.accuracy,
            bpm: self.bpm,
            length: self.total_length,
            circles: self.count_circles,
            sliders: self.count_sliders,
            matches: false,
        })
    }
}

/// The set as it's shown; none if it isn't one that was looked for.
fn look_through(set: Value, query: &Query) -> Option<FoundSet> {
    let raw: RawSet = serde_json::from_value(set).ok()?;
    let status = status_number(&raw.status);
    if !query.status.is_empty() && !query.status.contains(&status) {
        return None;
    }
    let mut maps: Vec<FoundMap> = raw.beatmaps.into_iter().filter_map(|map| serde_json::from_value::<RawMap>(map).ok()?.read()).collect();
    maps.retain(|map| query.mode.is_none_or(|mode| map.mode == mode));
    maps.iter_mut().for_each(|map| map.matches = query.wants(map));
    if !maps.iter().any(|map| map.matches) {
        return None;
    }
    maps.sort_by(|a, b| a.mode.cmp(&b.mode).then(a.sr.total_cmp(&b.sr)));
    let other = |unicode: String, romanised: &str| Some(unicode.trim().to_owned()).filter(|name| !name.is_empty() && name != romanised);
    Some(FoundSet {
        id: raw.id,
        title_unicode: other(raw.title_unicode, &raw.title),
        artist_unicode: other(raw.artist_unicode, &raw.artist),
        title: raw.title,
        artist: raw.artist,
        creator: raw.creator,
        status,
        ranked: crate::dates::read(&raw.ranked_date),
        plays: raw.play_count,
        favourites: raw.favourite_count,
        video: raw.video,
        maps,
    })
}

// ── asking ─────────────────────────────────────────────────────────────────

/// Where the mirrors' searches are.
pub struct Endpoints {
    pub direct: String,
    pub catboy: String,
}

impl Default for Endpoints {
    fn default() -> Self {
        Endpoints { direct: "https://osu.direct/api/v2/search".into(), catboy: "https://catboy.best/api/v2/search".into() }
    }
}

type Parameters = Vec<(&'static str, String)>;

/// The words, then in brackets what osu.direct's index (a Meilisearch) is to narrow by.
fn direct_parameters(query: &Query) -> Parameters {
    let keys = query.keys().iter().map(|keys| format!("beatmaps.cs = {keys}")).collect::<Vec<_>>().join(" OR ");
    let narrow = [
        (!keys.is_empty()).then(|| if query.keys().len() > 1 { format!("({keys})") } else { keys }),
        query.sr_min.map(|stars| format!("beatmaps.difficulty_rating >= {stars}")),
        query.sr_max.map(|stars| format!("beatmaps.difficulty_rating <= {stars}")),
    ];
    let narrow = narrow.into_iter().flatten().collect::<Vec<_>>().join(" AND ");
    let words = query.text.trim();
    let mut parameters = vec![("q", if narrow.is_empty() { words.to_owned() } else { format!("{words} [{narrow}]").trim_start().to_owned() }), ("amount", PAGE.to_string())];
    if !query.status.is_empty() {
        parameters.push(("status", query.status.iter().map(i8::to_string).collect::<Vec<_>>().join(",")));
    }
    let sort = match query.sort {
        Sort::Relevance if !words.is_empty() => None,
        Sort::Relevance | Sort::Ranked => Some("ranked_date:desc"),
        Sort::Plays => Some("play_count:desc"),
        Sort::Favourites => Some("favourite_count:desc"),
        Sort::Stars => Some("beatmaps.difficulty_rating:asc"),
        Sort::Newest => Some("last_updated:desc"),
    };
    parameters.extend(sort.map(|by| ("sort", by.to_owned())));
    parameters
}

fn catboy_parameters(query: &Query) -> Parameters {
    let mut parameters = vec![("query", query.text.trim().to_owned()), ("limit", PAGE.to_string())];
    // more than one at a time it doesn't take
    if let [status] = query.status[..] {
        parameters.push(("status", status.to_string()));
    }
    parameters
}

/// What a mirror answers with, or why it doesn't. Its limits are the same ones downloads keep to.
fn ask<T: serde::de::DeserializeOwned>(agent: &ureq::Agent, mirror: &'static str, url: &str, parameters: Parameters) -> std::result::Result<T, String> {
    if !mirrors::book(mirror, Ask::Question, Duration::from_secs(5)) {
        return Err("resting after too many requests".into());
    }
    let mut answer = agent.get(url).query_pairs(parameters).call().map_err(|e| e.to_string())?;
    mirrors::heed(mirror, &answer);
    if answer.status() != 200 {
        return Err(format!("HTTP {}", answer.status().as_u16()));
    }
    let text = answer.body_mut().with_config().limit(LONGEST_ANSWER).read_to_string().map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|_| "answered something else".into())
}

pub fn search(at: &Endpoints, query: &Query) -> Result<Page> {
    crate::online::ensure()?;
    let agent = mirrors::agent(Duration::from_secs(20));
    let mut why = Vec::new();
    for (mirror, url, mut parameters, plain) in [("osu.direct", &at.direct, direct_parameters(query), false), ("catboy.best", &at.catboy, catboy_parameters(query), true)] {
        parameters.push(("offset", query.page.saturating_mul(PAGE).to_string()));
        parameters.extend(query.mode.map(|mode| ("mode", mode.to_string())));
        match ask::<Vec<Value>>(&agent, mirror, url, parameters) {
            Ok(sets) => return Ok(Page { more: sets.len() >= PAGE, sets: sets.into_iter().filter_map(|set| look_through(set, query)).collect(), mirror, plain }),
            Err(reason) => why.push(format!("{mirror} {reason}")),
        }
    }
    Err(Error::known("search-failed", {
        let reasons = why.join(", ");
        format!("The mirrors couldn't search right now ({reasons})")
    }))
}

/// One set with all its difficulties, by its number.
pub fn one(at: &Endpoints, set: u32) -> Result<FoundSet> {
    crate::online::ensure()?;
    let agent = mirrors::agent(Duration::from_secs(12));
    let mut why = Vec::new();
    for (mirror, url) in [("osu.direct", &at.direct), ("catboy.best", &at.catboy)] {
        let url = format!("{}/s/{set}", url.trim_end_matches("/search"));
        match ask::<Value>(&agent, mirror, &url, Vec::new()) {
            Ok(answer) => match look_through(answer, &Query::default()) {
                Some(found) => return Ok(found),
                None => why.push(format!("{mirror} answered something else")),
            },
            Err(reason) => why.push(format!("{mirror} {reason}")),
        }
    }
    Err(Error::known("search-failed", {
        let reasons = why.join(", ");
        format!("The mirrors couldn't search right now ({reasons})")
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_http::mock;
    use serde_json::json;
    use std::sync::{Arc, Mutex};

    fn set(id: u32, status: impl Into<Value>, maps: &[(u32, u8, f64, f64)]) -> Value {
        let maps: Vec<Value> = maps.iter().map(|(id, mode, cs, sr)| json!({ "id": id, "mode_int": mode, "cs": cs, "difficulty_rating": sr })).collect();
        json!({ "id": id, "status": status.into(), "title": "Song", "beatmaps": maps })
    }

    fn marks(found: Option<FoundSet>) -> Vec<(u32, bool)> {
        found.map(|set| set.maps.iter().map(|map| (map.id, map.matches)).collect()).unwrap_or_default()
    }

    fn parameter(all: &Parameters, name: &str) -> Option<String> {
        all.iter().find(|(n, _)| *n == name).map(|(_, value)| value.clone())
    }

    #[test]
    fn asks_each_mirror_in_its_own_words() {
        let query = Query { text: " camellia ".into(), mode: Some(3), keys: vec![4, 7], sr_min: Some(4.5), status: vec![1, 4], sort: Sort::Plays, ..Query::default() };
        let direct = direct_parameters(&query);
        assert_eq!(parameter(&direct, "q").unwrap(), "camellia [(beatmaps.cs = 4 OR beatmaps.cs = 7) AND beatmaps.difficulty_rating >= 4.5]");
        assert_eq!((parameter(&direct, "status").as_deref(), parameter(&direct, "sort").as_deref()), (Some("1,4"), Some("play_count:desc")));
        assert_eq!(parameter(&catboy_parameters(&query), "status"), None);
        assert_eq!(parameter(&catboy_parameters(&Query { status: vec![4], ..query.clone() }), "status").as_deref(), Some("4"));

        // no words: nothing to fit best, so the newest
        let nothing = direct_parameters(&Query::default());
        assert_eq!((parameter(&nothing, "q").as_deref(), parameter(&nothing, "sort").as_deref(), parameter(&nothing, "status")), (Some(""), Some("ranked_date:desc"), None));
        assert_eq!(parameter(&direct_parameters(&Query { text: "a".into(), ..Query::default() }), "sort"), None);
        assert_eq!(parameter(&direct_parameters(&Query { mode: Some(0), keys: vec![4], sr_max: Some(3.0), ..Query::default() }), "q").unwrap(), "[beatmaps.difficulty_rating <= 3]");
    }

    #[test]
    fn one_difficulty_has_to_fit_everything() {
        let maps = &[(1, 3, 7.0, 6.0), (2, 3, 7.0, 2.0), (3, 3, 4.0, 6.0), (4, 0, 4.0, 5.5)];
        let hard7k = Query { keys: vec![7], sr_min: Some(5.0), ..Query::default() };
        assert_eq!(marks(look_through(set(1, "ranked", maps), &hard7k)), [(4, false), (2, false), (1, true), (3, false)]);
        assert_eq!(marks(look_through(set(1, "ranked", &maps[1..]), &hard7k)), []);
        // another ruleset's difficulties aren't shown, and have no keys
        let osu = Query { mode: Some(0), keys: vec![7], ..Query::default() };
        assert_eq!(marks(look_through(set(1, "ranked", maps), &osu)), [(4, true)]);
        // rounded stars are close enough
        assert_eq!(marks(look_through(set(1, 1, maps), &Query { sr_min: Some(5.504), sr_max: Some(5.6), mode: Some(0), ..Query::default() })), [(4, true)]);
    }

    #[test]
    fn statuses_by_name_and_number() {
        let maps = &[(1, 0, 4.0, 1.0)];
        let ranked = Query { status: vec![1, -2], ..Query::default() };
        for (status, fits) in [(json!("ranked"), true), (json!(1), true), (json!("graveyard"), true), (json!(-2), true), (json!("loved"), false), (json!(null), false)] {
            assert_eq!(look_through(set(1, status.clone(), maps), &ranked).is_some(), fits, "{status}");
        }
    }

    #[test]
    fn odd_answers_lose_only_what_is_odd() {
        let odd = json!({ "id": 5, "title": "夜", "title_unicode": "夜", "artist": "Aya", "artist_unicode": " アヤ ", "ranked_date": "2026-10-13T12:00:00+00:00",
            "play_count": "many", "video": 1, "favourite_count": 3, "beatmaps": [{ "id": 1, "mode": "fruits", "bpm": null, "total_length": 90 }, { "id": "x" }, { "id": 2, "mode": "rush" }] });
        let found = look_through(odd, &Query::default()).unwrap();
        assert_eq!((found.title_unicode, found.artist_unicode.as_deref(), found.ranked), (None, Some("アヤ"), Some(1_791_892_800_000)));
        assert_eq!((found.plays, found.favourites, found.video, found.status), (0, 3, false, 0));
        assert_eq!(found.maps.iter().map(|m| (m.id, m.mode, m.length)).collect::<Vec<_>>(), [(1, 2, 90)]);
        assert!(look_through(json!("nothing"), &Query::default()).is_none());
    }

    #[test]
    fn the_second_mirror_steps_in_and_then_nobody() {
        let asked = Arc::new(Mutex::new(Vec::new()));
        let log = asked.clone();
        let base = mock(Box::new(move |_, path, _, _| {
            log.lock().unwrap().push(path.to_owned());
            if path.starts_with("/catboy") && path.contains("offset=100") {
                return (200, Value::Array((0..50).map(|id| set(id, "ranked", &[(id, 0, 4.0, 5.0)])).collect()).to_string());
            }
            (503, "{}".into())
        }));
        let at = Endpoints { direct: format!("{base}/direct"), catboy: format!("{base}/catboy") };
        let page = search(&at, &Query { text: "freedom dive".into(), mode: Some(0), page: 2, ..Query::default() }).unwrap();
        assert_eq!((page.mirror, page.plain, page.more, page.sets.len()), ("catboy.best", true, true, 50));
        let asked = asked.lock().unwrap().clone();
        assert!(asked[0].starts_with("/direct?") && asked[0].contains("offset=100") && asked[0].contains("mode=0"), "{asked:?}");
        assert!(asked[1].contains("freedom") && asked[1].contains("limit=50"), "{asked:?}");

        let failed = search(&at, &Query::default()).unwrap_err();
        assert_eq!((failed.code(), failed.to_string().contains("osu.direct HTTP 503, catboy.best HTTP 503")), ("search-failed", true));
    }

    #[test]
    fn one_set_by_its_number() {
        let base = mock(Box::new(|_, path, _, _| match path {
            "/catboy/s/7" => (200, set(7, "loved", &[(2, 3, 4.0, 5.0), (1, 0, 4.0, 2.0)]).to_string()),
            "/direct/s/8" => (200, "[]".into()),
            _ => (404, "{}".into()),
        }));
        let at = Endpoints { direct: format!("{base}/direct/search"), catboy: format!("{base}/catboy/search") };
        let found = one(&at, 7).unwrap();
        assert_eq!((found.id, found.status, marks(Some(found))), (7, 4, vec![(1, true), (2, true)]));
        assert_eq!(one(&at, 8).unwrap_err().code(), "search-failed");
    }

    #[test]
    #[ignore = "asks the real mirrors"]
    fn real_set() {
        let found = one(&Endpoints::default(), 205095).unwrap();
        assert_eq!((found.creator.as_str(), found.maps.len()), ("Momovely", 6));
    }

    #[test]
    #[ignore = "asks the real mirrors"]
    fn real_mirrors() {
        let query = Query { mode: Some(3), keys: vec![4], sr_min: Some(4.0), sr_max: Some(5.0), status: vec![1], ..Query::default() };
        let page = search(&Endpoints::default(), &query).unwrap();
        println!("{} sets from {}", page.sets.len(), page.mirror);
        assert!(!page.sets.is_empty());
        assert!(page.sets.iter().all(|set| set.status == 1 && set.maps.iter().any(|map| map.matches && map.cs == 4.0)));
    }
}
