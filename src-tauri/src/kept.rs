//! Things osu!mate remembers for the player beyond goals and collections (a play-later list, notes,
//! streaks, achievements): one JSON value per key, meaning whatever the UI says (src/lib/kept.ts).
//! And the backup: everything only osu!mate knows, in one file, and back.
use std::collections::HashSet;

use rusqlite::{params, types::ValueRef, Connection};
use serde_json::{json, Map, Value};

use crate::error::{Error, Result};

/// one value at most (a long list of notes is a few hundred kB)
const MAX_BYTES: usize = 4 * 1024 * 1024;
/// a backup file at most
pub const MAX_BACKUP: u64 = 256 * 1024 * 1024;
const FORMAT: i64 = 1;

/// What only osu!mate has, and what makes two rows the same one. Scores and beatmaps aren't here:
/// they come back from osu! and lazer. Parents before what points at them.
const TABLES: &[(&str, &[&str])] = &[
    ("goals", &["id"]),
    ("collections", &["id"]),
    ("collection_items", &["collection_id", "md5"]),
    ("pools", &["id"]),
    ("pool_maps", &["pool_id", "slot"]),
    ("pool_matches", &["id"]),
    ("live_plays", &["id"]),
    ("attempts", &["md5", "started"]),
];
/// Preferences that belong to this computer, not the player.
/// The Discord webhook is a secret: a backup may be handed around.
const LOCAL_PREFS: &[&str] = &["obs", "heart", "webhook", "tray"];

/// Not a numbered migration: branches add those on their own (see db.rs).
pub fn ensure_table(conn: &Connection) -> Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS kept (key TEXT PRIMARY KEY, data TEXT NOT NULL);")?;
    Ok(())
}

pub fn all(conn: &Connection) -> Result<Map<String, Value>> {
    let mut st = conn.prepare("SELECT key, data FROM kept")?;
    let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let mut out = Map::new();
    for row in rows {
        let (key, data) = row?;
        if let Ok(v) = serde_json::from_str(&data) {
            out.insert(key, v);
        }
    }
    Ok(out)
}

/// Keeps a value; null forgets it.
pub fn set(conn: &Connection, key: &str, value: &Value) -> Result<()> {
    if key.is_empty() || key.len() > 64 {
        return Err(Error::known("bad-file", "That can't be kept."));
    }
    if value.is_null() {
        conn.execute("DELETE FROM kept WHERE key = ?1", [key])?;
        return Ok(());
    }
    let data = serde_json::to_string(value)?;
    if data.len() > MAX_BYTES {
        return Err(Error::known("bad-file", "That can't be kept."));
    }
    conn.execute("INSERT INTO kept (key, data) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET data = excluded.data", params![key, data])?;
    Ok(())
}

fn dump(conn: &Connection, table: &str) -> Result<Vec<Value>> {
    let mut st = conn.prepare(&format!("SELECT * FROM {table}"))?;
    let cols: Vec<String> = st.column_names().iter().map(|c| c.to_string()).collect();
    let mut rows = st.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let mut o = Map::new();
        for (i, c) in cols.iter().enumerate() {
            let v = match r.get_ref(i)? {
                ValueRef::Integer(n) => json!(n),
                ValueRef::Real(f) => json!(f),
                ValueRef::Text(t) => json!(String::from_utf8_lossy(t)),
                ValueRef::Null | ValueRef::Blob(_) => Value::Null,
            };
            o.insert(c.clone(), v);
        }
        out.push(Value::Object(o));
    }
    Ok(out)
}

