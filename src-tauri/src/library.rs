//! The whole library as one piece of JSON for the window, which then searches and sorts it by
//! itself. Sets, difficulties and collections point at each other by their place in the lists.
//!
//! What the JSON has is written down as columns: a name for the window and the SQL it comes from.
//! Whatever is NULL is left out, so a value only few have costs the others nothing.
//!
//! Both games' maps are in it. A difficulty that's in both is only shown as lazer's.

use std::collections::HashMap;

use rusqlite::types::ValueRef;
use rusqlite::{Connection, OptionalExtension, Row};
use serde::ser::SerializeMap;
use serde::{Serialize, Serializer};
use serde_json::{json, Value};

use crate::error::Result;
use crate::{analysis, db, osu_scores};

type Columns = [(&'static str, &'static str)];

const SET: &Columns = &[
    ("id", "s.id"),
    ("onlineId", "iif(s.online_id > 0, s.online_id, NULL)"),
    ("status", "ifnull(s.status, -3)"),
    ("added", "s.date_added"),
    ("ranked", "s.date_ranked"),
    ("title", "s.title"),
    ("titleUnicode", "nullif(nullif(s.title_unicode, s.title), '')"),
    ("artist", "s.artist"),
    ("artistUnicode", "nullif(nullif(s.artist_unicode, s.artist), '')"),
    ("creator", "s.creator"),
    ("source", "nullif(s.source_text, '')"),
    ("tags", "nullif(s.tags, '')"),
    ("bg", "s.bg"),
    ("audio", "s.audio"),
    ("preview", "s.preview_time"),
    ("protected", "iif(s.protected, 'true', NULL)"),
    ("from", "iif(s.source = 'stable', 'stable', NULL)"),
];

/// `m`, of set `s`, with the analysis `c` of its chart
const MAP: &Columns = &[
    ("id", "m.id"),
    ("onlineId", "iif(m.online_id > 0, m.online_id, NULL)"),
    ("version", "m.version"),
    ("status", "ifnull(m.status, -3)"),
    // lazer writes -1 until it has worked the stars out
    ("sr", "ifnull(iif(m.sr >= 0, m.sr, c.sr), 0)"),
    ("bpm", "ifnull(m.bpm, 0)"),
    ("length", "ifnull(m.length, 0)"),
    ("objects", "ifnull(m.objects, 0)"),
    // whatever has an end: long notes, sliders, spinners
    ("holds", "ifnull(m.end_objects, 0)"),
    ("hp", "ifnull(m.hp, 0)"),
    ("cs", "ifnull(m.cs, 0)"),
    ("od", "ifnull(m.od, 0)"),
    ("ar", "ifnull(m.ar, 0)"),
    // only what the set doesn't have the same
    ("bg", "nullif(m.bg, s.bg)"),
    ("audio", "nullif(m.audio, s.audio)"),
    ("preview", "iif(m.audio IS NOT NULL AND m.audio IS NOT s.audio, m.preview_time, nullif(m.preview_time, s.preview_time))"),
    ("played", "m.last_played"),
    ("hidden", "iif(m.hidden, 'true', NULL)"),
    // the analysis: densest seconds, pattern names, stars at other speeds, dan, Etterna's rating
    ("peak", "round(c.nps_peak, 1)"),
    ("patterns", "nullif(c.tags, '')"),
    ("srHt", "round(c.sr_ht, 2)"),
    ("srDt", "round(c.sr_dt, 2)"),
    ("dan", "c.dan"),
    ("danValue", "round(c.dan_value, 2)"),
    ("category", "c.category"),
    ("msd", "round(c.msd, 2)"),
    ("msdSkill", "c.msd_skill"),
    // the same for the same notes, whatever the speed
    ("notesKey", "c.notes_key"),
    ("vibro", "nullif(c.vibro, 0)"),
];

/// true for a difficulty of stable's that lazer has as well
const TWIN: &str = "(s.source = 'stable' AND m.md5 IS NOT NULL AND m.md5 IN (
    SELECT lm.md5 FROM maps lm JOIN sets ls ON ls.id = lm.set_id WHERE ls.source = 'lazer' AND lm.md5 IS NOT NULL))";

