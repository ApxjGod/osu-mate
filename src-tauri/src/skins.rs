//! lazer's skins, as the playfield needs them. Those someone has are in the library. Those that come with
//! lazer aren't files at all: their pictures and sounds are inside its `osu.Game.Resources.dll`, which
//! the sidecar unpacks into osu!mate's cache whenever lazer has been updated.

use std::collections::HashSet;
use std::fs;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

use crate::error::{Error, Result};
use crate::paths::{modified_ms, LazerInstall};

/// The skins that come with lazer, by the folder they're unpacked to.
const BUILT_IN: [&str; 5] = ["classic", "retro", "triangles", "argon", "argon-pro"];
/// Goes up when more is unpacked than before, so that it's done again.
const UNPACKED: u32 = 4;
/// Says in the folder what it was made from.
const STAMP: &str = "stamp";
/// The most a skin may be when it's packed.
const LARGEST: usize = 400 << 20;
const MOST_FILES: usize = 5000;

/// What a skin is like, by the class lazer has for it ("osu.Game.Skinning.ArgonSkin, osu.Game").
/// Old skins have none, and what's unknown is most likely someone's own.
pub fn kind_of(class: Option<&str>) -> &'static str {
    let name = class.and_then(|class| class.split(',').next()?.trim().rsplit('.').next());
    match name.unwrap_or_default() {
        "ArgonSkin" => "argon",
        "ArgonProSkin" => "argon-pro",
        "TrianglesSkin" | "DefaultSkin" => "triangles",
        "DefaultLegacySkin" => "classic",
        "RetroSkin" => "retro",
        _ => "legacy",
    }
}

/// The skin that's on in lazer, by its id in small letters.
fn selected(install: &LazerInstall) -> Option<String> {
    let folders = [&install.storage, &install.path];
    folders.into_iter().find_map(|folder| chosen_in(&fs::read_to_string(Path::new(folder).join("game.ini")).ok()?))
}
fn chosen_in(ini: &str) -> Option<String> {
    let values = ini.lines().filter_map(|line| line.split_once('=')).filter(|(key, _)| key.trim() == "Skin");
    values.map(|(_, id)| id.trim().to_ascii_lowercase()).find(|id| !id.is_empty())
}

// ── lazer's own ──

fn unpacked(cache: &Path) -> PathBuf {
    cache.join("lazer-skins")
}

/// Unpacks lazer's skins if that hasn't been done for this version of it. If it doesn't work, the ones
/// from before stay.
pub fn refresh_builtin(cache: &Path) -> Result<()> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    let Some(resources) = crate::lazer_app::installed().map(|lazer| lazer.dir.join("osu.Game.Resources.dll")) else { return Ok(()) };
    let Ok(about) = fs::metadata(&resources) else { return Ok(()) };
    let stamp = format!("v{UNPACKED} {} {}", about.len(), modified_ms(&about));
    let folder = unpacked(cache);
    if fs::read_to_string(folder.join(STAMP)).is_ok_and(|made_from| made_from == stamp) {
        return Ok(());
    }
    let new = cache.join("lazer-skins.part");
    fs::remove_dir_all(&new).ok();
    fs::create_dir_all(&new)?;
    crate::lazer::run_skin_resources(&resources, &new)?;
    fs::write(new.join(STAMP), stamp)?;
    fs::remove_dir_all(&folder).ok();
    Ok(fs::rename(new, folder)?)
}

/// A file of one of lazer's skins. The names come from the webview, so they may not lead anywhere else.
pub fn builtin_file(cache: &Path, skin: &str, name: &str) -> Option<PathBuf> {
    let plain = |byte: u8| byte.is_ascii_alphanumeric() || b"._-@".contains(&byte);
    let good = BUILT_IN.contains(&skin) && !name.is_empty() && !name.starts_with('.') && name.bytes().all(plain) && name != STAMP;
    good.then(|| unpacked(cache).join(skin).join(name))
}

fn names_of(cache: &Path, skin: &str) -> Vec<String> {
    let files = fs::read_dir(unpacked(cache).join(skin)).into_iter().flatten().flatten();
    let mut names: Vec<String> = files.filter_map(|file| file.file_name().into_string().ok()).collect();
    names.sort_unstable();
    names
}

// ── for the window ──

