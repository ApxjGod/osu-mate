//! osu!lazer's library, into osu!mate's database.
//!
//! Only .NET can read lazer's database (a Realm), so a helper program does that: `osu-mate-reader`
//! (sidecar/LazerReader) writes everything osu!mate wants to know as one JSON file. What's in it goes
//! into the tables as the lists of columns below say: a column, and the JSON's name for it.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsStr;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

use rusqlite::types::Value as Sql;
use rusqlite::{params_from_iter, Connection, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::db::{self, Rows};
use crate::error::{Error, Result};
use crate::paths::LazerInstall;

/// The JSON's `format` this can read; the helper's `Format` says which one it writes.
const FORMAT: u64 = 1;

pub fn now_ms() -> i64 {
    std::time::UNIX_EPOCH.elapsed().map_or(0, |since| since.as_millis() as i64)
}

// ── the helper ─────────────────────────────────────────────────────────────

/// Keeps a console program from opening a window of its own on Windows.
pub fn windowless(program: &mut Command) -> &mut Command {
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(program, 0x0800_0000); // CREATE_NO_WINDOW
    program
}

/// Starts the helper, which Tauri puts next to osu!mate's own program.
fn start(arguments: &[&OsStr]) -> Result<Child> {
    let helper = std::env::current_exe()?.with_file_name(format!("osu-mate-reader{}", std::env::consts::EXE_SUFFIX));
    if !helper.is_file() {
        return Err(Error::known("sidecar-missing", format!("The lazer reader is missing ({}). Run `npm run sidecar`.", helper.display())));
    }
    let mut command = Command::new(helper);
    command.args(arguments).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    Ok(windowless(&mut command).spawn()?)
}

/// Waits for the helper and hands on each line it says. If it fails, its last words are the error.
fn listen(mut helper: Child, mut line: impl FnMut(&str)) -> Result<()> {
    let complaints = helper.stderr.take();
    // both have to be read at once: a full pipe would stop the helper
    let complaints = std::thread::spawn(move || {
        let mut text = Vec::new();
        complaints.map(|mut from| from.read_to_end(&mut text));
        String::from_utf8_lossy(&text).into_owned()
    });
    for said in helper.stdout.take().into_iter().flat_map(|from| BufReader::new(from).lines()) {
        line(&said?);
    }
    let ended = helper.wait()?;
    let complaints = complaints.join().unwrap_or_default();
    if ended.success() { Ok(()) } else { Err(failure(&complaints)) }
}

/// What a line "error <code> <message>" means to osu!mate.
fn failure(complaints: &str) -> Error {
    let line = complaints.lines().find_map(|line| line.strip_prefix("error ")).unwrap_or(complaints).trim();
    let (code, message) = line.split_once(' ').unwrap_or(("", line));
    match code {
        "unsupported-format" => Error::known("lazer-format", message),
        "not-found" => Error::known("lazer-not-found", message),
        _ => Error::known("lazer-read-failed", format!("Reading lazer's database failed: {message}")),
    }
}

/// Writes the library in lazer's data folder `storage` to `out`. `progress`: what's being read, how
/// many are done, and of how many.
pub fn run_export(storage: &Path, out: &Path, mut progress: impl FnMut(&str, u64, u64)) -> Result<()> {
    let database = storage.join("client.realm");
    listen(start(&["export".as_ref(), database.as_ref(), out.as_ref()])?, |line| {
        if let ["progress", what, done, of] = line.split_whitespace().collect::<Vec<_>>()[..] {
            progress(what, done.parse().unwrap_or(0), of.parse().unwrap_or(0));
        }
    })
}

/// Unpacks what lazer's own skins are made of from `dll` (its osu.Game.Resources) into `out`.
pub fn run_skin_resources(dll: &Path, out: &Path) -> Result<()> {
    listen(start(&["skin-resources".as_ref(), dll.as_ref(), out.as_ref()])?, |_| ())
}

// ── what goes where ────────────────────────────────────────────────────────

type Object = Map<String, Value>;
type Columns = [(&'static str, &'static str)];

const SET: &Columns = &[
    ("id", "id"),
    ("online_id", "onlineId"),
    ("status", "status"),
    ("date_added", "dateAdded"),
    ("date_submitted", "dateSubmitted"),
    ("date_ranked", "dateRanked"),
    ("protected", "protected"),
    ("sounds", "sounds"),
    ("files", "files"),
    ("hash", "hash"),
];

/// A set has no names of its own in lazer: they're one of its difficulties'.
const SONG: &Columns = &[
    ("title", "title"),
    ("title_unicode", "titleUnicode"),
    ("artist", "artist"),
    ("artist_unicode", "artistUnicode"),
    ("creator", "creator"),
    ("creator_id", "creatorId"),
    ("source_text", "source"),
    ("tags", "tags"),
];

const MAP: &Columns = &[
    ("id", "id"),
    ("online_id", "onlineId"),
    ("version", "version"),
    ("ruleset", "ruleset"),
    ("ruleset_id", "rulesetId"),
    ("status", "status"),
    ("hash", "hash"),
    ("md5", "md5"),
    ("sr", "sr"),
    ("bpm", "bpm"),
    ("length", "length"),
    ("objects", "objects"),
    ("end_objects", "endObjects"),
    ("last_played", "lastPlayed"),
    ("last_update", "lastUpdate"),
    ("hidden", "hidden"),
    ("hp", "hp"),
    ("cs", "cs"),
    ("od", "od"),
    ("ar", "ar"),
    ("bg", "bg"),
    ("audio", "audio"),
    ("preview_time", "previewTime"),
    ("audio_file", "audioFile"),
    ("bg_file", "bgFile"),
];

const SCORE: &Columns = &[
    ("id", "id"),
    ("map_id", "mapId"),
    ("map_md5", "mapMd5"),
    ("ruleset", "ruleset"),
    ("total_score", "totalScore"),
    ("accuracy", "accuracy"),
    ("max_combo", "maxCombo"),
    ("rank", "rank"),
    ("pp", "pp"),
    ("date", "date"),
    ("mods", "mods"),
    ("statistics", "statistics"),
    ("maximum_statistics", "maximumStatistics"),
    ("online_id", "onlineId"),
    ("legacy", "legacy"),
    ("user", "user"),
    ("user_id", "userId"),
    ("replay", "replay"),
];

const SKIN: &Columns = &[("id", "id"), ("name", "name"), ("creator", "creator"), ("protected", "protected"), ("files", "files")];

const COLLECTION: &Columns = &[("id", "id"), ("name", "name"), ("modified", "modified")];

/// A table's columns: those out of the JSON, then those worked out here.
fn rows<'c>(db: &'c Connection, or: &str, table: &str, read: &[&Columns], more: &[&'static str]) -> Result<Rows<'c>> {
    let columns: Vec<&str> = read.iter().flat_map(|columns| columns.iter().map(|(column, _)| *column)).chain(more.iter().copied()).collect();
    Rows::into(db, or, table, &columns)
}

/// `object`'s values for `columns`. Lists stay JSON.
fn values<'a>(object: &'a Object, columns: &'a Columns) -> impl Iterator<Item = Sql> + 'a {
    columns.iter().map(|(_, name)| match object.get(*name) {
        None | Some(Value::Null) => Sql::Null,
        Some(Value::Bool(yes)) => Sql::Integer(i64::from(*yes)),
        Some(Value::Number(n)) => n.as_i64().map(Sql::Integer).or(n.as_f64().map(Sql::Real)).unwrap_or(Sql::Null),
        Some(Value::String(text)) => Sql::Text(text.clone()),
        Some(list) => Sql::Text(list.to_string()),
    })
}

fn text<'a>(object: &'a Object, name: &str) -> &'a str {
    object.get(name).and_then(Value::as_str).unwrap_or("")
}

