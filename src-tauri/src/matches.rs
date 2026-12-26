//! The matches of a pool: two players or teams, red and blue, with bans, picks and when it is. The games of its
//! multiplayer room come from osu!'s API. Who won what is worked out by the window (src/lib/matches.ts), as
//! that knows which map is in which slot.

use rusqlite::types::Value as Sql;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::entry;
use crate::error::{Error, Result};
use crate::lazer::now_ms;
use crate::osu_auth::{api_get, Endpoints};
use crate::dates;
use crate::osu_scores::list as all_of;

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Match {
    pub id: String,
    pub pool_id: String,
    pub red: String,
    pub blue: String,
    /// when it's played, in ms since 1970
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<i64>,
    pub best_of: i64,
    /// which side picks first
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_pick: Option<String>,
    pub bans: Vec<Choice>,
    pub picks: Vec<Choice>,
    pub note: String,
    /// the number of the room at osu!, and how many of its first games were only to warm up
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mp_id: Option<i64>,
    pub warmups: i64,
    /// what osu! said about the room, and when
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<OsuMatch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fetched: Option<i64>,
    pub created: i64,
    pub updated: i64,
}

/// A slot that a side bans or picks. The side is "red" or "blue".
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Choice {
    pub side: String,
    pub slot: String,
}

/// What's to be changed about a match. 0 is for no time and no room, and "" for no first pick.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchPatch {
    pub red: Option<String>,
    pub blue: Option<String>,
    pub at: Option<i64>,
    pub best_of: Option<i64>,
    pub first_pick: Option<String>,
    pub bans: Option<Vec<Choice>>,
    pub picks: Option<Vec<Choice>>,
    pub note: Option<String>,
    pub mp_id: Option<i64>,
    pub warmups: Option<i64>,
}

