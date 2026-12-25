//! Other players and mappers on osu!, looked up with the player's own login: friends kept by name
//! in osu!mate, mappers they follow, and who stands where in the ranking (what a pp total is worth
//! in ranks). Everything here is public on osu!'s site; nothing is sent but the lookup.
use serde::Serialize;
use serde_json::Value;

use crate::error::{Error, Result};
use crate::osu_auth::{api_get, Endpoints};

const RULESETS: [&str; 4] = ["osu", "taiko", "fruits", "mania"];
/// osu! lists 50 players on a page and 200 pages of a ranking
const PER_PAGE: u64 = 50;
const PAGES: u64 = 200;

fn ruleset(mode: &str) -> Result<&str> {
    RULESETS.iter().find(|r| **r == mode).copied().ok_or_else(|| Error::known("invalid-mode", "That osu! ruleset is not supported."))
}

/// A name or number as one part of an address ("@Some%20One", "123").
fn who_part(who: &str) -> Result<String> {
    let who = who.trim();
    // "#123": by id, which outlives a new name
    if let Some(id) = who.strip_prefix('#').filter(|id| (1..=10).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())) {
        return Ok(id.into());
    }
    if who.is_empty() || who.chars().count() > 40 || who.chars().any(|c| !(c.is_ascii_alphanumeric() || " _-[]".contains(c))) {
        return Err(Error::known("osu-not-found", "That isn't an osu! name."));
    }
    let safe: String = who.bytes().map(|b| if b.is_ascii_alphanumeric() || b == b'_' || b == b'-' { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
    Ok(format!("@{safe}"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OtherScore {
    pub beatmap_id: i64,
    pub set_id: i64,
    pub title: String,
    pub artist: String,
    pub version: String,
    pub sr: f64,
    pub acc: f64,
    pub score: i64,
    pub pp: Option<f64>,
    pub misses: i64,
    pub rank: String,
    pub passed: bool,
    pub mods: Vec<String>,
    /// as osu! writes it (ISO 8601)
    pub date: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Friend {
    pub id: i64,
    pub name: String,
    pub avatar: Option<String>,
    pub country: Option<String>,
    pub online: bool,
    pub pp: Option<f64>,
    pub rank: Option<i64>,
    pub accuracy: Option<f64>,
    pub play_count: Option<i64>,
    pub recent: Vec<OtherScore>,
    pub best: Vec<OtherScore>,
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

fn score(v: &Value) -> Option<OtherScore> {
    let beatmap = &v["beatmap"];
    Some(OtherScore {
        beatmap_id: beatmap["id"].as_i64()?,
        set_id: v["beatmapset"]["id"].as_i64().or_else(|| beatmap["beatmapset_id"].as_i64()).unwrap_or(0),
        title: text(&v["beatmapset"]["title"]),
        artist: text(&v["beatmapset"]["artist"]),
        version: text(&beatmap["version"]),
        sr: beatmap["difficulty_rating"].as_f64().unwrap_or(0.0),
        acc: v["accuracy"].as_f64().unwrap_or(0.0),
        score: v["total_score"].as_i64().or_else(|| v["score"].as_i64()).unwrap_or(0),
        pp: v["pp"].as_f64(),
        misses: v["statistics"]["miss"].as_i64().or_else(|| v["statistics"]["count_miss"].as_i64()).unwrap_or(0),
        rank: text(&v["rank"]),
        passed: v["passed"].as_bool().unwrap_or(true),
        mods: v["mods"].as_array().map(|m| m.iter().filter_map(|x| x["acronym"].as_str().or_else(|| x.as_str())).map(str::to_string).collect()).unwrap_or_default(),
        date: text(if v["ended_at"].is_string() { &v["ended_at"] } else { &v["created_at"] }),
    })
}

fn scores(v: Result<Value>) -> Vec<OtherScore> {
    v.ok().and_then(|v| v.as_array().map(|a| a.iter().filter_map(score).collect())).unwrap_or_default()
}

/// A player with their latest and best plays. `who`: a name.
pub fn friend(ep: &Endpoints, token: &str, who: &str, mode: &str) -> Result<Friend> {
    let mode = ruleset(mode)?;
    let u = api_get(ep, token, &format!("users/{}/{mode}", who_part(who)?))?;
    let id = u["id"].as_i64().ok_or_else(|| Error::known("osu-not-found", "osu! doesn't have this."))?;
    let s = &u["statistics"];
    Ok(Friend {
        id,
        name: text(&u["username"]),
        avatar: u["avatar_url"].as_str().map(str::to_string),
        country: u["country_code"].as_str().map(str::to_string),
        online: u["is_online"].as_bool().unwrap_or(false),
        pp: s["pp"].as_f64(),
        rank: s["global_rank"].as_i64(),
        accuracy: s["hit_accuracy"].as_f64().map(|a| a / 100.0),
        play_count: s["play_count"].as_i64(),
        recent: scores(api_get(ep, token, &format!("users/{id}/scores/recent?mode={mode}&limit=8&include_fails=1"))),
        best: scores(api_get(ep, token, &format!("users/{id}/scores/best?mode={mode}&limit=100"))),
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapperSet {
    pub id: i64,
    pub title: String,
    pub artist: String,
    pub status: String,
    pub updated: String,
    pub stars: Vec<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Mapper {
    pub id: i64,
    pub name: String,
    pub sets: Vec<MapperSet>,
}

/// A mapper's newest sets, whatever their state.
pub fn mapper(ep: &Endpoints, token: &str, who: &str) -> Result<Mapper> {
    let u = api_get(ep, token, &format!("users/{}", who_part(who)?))?;
    let id = u["id"].as_i64().ok_or_else(|| Error::known("osu-not-found", "osu! doesn't have this."))?;
    let mut sets: Vec<MapperSet> = Vec::new();
    for kind in ["pending", "ranked", "loved"] {
        let Ok(v) = api_get(ep, token, &format!("users/{id}/beatmapsets/{kind}?limit=20")) else { continue };
        for s in v.as_array().into_iter().flatten() {
            let Some(sid) = s["id"].as_i64() else { continue };
            if sets.iter().any(|x| x.id == sid) {
                continue;
            }
            let mut stars: Vec<f64> = s["beatmaps"].as_array().map(|b| b.iter().filter_map(|m| m["difficulty_rating"].as_f64()).collect()).unwrap_or_default();
            stars.sort_by(f64::total_cmp);
            let updated = text(if s["ranked_date"].is_string() { &s["ranked_date"] } else { &s["last_updated"] });
            sets.push(MapperSet { id: sid, title: text(&s["title"]), artist: text(&s["artist"]), status: text(&s["status"]), updated, stars });
        }
    }
    sets.sort_by(|a, b| b.updated.cmp(&a.updated));
    sets.truncate(24);
    Ok(Mapper { id, name: text(&u["username"]), sets })
}

/// A difficulty as somebody asks for it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapInfo {
    pub id: i64,
    pub set_id: i64,
    pub title: String,
    pub artist: String,
    pub version: String,
    pub creator: String,
    pub mode: i64,
    pub sr: f64,
    /// ms
    pub length: i64,
}

pub fn beatmap(ep: &Endpoints, token: &str, id: i64) -> Result<MapInfo> {
    if id <= 0 {
        return Err(Error::known("osu-not-found", "osu! doesn't have this."));
    }
    let v = api_get(ep, token, &format!("beatmaps/{id}"))?;
    let set = &v["beatmapset"];
    Ok(MapInfo {
        id: v["id"].as_i64().ok_or_else(|| Error::known("osu-not-found", "osu! doesn't have this."))?,
        set_id: v["beatmapset_id"].as_i64().unwrap_or(0),
        title: text(&set["title"]),
        artist: text(&set["artist"]),
        version: text(&v["version"]),
        creator: text(&set["creator"]),
        mode: v["mode_int"].as_i64().unwrap_or(0),
        sr: v["difficulty_rating"].as_f64().unwrap_or(0.0),
        length: v["total_length"].as_i64().unwrap_or(0) * 1000,
    })
}

/// A player's best on a difficulty. osu! answers "not found" when they have none.
pub fn user_score(ep: &Endpoints, token: &str, beatmap: i64, user: i64, mode: &str) -> Result<Option<OtherScore>> {
    let mode = ruleset(mode)?;
    let v = match api_get(ep, token, &format!("beatmaps/{beatmap}/scores/users/{user}?mode={mode}")) {
        Ok(v) => v,
        Err(Error::Known("osu-not-found", _)) => return Ok(None),
        Err(e) => return Err(e),
    };
    let s = &v["score"];
    // this answer names the difficulty but not always its set
    Ok(score(s).or_else(|| {
        let mut s = s.clone();
        s.is_object().then(|| s["beatmap"] = serde_json::json!({ "id": beatmap }))?;
        score(&s)
    }))
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Place {
    pub pp: f64,
    pub rank: i64,
}

/// The player nearest to a pp total, or to a global rank: found in a country's ranking, which
/// reaches much further down the world's than the global one does. None: past its end.
pub fn place(ep: &Endpoints, token: &str, country: &str, mode: &str, pp: Option<f64>, rank: Option<i64>) -> Result<Option<Place>> {
    let mode = ruleset(mode)?;
    if country.len() != 2 || !country.chars().all(|c| c.is_ascii_uppercase()) {
        return Ok(None);
    }
    // is a player further down than what's looked for?
    let below = |p: &Place| pp.map(|x| p.pp < x).or_else(|| rank.map(|x| p.rank > x)).unwrap_or(true);
    let page = |n: u64| -> Result<Vec<Place>> {
        let v = api_get(ep, token, &format!("rankings/{mode}/performance?country={country}&page={n}"))?;
        Ok(v["ranking"].as_array().into_iter().flatten().filter_map(|r| Some(Place { pp: r["pp"].as_f64()?, rank: r["global_rank"].as_i64()? })).collect())
    };
    let first = page(1)?;
    if first.first().is_none_or(below) {
        return Ok(first.first().copied());
    }
    let (mut lo, mut hi) = (1u64, PAGES);
    let mut near = first;
    // the page whose last player is the first one below; a small country's list ends early (empty)
    while lo < hi {
        let mid = (lo + hi) / 2;
        let list = if mid == 1 { near.clone() } else { page(mid)? };
        if list.is_empty() || list.last().is_some_and(below) {
            hi = mid;
        } else {
            lo = mid + 1;
        }
        if !list.is_empty() {
            near = list;
        }
    }
    let list = page(lo)?;
    let list = if list.is_empty() { near } else { list };
    let short = list.len() < PER_PAGE as usize;
    let at = list.iter().position(below);
    // past the end of a full list nobody knows
    Ok(match at {
        Some(i) => Some(list[i.saturating_sub(usize::from(i > 0))]),
        None if short => list.last().copied(),
        None => None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_stay_one_part_of_the_address() {
        assert_eq!(who_part(" Some One ").unwrap(), "@Some%20One");
        assert_eq!(who_part("[Crz]xz-_").unwrap(), "@%5BCrz%5Dxz-_");
        for bad in ["", "a/b", "x?y=1", "../me", "a#b"] {
            assert!(who_part(bad).is_err(), "{bad}");
        }
        assert!(ruleset("osu").is_ok() && ruleset("x/y").is_err());
    }

    #[test]
    fn reads_scores_old_and_new() {
        let v = serde_json::json!({ "accuracy": 0.98, "total_score": 5, "pp": 120.5, "rank": "S", "passed": true, "ended_at": "2026-01-01T00:00:00Z",
            "mods": [{ "acronym": "HD" }], "statistics": { "miss": 2 }, "beatmap": { "id": 7, "version": "X", "difficulty_rating": 5.1 }, "beatmapset": { "id": 3, "title": "T", "artist": "A" } });
        let s = score(&v).unwrap();
        assert_eq!((s.beatmap_id, s.set_id, s.misses, s.mods[0].as_str()), (7, 3, 2, "HD"));
        let old = serde_json::json!({ "accuracy": 1.0, "score": 9, "mods": ["DT"], "statistics": { "count_miss": 0 }, "created_at": "x", "beatmap": { "id": 7, "beatmapset_id": 4 } });
        assert_eq!(score(&old).map(|s| (s.set_id, s.score, s.mods[0].clone())), Some((4, 9, "DT".into())));
        assert!(score(&serde_json::json!({})).is_none());
    }
}