fn text_or_null(text: Option<&str>) -> Sql {
    text.map_or(Sql::Null, |text| Sql::Text(text.to_owned()))
}

// ── reading it in ──────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct ReadSet {
    #[serde(default)]
    maps: Vec<Object>,
    #[serde(flatten)]
    set: Object,
}

#[derive(Deserialize)]
struct ReadCollection {
    #[serde(default)]
    md5s: Vec<String>,
    #[serde(flatten)]
    collection: Object,
}

/// The helper's JSON. Older helpers didn't write all of it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Export {
    format: u64,
    sets: Vec<ReadSet>,
    #[serde(default)]
    scores: Vec<Object>,
    #[serde(default)]
    collections: Vec<ReadCollection>,
    #[serde(default)]
    skins: Vec<Object>,
    #[serde(default)]
    ruleset_settings: Vec<Object>,
    #[serde(default)]
    key_bindings: Vec<Object>,
}

#[derive(Debug, Clone, Copy, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportCounts {
    pub sets: usize,
    pub maps: usize,
    pub scores: usize,
    pub collections: usize,
    pub skins: usize,
}

/// Puts what's in `file` in the place of everything read from lazer before. If that fails, all stays
/// as it was.
pub fn import(conn: &mut Connection, file: &Path, install: &LazerInstall) -> Result<ImportCounts> {
    let export: Export = serde_json::from_slice(&std::fs::read(file)?)?;
    if export.format != FORMAT {
        let format = export.format;
        return Err(Error::known("lazer-read-failed", format!("Unexpected export format {format} (expected {FORMAT})")));
    }
    let tx = conn.transaction()?;
    // the same tables have osu!stable's, whose scores begin with "st-"
    tx.execute_batch(
        "DELETE FROM sets WHERE source = 'lazer';
         DELETE FROM lazer_collections WHERE source = 'lazer';
         DELETE FROM scores WHERE id NOT LIKE 'st-%';
         DELETE FROM skins;",
    )?;
    let (sets, maps) = put_sets(&tx, &export.sets)?;
    let mut scores = rows(&tx, "REPLACE", "scores", &[SCORE], &[])?;
    for score in &export.scores {
        scores.put(params_from_iter(values(score, SCORE)))?;
    }
    drop(scores);
    put_collections(&tx, &export.collections)?;
    let counts = ImportCounts { sets, maps, scores: export.scores.len(), collections: export.collections.len(), skins: put_skins(&tx, &export.skins)? };

    let read = [
        ("maniaSettings", mania_settings(&export.ruleset_settings).to_string()),
        ("keyBindings", key_bindings(&export.key_bindings).to_string()),
        ("counts", json!(counts).to_string()),
        ("skins", counts.skins.to_string()),
        // the database as it was, to tell whether it has changed since
        ("storage", install.storage.clone()),
        ("realmSize", install.realm_size.to_string()),
        ("realmModified", install.realm_modified.to_string()),
        ("lastScan", now_ms().to_string()),
        // what osu!mate didn't always read: without one of these, it has to read again
        ("setSounds", "1".into()),
        ("setFiles", "1".into()),
        ("mapFiles", "1".into()),
    ];
    for (name, value) in read {
        db::set_meta(&tx, &format!("lazer.{name}"), &value)?;
    }
    tx.commit()?;
    Ok(counts)
}

