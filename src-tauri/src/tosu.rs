//! tosu (<https://tosu.app>) is another program, which reads what osu! is doing out of its memory. The window
//! listens to it (src/lib/tosu-line.ts). What's here finds it, starts it and sees to it that it talks to osu!mate.
//!
//! That last one is only for Windows. There the window's address is `http://tauri.localhost`, and tosu refuses all
//! that aren't on a list in its settings, tosu.env.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::sleep;
use std::time::Duration;

use serde::Serialize;

use crate::error::{Error, Result};
use crate::launch::processes_named;

const PROGRAM: &str = if cfg!(windows) { "tosu.exe" } else { "tosu" };

#[derive(Debug, Serialize)]
pub struct Tosu {
    pub running: bool,
    /// its program: the one that's running, the one that was picked, or one that was found
    pub path: Option<PathBuf>,
}

/// Nothing else is ever started, whatever the settings say.
pub fn is_tosu(path: &Path) -> bool {
    path.file_name().is_some_and(|name| name.eq_ignore_ascii_case(PROGRAM)) && path.is_file()
}

pub fn not_tosu() -> Error {
    Error::known("tosu-not-found", "That file isn't tosu.")
}

impl Tosu {
    pub fn find(picked: Option<PathBuf>) -> Self {
        let open = processes_named("tosu").unwrap_or_default();
        let running = !open.is_empty();
        let its = open.into_iter().filter_map(|process| process.program).chain(picked).find(|path| is_tosu(path));
        Self { running, path: its.or_else(|| newest_in(&places())) }
    }

    /// Makes tosu talk to osu!mate, if it's there. It should notice that its settings have changed. If it
    /// doesn't it's started again, but not more than once.
    pub fn let_in(&self) -> Result<LetIn> {
        static STARTED_AGAIN: AtomicBool = AtomicBool::new(false);
        let mut done = LetIn::default();
        let Some(path) = self.path.as_deref().filter(|_| cfg!(windows)) else { return Ok(done) };
        // it makes its settings when it's started the first time
        let settings = path.with_file_name("tosu.env");
        let Ok(text) = fs::read_to_string(&settings) else { return Ok(done) };
        if let Some(text) = with_window(&text) {
            fs::write(settings, text)?;
            done.changed = true;
        }
        if !self.running || (0..if done.changed { 8 } else { 1 }).any(|time| talks(time > 0)) || STARTED_AGAIN.swap(true, Ordering::Relaxed) {
            return Ok(done);
        }
        if end() {
            sleep(Duration::from_millis(1500));
            start(path)?;
            done.restarted = true;
        }
        Ok(done)
    }
}

/// What it took.
#[derive(Debug, Default, Serialize)]
pub struct LetIn {
    /// tosu's settings
    changed: bool,
    restarted: bool,
}

/// It has no installer, so it's wherever it was unpacked.
fn places() -> Vec<PathBuf> {
    let folder = |variable: &str| std::env::var_os(variable).map(PathBuf::from);
    let home = folder(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
    let below = |folder: Option<PathBuf>, names: &[&str]| folder.map_or_else(Vec::new, |folder| names.iter().map(|name| folder.join(name)).collect());
    [below(home, &["Downloads", "Desktop", "Documents", "tosu"]), below(folder("LOCALAPPDATA"), &["tosu", "Programs/tosu"])].concat()
}

/// In one of these folders, or in one that's in them ("tosu-windows-v4.26.3").
fn newest_in(folders: &[PathBuf]) -> Option<PathBuf> {
    let inside = |folder: &PathBuf| fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path());
    let all = folders.iter().flat_map(|folder| inside(folder).chain([folder.clone()]));
    all.map(|folder| folder.join(PROGRAM)).filter(|path| is_tosu(path)).max_by_key(|path| path.metadata().and_then(|file| file.modified()).ok())
}

/// It stays open when osu!mate is closed.
pub fn start(path: &Path) -> Result<()> {
    if !is_tosu(path) {
        return Err(not_tosu());
    }
    let mut tosu = Command::new(path);
    // it looks for its settings where it's started
    tosu.current_dir(path.parent().unwrap_or(path)).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    crate::lazer::windowless(&mut tosu);
    tosu.spawn().map(drop).map_err(|error| Error::known("launch-failed", format!("tosu couldn't be started: {error}")))
}

/// Whether one was open and isn't any more.
fn end() -> bool {
    #[cfg(windows)]
    return processes_named("tosu").unwrap_or_default().iter().filter(|process| crate::launch::end(process.id)).count() > 0;
    #[cfg(not(windows))]
    false
}