#[derive(Serialize)]
pub struct SkinInfo {
    id: String,
    name: String,
    creator: String,
    /// as `kind_of` says
    kind: String,
    /// it came with lazer
    protected: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkinList {
    skins: Vec<SkinInfo>,
    selected: Option<String>,
    // what files there are of lazer's own; without lazer none
    classic: Vec<String>,
    retro: Vec<String>,
    triangles: Vec<String>,
    argon: Vec<String>,
    argon_pro: Vec<String>,
}

pub fn list(conn: &Connection, install: Option<&LazerInstall>, cache: &Path) -> Result<SkinList> {
    let mut all = conn.prepare("SELECT id, name, creator, kind, protected FROM skins ORDER BY position")?;
    let skins = all.query_map([], |row| {
        let (id, name, creator, kind, protected) = row.try_into()?;
        Ok(SkinInfo { id, name, creator, kind, protected })
    })?;
    let [classic, retro, triangles, argon, argon_pro] = BUILT_IN.map(|skin| names_of(cache, skin));
    Ok(SkinList { skins: skins.collect::<rusqlite::Result<_>>()?, selected: install.and_then(selected), classic, retro, triangles, argon, argon_pro })
}

/// A skin's files, `[[name, key], …]` as JSON.
pub fn files(conn: &Connection, id: &str) -> Result<Option<String>> {
    Ok(conn.query_row("SELECT files FROM skins WHERE id = ?", [id], |row| row.get(0)).optional()?)
}

// ── making one ──

/// What a file may be called in a skin.
fn inside(name: &str) -> Option<String> {
    let name = name.replace('\\', "/");
    let fine = |part: &str| !matches!(part, "" | "." | "..") && !part.chars().any(|c| c == ':' || c.is_control());
    (name.len() <= 240 && name.split('/').all(fine)).then_some(name)
}

/// Packs an `.osk`: `ini`, and the files by name and key. Those `read` hasn't any more are left out.
pub fn pack(files: &[(String, String)], ini: &str, read: impl Fn(&str) -> Option<Vec<u8>>) -> Result<Vec<u8>> {
    let failed = || Error::known("bad-file", "The skin couldn't be packed.");
    let mut osk = ZipWriter::new(Cursor::new(Vec::new()));
    let mut size = 0;
    let mut add = |name: &str, bytes: &[u8]| {
        size += bytes.len();
        if size > LARGEST {
            return Err(failed());
        }
        osk.start_file(name, SimpleFileOptions::default()).map_err(|_| failed())?;
        Ok(osk.write_all(bytes)?)
    };
    add("skin.ini", ini.as_bytes())?;
    // Windows doesn't tell Cursor.png from cursor.png
    let mut names = HashSet::from(["skin.ini".to_string()]);
    for (name, key) in files.iter().take(MOST_FILES) {
        let Some(name) = inside(name).filter(|name| names.insert(name.to_lowercase())) else { continue };
        if let Some(bytes) = read(key) {
            add(&name, &bytes)?;
        }
    }
    if names.len() == 1 {
        return Err(failed());
    }
    osk.finish().map(Cursor::into_inner).map_err(|_| failed())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_skin_is_packed_without_what_does_not_belong() {
        let files = [("cursor.png", "a"), ("sub\\hit.wav", "b"), ("../evil.exe", "a"), ("C:/x.png", "a"), ("Skin.ini", "a"), ("CURSOR.png", "b"), ("gone.png", "none"), ("a//b", "a")];
        let files = files.map(|(name, key)| (name.to_string(), key.to_string()));
        let osk = pack(&files, "[General]\nName: Mix", |key| (key != "none").then(|| key.into())).unwrap();
        let mut osk = zip::ZipArchive::new(Cursor::new(osk)).unwrap();
        let mut names: Vec<_> = (0..osk.len()).map(|i| osk.by_index(i).unwrap().name().unwrap().to_string()).collect();
        names.sort();
        assert_eq!(names, ["cursor.png", "skin.ini", "sub/hit.wav"]);
        assert!(pack(&[], "", |_| None).is_err());
    }

    #[test]
    fn a_class_says_what_it_is_like() {
        for (class, kind) in [("LegacySkin", "legacy"), ("DefaultLegacySkin", "classic"), ("ArgonProSkin", "argon-pro"), ("ArgonSkin", "argon"), ("TrianglesSkin", "triangles"), ("DefaultSkin", "triangles"), ("RetroSkin", "retro"), ("NewSkin", "legacy")] {
            assert_eq!(kind_of(Some(&format!("osu.Game.Skinning.{class}, osu.Game"))), kind);
        }
        assert_eq!([kind_of(None), kind_of(Some(" "))], ["legacy"; 2]);
    }

    #[test]
    fn the_skin_that_is_on() {
        assert_eq!(chosen_in("Ruleset = mania\r\nSkinEditor = 1\r\nSkin = 92F313AE-a16f\r\n").as_deref(), Some("92f313ae-a16f"));
        assert_eq!([chosen_in("Skin =\n"), chosen_in("Volume = 1\n")], [None, None]);
    }

    #[test]
    fn only_files_of_a_skin() {
        let file = |skin, name| builtin_file(Path::new("cache"), skin, name);
        assert_eq!(file("classic", "mania-key1@2x.png"), Some(Path::new("cache").join("lazer-skins").join("classic").join("mania-key1@2x.png")));
        for (skin, name) in [("classic", "../x.png"), ("classic", "a/b.png"), ("classic", "a\\b.png"), ("classic", STAMP), ("classic", ".x"), ("classic", ""), ("other", "a.png"), ("..", "a.png")] {
            assert_eq!(file(skin, name), None, "{skin}/{name}");
        }
    }
}