/// The value most of them have; of several, the one that comes first.
pub fn most_common<'a>(values: impl Iterator<Item = Option<&'a str>>) -> Option<&'a str> {
    let mut seen: HashMap<&str, (usize, std::cmp::Reverse<usize>)> = HashMap::new();
    for (at, value) in values.flatten().enumerate() {
        seen.entry(value).or_insert((0, std::cmp::Reverse(at))).0 += 1;
    }
    seen.into_iter().max_by_key(|(_, rank)| *rank).map(|(value, _)| value)
}

fn put_sets(tx: &Transaction, sets: &[ReadSet]) -> Result<(usize, usize)> {
    let mut set_rows = rows(tx, "ABORT", "sets", &[SET, SONG], &["source", "bg", "audio", "preview_time"])?;
    let mut map_rows = rows(tx, "ABORT", "maps", &[MAP], &["set_id"])?;
    let mut counts = (0, 0);
    for ReadSet { set, maps } in sets {
        let id = text(set, "id");
        // the difficulty that speaks for the set: one with a title, best one that can be seen
        let named = |map: &&Object| !text(map, "title").is_empty();
        let seen = |map: &&Object| map.get("hidden") != Some(&Value::Bool(true));
        let Some(song) = maps.iter().filter(seen).find(named).or(maps.iter().find(named)).or(maps.first()).filter(|_| !id.is_empty()) else { continue };
        let most = |name: &str| most_common(maps.iter().map(|map| map.get(name).and_then(Value::as_str)));
        let audio = most("audio");
        let preview = |map: &Object| map.get("previewTime").and_then(Value::as_i64);
        let with_audio = maps.iter().find(|map| map.get("audio").and_then(Value::as_str) == audio);
        let made = [Sql::Text("lazer".into()), text_or_null(most("bg")), text_or_null(audio), with_audio.and_then(preview).or(preview(song)).map_or(Sql::Null, Sql::Integer)];
        counts.0 += set_rows.put(params_from_iter(values(set, SET).chain(values(song, SONG)).chain(made)))?;
        for map in maps {
            let row = MAP.iter().zip(values(map, MAP)).map(|((column, _), value)| match (*column, value) {
                ("audio_file" | "bg_file", Sql::Text(name)) => text_or_null(Some(name.trim()).filter(|name| !name.is_empty())),
                (_, value) => value,
            });
            counts.1 += map_rows.put(params_from_iter(row.chain([Sql::Text(id.to_owned())])))?;
        }
    }
    Ok(counts)
}

