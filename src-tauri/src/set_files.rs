//! What belongs to a map: its chart, and the files of the set around it by the names it calls them.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension};

use crate::error::Result;
use crate::paths::Files;

/// osu! finds a sound by its name with or without these.
const SOUNDS: [&str; 3] = ["wav", "mp3", "ogg"];

/// Names are the same whatever their case and slashes.
fn plain(name: &str) -> String {
    name.trim().trim_matches('"').replace('\\', "/").trim_start_matches("./").to_lowercase()
}

/// A set's files: names to the library's keys.
#[derive(Default)]
pub struct SetFiles(BTreeMap<String, String>);

impl SetFiles {
    pub fn new(files: impl IntoIterator<Item = (String, String)>) -> Self {
        Self(files.into_iter().map(|(name, key)| (plain(&name), key)).collect())
    }
    /// As the library keeps them: `[[name, key], …]`.
    pub fn stored(json: &str) -> Self {
        Self::new(serde_json::from_str::<Vec<(String, String)>>(json).unwrap_or_default())
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        self.0.get(&plain(name)).map(String::as_str)
    }
    /// The first `.osb` by name is the one that counts.
    pub fn storyboard(&self) -> Option<&str> {
        self.0.iter().find(|(name, _)| name.ends_with(".osb")).map(|(_, key)| key.as_str())
    }
    /// A sound by its name, which may leave out what kind of file it is.
    pub fn sound(&self, name: &str) -> Option<&str> {
        let name = plain(name);
        if name.is_empty() {
            return None;
        }
        self.get(&name).or_else(|| SOUNDS.iter().find_map(|kind| self.get(&format!("{name}.{kind}"))))
    }
    /// A sound a chart names in full. If it has become another kind of file, that one is meant.
    pub fn named_sound(&self, name: &str) -> Option<&str> {
        self.sound(name).or_else(|| {
            let name = plain(name);
            let (stem, kind) = name.rsplit_once('.')?;
            if kind.contains('/') {
                return None;
            }
            self.sound(stem)
        })
    }
}

/// A map's chart and where its set is.
pub struct MapFiles<'a> {
    files: &'a Files,
    pub key: String,
    pub osu: String,
    /// lazer's list of the set; stable has a folder instead
    pub listed: Option<Vec<(String, String)>>,
}

impl<'a> MapFiles<'a> {
    /// Nothing if the map or its chart is gone.
    pub fn open(conn: &Connection, files: &'a Files, id: &str) -> Result<Option<Self>> {
        const FIND: &str = "SELECT maps.hash, sets.source, sets.files FROM maps JOIN sets ON sets.id = maps.set_id WHERE maps.id = ? AND maps.hash IS NOT NULL";
        let found: Option<(String, String, String)> = conn.query_row(FIND, [id], |row| row.try_into()).optional()?;
        Ok(found.and_then(|(key, source, list)| {
            let osu = text(files.read(&key)?);
            let listed = (source != "stable").then(|| serde_json::from_str(&list).unwrap_or_default());
            Some(Self { files, key, osu, listed })
        }))
    }

    /// stable's folder of the set
    pub fn folder(&self) -> Option<PathBuf> {
        self.files.path(&self.key)?.parent().map(Path::to_path_buf)
    }
    pub fn osb(&self) -> Option<String> {
        if let Some(list) = &self.listed {
            return self.files.read(SetFiles::new(list.iter().cloned()).storyboard()?).map(text);
        }
        let inside = std::fs::read_dir(self.folder()?).ok()?.flatten().map(|entry| entry.path());
        let boards = inside.filter(|path| path.extension().is_some_and(|kind| kind.eq_ignore_ascii_case("osb")));
        let first = boards.min_by_key(|path| path.to_string_lossy().to_lowercase())?;
        std::fs::read(first).ok().map(text)
    }
    /// The key of one of the set's files, by the name the chart has for it.
    pub fn find(&self, name: &str) -> Option<String> {
        let name = plain(name);
        if let Some(list) = &self.listed {
            return list.iter().find(|(known, _)| plain(known) == name).map(|(_, key)| key.clone());
        }
        let keys = &self.files.stable.keys;
        let folder = Path::new(keys.get(&self.key)?).parent()?.to_string_lossy().into_owned();
        let wanted = plain(&format!("{folder}/{name}"));
        keys.iter().find(|(_, path)| plain(path) == wanted).map(|(key, _)| key.clone())
    }
}

/// Very old files aren't in UTF-8, but what osu!mate reads in them is plain.
fn text(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).unwrap_or_else(|other| String::from_utf8_lossy(other.as_bytes()).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sounds_are_found_by_half_a_name() {
        let set = SetFiles::new(["SB\\Snare.ogg", "kick.wav", "b.osb", "A.osb"].map(|name| (name.to_string(), name.to_string())));
        assert_eq!(set.sound("sb/snare"), Some("SB\\Snare.ogg"));
        assert_eq!(set.sound("kick.mp3"), None);
        assert_eq!(set.named_sound("KICK.mp3"), Some("kick.wav"));
        assert_eq!([set.sound(""), set.named_sound("gone.wav"), set.named_sound("a.b/kick")], [None; 3]);
        assert_eq!(set.storyboard(), Some("A.osb"));
        assert_eq!(SetFiles::stored("[[\"x.png\",\"k\"]]").get("X.PNG"), Some("k"));
        assert!(SetFiles::stored("broken").0.is_empty());
    }
}
