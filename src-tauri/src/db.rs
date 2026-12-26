//! osu!mate's own database: the library as it was last read from the games, and everything the
//! player makes in osu!mate.
//!
//! `TABLES` says what there has to be. Opening a database adds whatever it doesn't have yet, so one
//! of any earlier version becomes a current one without a history of changes to go through. A
//! column added later therefore needs a default, or has to allow NULL.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use rusqlite::{Connection, OptionalExtension};

use crate::error::Result;

/// osu!mate up to 1.7 numbered its changes and would do again what comes after this number, so
/// databases keep it: they stay good for both.
const NUMBERED_UP_TO: i64 = 22;

struct Table {
    name: &'static str,
    /// separated by commas
    columns: &'static str,
    /// a key over several columns
    key: &'static str,
    /// columns to find rows by
    indexes: &'static [(&'static str, &'static str)],
}

const fn table(name: &'static str, columns: &'static str) -> Table {
    Table { name, columns, key: "", indexes: &[] }
}

impl Table {
    const fn key(self, key: &'static str) -> Self {
        Table { key, ..self }
    }

    const fn indexed(self, indexes: &'static [(&'static str, &'static str)]) -> Self {
        Table { indexes, ..self }
    }
}

/// Times are unix milliseconds, lengths milliseconds; `md5` and `hash` (SHA-256) are a .osu file's.
const TABLES: &[Table] = &[
    table("meta", "key TEXT PRIMARY KEY, value TEXT NOT NULL"),
    // ── read from osu!lazer and osu!stable; reading again replaces it ──────
    // sounds, files: [name, hash] pairs as JSON; folder: a stable set's
    table(
        "sets",
        "id TEXT PRIMARY KEY, source TEXT NOT NULL DEFAULT 'lazer', online_id INTEGER, status INTEGER,
         date_added INTEGER, date_submitted INTEGER, date_ranked INTEGER, protected INTEGER NOT NULL DEFAULT 0,
         title TEXT NOT NULL DEFAULT '', title_unicode TEXT NOT NULL DEFAULT '',
         artist TEXT NOT NULL DEFAULT '', artist_unicode TEXT NOT NULL DEFAULT '',
         creator TEXT NOT NULL DEFAULT '', creator_id INTEGER, source_text TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '',
         bg TEXT, audio TEXT, preview_time INTEGER, sounds TEXT NOT NULL DEFAULT '[]', files TEXT NOT NULL DEFAULT '[]',
         hash TEXT, folder TEXT",
    ),
    // audio_file, bg_file: what the .osu names, there or not
    table(
        "maps",
        "id TEXT PRIMARY KEY, set_id TEXT NOT NULL REFERENCES sets(id) ON DELETE CASCADE, online_id INTEGER,
         version TEXT NOT NULL DEFAULT '', ruleset TEXT, ruleset_id INTEGER, status INTEGER, hash TEXT, md5 TEXT,
         sr REAL, bpm REAL, length REAL, objects INTEGER, end_objects INTEGER, last_played INTEGER, last_update INTEGER,
         hidden INTEGER NOT NULL DEFAULT 0, hp REAL, cs REAL, od REAL, ar REAL,
         bg TEXT, audio TEXT, preview_time INTEGER, audio_file TEXT, bg_file TEXT",
    )
    .indexed(&[("maps_set", "set_id"), ("maps_md5", "md5")]),
    // replay: its file's hash
    table(
        "scores",
        "id TEXT PRIMARY KEY, map_id TEXT, map_md5 TEXT, ruleset TEXT, total_score INTEGER, accuracy REAL, max_combo INTEGER,
         rank INTEGER, pp REAL, date INTEGER, mods TEXT, statistics TEXT, maximum_statistics TEXT, online_id INTEGER,
         legacy INTEGER NOT NULL DEFAULT 0, user TEXT, user_id INTEGER, replay TEXT",
    )
    .indexed(&[("scores_md5", "map_md5"), ("scores_online", "online_id")]),
    // both games' collections, whatever the name says
    table("lazer_collections", "id TEXT PRIMARY KEY, name TEXT NOT NULL, modified INTEGER, position INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'lazer'"),
    table("lazer_collection_items", "collection_id TEXT NOT NULL REFERENCES lazer_collections(id) ON DELETE CASCADE, md5 TEXT NOT NULL, position INTEGER NOT NULL")
        .indexed(&[("lazer_collection_items_c", "collection_id")]),
    table(
        "skins",
        "id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', creator TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL,
         protected INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL, files TEXT NOT NULL DEFAULT '[]'",
    ),
    table("stable_files", "key TEXT PRIMARY KEY, path TEXT NOT NULL"),
    // what was in a folder of stable's, to read only the changed ones again
    table("stable_folders", "folder TEXT PRIMARY KEY, stamp TEXT NOT NULL, data TEXT NOT NULL"),
    // ── worked out from files; a file's hash never means another file ──────
    table("file_sizes", "hash TEXT PRIMARY KEY, size INTEGER NOT NULL"),
    table("file_formats", "hash TEXT PRIMARY KEY, format TEXT NOT NULL"),
    // `version` is the analysis's: a newer one does it again
    table(
        "chart_stats",
        "hash TEXT PRIMARY KEY, version INTEGER NOT NULL, nps_avg REAL, nps_peak REAL, ln_time REAL, jack_ratio REAL,
         longest_burst INTEGER, tags TEXT NOT NULL DEFAULT '', patterns TEXT NOT NULL DEFAULT '[]', sr_ht REAL, sr_dt REAL,
         dan TEXT, dan_value REAL, category TEXT, sr REAL, msd REAL, msd_skill TEXT, msd_rates TEXT, notes_key TEXT, vibro INTEGER",
    ),
    // rate: × 100, wife: × 10000
    table("rate_stars", "hash TEXT NOT NULL, rate INTEGER NOT NULL, version INTEGER NOT NULL, sr REAL NOT NULL").key("hash, rate"),
    table("play_ssr", "hash TEXT NOT NULL, rate INTEGER NOT NULL, wife INTEGER NOT NULL, version INTEGER NOT NULL, ssr TEXT, vibro INTEGER")
        .key("hash, rate, wife"),
    table("osu_skill_charts", "hash TEXT NOT NULL, mods TEXT NOT NULL, rate INTEGER NOT NULL, version INTEGER NOT NULL, data BLOB NOT NULL")
        .key("hash, mods, rate"),
    // ── the signed-in player, from osu! ────────────────────────────────────
    table(
        "osu_beatmaps",
        "id INTEGER PRIMARY KEY, set_id INTEGER, md5 TEXT, mode INTEGER, version TEXT NOT NULL DEFAULT '', sr REAL, length REAL,
         title TEXT NOT NULL DEFAULT '', title_unicode TEXT NOT NULL DEFAULT '', artist TEXT NOT NULL DEFAULT '',
         artist_unicode TEXT NOT NULL DEFAULT '', creator TEXT NOT NULL DEFAULT ''",
    ),
    table(
        "osu_scores",
        "id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, beatmap_id INTEGER NOT NULL, mode INTEGER NOT NULL,
         total_score INTEGER NOT NULL DEFAULT 0, accuracy REAL NOT NULL DEFAULT 0, max_combo INTEGER NOT NULL DEFAULT 0,
         rank INTEGER NOT NULL DEFAULT -1, pp REAL, passed INTEGER NOT NULL DEFAULT 1, date INTEGER NOT NULL,
         mods TEXT NOT NULL DEFAULT '[]', statistics TEXT NOT NULL DEFAULT '{}', legacy_id INTEGER, best_pos INTEGER",
    )
    .indexed(&[("osu_scores_beatmap", "beatmap_id")]),
    table("osu_playcounts", "beatmap_id INTEGER PRIMARY KEY, count INTEGER NOT NULL, position INTEGER NOT NULL"),
    // ── plays seen while osu!mate was open ─────────────────────────────────
    table(
        "live_plays",
        "id TEXT PRIMARY KEY, md5 TEXT NOT NULL, mode INTEGER NOT NULL, player TEXT NOT NULL DEFAULT '', date INTEGER NOT NULL,
         accuracy REAL NOT NULL, rank TEXT, score INTEGER NOT NULL DEFAULT 0, combo INTEGER NOT NULL DEFAULT 0,
         mods TEXT NOT NULL DEFAULT '[]', rate REAL, statistics TEXT NOT NULL DEFAULT '{}', maximum_statistics TEXT NOT NULL DEFAULT '{}'",
    )
    .indexed(&[("live_plays_date", "date"), ("live_plays_md5", "md5")]),
    // every try, finished or not; heart*, hr_*: the pulse meanwhile
    table(
        "attempts",
        "id INTEGER PRIMARY KEY AUTOINCREMENT, md5 TEXT NOT NULL, mode INTEGER NOT NULL, client TEXT NOT NULL DEFAULT '',
         started INTEGER NOT NULL, ended INTEGER NOT NULL, outcome TEXT NOT NULL, reached INTEGER NOT NULL, failed_at INTEGER,
         first_object INTEGER, last_object INTEGER, accuracy REAL NOT NULL, score INTEGER NOT NULL DEFAULT 0,
         max_combo INTEGER NOT NULL DEFAULT 0, misses INTEGER NOT NULL DEFAULT 0, misses_at TEXT NOT NULL DEFAULT '[]',
         mods TEXT NOT NULL DEFAULT '', rate REAL NOT NULL DEFAULT 1, pp REAL, score_id INTEGER, rank TEXT,
         heart TEXT, hr_avg REAL, hr_max INTEGER, hr_min INTEGER, hr_fast REAL, heart_rr TEXT, hr_hrv REAL",
    )
    .indexed(&[("attempts_md5", "md5"), ("attempts_started", "started")]),
    // ── what the player makes: nothing else can bring it back ──────────────
    table("goals", "id TEXT PRIMARY KEY, created INTEGER NOT NULL, data TEXT NOT NULL"),
    // query: a smart collection's search; lazer_id: the collection of lazer's it belongs to
    table("collections", "id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL, position INTEGER NOT NULL, query TEXT, lazer_id TEXT"),
    table("collection_items", "collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE, md5 TEXT NOT NULL, added INTEGER NOT NULL")
        .key("collection_id, md5"),
    table(
        "pools",
        "id TEXT PRIMARY KEY, name TEXT NOT NULL, mode INTEGER NOT NULL, keys INTEGER, categories TEXT NOT NULL DEFAULT '[]',
         note TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL, position INTEGER NOT NULL DEFAULT 0",
    ),
    table(
        "pool_maps",
        "pool_id TEXT NOT NULL REFERENCES pools(id) ON DELETE CASCADE, slot TEXT NOT NULL, md5 TEXT, online_id INTEGER,
         note TEXT NOT NULL DEFAULT '', meta TEXT, added INTEGER NOT NULL",
    )
    .key("pool_id, slot"),
    table(
        "pool_matches",
        "id TEXT PRIMARY KEY, pool_id TEXT NOT NULL REFERENCES pools(id) ON DELETE CASCADE, red TEXT NOT NULL DEFAULT '',
         blue TEXT NOT NULL DEFAULT '', at INTEGER, best_of INTEGER NOT NULL DEFAULT 7, mp_id INTEGER,
         warmups INTEGER NOT NULL DEFAULT 0, first_pick TEXT, bans TEXT NOT NULL DEFAULT '[]', picks TEXT NOT NULL DEFAULT '[]',
         result TEXT, fetched INTEGER, note TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL",
    )
    .indexed(&[("pool_matches_pool", "pool_id")]),
];