fn put_collections(tx: &Transaction, collections: &[ReadCollection]) -> Result<()> {
    let mut collection_rows = rows(tx, "ABORT", "lazer_collections", &[COLLECTION], &["position"])?;
    let mut items = Rows::into(tx, "ABORT", "lazer_collection_items", &["collection_id", "md5", "position"])?;
    for (position, ReadCollection { collection, md5s }) in collections.iter().enumerate() {
        let row = values(collection, COLLECTION).zip(COLLECTION).map(|(value, (column, _))| match (*column, value) {
            ("name", Sql::Null) => Sql::Text("Collection".into()),
            (_, value) => value,
        });
        collection_rows.put(params_from_iter(row.chain([Sql::Integer(position as i64)])))?;
        for (at, md5) in md5s.iter().enumerate() {
            items.put((text(collection, "id"), md5, at as i64))?;
        }
    }
    Ok(())
}

fn put_skins(tx: &Transaction, skins: &[Object]) -> Result<usize> {
    let mut skin_rows = rows(tx, "REPLACE", "skins", &[SKIN], &["kind", "position"])?;
    let mut count = 0;
    for (position, skin) in skins.iter().enumerate().filter(|(_, skin)| !text(skin, "id").is_empty()) {
        let kind = crate::skins::kind_of(skin.get("instantiationInfo").and_then(Value::as_str));
        count += skin_rows.put(params_from_iter(values(skin, SKIN).chain([Sql::Text(kind.into()), Sql::Integer(position as i64)])))?;
    }
    Ok(count)
}

/// osu!mania's settings by name: the playfield scrolls as it does in lazer.
fn mania_settings(settings: &[Object]) -> Value {
    let mania = settings.iter().filter(|setting| text(setting, "ruleset") == "mania" && setting.get("variant").and_then(Value::as_i64).unwrap_or(0) == 0);
    mania.filter(|setting| setting.contains_key("key")).map(|setting| (text(setting, "key").to_owned(), Value::from(text(setting, "value")))).collect()
}

