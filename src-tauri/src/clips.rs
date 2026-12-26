//! The clips OBS saves of a good moment (docs/OBS.md): they get the map's name, and are shown in their
//! folder. A page of osu!mate says which file, so it has to be a video, and stays where it is.

use std::path::{Path, PathBuf};

use crate::error::{Error, Result};

const KINDS: [&str; 7] = ["mp4", "mkv", "mov", "flv", "ts", "m4v", "webm"];
const LONGEST: usize = 120;

fn not_a_clip() -> Error {
    Error::known("clip", "That isn't a clip OBS saved.")
}

/// The clip, its folder and what kind of video it is.
fn clip(path: &str) -> Result<(&Path, &Path, &str)> {
    let file = Path::new(path);
    let kind = file.extension().and_then(|kind| kind.to_str()).filter(|kind| KINDS.contains(&kind.to_ascii_lowercase().as_str()));
    match (file.parent(), kind) {
        (Some(folder), Some(kind)) if file.is_file() => Ok((file, folder, kind)),
        _ => Err(not_a_clip()),
    }
}

/// What a file may be called after a map. Windows is the strictest about it.
fn file_name(map: &str) -> String {
    let allowed = |c: char| !c.is_control() && !"<>:\"/\\|?*".contains(c);
    let words: Vec<&str> = map.split(|c| !allowed(c)).flat_map(str::split_whitespace).collect();
    let end = |c: char| c == '.' || c == ' ';
    let name: String = words.join(" ").trim_matches(end).chars().take(LONGEST).collect();
    name.trim_end_matches(end).to_string()
}

/// Calls the clip `name`, or "name (2)" if there is one. Where it is then.
pub fn rename(path: &str, name: &str) -> Result<String> {
    let (file, folder, kind) = clip(path)?;
    let name = file_name(name);
    if name.is_empty() {
        return Ok(path.to_string());
    }
    let numbered = (2..).map(|n| folder.join(format!("{name} ({n}).{kind}")));
    let free = std::iter::once(folder.join(format!("{name}.{kind}"))).chain(numbered).find(|path| !path.exists());
    let renamed: PathBuf = free.ok_or_else(not_a_clip)?;
    std::fs::rename(file, &renamed)?;
    Ok(renamed.to_string_lossy().into())
}

/// Shows it in the system's file manager.
pub fn reveal(path: &str) -> Result<()> {
    let (file, folder, _) = clip(path)?;
    show(file, folder)?.spawn()?;
    Ok(())
}

#[cfg(windows)]
fn show(file: &Path, _: &Path) -> Result<std::process::Command> {
    use std::os::windows::process::CommandExt;
    let mut explorer = std::process::Command::new("explorer.exe");
    // it wants quotes around the path only, which Rust wouldn't do
    explorer.raw_arg(format!("/select,\"{}\"", file.display()));
    Ok(explorer)
}
#[cfg(target_os = "macos")]
fn show(file: &Path, _: &Path) -> Result<std::process::Command> {
    let mut open = std::process::Command::new("open");
    open.arg("-R").arg(file);
    Ok(open)
}
#[cfg(not(any(windows, target_os = "macos")))]
fn show(_: &Path, folder: &Path) -> Result<std::process::Command> {
    let mut open = std::process::Command::new("xdg-open");
    open.arg(folder);
    Ok(open)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_map_makes_a_name() {
        assert_eq!(file_name("Artist - Song [Hi-Fi] FC 21-05"), "Artist - Song [Hi-Fi] FC 21-05");
        assert_eq!(file_name("a/b\\c:d*e?\"f\"  <g>|h"), "a b c d e f g h");
        assert_eq!(file_name(" ..odd\tname.. "), "odd name");
        assert_eq!(file_name(&"é".repeat(300)).chars().count(), LONGEST);
        assert_eq!(file_name("../.."), "");
    }

    #[test]
    fn a_clip_gets_it_and_stays_in_its_folder() {
        let folder = std::env::temp_dir().join(format!("osu-mate-clips-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let new = |name: &str| {
            let path = folder.join(name);
            std::fs::write(&path, b"x").unwrap();
            path.to_string_lossy().into_owned()
        };
        let named = |clip: &str, name: &str| rename(clip, name).map(PathBuf::from);
        assert_eq!(named(&new("Replay.mp4"), "Map FC").unwrap(), folder.join("Map FC.mp4"));
        assert_eq!(named(&new("Replay.mp4"), "Map FC").unwrap(), folder.join("Map FC (2).mp4"));
        assert_eq!(named(&new("Replay.MKV"), "../../away").unwrap().parent(), Some(folder.as_path()));
        let same = new("Replay.webm");
        assert_eq!(rename(&same, "???").unwrap(), same);
        let notes = new("notes.txt");
        assert!(rename(&notes, "x").is_err() && Path::new(&notes).exists());
        assert!(rename(&folder.join("gone.mp4").to_string_lossy(), "x").is_err());
        std::fs::remove_dir_all(folder).ok();
    }
}
