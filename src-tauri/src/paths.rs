//! Where the two osu! games live on this computer, and how a library key becomes a file.
//!
//! Both games can keep their data away from the program folder and say so in a small settings file
//! of `name = value` lines; [`setting`] reads those for either.

use std::collections::HashMap;
use std::env::var_os;
use std::fs::{self, Metadata};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use serde::Serialize;

/// The value of `name` in a settings text, if it's there and not empty.
fn setting<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    let pairs = text.lines().filter_map(|line| line.split_once('='));
    pairs.map(|(k, v)| (k.trim(), v.trim())).find(|(k, v)| k.eq_ignore_ascii_case(name) && !v.is_empty()).map(|(_, v)| v)
}

fn shown(path: &Path) -> String {
    path.display().to_string()
}

/// A file's last change in milliseconds since 1970 (0 when the system doesn't know).
pub fn modified_ms(meta: &Metadata) -> i64 {
    let since = meta.modified().map(|at| at.duration_since(UNIX_EPOCH).unwrap_or_default());
    since.map_or(0, |d| d.as_millis() as i64)
}

// osu!lazer

const LAZER_DB: &str = "client.realm";

/// lazer's data folder on a normal install.
pub fn default_lazer_dir() -> Option<PathBuf> {
    match std::env::consts::OS {
        "linux" => crate::lazer_app::linux::data_dir(),
        "macos" => Some(Path::new(&var_os("HOME")?).join("Library/Application Support/osu")),
        _ => Some(Path::new(&var_os("APPDATA")?).join("osu")),
    }
}

/// Follows lazer's "change folder location": the old folder's `storage.ini` names the new one. A
/// place without a library in it (an unplugged drive) doesn't count.
pub fn resolve_lazer_storage(dir: &Path) -> PathBuf {
    let note = fs::read_to_string(dir.join("storage.ini")).unwrap_or_default();
    match setting(&note, "FullPath").map(Path::new) {
        Some(moved) if moved.join(LAZER_DB).is_file() => moved.into(),
        _ => dir.into(),
    }
}

/// An osu!lazer library that can be read.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LazerInstall {
    /// the folder it was found by
    pub path: String,
    /// the folder with the database and `files`: another one once the player has moved them
    pub storage: String,
    pub realm_size: u64,
    /// ms since 1970
    pub realm_modified: i64,
}

pub fn inspect_lazer(dir: &Path) -> Option<LazerInstall> {
    let home = resolve_lazer_storage(dir);
    let db = fs::metadata(home.join(LAZER_DB)).ok()?;
    home.join("files").is_dir().then(|| LazerInstall { path: shown(dir), storage: shown(&home), realm_size: db.len(), realm_modified: modified_ms(&db) })
}

/// lazer names every file by the SHA-256 of its content and sorts them into folders by the first
/// one and two digits. Only such a name gives a path, so a key can never point outside.
pub fn lazer_file(storage: &Path, hash: &str) -> Option<PathBuf> {
    let hex = |b: u8| matches!(b, b'0'..=b'9' | b'a'..=b'f');
    let valid = hash.len() == 64 && hash.bytes().all(hex);
    valid.then(|| ["files", &hash[..1], &hash[..2], hash].iter().fold(storage.to_path_buf(), |at, part| at.join(part)))
}

// osu!stable

/// stable's folder on a normal install. There is only a Windows version of it.
pub fn default_stable_dir() -> Option<PathBuf> {
    var_os("LOCALAPPDATA").filter(|_| cfg!(windows)).map(|base| Path::new(&base).join("osu!"))
}

/// An osu!stable install that can be read.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StableInstall {
    /// the game's folder
    pub path: String,
    /// where it keeps the maps
    pub songs: String,
    pub db_size: u64,
    /// ms since 1970
    pub db_modified: i64,
}

pub fn inspect_stable(dir: &Path) -> Option<StableInstall> {
    let db = fs::metadata(dir.join("osu!.db")).ok()?;
    // joining an absolute path gives that path, so both ways of writing it work
    let songs = dir.join(chosen_songs(dir).unwrap_or_else(|| "Songs".into()));
    songs.is_dir().then(|| StableInstall { path: shown(dir), songs: shown(&songs), db_size: db.len(), db_modified: modified_ms(&db) })
}

/// The maps folder a player chose, from the settings stable keeps per Windows user
/// (`osu!.<user>.cfg`; plain `osu!.cfg` is the updater's).
fn chosen_songs(dir: &Path) -> Option<String> {
    fs::read_dir(dir).ok()?.flatten().find_map(|entry| {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        let user = name.strip_prefix("osu!.")?.strip_suffix(".cfg")?;
        let text = (!user.is_empty()).then(|| fs::read_to_string(entry.path()).ok())??;
        setting(&text, "BeatmapDirectory").map(str::to_owned)
    })
}

