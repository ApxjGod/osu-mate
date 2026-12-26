//! Library care: how much space each set takes and for what, what's missing or broken, and what's
//! there more than once. It only looks; deleting is lazer's business (lazer_import.rs).
//!
//! lazer names its files by what's in them, so what was found out about one stays true, and is kept in
//! the database. stable's folders are gone through every time.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;

use rusqlite::Connection;
use serde::Serialize;

use crate::error::Result;
use crate::paths::lazer_file;
use crate::{file_type, same_sets};

/// What space is for: songs, videos, images, sounds, everything else.
type Kinds = [u64; 5];
const SONG: usize = 0;

/// Which of `Kinds` a file counts for by its name, if it isn't a song.
fn kind(name: &str) -> usize {
    let ending = name.rsplit_once('.').map(|(_, ending)| ending.to_ascii_lowercase());
    match ending.as_deref().unwrap_or_default() {
        "mp4" | "avi" | "flv" | "m4v" | "mkv" | "mov" | "webm" | "wmv" | "mpg" | "mpeg" => 1,
        "jpg" | "jpeg" | "png" | "bmp" | "gif" | "webp" => 2,
        "wav" | "ogg" | "mp3" | "flac" | "m4a" | "opus" | "aac" => 3,
        _ => 4,
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Size {
    /// the set's
    pub id: String,
    /// in bytes, like `kinds`
    pub size: u64,
    pub kinds: Kinds,
    /// how many of its files aren't there
    #[serde(skip_serializing_if = "is_none")]
    pub missing: usize,
}

fn is_none(count: &usize) -> bool {
    *count == 0
}

impl Size {
    fn add(&mut self, kind: usize, bytes: u64) {
        self.size += bytes;
        self.kinds[kind] += bytes;
    }
}

#[derive(Clone, Debug, PartialEq, PartialOrd, Eq, Ord, Serialize)]
pub struct Broken {
    pub set: String,
    /// "song", "background", or "files" for any others
    pub what: &'static str,
    /// "missing", or "broken" if it's there, but something else
    pub how: &'static str,
    /// what the difficulties call it; none for "files"
    pub name: Option<String>,
    /// how many difficulties it's for, or how many "files"
    pub count: usize,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub sets: Vec<Size>,
    /// all of lazer's sets together. A file that several have is only there once
    pub lazer_size: u64,
    pub stable_size: u64,
    pub duplicates: Vec<same_sets::Group>,
    pub broken: Vec<Broken>,
    /// all sets in `duplicates` and `broken`
    pub named: Vec<same_sets::Info>,
}

/// A set, with what the library says about its files.
struct Set {
    id: String,
    /// lazer: its files' names and hashes
    files: Vec<(String, String)>,
    /// stable: where in Songs it is
    folder: Option<String>,
    /// what its difficulties play: hashes, or paths in Songs in lower case
    songs: HashSet<String>,
}

/// The song or background of a difficulty.
struct Media {
    set: String,
    stable: bool,
    song: bool,
    name: Option<String>,
    /// lazer: the hash, stable: the path in Songs. None if the set has no such file
    file: Option<String>,
}

/// Something to look at.
enum Task<'a> {
    /// one of lazer's files: how big it is, and what if that matters
    File { hash: &'a str, size: bool, kind: bool },
    Media { path: &'a str },
    Folder(&'a Set),
}

enum Found<'a> {
    File { hash: &'a str, size: Option<u64>, kind: Option<&'static str> },
    Media { path: &'a str, kind: Option<&'static str> },
    Folder(Option<Size>),
}

/// Looks through the library: lazer's files in `lazer`, stable's sets in `songs`. A game that isn't
/// there is left out. `progress` is told how much of how much is done, by several threads.
pub fn report(db: &Mutex<Connection>, lazer: Option<&Path>, songs: Option<&Path>, progress: impl Fn(u64, u64) + Sync) -> Result<Report> {
    let open = || db.lock().unwrap_or_else(|e| e.into_inner());
    let (sets, mut media, known, mut sizes, mut kinds) = {
        let db = open();
        (sets(&db)?, media(&db)?, same_sets::all(&db)?, stored::<i64>(&db, "SELECT hash, size FROM file_sizes")?, stored::<String>(&db, "SELECT hash, format FROM file_formats")?)
    };
    media.retain(|media| if media.stable { songs.is_some() } else { lazer.is_some() });

    // each file once
    let mut seen = HashSet::new();
    let mut tasks: Vec<Task> = Vec::new();
    for media in &media {
        let file = media.file.as_deref().filter(|file| media.stable || !kinds.contains_key(*file));
        let Some(file) = file.filter(|file| seen.insert((media.stable, *file))) else { continue };
        tasks.push(if media.stable { Task::Media { path: file } } else { Task::File { hash: file, size: !sizes.contains_key(file), kind: true } });
    }
    for set in &sets {
        if set.folder.is_some() && songs.is_some() {
            tasks.push(Task::Folder(set));
        }
        let files = set.files.iter().map(|(_, hash)| hash.as_str()).filter(|_| lazer.is_some());
        tasks.extend(files.filter(|hash| !sizes.contains_key(*hash) && seen.insert((false, hash))).map(|hash| Task::File { hash, size: true, kind: false }));
    }

    let found = on_threads(&tasks, progress, |task| match *task {
        Task::File { hash, size, kind } => {
            let path = lazer.and_then(|lazer| lazer_file(lazer, hash));
            Found::File {
                hash,
                size: path.as_ref().filter(|_| size).and_then(|path| fs::metadata(path).ok()).filter(|file| file.is_file()).map(|file| file.len()),
                kind: path.as_ref().filter(|_| kind).and_then(|path| file_type::of_file(path)),
            }
        }
        Task::Media { path } => Found::Media { path, kind: songs.and_then(|songs| file_type::of_file(&songs.join(path))) },
        Task::Folder(set) => Found::Folder(songs.and_then(|songs| measure_folder(songs, set))),
    });

    let mut report = Report::default();
    let mut in_songs: HashMap<&str, &str> = HashMap::new();
    let mut folders = Vec::new();
    {
        let mut db = open();
        let changes = db.transaction()?;
        for found in found {
            match found {
                Found::File { hash, size, kind } => {
                    if let Some(size) = size {
                        changes.prepare_cached("INSERT OR REPLACE INTO file_sizes (hash, size) VALUES (?1, ?2)")?.execute((hash, size as i64))?;
                        sizes.insert(hash.into(), size as i64);
                    }
                    if let Some(kind) = kind {
                        changes.prepare_cached("INSERT OR REPLACE INTO file_formats (hash, format) VALUES (?1, ?2)")?.execute((hash, kind))?;
                        kinds.insert(hash.into(), kind.into());
                    }
                }
                Found::Media { path, kind } => in_songs.extend(kind.map(|kind| (path, kind))),
                Found::Folder(size) => folders.extend(size),
            }
        }
        changes.commit()?;
    }

    // songs and backgrounds
    let mut broken: HashMap<(&str, bool, &str, Option<&str>), usize> = HashMap::new();
    let mut missing: HashSet<(&str, &str)> = HashSet::new();
    for media in &media {
        // "virtual" stands for no song at all, if the mapper wants none
        let name = media.name.as_deref().filter(|name| !(media.song && name.eq_ignore_ascii_case("virtual")));
        let how = match media.file.as_deref() {
            None if name.is_none() => continue,
            None => "missing",
            Some(file) => match if media.stable { in_songs.get(file).copied() } else { kinds.get(file).map(String::as_str) } {
                None => {
                    missing.insert((&media.set, file));
                    "missing"
                }
                Some(kind) if if media.song { file_type::is_audio(kind) } else { file_type::is_image(kind) } => continue,
                Some(_) => "broken",
            },
        };
        let path = media.file.as_deref().filter(|_| media.stable);
        let name = name.or(path.and_then(|path| path.rsplit('/').next()));
        *broken.entry((&media.set, media.song, how, name)).or_default() += 1;
    }
    report.broken.extend(broken.into_iter().map(|((set, song, how, name), count)| Broken {
        set: set.into(),
        what: if song { "song" } else { "background" },
        how,
        name: name.map(String::from),
        count,
    }));

    // lazer's sets
    let mut counted = HashSet::new();
    for set in sets.iter().filter(|set| set.folder.is_none()) {
        let mut size = Size { id: set.id.clone(), ..Size::default() };
        let mut others = 0;
        for (name, hash) in &set.files {
            let Some(&bytes) = sizes.get(hash) else {
                size.missing += 1;
                others += usize::from(!missing.contains(&(&set.id, hash)));
                continue;
            };
            size.add(if set.songs.contains(hash) { SONG } else { kind(name) }, bytes as u64);
            if counted.insert(hash) {
                report.lazer_size += bytes as u64;
            }
        }
        if others > 0 && lazer.is_some() {
            report.broken.push(Broken { set: set.id.clone(), what: "files", how: "missing", name: None, count: others });
        }
        report.sets.push(size);
    }
    report.broken.sort();

    report.stable_size = folders.iter().map(|set| set.size).sum();
    report.sets.append(&mut folders);
    report.duplicates = same_sets::groups(&known);
    let mentioned: HashSet<&String> = report.duplicates.iter().flat_map(|group| &group.sets).chain(report.broken.iter().map(|broken| &broken.set)).collect();
    report.named = known.into_iter().map(|set| set.info).filter(|info| mentioned.contains(&info.id)).collect();
    Ok(report)
}

/// All that's in a set's folder in Songs.
fn measure_folder(songs: &Path, set: &Set) -> Option<Size> {
    let mut size = Size { id: set.id.clone(), ..Size::default() };
    let mut folders = vec![songs.join(set.folder.as_ref()?)];
    if !folders[0].is_dir() {
        return None;
    }
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            let (path, Ok(file)) = (entry.path(), entry.metadata()) else { continue };
            if file.is_dir() {
                folders.push(path);
                continue;
            }
            let name = path.strip_prefix(songs).unwrap_or(&path).to_string_lossy().replace('\\', "/").to_lowercase();
            size.add(if set.songs.contains(&name) { SONG } else { kind(&name) }, file.len());
        }
    }
    Some(size)
}

/// Does `work` for each of `tasks`, several at a time: reading lots of small files is mostly waiting.
fn on_threads<T: Sync, R: Send>(tasks: &[T], progress: impl Fn(u64, u64) + Sync, work: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let total = tasks.len() as u64;
    let (next, done) = (AtomicUsize::new(0), AtomicU64::new(0));
    progress(0, total);
    let thread = || {
        let mut results = Vec::new();
        while let Some(task) = tasks.get(next.fetch_add(1, Ordering::Relaxed)) {
            results.push(work(task));
            let done = done.fetch_add(1, Ordering::Relaxed) + 1;
            if done % 500 == 0 || done == total {
                progress(done, total);
            }
        }
        results
    };
    std::thread::scope(|threads| {
        let running: Vec<_> = (0..8.min(tasks.len())).map(|_| threads.spawn(thread)).collect();
        running.into_iter().flat_map(|thread| thread.join().unwrap_or_default()).collect()
    })
}

// ── from the database ──────────────────────────────────────────────────────

/// What was found out before, by hash.
fn stored<T: rusqlite::types::FromSql>(db: &Connection, query: &str) -> Result<HashMap<String, T>> {
    let mut rows = db.prepare(query)?;
    let rows = rows.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn in_songs(path: String) -> String {
    path.replace('\\', "/")
}

fn sets(db: &Connection) -> Result<Vec<Set>> {
    let mut songs: HashMap<String, HashSet<String>> = HashMap::new();
    let mut maps = db.prepare("SELECT maps.set_id, maps.audio, stable_files.path FROM maps LEFT JOIN stable_files ON stable_files.key = maps.audio WHERE maps.audio IS NOT NULL")?;
    for map in maps.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))? {
        let (set, key, path): (String, String, Option<String>) = map?;
        songs.entry(set).or_default().insert(path.map_or(key, |path| in_songs(path).to_lowercase()));
    }
    let mut sets = db.prepare("SELECT id, files, folder FROM sets WHERE source = 'lazer' OR folder IS NOT NULL ORDER BY rowid")?;
    let sets = sets.query_map([], |row| {
        let id: String = row.get(0)?;
        let files: Option<String> = row.get(1)?;
        let files = files.and_then(|files| serde_json::from_str(&files).ok()).unwrap_or_default();
        Ok(Set { files, folder: row.get(2)?, songs: songs.remove(&id).unwrap_or_default(), id })
    })?;
    Ok(sets.collect::<rusqlite::Result<_>>()?)
}

