//! What the webview needs to play a map's storyboard (src/lib/vis/storyboard.ts): the two texts it's
//! written in, and where the set's pictures are.
//!
//! lazer's pictures have keys like any file. stable's don't, only what the library needs has: they go
//! by the chart they're beside and their name, `sb/<chart>/<name in hex>`.

use std::path::{Component, Path, PathBuf};

use rusqlite::Connection;
use serde::Serialize;

use crate::beatmap::events;
use crate::error::Result;
use crate::paths::Files;
use crate::set_files::MapFiles;

const PICTURES: [&str; 6] = ["png", "jpg", "jpeg", "bmp", "gif", "webp"];
/// folders within folders, and files in all, that are looked through in a stable set
const DEEP: usize = 5;
const MANY: usize = 20_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Storyboard {
    /// the whole chart: it can have a storyboard of its own
    pub osu: String,
    /// the set's, for all of its maps
    pub osb: Option<String>,
    /// the pictures: their names, and their addresses after osumate://localhost/
    pub files: Vec<(String, String)>,
}

/// Is there a sprite or an animation?
fn shows_something(text: &str, storyboard: bool) -> bool {
    events(text, storyboard).any(|line| matches!(line.split_once(',').map(|(kind, _)| kind), Some("Sprite" | "Animation" | "4" | "6")))
}

fn is_picture(name: &str) -> bool {
    Path::new(name).extension().is_some_and(|kind| PICTURES.iter().any(|known| kind.eq_ignore_ascii_case(known)))
}

pub fn for_map(conn: &Connection, files: &Files, id: &str) -> Result<Option<Storyboard>> {
    let Some(map) = MapFiles::open(conn, files, id)? else { return Ok(None) };
    let osb = map.osb();
    if !shows_something(&map.osu, false) && !osb.as_ref().is_some_and(|text| shows_something(text, true)) {
        return Ok(None);
    }
    let pictures = match (&map.listed, map.folder()) {
        (Some(list), _) => list.iter().filter(|(name, _)| is_picture(name)).map(|(name, key)| (name.clone(), format!("file/{key}"))).collect(),
        (None, Some(folder)) => {
            let names = pictures_in(&folder);
            names.into_iter().map(|name| (name.clone(), format!("sb/{}/{}", map.key, to_hex(&name)))).collect()
        }
        (None, None) => Vec::new(),
    };
    Ok(Some(Storyboard { osu: map.osu, osb, files: pictures }))
}

/// The pictures in a folder and those in it, as the storyboard would call them.
fn pictures_in(folder: &Path) -> Vec<String> {
    let mut names = Vec::new();
    let mut seen = 0;
    let mut todo = vec![(folder.to_path_buf(), String::new(), 0)];
    while let Some((folder, before, depth)) = todo.pop() {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten().take(MANY - seen) {
            seen += 1;
            let (Ok(name), Ok(kind)) = (entry.file_name().into_string(), entry.file_type()) else { continue };
            let name = format!("{before}{name}");
            if kind.is_dir() && depth < DEEP {
                todo.push((entry.path(), format!("{name}/"), depth + 1));
            } else if kind.is_file() && is_picture(&name) {
                names.push(name);
            }
        }
    }
    names.sort_by_cached_key(|name| name.to_lowercase());
    names
}

fn to_hex(name: &str) -> String {
    name.bytes().map(|byte| format!("{byte:02x}")).collect()
}
fn from_hex(hex: &str) -> Option<String> {
    let digits: Vec<u8> = hex.chars().map(|digit| digit.to_digit(16).map(|value| value as u8)).collect::<Option<_>>()?;
    let bytes = digits.chunks(2).map(|pair| <[u8; 2]>::try_from(pair).ok().map(|[high, low]| high << 4 | low)).collect::<Option<_>>()?;
    String::from_utf8(bytes).ok()
}

/// The file at `sb/<chart>/<hex>`. The name comes from the page, so it has to be a way down from the
/// chart's folder and nothing else.
pub fn served(files: &Files, chart: &str, hex: &str) -> Option<PathBuf> {
    let name = from_hex(hex)?;
    let odd = |part: &str| part.is_empty() || part.contains([':', '\\']) || !matches!(Path::new(part).components().next(), Some(Component::Normal(_)));
    if name.split('/').any(odd) {
        return None;
    }
    let chart = files.stable.songs.join(files.stable.keys.get(chart)?);
    Some(name.split('/').fold(chart.parent()?.to_path_buf(), |path, part| path.join(part)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::StableFiles;

    #[test]
    fn only_things_to_see_count() {
        let osu = |events: &str| format!("osu file format v14\n[Events]\n0,0,\"bg.jpg\",0,0\n{events}\n[HitObjects]\n4,192,1000,1,0\n");
        assert!(shows_something(&osu("Sprite,Background,Centre,\"sb/a.png\",320,240\n F,0,0,1000,1"), false));
        assert!(shows_something(&osu("6,0,1,\"a.png\",0,0,4,50,LoopForever"), false));
        assert!(!shows_something(&osu(" 4,0,1"), false), "a command isn't an element, nor is a note at x = 4");
        assert!(shows_something("Animation,Foreground,Centre,\"x.png\",0,0\n", true));
        assert!(!shows_something("[Events]\n//Storyboard Layer 0 (Background)\n", true));
    }

    #[test]
    fn a_name_survives_the_address() {
        let name = "SB/Kanji ä/1.png";
        assert_eq!(from_hex(&to_hex(name)).as_deref(), Some(name));
        assert_eq!([from_hex("zz"), from_hex("abc"), from_hex("ff")], [None, None, None]);
    }

    #[test]
    fn nothing_outside_the_set_is_served() {
        let keys = [("chart".to_string(), "Set A/map.osu".to_string())].into();
        let files = Files { lazer: None, stable: std::sync::Arc::new(StableFiles { songs: "songs".into(), keys }) };
        let serve = |name: &str| served(&files, "chart", &to_hex(name));
        assert_eq!(serve("sb/x.png"), Some(PathBuf::from("songs/Set A/sb/x.png")));
        for bad in ["../B/x.png", "/x.png", "C:/x.png", "a\\..\\x.png", "sb/./x.png", ""] {
            assert_eq!(serve(bad), None, "{bad}");
        }
        assert_eq!(served(&files, "other", &to_hex("x.png")), None);
    }

    #[test]
    fn a_folder_is_looked_through() {
        let folder = std::env::temp_dir().join(format!("osu-mate-sb-{}", std::process::id()));
        std::fs::create_dir_all(folder.join("sb/more")).unwrap();
        for name in ["b.PNG", "a.osu", "sb/c.jpg", "sb/more/d.png"] {
            std::fs::write(folder.join(name), b"x").unwrap();
        }
        assert_eq!(pictures_in(&folder), ["b.PNG", "sb/c.jpg", "sb/more/d.png"]);
        std::fs::remove_dir_all(folder).ok();
    }
}