fn select(columns: &Columns) -> String {
    columns.iter().map(|(_, sql)| *sql).collect::<Vec<_>>().join(", ")
}

/// What one row became, in the order of its columns.
struct Record(Vec<(&'static str, Value)>);

impl Record {
    /// Reads `columns` from the row's column `first` on.
    fn read(row: &Row, columns: &Columns, first: usize) -> rusqlite::Result<Self> {
        let mut fields = Vec::with_capacity(columns.len() + 2);
        for (i, (name, _)) in columns.iter().enumerate() {
            let value = match row.get_ref(first + i)? {
                ValueRef::Null | ValueRef::Blob(_) => continue,
                ValueRef::Integer(n) => n.into(),
                ValueRef::Real(x) => x.into(),
                ValueRef::Text(b"true") if matches!(*name, "protected" | "hidden") => true.into(),
                ValueRef::Text(text) => String::from_utf8_lossy(text).into(),
            };
            fields.push((*name, value));
        }
        Ok(Record(fields))
    }

    fn add(&mut self, name: &'static str, value: impl Into<Value>) {
        self.0.push((name, value.into()));
    }
}

impl Serialize for Record {
    fn serialize<S: Serializer>(&self, to: S) -> std::result::Result<S::Ok, S::Error> {
        let mut object = to.serialize_map(Some(self.0.len()))?;
        for (name, value) in &self.0 {
            object.serialize_entry(name, value)?;
        }
        object.end()
    }
}

/// 0 osu!, 1 taiko, 2 catch, 3 mania, -1 for rulesets that aren't osu!'s.
pub(crate) fn ruleset_mode(id: Option<i64>, name: Option<&str>) -> i64 {
    let named = || ["osu", "taiko", "fruits", "mania"].iter().position(|n| Some(*n) == name).map_or(-1, |at| at as i64);
    id.filter(|id| (0..4).contains(id)).unwrap_or_else(named)
}

pub fn snapshot_json(db: &Connection) -> Result<Vec<u8>> {
    let mut sets: Vec<(Record, Vec<usize>)> = Vec::new();
    let mut set_at: HashMap<String, usize> = HashMap::new();
    // a set of stable's of which nothing is left to show isn't there at all
    let sql = format!(
        "SELECT s.id, {} FROM sets s WHERE s.source != 'stable' OR EXISTS (SELECT 1 FROM maps m WHERE m.set_id = s.id AND NOT {TWIN})
         ORDER BY s.date_added DESC, s.id",
        select(SET)
    );
    let mut query = db.prepare(&sql)?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        set_at.insert(row.get(0)?, sets.len());
        sets.push((Record::read(row, SET, 1)?, Vec::new()));
    }

    let best = osu_scores::best_per_map(db)?;
    let mut maps: Vec<Record> = Vec::new();
    let mut map_at: HashMap<String, usize> = HashMap::new();
    let sql = format!(
        "SELECT m.set_id, m.md5, m.ruleset_id, m.ruleset, c.patterns, {} FROM maps m JOIN sets s ON s.id = m.set_id
         LEFT JOIN chart_stats c ON c.hash = m.hash AND c.version = ?1
         WHERE NOT {TWIN} ORDER BY m.set_id, m.ruleset_id, iif(m.sr >= 0, m.sr, c.sr)",
        select(MAP)
    );
    let mut query = db.prepare(&sql)?;
    let mut rows = query.query([analysis::VERSION])?;
    while let Some(row) = rows.next()? {
        let Some(&set) = set_at.get(row.get_ref(0)?.as_str().unwrap_or_default()) else { continue };
        let ruleset: Option<String> = row.get(3)?;
        let mode = ruleset_mode(row.get(2)?, ruleset.as_deref());
        let mut map = Record::read(row, MAP, 5)?;
        map.add("set", set);
        map.add("mode", mode);
        if let (-1, Some(name)) = (mode, ruleset) {
            map.add("ruleset", name);
        }
        // how much of the chart each pattern is, in percent
        if let (3, Some(shares)) = (mode, row.get::<_, Option<String>>(4)?.as_deref().and_then(analysis::shares_percent)) {
            map.add("shares", shares.to_vec());
        }
        if let Some(md5) = row.get::<_, Option<String>>(1)? {
            // two copies of a difficulty have the same best
            if let Some(play) = best.get(&md5) {
                map.add("best", serde_json::to_value(play)?);
            }
            map_at.entry(md5).or_insert(maps.len());
        }
        sets[set].1.push(maps.len());
        maps.push(map);
    }
    let sets: Vec<Record> = sets
        .into_iter()
        .map(|(mut set, maps)| {
            set.add("maps", maps);
            set
        })
        .collect();

    let number = |key| -> Result<Option<i64>> { Ok(db::get_meta(db, key)?.and_then(|text| text.parse().ok())) };
    let mut library = json!({ "source": "lazer", "scannedAt": number("lazer.lastScan")?.max(number("stable.lastScan")?), "mania": mania(db)?, "collections": collections(db, &map_at)? });
    if let Some(user) = player(db)? {
        library["user"] = user;
    }
    #[derive(Serialize)]
    struct Snapshot {
        #[serde(flatten)]
        rest: Value,
        sets: Vec<Record>,
        maps: Vec<Record>,
    }
    Ok(serde_json::to_vec(&Snapshot { rest: library, sets, maps })?)
}

/// lazer's collections, then stable's, each with how many of its maps aren't here.
fn collections(db: &Connection, map_at: &HashMap<String, usize>) -> Result<Vec<Value>> {
    let mut query = db.prepare("SELECT id, name, source = 'stable' AS other FROM lazer_collections ORDER BY other, position")?;
    let mut items = db.prepare("SELECT md5 FROM lazer_collection_items WHERE collection_id = ?1 ORDER BY position")?;
    let mut all = Vec::new();
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let wanted = items.query_map([&id], |item| item.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let here: Vec<usize> = wanted.iter().filter_map(|md5| map_at.get(md5).copied()).collect();
        let mut collection = json!({ "id": id, "name": row.get::<_, String>(1)?, "missing": wanted.len() - here.len(), "maps": here });
        if row.get(2)? {
            collection["from"] = "stable".into();
        }
        all.push(collection);
    }
    Ok(all)
}

/// Whoever most of the scores here are by.
fn player(db: &Connection) -> Result<Option<Value>> {
    let sql = "SELECT user, max(user_id) FROM scores WHERE user != '' GROUP BY user ORDER BY count(*) DESC LIMIT 1";
    let found = db.query_row(sql, [], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?))).optional()?;
    Ok(found.map(|(name, id)| match id {
        // 0 and 1 are lazer's guest and its own plays
        Some(id) if id > 1 => json!({ "name": name, "id": id }),
        _ => json!({ "name": name }),
    }))
}