// keys to files

/// stable's side of the library: what each key of the last scan stands for.
#[derive(Default, Debug)]
pub struct StableFiles {
    pub songs: PathBuf,
    /// key to the path below `songs`
    pub keys: HashMap<String, String>,
}

/// Finds the file behind a library key, whichever game it's from.
#[derive(Clone)]
pub struct Files {
    pub lazer: Option<PathBuf>,
    pub stable: Arc<StableFiles>,
}

impl Files {
    #[cfg(test)]
    pub fn lazer(storage: impl Into<PathBuf>) -> Self {
        Self { stable: Default::default(), lazer: Some(storage.into()) }
    }

    /// No game to take files from.
    pub fn is_empty(&self) -> bool {
        self.stable.keys.is_empty() && self.lazer.is_none()
    }

    pub fn path(&self, key: &str) -> Option<PathBuf> {
        match self.stable.keys.get(key) {
            Some(below) => Some(self.stable.songs.join(below)),
            None => self.lazer.as_ref().and_then(|storage| lazer_file(storage, key)),
        }
    }

    pub fn read(&self, key: &str) -> Option<Vec<u8>> {
        self.path(key).and_then(|file| fs::read(file).ok())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HASH: &str = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

    /// An empty folder of its own for each test.
    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("osu-mate-paths-{name}-{}", std::process::id()));
        fs::remove_dir_all(&dir).ok();
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn settings_are_found_whatever_their_spelling() {
        let text = "# note\nVolume = 3\nFULLPATH=  D:\\osu data \nEmpty =\n";
        assert_eq!(setting(text, "FullPath"), Some("D:\\osu data"));
        assert_eq!(setting(text, "Empty"), None);
        assert_eq!(setting(text, "Skin"), None);
    }

    #[test]
    fn a_moved_lazer_library_is_followed_only_when_it_is_there() {
        let (old, new) = (folder("old"), folder("new"));
        assert!(inspect_lazer(&old).is_none(), "no library yet");
        fs::write(old.join("storage.ini"), format!("FullPath = {}\n", new.display())).unwrap();
        assert_eq!(resolve_lazer_storage(&old), old, "nothing at the new place");
        fs::write(new.join(LAZER_DB), b"12345").unwrap();
        fs::create_dir(new.join("files")).unwrap();
        let found = inspect_lazer(&old).unwrap();
        assert_eq!((found.path, found.storage, found.realm_size), (shown(&old), shown(&new), 5));
        assert!(found.realm_modified > 0);
        fs::remove_dir_all(old).ok();
        fs::remove_dir_all(new).ok();
    }

    #[test]
    fn stable_can_keep_its_maps_elsewhere() {
        let dir = folder("stable");
        fs::write(dir.join("osu!.db"), b"").unwrap();
        assert!(inspect_stable(&dir).is_none(), "no maps folder");
        for sub in ["Songs", "More"] {
            fs::create_dir(dir.join(sub)).unwrap();
        }
        let songs = || PathBuf::from(inspect_stable(&dir).unwrap().songs);
        assert_eq!(songs(), dir.join("Songs"));
        fs::write(dir.join("osu!.cfg"), "BeatmapDirectory = Wrong").unwrap();
        assert_eq!(songs(), dir.join("Songs"), "the updater's settings don't count");
        fs::write(dir.join("osu!.Someone.cfg"), "Language = en\r\nBeatmapDirectory = More\r\n").unwrap();
        assert_eq!(songs(), dir.join("More"));
        fs::write(dir.join("osu!.Someone.cfg"), format!("BeatmapDirectory = {}", dir.join("Songs").display())).unwrap();
        assert_eq!(songs(), dir.join("Songs"), "a full path works too");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn keys_lead_to_files_of_either_game() {
        let stored = Path::new("data").join("files").join("9").join("9f").join(HASH);
        assert_eq!(lazer_file(Path::new("data"), HASH), Some(stored.clone()));
        let keys = HashMap::from([("song".to_string(), "12 Artist/map.osu".to_string())]);
        let both = Files { lazer: Some("data".into()), stable: Arc::new(StableFiles { songs: "maps".into(), keys }) };
        assert_eq!(both.path(HASH), Some(stored));
        assert_eq!(both.path("song"), Some(Path::new("maps").join("12 Artist/map.osu")));
        assert!(!both.is_empty() && both.read("song").is_none());
        let none = Files { lazer: None, stable: Arc::default() };
        assert!(none.is_empty() && none.path(HASH).is_none());
    }

    #[test]
    fn only_a_real_hash_is_a_key() {
        for bad in ["", "9f86", "../../../secret", &HASH.to_uppercase(), &HASH.replace('9', "/"), &format!("{HASH}0")] {
            assert_eq!(lazer_file(Path::new("data"), bad), None, "{bad}");
        }
    }
}
