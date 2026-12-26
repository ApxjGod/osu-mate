//! osu!stable's library, into the same tables as lazer's. It's only ever read.
//!
//! lazer names its files by their content, stable leaves them in folders with names of their own. So
//! each file gets a key here (`file_key`), made from where it is, its size and when it was changed, and
//! `stable_files` says which file a key is. A changed file has another key, and what's remembered
//! under a key therefore never gets old, the same as with lazer's.
//!
//! Going through thousands of folders takes a while. What was in each one is kept
//! (`stable_folders`), and only those that changed are gone through again.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, Metadata};
use std::io::{BufRead, BufReader};
use std::path::{Component, Path};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::MutexGuard;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::db::{self, Rows};
use crate::error::Result;
use crate::lazer::most_common;
use crate::paths::{StableFiles, StableInstall};
pub use crate::stable_data::main_bpm;
use crate::stable_data::{self, Difficulty, Play};

const RULESETS: [&str; 4] = ["osu", "taiko", "fruits", "mania"];

// ── files ──────────────────────────────────────────────────────────────────

fn since_1970(time: std::io::Result<SystemTime>) -> Option<std::time::Duration> {
    time.ok()?.duration_since(UNIX_EPOCH).ok()
}

fn changed_ns(file: &Metadata) -> u128 {
    since_1970(file.modified()).map_or(0, |time| time.as_nanos())
}

/// The key of the file at `path` (below the Songs folder): 64 hex digits like one of lazer's hashes.
/// Changing how they're made would mean analysing every map again.
pub fn file_key(path: &str, size: u64, changed_ns: u128) -> String {
    let what = format!("stable\0{}\0{size}\0{changed_ns}", path.to_lowercase());
    let fnv1a = |start: u64| what.bytes().fold(start, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3));
    // four different ones, as 64 bits could meet by chance
    (0..4u64).map(|n| format!("{:016x}", fnv1a(0xcbf2_9ce4_8422_2325 ^ n.wrapping_mul(0x9e37_79b9_7f4a_7c15)))).collect()
}

/// A name as a map gives it, as a path below its folder. Not one that leads out of there.
fn inside(name: &str) -> Option<String> {
    let path = name.trim().trim_matches('"').replace('\\', "/");
    let stays = !path.is_empty() && Path::new(&path).components().all(|part| matches!(part, Component::Normal(_)));
    stays.then_some(path)
}

/// The background a .osu file names: the first event that is one. Stops before the notes, which
/// are most of the file.
fn background(osu: &Path) -> Option<String> {
    let mut section = String::new();
    for line in BufReader::new(fs::File::open(osu).ok()?).split(b'\n') {
        let line = String::from_utf8_lossy(&line.ok()?).trim().to_owned();
        if line.starts_with('[') {
            if section == "[events]" {
                break;
            }
            section = line.to_lowercase();
            if matches!(section.as_str(), "[timingpoints]" | "[hitobjects]") {
                break;
            }
        } else if section == "[events]" {
            let mut event = line.split(',');
            if event.next().is_some_and(|kind| kind.trim() == "0" || kind.trim().eq_ignore_ascii_case("background")) {
                return event.nth(1).and_then(inside);
            }
        }
    }
    None
}

/// What osu!mate uses of a set's folder.
#[derive(Default, Serialize, Deserialize)]
struct Folder {
    /// keys, and the paths below the Songs folder
    files: Vec<(String, String)>,
    /// names in the folder, and keys: hit sounds, music and the storyboard
    sounds: Vec<(String, String)>,
    /// for each difficulty the keys of its .osu file, its background and its song
    maps: Vec<(Option<String>, Option<String>, Option<String>)>,
    /// for each difficulty the background it names, there or not
    bg_names: Vec<Option<String>>,
    /// unix ms
    created: Option<i64>,
}