// ── the room at osu! ───────────────────────────────────────────────────────

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OsuMatch {
    pub id: i64,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<i64>,
    /// if it's closed
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<i64>,
    pub users: Vec<MatchUser>,
    pub games: Vec<MatchGame>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchUser {
    pub id: i64,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub country: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchGame {
    pub id: i64,
    pub beatmap_id: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub set_id: Option<i64>,
    /// with artist and difficulty, as the pool may not have the map
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<i64>,
    /// if it's over
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<i64>,
    pub mode: i64,
    pub mods: Vec<String>,
    /// osu!'s words for what wins it ("scorev2") and who plays with whom ("team-vs")
    pub scoring: String,
    pub team_type: String,
    pub scores: Vec<MatchScore>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchScore {
    pub user: i64,
    /// "none" if they don't play in teams
    pub team: String,
    pub score: i64,
    /// from 0 to 1
    pub acc: f64,
    pub combo: i64,
    pub misses: i64,
    pub passed: bool,
    pub mods: Vec<String>,
}

/// The first of these that's a number. stable's rooms and lazer's have other names for the same things.
fn number<const N: usize>(values: [&Value; N]) -> Option<i64> {
    values.into_iter().find_map(|value| value.as_i64().or_else(|| value.as_f64().map(|value| value as i64)))
}
fn text(value: &Value, or: &str) -> String {
    value.as_str().unwrap_or(or).to_string()
}
fn time(value: &Value) -> Option<i64> {
    value.as_str().and_then(dates::read)
}
fn mods(value: &Value) -> Vec<String> {
    all_of(value).iter().filter_map(|a_mod| a_mod.as_str().or(a_mod["acronym"].as_str())).map(String::from).collect()
}

impl MatchScore {
    fn read(value: &Value) -> Option<Self> {
        let (room, hits) = (&value["match"], &value["statistics"]);
        Some(Self {
            user: number([&value["user_id"]])?,
            team: text(&room["team"], "none"),
            score: number([&value["score"], &value["legacy_total_score"], &value["total_score"]]).unwrap_or(0),
            acc: value["accuracy"].as_f64().unwrap_or(0.0),
            combo: number([&value["max_combo"]]).unwrap_or(0),
            misses: number([&hits["count_miss"], &hits["miss"]]).unwrap_or(0),
            passed: room["pass"].as_bool().or(value["passed"].as_bool()).unwrap_or(true),
            mods: mods(&value["mods"]),
        })
    }
}

impl MatchGame {
    fn read(value: &Value) -> Option<Self> {
        let map = &value["beatmap"];
        let set = &map["beatmapset"];
        let title = [&set["artist"], &set["title"], &map["version"]].map(Value::as_str);
        Some(Self {
            id: number([&value["id"]])?,
            beatmap_id: number([&value["beatmap_id"], &map["id"]]).unwrap_or(0),
            set_id: number([&map["beatmapset_id"]]).filter(|id| *id > 0),
            title: if let [Some(artist), Some(title), Some(version)] = title { format!("{artist} - {title} [{version}]") } else { String::new() },
            start: time(&value["start_time"]),
            end: time(&value["end_time"]),
            mode: number([&value["mode_int"]]).unwrap_or(0),
            mods: mods(&value["mods"]),
            scoring: text(&value["scoring_type"], "score"),
            team_type: text(&value["team_type"], "head-to-head"),
            scores: all_of(&value["scores"]).iter().filter_map(MatchScore::read).collect(),
        })
    }
}

/// Asks osu! for a room. It tells the newest 100 things that happened there, and the ones before them if asked
/// again, and so on until the first one.
pub fn fetch(osu: &Endpoints, token: &str, room: i64) -> Result<OsuMatch> {
    /// Some rooms are open for days.
    const MOST_ASKED: usize = 30;
    let id = |event: &Value| number([&event["id"]]).unwrap_or(0);
    let newest = api_get(osu, token, &format!("matches/{room}?limit=100"))?;
    let first = number([&newest["first_event_id"]]).unwrap_or(i64::MAX);
    let mut answers = vec![newest];
    while answers.len() <= MOST_ASKED {
        // nothing new in the last answer would go on forever
        let oldest = |answer: &Value| all_of(&answer["events"]).iter().map(id).min();
        let Some(before) = answers.last().and_then(oldest).filter(|before| *before > first) else { break };
        answers.push(api_get(osu, token, &format!("matches/{room}?limit=100&before={before}"))?);
    }

    let mut events: Vec<&Value> = answers.iter().flat_map(|answer| all_of(&answer["events"])).collect();
    events.sort_by_key(|event| id(event));
    let mut games: Vec<MatchGame> = Vec::new();
    for game in events.iter().filter_map(|event| MatchGame::read(event.get("game")?)) {
        // what's said last about a game counts
        games.retain(|other| other.id != game.id);
        games.push(game);
    }
    let mut users: Vec<MatchUser> = Vec::new();
    for user in answers.iter().flat_map(|answer| all_of(&answer["users"])) {
        if let Some(id) = number([&user["id"]]).filter(|id| users.iter().all(|other| other.id != *id)) {
            users.push(MatchUser { id, name: text(&user["username"], ""), country: user["country_code"].as_str().map(String::from) });
        }
    }
    let about = &answers[0]["match"];
    Ok(OsuMatch { id: number([&about["id"]]).unwrap_or(room), name: text(&about["name"], ""), start: time(&about["start_time"]), end: time(&about["end_time"]), users, games })
}

/// The number of a room from a link to it, or from the number itself.
pub fn mp_of(typed: &str) -> Option<i64> {
    let link = typed.trim().trim_matches(['<', '>']).to_ascii_lowercase();
    let number = |text: &str| text.parse().ok().filter(|number: &i64| *number > 0);
    number(&link).or_else(|| {
        let address = ["https://", "http://", "www."].iter().fold(&*link, |address, start| address.strip_prefix(start).unwrap_or(address));
        let mut parts = address.strip_prefix("osu.ppy.sh/")?.split(['/', '?', '#']).filter(|part| !part.is_empty() && *part != "community");
        matches!(parts.next()?, "matches" | "mp").then(|| number(parts.next()?))?
    })
}

// ── the matches ────────────────────────────────────────────────────────────

fn read(row: &Row) -> rusqlite::Result<Match> {
    let choices = |column: &str| row.get(column).map(|list: String| serde_json::from_str(&list).unwrap_or_default());
    Ok(Match {
        id: row.get("id")?,
        pool_id: row.get("pool_id")?,
        red: row.get("red")?,
        blue: row.get("blue")?,
        at: row.get("at")?,
        best_of: row.get("best_of")?,
        first_pick: row.get("first_pick")?,
        bans: choices("bans")?,
        picks: choices("picks")?,
        note: row.get("note")?,
        mp_id: row.get("mp_id")?,
        warmups: row.get("warmups")?,
        result: row.get::<_, Option<String>>("result")?.and_then(|room| serde_json::from_str(&room).ok()),
        fetched: row.get("fetched")?,
        created: row.get("created")?,
        updated: row.get("updated")?,
    })
}

/// By when they are. Those without a time come last.
pub fn list(db: &Connection) -> Result<Vec<Match>> {
    let mut all = db.prepare("SELECT * FROM pool_matches ORDER BY at NULLS LAST, created")?;
    let all = all.query_map([], read)?.collect::<rusqlite::Result<_>>()?;
    Ok(all)
}

pub fn get(db: &Connection, id: &str) -> Result<Match> {
    db.query_row("SELECT * FROM pool_matches WHERE id = ?1", [id], read).optional()?.ok_or_else(gone)
}

fn gone() -> Error {
    Error::known("no-match", "That match doesn't exist any more.")
}

/// Says the id of the new one.
pub fn create(db: &Connection, pool: &str, patch: &MatchPatch) -> Result<String> {
    let id = entry::id();
    // nothing of it stays if something in the patch is wrong
    let all = db.unchecked_transaction()?;
    if all.execute("INSERT INTO pool_matches (id, pool_id, created, updated) SELECT ?1, id, ?3, ?3 FROM pools WHERE id = ?2", params![id, pool, now_ms()])? == 0 {
        return Err(Error::known("no-pool", "That pool doesn't exist any more."));
    }
    update(&all, &id, patch)?;
    all.commit()?;
    Ok(id)
}

pub fn update(db: &Connection, id: &str, patch: &MatchPatch) -> Result<()> {
    if patch.best_of.is_some_and(|games| !(1..=21).contains(&games) || games % 2 == 0) {
        return Err(Error::known("bad-best-of", "For a best of, the number has to be odd and 21 or less."));
    }
    let name = |name: &Option<String>| name.as_ref().map(|name| entry::line(name, 100).into());
    let not_0 = |number: Option<i64>| number.map(|number| Some(number).filter(|number| *number > 0).into());
    let choices = |choices: &Option<Vec<Choice>>| choices.as_deref().map(tidy).transpose();
    let changes: [(&str, Option<Sql>); 11] = [
        ("red", name(&patch.red)),
        ("blue", name(&patch.blue)),
        ("at", not_0(patch.at)),
        ("best_of", patch.best_of.map(Sql::from)),
        ("first_pick", patch.first_pick.clone().map(|side| Some(side).filter(|side| is_side(side)).into())),
        ("bans", choices(&patch.bans)?),
        ("picks", choices(&patch.picks)?),
        ("note", patch.note.as_ref().map(|note| entry::lines(note, 2000).into())),
        ("warmups", patch.warmups.map(|games| games.clamp(0, 10).into())),
        ("mp_id", not_0(patch.mp_id)),
        ("updated", Some(now_ms().into())),
    ];
    let mut set = Vec::new();
    let mut values = vec![Sql::from(id.to_string())];
    for (column, value) in changes {
        let Some(value) = value else { continue };
        values.push(value);
        let n = values.len();
        set.push(format!("{column} = ?{n}"));
        if column == "mp_id" {
            // what's known about another room is of no use
            set.extend(["result", "fetched"].map(|other| format!("{other} = CASE WHEN mp_id IS ?{n} THEN {other} END")));
        }
    }
    match db.execute(&format!("UPDATE pool_matches SET {} WHERE id = ?1", set.join(", ")), params_from_iter(values))? {
        0 => Err(gone()),
        _ => Ok(()),
    }
}

fn is_side(side: &str) -> bool {
    matches!(side, "red" | "blue")
}

/// Each slot can only be there once, so the first side that wants it has it.
fn tidy(choices: &[Choice]) -> Result<Sql> {
    let mut tidy: Vec<Choice> = Vec::new();
    for Choice { side, slot } in choices {
        let slot = slot.trim().to_ascii_uppercase();
        if !is_side(side) || !(1..=8).contains(&slot.len()) || !slot.bytes().all(|letter| letter.is_ascii_alphanumeric()) {
            return Err(Error::known("bad-choice", "That ban or pick doesn't work."));
        }
        if tidy.iter().all(|other| other.slot != slot) {
            tidy.push(Choice { side: side.clone(), slot });
        }
    }
    Ok(serde_json::to_string(&tidy)?.into())
}

pub fn delete(db: &Connection, id: &str) -> Result<()> {
    db.execute("DELETE FROM pool_matches WHERE id = ?1", [id])?;
    Ok(())
}

/// Keeps what osu! said about the room.
pub fn store_result(db: &Connection, id: &str, room: &OsuMatch) -> Result<()> {
    db.execute("UPDATE pool_matches SET result = ?2, fetched = ?3 WHERE id = ?1", params![id, serde_json::to_string(room)?, now_ms()])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use serde_json::json;

    use super::*;
    use crate::pools;
    use crate::test_http::mock;

    fn game(event: i64, id: i64, end: Option<&str>, scores: Value) -> Value {
        let map = json!({ "id": id + 9000, "beatmapset_id": 77, "version": "Hard", "beatmapset": { "artist": "Someone", "title": "Song" } });
        json!({ "id": event, "game": { "id": id, "beatmap": map, "start_time": "2026-08-01T18:00:00+00:00", "end_time": end, "mode_int": 3, "scoring_type": "scorev2", "mods": ["NF"], "scores": scores } })
    }

    #[test]
    fn rooms_in_parts() {
        let asked = Arc::new(Mutex::new(Vec::new()));
        let log = asked.clone();
        let site = mock(Box::new(move |_, path, token, _| {
            assert_eq!(token, "Bearer key");
            log.lock().unwrap().push(path.to_string());
            let stable = json!([{ "user_id": 1, "score": 900_000, "accuracy": 0.97, "max_combo": 900, "statistics": { "count_miss": 3 }, "match": { "team": "red", "pass": true } }]);
            let lazer = json!([{ "user_id": 2, "legacy_total_score": 750_000, "statistics": { "miss": 7 }, "passed": false, "mods": [{ "acronym": "HD" }] }, { "score": 1 }]);
            let over = Some("2026-08-01T18:03:00+00:00");
            let events = if path.ends_with("before=10") {
                // the one being played was told before, too
                json!([{ "id": 1, "detail": { "type": "match-created" } }, game(4, 100, over, stable), game(5, 101, None, json!([]))])
            } else {
                json!([game(10, 101, over, lazer), game(12, 102, None, json!([]))])
            };
            let users = json!([{ "id": 1, "username": "One", "country_code": "DE" }, { "id": 2, "username": "Two" }]);
            (200, json!({ "match": { "id": 5, "name": "a room", "start_time": "2026-08-01T17:55:00+00:00", "end_time": null }, "events": events, "users": users, "first_event_id": 1 }).to_string())
        }));
        let room = fetch(&Endpoints { site: site.clone(), osu: site }, "key", 5).unwrap();
        assert_eq!(*asked.lock().unwrap(), ["/api/v2/matches/5?limit=100", "/api/v2/matches/5?limit=100&before=10"]);
        assert!((room.id, &*room.name) == (5, "a room") && room.start.is_some() && room.end.is_none());
        assert_eq!(room.users.iter().map(|user| (&*user.name, user.country.as_deref())).collect::<Vec<_>>(), [("One", Some("DE")), ("Two", None)]);
        assert_eq!(room.games.iter().map(|game| (game.beatmap_id, game.end.is_some(), game.scores.len())).collect::<Vec<_>>(), [(9100, true, 1), (9101, true, 1), (9102, false, 0)]);
        let first = &room.games[0];
        assert_eq!((&*first.title, &*first.mods, first.mode, first.set_id, &*first.scoring, &*first.team_type), ("Someone - Song [Hard]", &["NF".to_string()][..], 3, Some(77), "scorev2", "head-to-head"));
        let scores = [0, 1].map(|n| &room.games[n].scores[0]);
        assert_eq!(scores.map(|score| (score.user, &*score.team, score.score, score.misses, score.passed)), [(1, "red", 900_000, 3, true), (2, "none", 750_000, 7, false)]);
        assert_eq!(scores[1].mods, ["HD"]);
    }

    #[test]
    fn links_to_rooms() {
        for link in ["https://osu.ppy.sh/community/matches/112233", "osu.ppy.sh/mp/112233?x=1", " 112233 ", "<https://www.osu.ppy.sh/matches/112233/>"] {
            assert_eq!(mp_of(link), Some(112_233), "{link}");
        }
        for link in ["https://osu.ppy.sh/beatmapsets/1", "https://example.com/mp/1", "-1", "https://osu.ppy.sh/mp"] {
            assert_eq!(mp_of(link), None, "{link}");
        }
    }

    #[test]
    fn matches_change() {
        let db = crate::db::open(&std::env::temp_dir().join(format!("osu-mate-matches-{}.db", entry::id()))).unwrap();
        let pool = pools::create(&db, "Cup", 3, None, &[pools::Category { code: "RC".into(), count: 2, mods: vec![] }]).unwrap();
        let red = || MatchPatch { red: Some(" Red\n".into()), at: Some(5000), ..MatchPatch::default() };
        let id = create(&db, &pool, &red()).unwrap();
        create(&db, &pool, &MatchPatch::default()).unwrap();
        assert_eq!(create(&db, "?", &red()).unwrap_err().code(), "no-pool");
        let bad = MatchPatch { best_of: Some(4), ..red() };
        assert_eq!([create(&db, &pool, &bad).unwrap_err().code(), update(&db, "?", &red()).unwrap_err().code()], ["bad-best-of", "no-match"]);
        let all = list(&db).unwrap();
        assert!(all.len() == 2 && all[0] == get(&db, &id).unwrap() && all[1].at.is_none());
        assert_eq!((&*all[0].red, &*all[0].blue, all[0].at, all[0].best_of), ("Red", "", Some(5000), 7));

        let choice = |side: &str, slot: &str| Choice { side: side.into(), slot: slot.into() };
        let change = |patch: MatchPatch| update(&db, &id, &patch).map(|()| get(&db, &id).unwrap());
        let now = change(MatchPatch { bans: Some(vec![choice("red", " rc1"), choice("blue", "RC1")]), first_pick: Some("blue".into()), mp_id: Some(9), warmups: Some(99), ..MatchPatch::default() }).unwrap();
        assert_eq!((now.bans, now.first_pick.as_deref(), now.mp_id, now.warmups, &*now.red), (vec![choice("red", "RC1")], Some("blue"), Some(9), 10, "Red"));
        assert_eq!(change(MatchPatch { picks: Some(vec![choice("green", "RC1")]), ..MatchPatch::default() }).unwrap_err().code(), "bad-choice");

        store_result(&db, &id, &OsuMatch { name: "room".into(), ..OsuMatch::default() }).unwrap();
        let same = change(MatchPatch { mp_id: Some(9), ..MatchPatch::default() }).unwrap();
        assert!(same.result.is_some_and(|room| room.name == "room") && same.fetched.is_some());
        let other = change(MatchPatch { mp_id: Some(10), at: Some(0), first_pick: Some(String::new()), ..MatchPatch::default() }).unwrap();
        assert!(other.result.is_none() && other.fetched.is_none() && other.at.is_none() && other.first_pick.is_none());

        pools::delete(&db, &pool).unwrap();
        assert!(list(&db).unwrap().is_empty());
    }
}