pub fn backup(conn: &Connection, prefs: &Map<String, Value>, made: i64) -> Result<Value> {
    let mut tables = Map::new();
    for (table, _) in TABLES {
        tables.insert(table.to_string(), Value::Array(dump(conn, table)?));
    }
    let prefs: Map<String, Value> = prefs.iter().filter(|(k, _)| !LOCAL_PREFS.contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect();
    Ok(json!({ "app": "osu!mate", "backup": FORMAT, "made": made, "prefs": prefs, "kept": all(conn)?, "tables": tables }))
}

#[derive(Debug, Default, serde::Serialize)]
pub struct Restored {
    /// rows that weren't here yet
    pub added: usize,
    pub made: i64,
}

fn unreadable() -> Error {
    Error::known("bad-file", "That isn't a backup made by osu!mate.")
}

/// Puts a backup back: rows that are missing are added, nothing that's here is removed or
/// replaced; the kept values and preferences are the backup's. All of it or nothing.
pub fn restore(conn: &mut Connection, file: &Value) -> Result<(Restored, Map<String, Value>)> {
    if file["app"] != "osu!mate" || !file["backup"].is_i64() || !file["tables"].is_object() {
        return Err(unreadable());
    }
    if file["backup"].as_i64() > Some(FORMAT) {
        return Err(Error::known("bad-file", "That backup is from a newer osu!mate. Update first."));
    }
    let mut done = Restored { added: 0, made: file["made"].as_i64().unwrap_or(0) };
    let tx = conn.transaction()?;
    for (table, same) in TABLES {
        let Some(rows) = file["tables"][table].as_array() else { continue };
        // only columns this table has: names from the file never reach the SQL otherwise
        let cols: HashSet<String> = {
            let mut st = tx.prepare("SELECT name FROM pragma_table_info(?1)")?;
            let names = st.query_map([table], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            names
        };
        for row in rows {
            let Some(o) = row.as_object() else { continue };
            // tries are numbered here as they come
            let fields: Vec<(&String, &Value)> = o.iter().filter(|(k, _)| cols.contains(*k) && !(*table == "attempts" && *k == "id")).collect();
            if !same.iter().all(|k| o.get(*k).is_some_and(|v| !v.is_null())) {
                continue;
            }
            let names = fields.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>().join(", ");
            let marks = (1..=fields.len()).map(|i| format!("?{i}")).collect::<Vec<_>>().join(", ");
            let is_same = same.iter().map(|k| format!("{k} = ?{}", fields.iter().position(|(f, _)| f == k).unwrap_or(0) + 1)).collect::<Vec<_>>().join(" AND ");
            let values: Vec<rusqlite::types::Value> = fields
                .iter()
                .map(|(_, v)| match v {
                    Value::Null => rusqlite::types::Value::Null,
                    Value::Bool(b) => (*b as i64).into(),
                    Value::Number(n) => n.as_i64().map(Into::into).unwrap_or_else(|| n.as_f64().unwrap_or(0.0).into()),
                    Value::String(s) => s.clone().into(),
                    other => other.to_string().into(),
                })
                .collect();
            // a row whose parent is gone (or that is broken) is left out, not the whole backup
            done.added += tx
                .execute(
                    &format!("INSERT INTO {table} ({names}) SELECT {marks} WHERE NOT EXISTS (SELECT 1 FROM {table} WHERE {is_same})"),
                    rusqlite::params_from_iter(values),
                )
                .unwrap_or(0);
        }
    }
    if let Some(kept) = file["kept"].as_object() {
        for (k, v) in kept {
            set(&tx, k, v)?;
        }
    }
    tx.commit()?;
    let prefs = file["prefs"].as_object().map(|p| p.iter().filter(|(k, _)| !LOCAL_PREFS.contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default();
    Ok((done, prefs))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh(name: &str) -> (std::path::PathBuf, Connection) {
        let p = std::env::temp_dir().join(format!("osumate-kept-{name}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&p);
        let c = crate::db::open(&p).unwrap();
        (p, c)
    }

    fn fill(c: &Connection) {
        c.execute_batch(
            "INSERT INTO goals VALUES ('g1', 1, '{\"id\":\"g1\"}');
             INSERT INTO collections (id, name, created, position) VALUES ('c1', 'Mine', 1, 0);
             INSERT INTO collection_items VALUES ('c1', 'aa', 1);
             INSERT INTO attempts (md5, mode, started, ended, outcome, reached, accuracy) VALUES ('aa', 0, 5, 9, 'fail', 4, 0.5);",
        )
        .unwrap();
        set(c, "later", &json!([1, 2])).unwrap();
    }

    #[test]
    fn keeps_and_forgets() {
        let (_p, c) = fresh("set");
        set(&c, "a", &json!({ "x": 1 })).unwrap();
        assert_eq!(all(&c).unwrap()["a"]["x"], 1);
        set(&c, "a", &Value::Null).unwrap();
        assert!(all(&c).unwrap().is_empty());
        assert!(set(&c, "", &json!(1)).is_err());
    }

    #[test]
    fn a_backup_comes_back_once() {
        let (_a, from) = fresh("from");
        fill(&from);
        let prefs = json!({ "theme": "oled", "obs": { "host": "x" } });
        let file = backup(&from, prefs.as_object().unwrap(), 77).unwrap();
        assert!(file["prefs"].get("obs").is_none());
        let (_b, mut to) = fresh("to");
        let (done, prefs) = restore(&mut to, &file).unwrap();
        assert_eq!((done.added, done.made), (4, 77));
        assert_eq!(prefs["theme"], "oled");
        assert_eq!(all(&to).unwrap()["later"], json!([1, 2]));
        // again: nothing twice
        assert_eq!(restore(&mut to, &file).unwrap().0.added, 0);
        // and over what's already there
        let mut from = from;
        assert_eq!(restore(&mut from, &file).unwrap().0.added, 0);
    }

    #[test]
    fn turns_down_other_files() {
        let (_p, mut c) = fresh("bad");
        assert!(restore(&mut c, &json!({ "app": "other" })).is_err());
        assert!(restore(&mut c, &json!({ "app": "osu!mate", "backup": 99, "tables": {} })).is_err());
        // a made-up column is ignored, a hostile one never reaches the SQL
        let f = json!({ "app": "osu!mate", "backup": 1, "tables": { "goals": [{ "id": "z", "created": 1, "data": "{}", "x); DROP TABLE goals; --": 1 }] } });
        assert_eq!(restore(&mut c, &f).unwrap().0.added, 1);
    }
}