impl Folder {
    fn read(songs: &Path, maps: &[&Difficulty]) -> Option<Folder> {
        let name = inside(&maps[0].folder)?;
        let dir = songs.join(&name);
        let created = since_1970(fs::metadata(&dir).ok()?.created()).map(|time| time.as_millis() as i64);
        let mut folder = Folder { created, ..Folder::default() };

        for file in fs::read_dir(&dir).ok()?.flatten() {
            let file = file.file_name().to_string_lossy().into_owned();
            let ending = file.rsplit_once('.').map_or(String::new(), |(_, ending)| ending.to_lowercase());
            let sound = matches!(ending.as_str(), "wav" | "ogg" | "mp3" | "flac" | "osb");
            // videos for the visualizer
            if sound || matches!(ending.as_str(), "mp4" | "webm" | "m4v" | "mov") {
                let key = folder.key(songs, &name, &file);
                folder.sounds.extend(key.filter(|_| sound).map(|key| (file, key)));
            }
        }
        for map in maps {
            let osu = inside(&map.file);
            let picture = osu.as_ref().and_then(|osu| background(&dir.join(osu)));
            let mut key = |file: Option<&String>| folder.key(songs, &name, file?);
            let keys = (key(osu.as_ref()), key(picture.as_ref()), key(inside(&map.audio).as_ref()));
            folder.maps.push(keys);
            folder.bg_names.push(picture);
        }
        Some(folder)
    }

    /// The key of `file` in the folder `name`, if there is such a file.
    fn key(&mut self, songs: &Path, name: &str, file: &str) -> Option<String> {
        let path = format!("{name}/{file}");
        // asked for before, by another difficulty
        if let Some((key, _)) = self.files.iter().find(|(_, known)| known.eq_ignore_ascii_case(&path)) {
            return Some(key.clone());
        }
        let found = fs::metadata(songs.join(&path)).ok().filter(Metadata::is_file)?;
        let key = file_key(&path, found.len(), changed_ns(&found));
        self.files.push((key.clone(), path));
        Some(key)
    }
}

/// The same as long as nothing was added to the folder, removed or renamed, and it has the same maps.
fn stamp(songs: &Path, maps: &[&Difficulty]) -> Option<String> {
    let folder = fs::metadata(songs.join(inside(&maps[0].folder)?)).ok().filter(Metadata::is_dir)?;
    let maps_in_it: String = maps.iter().map(|map| format!("{}:{}:{}\0", map.md5, map.file, map.audio)).collect();
    Some(file_key(&maps_in_it, maps.len() as u64, changed_ns(&folder)))
}

/// A set: the difficulties in one folder, in osu!.db's order.
struct Set<'a> {
    /// the folder's name in lower case
    name: String,
    maps: Vec<&'a Difficulty>,
    /// what's in it and its stamp; none if it's gone
    folder: Option<(Folder, String)>,
    /// `folder` is what was kept
    unchanged: bool,
}

fn sets_of(maps: &[Difficulty]) -> Vec<Set<'_>> {
    let mut sets: Vec<Set> = Vec::new();
    let mut places: HashMap<String, usize> = HashMap::new();
    for map in maps.iter().filter(|map| !map.md5.is_empty() && !map.folder.is_empty()) {
        let name = map.folder.to_lowercase();
        let place = *places.entry(name.clone()).or_insert(sets.len());
        if place == sets.len() {
            sets.push(Set { name, maps: Vec::new(), folder: None, unchanged: false });
        }
        sets[place].maps.push(map);
    }
    sets
}

/// Finds out what's in the sets' folders, several at a time as it's the disk that takes long.
/// `kept`: stamp and content by name, from last time.
fn go_through(sets: &mut [Set], songs: &Path, kept: &HashMap<String, (String, String)>, progress: impl Fn(u64, u64) + Sync) {
    let count = sets.len();
    let done = AtomicUsize::new(0);
    let left = std::sync::Mutex::new(sets.iter_mut());
    let work = || loop {
        let next = left.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).next();
        let Some(set) = next else { break };
        if let Some(stamp) = stamp(songs, &set.maps) {
            let known = kept.get(&set.name).filter(|(before, _)| *before == stamp).and_then(|(_, content)| serde_json::from_str(content).ok());
            set.unchanged = known.is_some();
            set.folder = known.or_else(|| Folder::read(songs, &set.maps)).map(|folder| (folder, stamp));
        }
        let done = done.fetch_add(1, Ordering::Relaxed) + 1;
        if done % 50 == 0 || done == count {
            progress(done as u64, count as u64);
        }
    };
    std::thread::scope(|threads| {
        for _ in 0..std::thread::available_parallelism().map_or(4, |cores| cores.get().min(8)) {
            threads.spawn(work);
        }
    });
}

// ── into the database ──────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StableCounts {
    pub sets: usize,
    pub maps: usize,
    pub collections: usize,
    pub scores: usize,
}

const FORGET: &str = "DELETE FROM sets WHERE source = 'stable';
    DELETE FROM lazer_collections WHERE source = 'stable';
    DELETE FROM scores WHERE id LIKE 'st-%';
    DELETE FROM stable_files;";