/// Opens the database at `path`, new or of any version, ready for everything in `TABLES`.
pub fn open(path: &Path) -> Result<Connection> {
    std::fs::create_dir_all(path.parent().unwrap_or(Path::new(".")))?;
    let mut db = Connection::open(path)?;
    for (setting, value) in [("journal_mode", "WAL"), ("synchronous", "NORMAL"), ("foreign_keys", "ON"), ("temp_store", "MEMORY")] {
        // journal_mode answers with a row, the others don't
        db.pragma_update_and_check(None, setting, value, |_| Ok(())).optional()?;
    }
    complete(&mut db)?;
    crate::synced_scores::ensure_table(&db)?;
    crate::kept::ensure_table(&db)?;
    Ok(db)
}

/// Adds every table, column and index that isn't there, all of it or nothing.
fn complete(db: &mut Connection) -> Result<()> {
    let change = db.transaction()?;
    for Table { name, columns, key, indexes } in TABLES {
        let there: HashSet<String> =
            change.prepare_cached("SELECT name FROM pragma_table_info(?1)")?.query_map([name], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
        if there.is_empty() {
            let key = if key.is_empty() { String::new() } else { format!(", PRIMARY KEY ({key})") };
            change.execute_batch(&format!("CREATE TABLE {name} ({columns}{key})"))?;
        } else {
            for column in columns.split(',').map(str::trim) {
                if !there.contains(column.split(' ').next().unwrap_or_default()) {
                    change.execute_batch(&format!("ALTER TABLE {name} ADD COLUMN {column}"))?;
                }
            }
        }
        for (index, by) in *indexes {
            change.execute_batch(&format!("CREATE INDEX IF NOT EXISTS {index} ON {name}({by})"))?;
        }
    }
    let number: i64 = change.query_row("SELECT user_version FROM pragma_user_version", [], |row| row.get(0))?;
    if number < NUMBERED_UP_TO {
        change.pragma_update(None, "user_version", NUMBERED_UP_TO)?;
    }
    Ok(change.commit()?)
}

/// A single value kept under a name.
pub fn get_meta(db: &Connection, key: &str) -> Result<Option<String>> {
    Ok(db.prepare_cached("SELECT value FROM meta WHERE key = ?1")?.query_row([key], |row| row.get(0)).optional()?)
}

pub fn set_meta(db: &Connection, key: &str, value: &str) -> Result<()> {
    db.prepare_cached("REPLACE INTO meta (key, value) VALUES (?1, ?2)")?.execute([key, value])?;
    Ok(())
}

/// Puts many rows into the same columns of a table. A missing value becomes the column's default.
pub struct Rows<'c> {
    put: rusqlite::Statement<'c>,
}