const WINDOW: &str = "tauri.localhost";

/// Whether tosu would talk to the window. If it doesn't answer at all, that's not the window's fault.
fn talks(wait_first: bool) -> bool {
    if wait_first {
        sleep(Duration::from_millis(500));
    }
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(2))).http_status_as_error(false).build().into();
    let answer = agent.get("http://127.0.0.1:24050/json/v2").header("Origin", &format!("http://{WINDOW}")).call();
    answer.map_or(true, |answer| answer.status() != 403)
}

/// tosu's settings with the window on the list. None if it's there already.
fn with_window(settings: &str) -> Option<String> {
    const LIST: &str = "ALLOWED_IPS";
    /// tosu's own, if there's nothing else
    const USUAL: &str = "127.0.0.1,localhost,absolute";
    let value_of = |line: &str| line.split_once('=').filter(|(name, _)| name.trim() == LIST).map(|(_, value)| value.trim().to_string());
    let Some((line, value)) = settings.lines().find_map(|line| Some((line, value_of(line)?))) else {
        let newline = if settings.contains("\r\n") { "\r\n" } else { "\n" };
        let settings = settings.trim_end_matches(['\r', '\n']);
        let before = if settings.is_empty() { "" } else { newline };
        return Some(format!("{settings}{before}{LIST}={USUAL},{WINDOW}{newline}"));
    };
    // some put it in quotes
    let quote = ["\"", "'"].into_iter().find(|quote| value.len() > 1 && value.starts_with(quote) && value.ends_with(quote)).unwrap_or("");
    let names: Vec<&str> = value.trim_matches(['"', '\'']).split(',').map(str::trim).filter(|name| !name.is_empty()).collect();
    if names.iter().any(|name| name.eq_ignore_ascii_case(WINDOW)) {
        return None;
    }
    let names = if names.is_empty() { USUAL.to_string() } else { names.join(",") };
    // only this line changes
    let start = line.as_ptr() as usize - settings.as_ptr() as usize;
    let (before, after) = (&settings[..start], &settings[start + line.len()..]);
    Some(format!("{before}{LIST}={quote}{names},{WINDOW}{quote}{after}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_tosu_is_tosu() {
        let folder = std::env::temp_dir().join(format!("osu-mate-tosu-{}", std::process::id()));
        let inside = folder.join("tosu-v4");
        fs::create_dir_all(&inside).unwrap();
        for file in [inside.join(PROGRAM), inside.join("osu!.exe")] {
            fs::write(file, "").unwrap();
        }
        assert!(is_tosu(&inside.join(PROGRAM)));
        assert!(![inside.join("osu!.exe"), folder.join(PROGRAM), inside.clone()].iter().any(|path| is_tosu(path)));
        assert_eq!(start(&inside.join("osu!.exe")).unwrap_err().code(), "tosu-not-found");
        assert_eq!([newest_in(&[folder.clone()]), newest_in(&[inside.clone()]), newest_in(&[])], [Some(inside.join(PROGRAM)), Some(inside.join(PROGRAM)), None]);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn the_window_gets_on_the_list() {
        let settings = |list: &str| format!("#ALLOWED_IPS{list}\r\nALLOWED_IPS{list}\r\n\r\nALLOWED_IPS_OLD=x\r\n");
        for (list, with) in [
            ("=127.0.0.1,localhost,absolute", "=127.0.0.1,localhost,absolute,tauri.localhost"),
            ("=\"127.0.0.1, localhost,\"", "=\"127.0.0.1,localhost,tauri.localhost\""),
            (" = ", "=127.0.0.1,localhost,absolute,tauri.localhost"),
        ] {
            assert_eq!(with_window(&settings(list)), Some(settings(list).replace(&format!("\nALLOWED_IPS{list}"), &format!("\nALLOWED_IPS{with}"))));
            assert_eq!(with_window(&settings(with)), None);
        }
        assert_eq!(with_window(&settings(" = '127.0.0.1, TAURI.localhost'")), None);
        let new = "ALLOWED_IPS=127.0.0.1,localhost,absolute,tauri.localhost\n";
        assert_eq!([with_window("A=1\n"), with_window("ALLOWED_IPS_OLD=x"), with_window("")], [Some(format!("A=1\n{new}")), Some(format!("ALLOWED_IPS_OLD=x\n{new}")), Some(new.into())]);
    }
}