/// Puts `install`'s library in the place of what was read from stable before. If that fails, all
/// stays as it was. `lock` gives the database, which isn't held while the folders are gone through:
/// that can take minutes, and the rest of osu!mate needs it. `progress`: folders done, and of how many.
pub fn import<'c>(lock: impl Fn() -> MutexGuard<'c, Connection>, install: &StableInstall, progress: impl Fn(u64, u64) + Sync) -> Result<StableCounts> {
    let (game, songs) = (Path::new(&install.path), Path::new(&install.songs));
    let maps = stable_data::difficulties(&fs::read(game.join("osu!.db"))?)?;
    let mut sets = sets_of(&maps);
    let kept = kept_folders(&lock(), &install.songs)?;
    go_through(&mut sets, songs, &kept, progress);
    // stable makes these two when there's something to put in them
    let collections = fs::read(game.join("collection.db")).map_or(Ok(Vec::new()), |file| stable_data::collections(&file))?;
    let plays = fs::read(game.join("scores.db")).map_or(Ok(Vec::new()), |file| stable_data::plays(&file))?;

    let mut conn = lock();
    let tx = conn.transaction()?;
    tx.execute_batch(FORGET)?;
    let mut counts = put_sets(&tx, &sets)?;
    counts.scores = put_plays(&tx, &plays)?;
    counts.collections = put_collections(&tx, &collections)?;
    keep_folders(&tx, &sets, &kept)?;
    for (name, value) in state(install) {
        db::set_meta(&tx, &format!("stable.{name}"), &value)?;
    }
    db::set_meta(&tx, "stable.lastScan", &crate::lazer::now_ms().to_string())?;
    db::set_meta(&tx, "stable.counts", &json!(counts).to_string())?;
    tx.commit()?;
    Ok(counts)
}

fn put_sets(tx: &Transaction, sets: &[Set]) -> Result<StableCounts> {
    let set_columns = "id source online_id status date_added title title_unicode artist artist_unicode creator source_text tags bg audio preview_time sounds folder";
    let map_columns = "id set_id online_id version ruleset ruleset_id status hash md5 sr bpm length objects end_objects last_played last_update hp cs od ar bg audio preview_time audio_file bg_file";
    let columns = |names: &'static str| names.split(' ').collect::<Vec<_>>();
    let mut set_rows = Rows::into(tx, "IGNORE", "sets", &columns(set_columns))?;
    let mut map_rows = Rows::into(tx, "IGNORE", "maps", &columns(map_columns))?;
    let mut files = BTreeMap::new();
    let mut counts = StableCounts::default();

    let online = |id: i32| (id > 0).then_some(id);
    for Set { name, maps, folder, .. } in sets {
        let Some((folder, _)) = folder else { continue };
        let id = format!("st-{}", &file_key(name, 0, 0)[..32]);
        let song = maps.iter().find(|map| !map.title.is_empty()).unwrap_or(&maps[0]);
        let background = most_common(folder.maps.iter().map(|(_, background, _)| background.as_deref()));
        let audio = most_common(folder.maps.iter().map(|(_, _, audio)| audio.as_deref()));
        let with_audio = maps.iter().zip(&folder.maps).find(|(_, keys)| keys.2.as_deref() == audio).map(|(map, _)| map.preview);
        let added = folder.created.or_else(|| maps.iter().filter_map(|map| map.modified).min());
        set_rows.put(params![
            id, "stable", online(song.set_id), song.status, added,
            song.title, song.title_unicode, song.artist, song.artist_unicode, song.creator, song.source, song.tags,
            background, audio, with_audio.filter(|preview| *preview >= 0), json!(folder.sounds).to_string(), inside(&maps[0].folder),
        ])?;
        counts.sets += 1;

        for ((map, (osu, background, audio)), named) in maps.iter().zip(&folder.maps).zip(&folder.bg_names) {
            let mode = map.mode.min(3);
            let ends = i64::from(map.sliders) + i64::from(map.spinners);
            let song_file = Some(map.audio.trim().trim_matches('"')).filter(|name| !name.is_empty());
            counts.maps += map_rows.put(params![
                format!("st-{}", map.md5), id, online(map.map_id), map.version, RULESETS[usize::from(mode)], mode, map.status, osu, map.md5,
                map.stars, map.bpm, map.length, i64::from(map.circles) + ends, ends, map.last_played, map.modified,
                map.hp, map.cs, map.od, map.ar, background, audio, Some(map.preview).filter(|preview| *preview >= 0), song_file, named,
            ])?;
        }
        files.extend(folder.files.iter().map(|(key, path)| (key, path)));
    }
    // sorted: quicker, as the table is
    let mut file_rows = Rows::into(tx, "IGNORE", "stable_files", &["key", "path"])?;
    for (key, path) in files {
        file_rows.put((key, path))?;
    }
    Ok(counts)
}