impl<'c> Rows<'c> {
    /// `or`: what to do with a row that's there already, "REPLACE", "IGNORE" or "ABORT"
    pub fn into(db: &'c Connection, or: &str, table: &str, columns: &[&str]) -> Result<Self> {
        let mut defaults = db.prepare("SELECT name, dflt_value FROM pragma_table_info(?1) WHERE \"notnull\" AND dflt_value IS NOT NULL")?;
        let defaults = defaults.query_map([table], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<HashMap<String, String>>>()?;
        let values = columns.iter().enumerate().map(|(i, column)| match defaults.get(*column) {
            Some(default) => format!("ifnull(?{}, {default})", i + 1),
            None => format!("?{}", i + 1),
        });
        let values = values.collect::<Vec<_>>().join(", ");
        Ok(Rows { put: db.prepare(&format!("INSERT OR {or} INTO {table} ({}) VALUES ({values})", columns.join(", ")))? })
    }

    /// How many rows that made: 0 for one that was ignored.
    pub fn put(&mut self, row: impl rusqlite::Params) -> Result<usize> {
        Ok(self.put.execute(row)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn columns(db: &Connection, table: &str) -> Vec<String> {
        db.prepare("SELECT name FROM pragma_table_info(?1)").unwrap().query_map([table], |row| row.get(0)).unwrap().map(Result::unwrap).collect()
    }

    #[test]
    fn a_new_one_has_everything_and_opens_again() {
        let dir = std::env::temp_dir().join(format!("osu-mate-db-new-{}", std::process::id()));
        let path = dir.join("deeper").join("library.db");
        for round in ["first", "second"] {
            let db = open(&path).unwrap();
            for Table { name, columns: wanted, .. } in TABLES {
                assert_eq!(columns(&db, name).len(), wanted.split(',').count(), "{name}, {round}");
            }
            assert_eq!(get_meta(&db, "round").unwrap().as_deref(), (round == "second").then_some("first"));
            set_meta(&db, "round", "nothing").unwrap();
            set_meta(&db, "round", round).unwrap();
            let on: (String, i64, i64) = db
                .query_row("SELECT journal_mode, foreign_keys, user_version FROM pragma_journal_mode, pragma_foreign_keys, pragma_user_version", [], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .unwrap();
            assert_eq!(on, ("wal".into(), 1, NUMBERED_UP_TO));
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_old_one_keeps_its_rows_and_gets_the_rest() {
        let dir = std::env::temp_dir().join(format!("osu-mate-db-old-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("library.db");
        Connection::open(&path)
            .unwrap()
            .execute_batch(
                "CREATE TABLE collections (id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL, position INTEGER NOT NULL, query TEXT);
                 INSERT INTO collections VALUES ('c', 'Favourites', 1, 0, NULL);
                 CREATE TABLE attempts (id INTEGER PRIMARY KEY, md5 TEXT NOT NULL, started INTEGER NOT NULL);
                 INSERT INTO attempts VALUES (7, 'abc', 5);
                 PRAGMA user_version = 11;",
            )
            .unwrap();
        // what can't be empty and has no default can't be added: no version that was out lacks any of these
        Connection::open(&path)
            .unwrap()
            .execute_batch(
                "ALTER TABLE attempts ADD COLUMN mode INTEGER NOT NULL DEFAULT 3; ALTER TABLE attempts ADD COLUMN ended INTEGER NOT NULL DEFAULT 0;
                 ALTER TABLE attempts ADD COLUMN outcome TEXT NOT NULL DEFAULT ''; ALTER TABLE attempts ADD COLUMN reached INTEGER NOT NULL DEFAULT 0;
                 ALTER TABLE attempts ADD COLUMN accuracy REAL NOT NULL DEFAULT 1;",
            )
            .unwrap();
        let db = open(&path).unwrap();
        let row: (String, Option<String>) = db.query_row("SELECT name, lazer_id FROM collections", [], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        assert_eq!(row, ("Favourites".into(), None));
        assert_eq!(db.query_row("SELECT misses_at FROM attempts WHERE id = 7", [], |row| row.get::<_, String>(0)).unwrap(), "[]");
        assert!(columns(&db, "maps").contains(&"bg_file".into()));
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }
}