/// lazer's settings for osu!mania that the playfield follows: how fast notes come, and from where.
fn mania(db: &Connection) -> Result<Value> {
    let kept: Value = db::get_meta(db, "lazer.maniaSettings")?.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
    let mut settings = json!({});
    if let Some(speed) = kept["ScrollSpeed"].as_str().and_then(|text| text.trim().parse::<f64>().ok()).filter(|speed| speed.is_finite() && *speed > 0.0) {
        settings["scrollSpeed"] = speed.into();
    }
    if let Some(way @ ("Down" | "Up")) = kept["ScrollDirection"].as_str() {
        settings["scrollDirection"] = way.into();
    }
    Ok(settings)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library(name: &str, rows: &str) -> Value {
        let dir = std::env::temp_dir().join(format!("osu-mate-library-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let db = db::open(&dir.join("library.db")).unwrap();
        db.execute_batch(rows).unwrap();
        let json = serde_json::from_slice(&snapshot_json(&db).unwrap()).unwrap();
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
        json
    }

    #[test]
    fn says_only_what_there_is_to_say() {
        let v = library(
            "values",
            "INSERT INTO sets (id, title, title_unicode, artist, date_added, bg, audio, preview_time) VALUES
                 ('old', 'Song', 'Song', 'Someone', 1, 'b', 'a', 5), ('new', 'Neu', 'ノイ', '', 2, NULL, NULL, NULL);
             UPDATE sets SET protected = 1, online_id = 9 WHERE id = 'new';
             INSERT INTO maps (id, set_id, version, ruleset_id, ruleset, sr, hash, bg, audio, preview_time, hidden) VALUES
                 ('hard', 'old', 'Hard', 3, 'mania', 4.5, NULL, 'b', 'a2', 5, 0), ('easy', 'old', 'Easy', 3, 'mania', -1, 'h', 'b2', 'a', 5, 1),
                 ('odd', 'new', 'true', NULL, 'rush', NULL, NULL, NULL, NULL, NULL, 0);
             INSERT INTO meta VALUES ('lazer.lastScan', '10'), ('stable.lastScan', '12'),
                 ('lazer.maniaSettings', '{\"ScrollSpeed\":\" 28.5\",\"ScrollDirection\":\"Sideways\"}');
             INSERT INTO scores (id, user, user_id) VALUES ('1', 'me', 1), ('2', 'me', 77), ('3', 'you', 5), ('4', '', 6), ('5', '', 6), ('6', '', 6);",
        );
        assert_eq!((&v["scannedAt"], &v["mania"], &v["user"]), (&json!(12), &json!({ "scrollSpeed": 28.5 }), &json!({ "name": "me", "id": 77 })));
        assert_eq!(v["sets"][0], json!({ "id": "new", "onlineId": 9, "status": -3, "added": 2, "title": "Neu", "titleUnicode": "ノイ", "artist": "", "creator": "", "protected": true, "maps": [0] }));
        assert_eq!(v["sets"][1], json!({ "id": "old", "status": -3, "added": 1, "title": "Song", "artist": "Someone", "creator": "", "bg": "b", "audio": "a", "preview": 5, "maps": [1, 2] }));
        // a ruleset that isn't osu!'s keeps its name; text stays text
        assert_eq!((&v["maps"][0]["mode"], &v["maps"][0]["ruleset"], &v["maps"][0]["version"]), (&json!(-1), &json!("rush"), &json!("true")));
        let (easy, hard) = (&v["maps"][1], &v["maps"][2]);
        assert_eq!((&easy["id"], &easy["sr"], &easy["hidden"], &easy["bg"], &easy["set"]), (&json!("easy"), &json!(0), &json!(true), &json!("b2"), &json!(1)));
        assert!(easy.get("audio").is_none() && easy.get("preview").is_none() && easy.get("best").is_none());
        // a song of its own has a preview of its own, even at the same time
        assert_eq!((hard.get("bg"), &hard["audio"], &hard["preview"], hard.get("hidden")), (None, &json!("a2"), &json!(5), None));
    }

    #[test]
    fn what_both_games_have_is_lazers() {
        let v = library(
            "twins",
            "INSERT INTO sets (id, source, date_added) VALUES ('lazer', 'lazer', 3), ('copy', 'stable', 2), ('more', 'stable', 1);
             INSERT INTO maps (id, set_id, md5, ruleset_id) VALUES ('a', 'lazer', 'x', 0), ('b', 'copy', 'x', 0), ('c', 'more', 'x', 0), ('d', 'more', 'y', 0), ('e', 'more', NULL, 1);
             INSERT INTO lazer_collections (id, name, position, source) VALUES ('s', 'stable''s', 0, 'stable'), ('l', 'lazer''s', 1, 'lazer');
             INSERT INTO lazer_collection_items VALUES ('s', 'y', 0), ('s', 'x', 1), ('s', 'gone', 2);",
        );
        let ids = |list: &str| v[list].as_array().unwrap().iter().map(|x| x["id"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
        assert_eq!((ids("sets"), ids("maps")), (vec!["lazer".into(), "more".into()], vec!["a".to_owned(), "d".into(), "e".into()]));
        assert_eq!((v["sets"][0].get("from"), &v["sets"][1]["from"]), (None, &json!("stable")));
        assert_eq!(v["collections"], json!([{ "id": "l", "name": "lazer's", "maps": [], "missing": 0 }, { "id": "s", "name": "stable's", "maps": [1, 0], "missing": 1, "from": "stable" }]));
        assert!(v.get("user").is_none());
    }

    #[test]
    fn rulesets() {
        assert_eq!([ruleset_mode(Some(2), None), ruleset_mode(None, Some("fruits")), ruleset_mode(Some(9), Some("mania")), ruleset_mode(Some(-1), Some("rush")), ruleset_mode(None, None)], [2, 2, 3, -1, -1]);
    }
}