/// The plays look like lazer's own. Those lazer has imported from stable are left out later, on reading.
fn put_plays(tx: &Transaction, plays: &[Play]) -> Result<usize> {
    let columns = ["id", "map_md5", "ruleset", "total_score", "accuracy", "max_combo", "rank", "date", "mods", "statistics", "online_id", "legacy", "user"];
    let mut rows = Rows::into(tx, "IGNORE", "scores", &columns)?;
    let mut count = 0;
    for play in plays.iter().filter(|play| !play.md5.is_empty()) {
        let Some(ruleset) = RULESETS.get(usize::from(play.mode)) else { continue };
        let id = if play.replay_md5.is_empty() { format!("st-{}-{}", play.md5, play.date.unwrap_or(0)) } else { format!("st-{}", play.replay_md5) };
        count += rows.put(params![
            id, play.md5, ruleset, play.score, play.accuracy(), play.combo, play.grade(), play.date, play.mods().to_string(), play.statistics().to_string(),
            Some(play.online_id).filter(|id| *id > 0), true, Some(&play.player).filter(|name| !name.is_empty()),
        ])?;
    }
    Ok(count)
}

fn put_collections(tx: &Transaction, collections: &[(String, Vec<String>)]) -> Result<usize> {
    let mut rows = Rows::into(tx, "ABORT", "lazer_collections", &["id", "name", "position", "source"])?;
    let mut items = Rows::into(tx, "ABORT", "lazer_collection_items", &["collection_id", "md5", "position"])?;
    for (position, (name, md5s)) in collections.iter().enumerate() {
        let id = format!("st-col-{position}");
        rows.put((&id, if name.is_empty() { "Collection" } else { name }, position as i64, "stable"))?;
        for (at, md5) in md5s.iter().enumerate() {
            items.put((&id, md5, at as i64))?;
        }
    }
    Ok(collections.len())
}

// ── what's remembered ──────────────────────────────────────────────────────

/// The folders gone through last time, unless they were others.
fn kept_folders(conn: &Connection, songs: &str) -> Result<HashMap<String, (String, String)>> {
    if db::get_meta(conn, "stable.songs")?.as_deref() != Some(songs) {
        return Ok(HashMap::new());
    }
    let mut rows = conn.prepare("SELECT folder, stamp, data FROM stable_folders")?;
    let kept = rows.query_map([], |row| Ok((row.get(0)?, (row.get(1)?, row.get(2)?))))?.collect::<rusqlite::Result<_>>()?;
    Ok(kept)
}

fn keep_folders(tx: &Transaction, sets: &[Set], kept: &HashMap<String, (String, String)>) -> Result<()> {
    if kept.is_empty() {
        tx.execute("DELETE FROM stable_folders", [])?;
    }
    let there: HashMap<&String, &Set> = sets.iter().filter(|set| set.folder.is_some()).map(|set| (&set.name, set)).collect();
    let mut drop_row = tx.prepare("DELETE FROM stable_folders WHERE folder = ?1")?;
    for gone in kept.keys().filter(|name| !there.contains_key(name)) {
        drop_row.execute([gone])?;
    }
    let mut rows = Rows::into(tx, "REPLACE", "stable_folders", &["folder", "stamp", "data"])?;
    for set in there.values().filter(|set| !set.unchanged) {
        if let Some((folder, stamp)) = &set.folder {
            rows.put((&set.name, stamp, json!(folder).to_string()))?;
        }
    }
    Ok(())
}