/// The keys that play each action, as numbers of osu!framework's InputKey: "ruleset/variant" has a
/// list with the keys of action 0, of action 1 … (osu!mania's actions are its columns). Several keys
/// at once are no way to play, so such bindings aren't in it.
fn key_bindings(bindings: &[Object]) -> Value {
    let mut played: BTreeMap<String, Vec<Vec<i64>>> = BTreeMap::new();
    for binding in bindings {
        let ruleset = text(binding, "ruleset");
        let action = binding.get("action").and_then(Value::as_u64).filter(|action| *action < 64);
        let key = text(binding, "keys").trim().parse::<i64>().ok().filter(|key| *key > 0);
        let (true, Some(action), Some(key)) = (["osu", "taiko", "fruits", "mania"].contains(&ruleset), action, key) else { continue };
        let variant = binding.get("variant").and_then(Value::as_i64).unwrap_or(0);
        let actions = played.entry(format!("{ruleset}/{variant}")).or_default();
        actions.resize(actions.len().max(action as usize + 1), Vec::new());
        if !actions[action as usize].contains(&key) {
            actions[action as usize].push(key);
        }
    }
    json!(played)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A database and a file for it, gone afterwards.
    struct Place(PathBuf);

    impl Place {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("osu-mate-lazer-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Place(dir)
        }

        fn read(&self, conn: &mut Connection, export: &Value) -> Result<ImportCounts> {
            let file = self.0.join("export.json");
            std::fs::write(&file, export.to_string()).unwrap();
            import(conn, &file, &install())
        }
    }

    impl Drop for Place {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn install() -> LazerInstall {
        LazerInstall { path: "x".into(), storage: "x".into(), realm_size: 1, realm_modified: 1 }
    }

    fn one<T: rusqlite::types::FromSql>(conn: &Connection, sql: &str) -> T {
        conn.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn the_most_common_or_the_first() {
        assert_eq!(most_common([Some("a"), Some("b"), Some("b"), None, Some("a"), Some("c")].into_iter()), Some("a"));
        assert_eq!(most_common([Some("x"), Some("y"), Some("y")].into_iter()), Some("y"));
        assert_eq!(most_common([None, None].into_iter()), None);
    }

    #[test]
    fn a_library_replaces_the_one_before() {
        let place = Place::new("import");
        let mut conn = db::open(&place.0.join("t.db")).unwrap();
        conn.execute_batch("INSERT INTO sets (id, source) VALUES ('st-1', 'stable'); INSERT INTO scores (id) VALUES ('st-2');").unwrap();
        let mut export = json!({
            "format": 1, "source": "lazer",
            "sets": [
                { "id": "a", "onlineId": 7, "protected": true, "hash": "h", "sounds": [["hit.wav", "f1"]], "maps": [
                    { "id": "a1", "title": "Hidden", "hidden": true, "audio": "one", "previewTime": 5 },
                    { "id": "a2", "title": "Seen", "artist": "Aya", "version": "Easy", "sr": 3, "bg": "pic", "audio": "two", "previewTime": 9, "bgFile": " bg.jpg ", "audioFile": " " },
                    { "id": "a3", "title": "Other", "audio": "two", "previewTime": 11, "ruleset": "mania", "rulesetId": 3 } ] },
                { "id": "empty", "maps": [] },
                { "id": "", "maps": [{ "id": "lost" }] } ],
            "scores": [{ "id": "s", "mapMd5": "m", "accuracy": 1, "legacy": true, "mods": "[]" }],
            "collections": [{ "id": "c", "md5s": ["m", "n"] }],
            "skins": [{ "id": "k", "name": "Mine", "instantiationInfo": "osu.Game.Skinning.ArgonSkin, osu.Game", "files": [["a.png", "f"]] }, { "id": "" }],
        });
        for _ in 0..2 {
            let counts = place.read(&mut conn, &export).unwrap();
            assert_eq!((counts.sets, counts.maps, counts.scores, counts.collections, counts.skins), (1, 3, 1, 1, 1));
        }
        let set: (String, String, String, String, i64, bool, String, String) = conn
            .query_row("SELECT title, artist, creator, audio, preview_time, protected, sounds, files FROM sets WHERE id = 'a'", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?))
            })
            .unwrap();
        assert_eq!(set, ("Seen".into(), "Aya".into(), "".into(), "two".into(), 9, true, r#"[["hit.wav","f1"]]"#.into(), "[]".into()));
        assert_eq!(one::<String>(&conn, "SELECT bg_file || ifnull(audio_file, '-') || typeof(sr) FROM maps WHERE id = 'a2'"), "bg.jpg-real");
        assert_eq!(one::<String>(&conn, "SELECT name || (SELECT count(*) FROM lazer_collection_items) FROM lazer_collections"), "Collection2");
        assert_eq!(one::<String>(&conn, "SELECT kind || files FROM skins"), r#"argon[["a.png","f"]]"#);
        // osu!stable's are still there
        assert_eq!(one::<i64>(&conn, "SELECT (SELECT count(*) FROM sets) * 10 + (SELECT count(*) FROM scores)"), 22);

        // one it can't read leaves everything as it was
        export["format"] = 2.into();
        assert_eq!(place.read(&mut conn, &export).unwrap_err().code(), "lazer-read-failed");
        export["format"] = 1.into();
        export["sets"][0]["maps"][1]["id"] = "a1".into();
        assert!(place.read(&mut conn, &export).is_err());
        assert_eq!(one::<i64>(&conn, "SELECT count(*) FROM maps"), 3);
    }

    #[test]
    fn keys_and_settings() {
        let object = |value: Value| value.as_object().unwrap().clone();
        let bind = |ruleset: &str, variant: i64, action: i64, keys: &str| object(json!({ "ruleset": ruleset, "variant": variant, "action": action, "keys": keys }));
        let keys = [bind("mania", 4, 1, "86"), bind("mania", 4, 1, "87"), bind("mania", 4, 1, "86"), bind("osu", 0, 0, "1,108"), bind("osu", 0, 0, "0"), bind("other", 0, 0, "5"), bind("osu", 0, 99, "5")];
        assert_eq!(key_bindings(&keys), json!({ "mania/4": [[], [86, 87]] }));
        let set = |ruleset: &str, variant: Value, key: &str| object(json!({ "ruleset": ruleset, "variant": variant, "key": key, "value": "8" }));
        assert_eq!(mania_settings(&[set("mania", Value::Null, "ScrollSpeed"), set("mania", 4.into(), "Other"), set("osu", 0.into(), "Trail")]), json!({ "ScrollSpeed": "8" }));
    }

    #[test]
    fn the_helpers_complaints() {
        assert_eq!(failure("warning\nerror unsupported-format Too new. Update.\n").to_string(), Error::known("lazer-format", "Too new. Update.").to_string());
        assert_eq!(failure("error not-found No database").code(), "lazer-not-found");
        assert_eq!(failure("boom").code(), "lazer-read-failed");
    }

    /// A real one: `OSU_MATE_TEST_EXPORT=<the helper's JSON> cargo test -- --ignored real_library`.
    /// With `OSU_MATE_TEST_STORAGE=<lazer's data folder>` its charts are analysed too, and
    /// `OSU_MATE_SNAPSHOT_OUT` gets what the window gets (for scripts/browser-preview).
    #[test]
    #[ignore = "needs OSU_MATE_TEST_EXPORT"]
    fn real_library() {
        let Some(file) = std::env::var_os("OSU_MATE_TEST_EXPORT") else { return };
        let place = Place::new("real");
        let mut conn = db::open(&place.0.join("t.db")).unwrap();
        let start = std::time::Instant::now();
        let counts = import(&mut conn, Path::new(&file), &install()).unwrap();
        println!("{counts:?} in {:?}", start.elapsed());
        if let Some(storage) = std::env::var_os("OSU_MATE_TEST_STORAGE") {
            let files = crate::paths::Files::lazer(&storage);
            let analysed = crate::charts::analyse_batch(&files, &crate::charts::pending(&conn).unwrap());
            crate::charts::store(&mut conn, &analysed).unwrap();
        }
        let snapshot = crate::library::snapshot_json(&conn).unwrap();
        let shown: Value = serde_json::from_slice(&snapshot).unwrap();
        for (name, count) in [("sets", counts.sets), ("maps", counts.maps), ("collections", counts.collections)] {
            assert_eq!(shown[name].as_array().unwrap().len(), count, "{name}");
        }
        if let Some(out) = std::env::var_os("OSU_MATE_SNAPSHOT_OUT") {
            std::fs::write(out, snapshot).unwrap();
        }
    }
}