fn media(db: &Connection) -> Result<Vec<Media>> {
    let mut all = Vec::new();
    for (song, name, file) in [(true, "audio_file", "audio"), (false, "bg_file", "bg")] {
        let mut maps = db.prepare(&format!(
            "SELECT sets.id, sets.source = 'stable', maps.{name}, maps.{file}, stable_files.path
             FROM maps JOIN sets ON sets.id = maps.set_id LEFT JOIN stable_files ON stable_files.key = maps.{file}"
        ))?;
        let maps = maps.query_map([], |row| {
            let stable = row.get(1)?;
            let file = if stable { row.get::<_, Option<String>>(4)?.map(in_songs) } else { row.get(3)? };
            Ok(Media { set: row.get(0)?, stable, song, name: row.get(2)?, file })
        })?;
        for map in maps {
            all.push(map?);
        }
    }
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct Trial {
        root: PathBuf,
        db: Mutex<Connection>,
    }

    impl Trial {
        fn new(name: &str) -> Trial {
            let root = std::env::temp_dir().join(format!("osu-mate-care-{name}-{}", std::process::id()));
            fs::remove_dir_all(&root).ok();
            fs::create_dir_all(&root).unwrap();
            let db = Mutex::new(crate::db::open(&root.join("library.db")).unwrap());
            Trial { root, db }
        }

        /// A file of lazer's, whose hash is `name` again and again.
        fn file(&self, name: char, content: &[u8]) -> String {
            let hash = name.to_string().repeat(64);
            let path = lazer_file(&self.root, &hash).unwrap();
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, content).unwrap();
            hash
        }

        fn sql(&self, sql: &str) {
            self.db.lock().unwrap().execute_batch(sql).unwrap();
        }

        fn count(&self, table: &str) -> i64 {
            self.db.lock().unwrap().query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0)).unwrap()
        }
    }

    impl Drop for Trial {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.root).ok();
        }
    }

    #[test]
    fn kinds_by_name() {
        assert_eq!(["Video.MP4", "sb/star.png", "soft-hitclap.wav", "A - B (C) [D].osu", "none"].map(kind), [1, 2, 3, 4, 4]);
    }

    #[test]
    fn shared_files_count_once_for_lazer() {
        let trial = Trial::new("sizes");
        let [song, video, image, shared] = [('a', 1000), ('c', 5000), ('b', 200), ('d', 30)].map(|(name, size)| trial.file(name, &vec![0; size]));
        let gone = "e".repeat(64);
        trial.sql(&format!(
            r#"INSERT INTO sets (id, source, files) VALUES ('1', 'lazer', '[["audio.mp3","{song}"],["bg.jpg","{image}"],["v.mp4","{video}"],["hit.wav","{shared}"],["gone.png","{gone}"]]'), ('2', 'lazer', '[["hit.wav","{shared}"]]');
               INSERT INTO maps (id, set_id, audio) VALUES ('m', '1', '{song}');"#
        ));
        let told = AtomicU64::new(0);
        let found = report(&trial.db, Some(&trial.root), None, |done, _| _ = told.fetch_max(done, Ordering::Relaxed)).unwrap();
        assert_eq!((found.sets[0].size, found.sets[0].kinds, found.sets[0].missing), (6230, [1000, 5000, 200, 30, 0], 1));
        assert_eq!((found.sets[1].size, found.lazer_size, found.stable_size), (30, 6230, 0));
        assert_eq!((told.into_inner(), trial.count("file_sizes")), (5, 4));
    }

    #[test]
    fn what_is_missing_or_broken() {
        let trial = Trial::new("broken");
        let song = trial.file('a', b"ID3\x04\0\0");
        let image = trial.file('b', b"\xFF\xD8\xFF\xE0");
        let page = trial.file('c', b"<html>not found</html>");
        let [gone, hit] = ["d", "e"].map(|name| name.repeat(64));
        trial.sql(&format!(
            r#"INSERT INTO sets (id, source, files) VALUES ('1', 'lazer', '[["audio.mp3","{song}"],["bg.jpg","{image}"],["other.jpg","{page}"],["x.png","{gone}"],["hit.wav","{hit}"]]');
               INSERT INTO maps (id, set_id, audio_file, audio, bg_file, bg) VALUES
                 ('1', '1', 'audio.mp3', '{song}', 'bg.jpg', '{image}'), ('2', '1', 'song.mp3', NULL, 'other.jpg', '{page}'),
                 ('3', '1', 'virtual', NULL, 'other.jpg', '{page}'), ('4', '1', 'audio.mp3', '{song}', 'x.png', '{gone}'), ('5', '1', NULL, NULL, NULL, NULL);"#
        ));
        let broken = |what, how, name: Option<&str>, count| Broken { set: "1".into(), what, how, name: name.map(String::from), count };
        for _ in 0..2 {
            let found = report(&trial.db, Some(&trial.root), None, |_, _| {}).unwrap();
            let expected = [
                broken("background", "broken", Some("other.jpg"), 2),
                broken("background", "missing", Some("x.png"), 1),
                broken("files", "missing", None, 1),
                broken("song", "missing", Some("song.mp3"), 1),
            ];
            assert_eq!(found.broken, expected);
            assert_eq!(found.named.iter().map(|set| set.id.as_str()).collect::<Vec<_>>(), ["1"]);
            assert_eq!(trial.count("file_formats"), 3, "what's gone may come back");
        }
    }

    #[test]
    fn stables_folders() {
        let trial = Trial::new("stable");
        let songs = trial.root.join("Songs");
        fs::create_dir_all(songs.join("1 A - B/sb")).unwrap();
        for (name, content) in [("Song.mp3", "ID3 and so on"), ("sb/a.png", "12345"), ("hit.wav", "12")] {
            fs::write(songs.join("1 A - B").join(name), content).unwrap();
        }
        trial.sql(
            r"INSERT INTO sets (id, source, folder) VALUES ('1', 'stable', '1 A - B'), ('2', 'stable', 'gone');
              INSERT INTO stable_files (key, path) VALUES ('k1', '1 A - B\Song.mp3'), ('k2', '1 A - B\sb\a.png');
              INSERT INTO maps (id, set_id, audio, bg) VALUES ('1', '1', 'k1', 'k2');",
        );
        let found = report(&trial.db, None, Some(&songs), |_, _| {}).unwrap();
        assert_eq!(found.sets.iter().map(|set| (set.id.as_str(), set.kinds)).collect::<Vec<_>>(), [("1", [13, 0, 5, 2, 0])]);
        assert_eq!(found.stable_size, 20);
        assert_eq!(found.broken, [Broken { set: "1".into(), what: "background", how: "broken", name: Some("a.png".into()), count: 1 }]);
    }

    /// `OSU_MATE_TEST_DB`: a copy of library.db, `OSU_MATE_TEST_STORAGE`: lazer's folder,
    /// `OSU_MATE_TEST_STABLE`: stable's Songs. Writes the report to `OSU_MATE_CARE_OUT`.
    #[test]
    #[ignore = "reads a real library"]
    fn real() {
        let path = |name| std::env::var_os(name).map(PathBuf::from);
        let db = Mutex::new(crate::db::open(&path("OSU_MATE_TEST_DB").unwrap()).unwrap());
        for _ in 0..2 {
            let start = std::time::Instant::now();
            let found = report(&db, path("OSU_MATE_TEST_STORAGE").as_deref(), path("OSU_MATE_TEST_STABLE").as_deref(), |_, _| {}).unwrap();
            println!("{} sets, {} groups, {} broken in {:?}", found.sets.len(), found.duplicates.len(), found.broken.len(), start.elapsed());
            if let Some(out) = path("OSU_MATE_CARE_OUT") {
                fs::write(out, serde_json::to_vec(&found).unwrap()).unwrap();
            }
        }
    }
}