/// How stable is right now. As long as that's the same, there's nothing to read.
fn state(install: &StableInstall) -> [(&'static str, String); 7] {
    // stable writes osu!.db when it's closed, but scores.db after every play
    let scores = fs::metadata(Path::new(&install.path).join("scores.db")).map_or(String::new(), |file| format!("{}:{}", file.len(), changed_ns(&file)));
    [
        ("path", install.path.clone()),
        ("songs", install.songs.clone()),
        ("dbSize", install.db_size.to_string()),
        ("dbModified", install.db_modified.to_string()),
        ("scoresDb", scores),
        // osu!mate didn't always read the sets' folders and the names of songs and backgrounds
        ("folders", "1".into()),
        ("mapFiles", "1".into()),
    ]
}

/// Whether the library has stable as it is.
pub fn is_current(conn: &Connection, install: &StableInstall) -> Result<bool> {
    for (name, value) in state(install) {
        if db::get_meta(conn, &format!("stable.{name}"))?.as_ref() != Some(&value) {
            return Ok(false);
        }
    }
    Ok(db::get_meta(conn, "stable.lastScan")?.is_some())
}

/// What was read last time.
pub fn last_counts(conn: &Connection) -> Result<StableCounts> {
    Ok(db::get_meta(conn, "stable.counts")?.and_then(|counts| serde_json::from_str(&counts).ok()).unwrap_or_default())
}

/// Takes everything of stable's out of the library.
pub fn clear(conn: &mut Connection) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute_batch(FORGET)?;
    tx.execute_batch("DELETE FROM stable_folders; DELETE FROM meta WHERE key LIKE 'stable.%';")?;
    Ok(tx.commit()?)
}

/// Which file each key is.
pub fn load_files(conn: &Connection) -> Result<StableFiles> {
    let songs = db::get_meta(conn, "stable.songs")?.unwrap_or_default().into();
    let mut rows = conn.prepare("SELECT key, path FROM stable_files")?;
    let keys = rows.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    Ok(StableFiles { songs, keys })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::{self, Files};
    use crate::stable_data::tests::{osu_db, play, scores_db};
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};

    fn temporary(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("osu-mate-stable-{name}-{}", std::process::id()));
        fs::remove_dir_all(&dir).ok();
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn read_in(conn: &Mutex<Connection>, install: &StableInstall) -> StableCounts {
        import(|| conn.lock().unwrap(), install, |_, _| {}).unwrap()
    }

    #[test]
    fn keys_stay_the_same_and_tell_files_apart() {
        // as every version so far made it: maps are remembered as analysed under these
        assert_eq!(file_key("", 0, 0), "aaddc12c8f75a762019fa37fcba341197f864f21617308b81c7747a20b7535e7");
        let key = file_key("Set/a.osu", 10, 5);
        assert_eq!(key.len(), 64);
        assert!(key.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
        assert_eq!(key, file_key("set/A.osu", 10, 5));
        for other in [file_key("Set/b.osu", 10, 5), file_key("Set/a.osu", 11, 5), file_key("Set/a.osu", 10, 6)] {
            assert_ne!(key, other);
        }
    }

    #[test]
    fn names_stay_in_the_folder() {
        assert_eq!(inside(" \"bg\\back.jpg\" ").as_deref(), Some("bg/back.jpg"));
        for bad in ["", "..", "../x.jpg", "bg/../../x.jpg", "/x.jpg"] {
            assert_eq!(inside(bad), None, "{bad}");
        }
        #[cfg(windows)]
        assert_eq!(inside("C:/x.jpg"), None);
    }

    #[test]
    fn backgrounds() {
        let dir = temporary("backgrounds");
        let osu = dir.join("a.osu");
        for (text, expected) in [
            ("[Events]\n//Background\n0,0,\"bg\\back.jpg\",0,0\n", Some("bg/back.jpg")),
            ("[General]\n0,0,no.jpg\n[events]\r\nVideo,5,v.mp4\r\nBackground,0,b.png\r\n", Some("b.png")),
            ("[Events]\n1,0,v.mp4\n[TimingPoints]\n0,300,4\n", None),
            ("[HitObjects]\n0,0,5\n[Events]\n0,0,late.jpg", None),
        ] {
            fs::write(&osu, text).unwrap();
            assert_eq!(background(&osu).as_deref(), expected, "{text}");
        }
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_library_is_read_changes_and_goes() {
        let root = temporary("library");
        let set = root.join("Songs").join("1 Artist - Title");
        fs::create_dir_all(set.join("bg")).unwrap();
        let md5 = "c".repeat(32);
        fs::write(root.join("osu!.db"), osu_db(2026_01_01, &[(&md5, "1 Artist - Title", 3), ("d", "gone", 0)])).unwrap();
        fs::write(root.join("scores.db"), scores_db(&[crate::stable_data::Play { md5: md5.clone(), ..play(3, [100, 0, 0, 900, 0, 0], 0) }])).unwrap();
        let chart = "osu file format v14\n\n[General]\nAudioFilename: audio.mp3\n\n[Events]\n0,0,\"bg\\back.jpg\",0,0\n\n[TimingPoints]\n0,300,4,1,0,100,1,0\n";
        for (name, content) in [
            ("Artist - Title (Mapper) [Hard].osu", chart),
            ("audio.mp3", "ID3"),
            ("bg/back.jpg", "picture"),
            ("soft-hitclap.wav", "RIFF"),
            ("Artist - Title (Mapper).osb", "[Events]"),
            ("video.mp4", "film"),
            ("cover.png", "unused"),
        ] {
            fs::write(set.join(name), content).unwrap();
        }
        let mine = [crate::collections::Outgoing { key: "k".into(), lazer_id: None, name: "Mine".into(), md5s: vec![md5.clone(), "gone".into()] }];
        fs::write(root.join("collection.db"), crate::collections::collection_db(&mine)).unwrap();

        let conn = Mutex::new(db::open(&root.join("library.db")).unwrap());
        let install = paths::inspect_stable(&root).unwrap();
        let sounds = || -> Vec<String> {
            let json: String = conn.lock().unwrap().query_row("SELECT sounds FROM sets", [], |row| row.get(0)).unwrap();
            let mut names: Vec<String> = serde_json::from_str::<Vec<(String, String)>>(&json).unwrap().into_iter().map(|(name, _)| name).collect();
            names.sort();
            names
        };
        let count = |table: &str| conn.lock().unwrap().query_row(&format!("SELECT count(*) FROM {table}"), [], |row| row.get::<_, i64>(0)).unwrap();

        assert!(!is_current(&conn.lock().unwrap(), &install).unwrap());
        let counts = read_in(&conn, &install);
        assert_eq!((counts.sets, counts.maps, counts.collections, counts.scores), (1, 1, 1, 1));
        assert_eq!(sounds(), ["Artist - Title (Mapper).osb", "audio.mp3", "soft-hitclap.wav"]);
        assert_eq!((count("lazer_collection_items"), count("stable_files")), (2, 6));

        // the keys lead to the files, for everything that reads maps
        let files = Files { lazer: None, stable: Arc::new(load_files(&conn.lock().unwrap()).unwrap()) };
        let id = format!("st-{md5}");
        let (osu, background, audio, stars): (String, String, String, f64) =
            conn.lock().unwrap().query_row("SELECT hash, bg, audio, sr FROM maps WHERE id = ?1", [&id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))).unwrap();
        assert_eq!((files.read(&osu), files.read(&background), files.read(&audio), stars), (Some(chart.into()), Some(b"picture".into()), Some(b"ID3".into()), 7.25));
        assert!(crate::charts::load(&files, &osu).is_ok());
        assert!(crate::hitsounds::for_map(&conn.lock().unwrap(), &files, &id).is_ok());

        // nothing changed, and the folder isn't gone through again
        assert!(is_current(&conn.lock().unwrap(), &install).unwrap());
        assert_eq!(last_counts(&conn.lock().unwrap()).unwrap().scores, 1);
        conn.lock().unwrap().execute("UPDATE stable_folders SET data = replace(data, 'soft-hitclap', 'kept')", []).unwrap();
        read_in(&conn, &install);
        assert_eq!((sounds()[2].as_str(), count("maps"), count("stable_folders")), ("kept.wav", 1, 1));

        // one more file, and it is
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(set.join("soft-hitwhistle.wav"), "RIFF").unwrap();
        read_in(&conn, &install);
        assert_eq!(sounds()[2..], ["soft-hitclap.wav", "soft-hitwhistle.wav"]);

        // another play
        fs::write(root.join("scores.db"), scores_db(&[])).unwrap();
        assert!(!is_current(&conn.lock().unwrap(), &install).unwrap());

        clear(&mut conn.lock().unwrap()).unwrap();
        for table in ["sets", "maps", "scores", "lazer_collections", "stable_files", "stable_folders"] {
            assert_eq!(count(table), 0, "{table}");
        }
        drop(conn);
        fs::remove_dir_all(root).ok();
    }

    /// The osu!stable on this computer, into a new library.
    #[test]
    #[ignore = "reads the installed osu!stable"]
    fn installed_stable() {
        let install = paths::inspect_stable(&paths::default_stable_dir().unwrap()).expect("osu!stable isn't installed");
        let dir = temporary("installed");
        let conn = Mutex::new(db::open(&dir.join("library.db")).unwrap());
        for round in ["first", "again"] {
            let start = std::time::Instant::now();
            println!("{round}: {:?} in {:?}", read_in(&conn, &install), start.elapsed());
        }
        drop(conn);
        fs::remove_dir_all(dir).ok();
    }
}
