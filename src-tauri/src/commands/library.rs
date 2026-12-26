//! The library: reading it from both games, and what it's like.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::thread;

use rusqlite::Connection;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State};

use super::plays;
use crate::error::{Error, Result};
use crate::lazer::ImportCounts;
use crate::paths::{self, LazerInstall, StableInstall};
use crate::state::{aside, in_background, Alone, AppState};
use crate::{care, charts, db, lazer, lazer_app, library, skins, stable};

#[tauri::command]
pub async fn get_library(app: AppHandle) -> Result<Response> {
    in_background(app, |state| Ok(Response::new(library::snapshot_json(&state.db())?))).await
}

// ── where it is ────────────────────────────────────────────────────────────

/// For folders that the player picked: None if it isn't there.
#[tauri::command]
pub fn inspect_lazer_path(path: PathBuf) -> Option<LazerInstall> {
    paths::inspect_lazer(&path)
}

#[tauri::command]
pub fn inspect_stable_path(path: PathBuf) -> Option<StableInstall> {
    paths::inspect_stable(&path)
}

#[derive(Serialize)]
pub struct LazerApp {
    path: String,
    version: String,
}

/// The game itself. An AppImage has to be unpacked for that.
#[tauri::command]
pub async fn inspect_lazer_app(path: PathBuf) -> Result<Option<LazerApp>> {
    aside(move || Ok(lazer_app::installed_at(&path).map(|found| LazerApp { path: found.source.to_string_lossy().into(), version: found.version }))).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStatus {
    install: Option<LazerInstall>,
    default_path: Option<PathBuf>,
    /// the last time that either game was read
    scanned_at: Option<i64>,
    /// of both games
    counts: Option<Value>,
    /// there's something new to read
    changed: bool,
    scanning: bool,
    stable: StableStatus,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StableStatus {
    install: Option<StableInstall>,
    default_path: Option<PathBuf>,
    enabled: bool,
    scanned_at: Option<i64>,
    counts: Option<Value>,
}

#[tauri::command]
pub fn library_status(state: State<AppState>) -> Result<LibraryStatus> {
    let (lazer, stable) = (state.lazer(), state.stable());
    let enabled = state.settings().use_stable;
    let db = state.db();
    let number = |key| Ok::<Option<i64>, Error>(db::get_meta(&db, key)?.and_then(|text| text.parse().ok()));
    let counts = |key| Ok::<Option<Value>, Error>(db::get_meta(&db, key)?.and_then(|text| serde_json::from_str(&text).ok()));

    let (lazer_read, stable_read) = (number("lazer.lastScan")?, number("stable.lastScan")?);
    let stable_counts = counts("stable.counts")?;
    let new_in_lazer = match &lazer {
        _ if lazer_read.is_none() => false,
        Some(lazer) if !lazer_is_current(&db, lazer)? => true,
        _ => state.new_map_at.load(Ordering::SeqCst) > state.scanned_from.load(Ordering::SeqCst),
    };
    let new_in_stable = match &stable {
        Some(stable) => lazer_read.max(stable_read).is_some() && !stable::is_current(&db, stable)?,
        // its maps have to go
        None => stable_read.is_some(),
    };
    Ok(LibraryStatus {
        install: lazer,
        default_path: paths::default_lazer_dir(),
        scanned_at: lazer_read.max(stable_read),
        counts: together(counts("lazer.counts")?, stable_counts.as_ref()),
        changed: new_in_lazer || new_in_stable,
        scanning: state.scanning.load(Ordering::SeqCst),
        stable: StableStatus { install: stable, default_path: paths::default_stable_dir(), enabled, scanned_at: stable_read, counts: stable_counts },
    })
}

/// Whether there's nothing in lazer's library that hasn't been read.
fn lazer_is_current(db: &Connection, lazer: &LazerInstall) -> Result<bool> {
    /// What older versions of osu!mate didn't read.
    const SINCE_ADDED: [&str; 6] = ["maniaSettings", "skins", "setSounds", "setFiles", "mapFiles", "keyBindings"];

    let read = |what: &str| db::get_meta(db, &format!("lazer.{what}"));
    for (what, now) in [("storage", lazer.storage.clone()), ("realmModified", lazer.realm_modified.to_string()), ("realmSize", lazer.realm_size.to_string())] {
        if read(what)? != Some(now) {
            return Ok(false);
        }
    }
    for what in SINCE_ADDED {
        if read(what)?.is_none() {
            return Ok(false);
        }
    }
    Ok(true)
}

/// stable's scores aren't read, so lazer's are all there are.
fn together(lazer: Option<Value>, stable: Option<&Value>) -> Option<Value> {
    let Some(stable) = stable else { return lazer };
    let mut all = lazer.unwrap_or_else(|| json!({ "sets": 0, "maps": 0, "scores": 0, "collections": 0 }));
    for what in ["sets", "maps", "collections"] {
        let both = [&all[what], &stable[what]].map(|count| count.as_u64().unwrap_or(0));
        all[what] = both.iter().sum::<u64>().into();
    }
    Some(all)
}

// ── reading it ─────────────────────────────────────────────────────────────

#[derive(Clone, Serialize)]
struct Progress<'a> {
    stage: &'a str,
    done: u64,
    total: u64,
}

/// For what changes the library.
pub fn only_one(state: &AppState) -> Result<Alone<'_>> {
    Alone::with(&state.scanning).ok_or_else(|| Error::known("busy", "The library is busy with an update, wait a moment."))
}

#[tauri::command]
pub async fn scan_library(app: AppHandle) -> Result<ImportCounts> {
    in_background(app.clone(), move |state| {
        let _alone = Alone::with(&state.scanning).ok_or_else(|| Error::known("busy", "A scan is already running"))?;
        scan(&app, state)
    })
    .await
}

/// After something was changed in the game. That's done, even if this doesn't work out.
pub fn scan_after(app: &AppHandle, state: &AppState, what: &str) {
    if let Err(error) = scan(app, state) {
        eprintln!("[{what}] reading the library again: {error}");
    }
}

fn scan(app: &AppHandle, state: &AppState) -> Result<ImportCounts> {
    let tell = |stage: &str, done, total| drop(app.emit("scan-progress", Progress { stage, done, total }));
    let (lazer, stable) = (state.lazer(), state.stable());
    if lazer.is_none() && stable.is_none() {
        return Err(Error::known("lazer-not-found", "osu!mate doesn't know where osu!lazer's files are. Pick the folder in Settings."));
    }
    state.scanned_from.store(lazer::now_ms(), Ordering::SeqCst);

    let mut counts = ImportCounts::default();
    if let Some(lazer) = lazer {
        fs::create_dir_all(&state.cache_dir)?;
        let export = state.cache_dir.join("lazer-export.json");
        lazer::run_export(Path::new(&lazer.storage), &export, tell)?;
        tell("import", 0, 1);
        counts = lazer::import(&mut state.db(), &export, &lazer)?;
        fs::remove_file(export).ok();
    }
    if let Some(stable) = stable {
        let current = stable::is_current(&state.db(), &stable)?;
        let also = if current {
            stable::last_counts(&state.db())?
        } else {
            tell("stable", 0, 1);
            stable::import(|| state.db(), &stable, |done, total| tell("stable", done, total))?
        };
        counts.sets += also.sets;
        counts.maps += also.maps;
        counts.collections += also.collections;
    } else {
        stable::clear(&mut state.db())?;
    }

    state.find_storage();
    state.find_stable_files();
    plays::watch(app);
    look_for_builtin_skins(state);
    tell("import", 1, 1);
    app.emit("library-changed", counts).ok();
    analyse(app);
    Ok(counts)
}

/// They're in the game's own files, which are others after an update.
pub fn look_for_builtin_skins(state: &AppState) {
    if let Err(error) = skins::refresh_builtin(&state.cache_dir) {
        eprintln!("[skins] built-in ones: {error}");
    }
}

/// Works out what isn't known yet about the library's charts, while everything else goes on.
pub fn analyse(app: &AppHandle) {
    let app = app.clone();
    app.state::<AppState>().more_to_analyse.store(true, Ordering::SeqCst);
    thread::spawn(move || {
        let state = app.state::<AppState>();
        // whoever is at it already looks again before it ends
        while state.more_to_analyse.load(Ordering::SeqCst) {
            let Some(_alone) = Alone::with(&state.analysing) else { return };
            state.more_to_analyse.store(false, Ordering::SeqCst);
            match analyse_new(&app, &state) {
                Ok(true) => drop(app.emit("analysis-done", ())),
                Ok(false) => {}
                Err(error) => eprintln!("[analysis] {error}"),
            }
        }
    });
}

/// Whether there were any.
fn analyse_new(app: &AppHandle, state: &AppState) -> Result<bool> {
    const AT_ONCE: usize = 400;

    let files = state.files();
    let new = if files.is_empty() { Vec::new() } else { charts::pending(&state.db())? };
    let tell = |done| drop(app.emit("analysis-progress", Progress { stage: "analysis", done: done as u64, total: new.len() as u64 }));
    for (nth, some) in new.chunks(AT_ONCE).enumerate() {
        tell(nth * AT_ONCE);
        let found = charts::analyse_batch(&files, some);
        charts::store(&mut state.db(), &found)?;
    }
    if !new.is_empty() {
        tell(new.len());
    }
    Ok(!new.is_empty())
}

/// What takes how much space, and what's broken.
#[tauri::command]
pub async fn library_care(app: AppHandle) -> Result<care::Report> {
    in_background(app.clone(), move |state| {
        let lazer = state.lazer().map(|lazer| PathBuf::from(lazer.storage));
        let songs = state.stable().map(|stable| PathBuf::from(stable.songs));
        let tell = |done, total| drop(app.emit("care-progress", json!({ "done": done, "total": total })));
        care::report(state.db_mutex(), lazer.as_deref(), songs.as_deref(), tell)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_games_counted() {
        let lazer = json!({ "sets": 3, "maps": 9, "scores": 5, "collections": 1 });
        let stable = json!({ "sets": 1, "maps": 2, "collections": 4 });
        assert_eq!(together(Some(lazer.clone()), Some(&stable)), Some(json!({ "sets": 4, "maps": 11, "scores": 5, "collections": 5 })));
        assert_eq!(together(None, Some(&stable)), Some(json!({ "sets": 1, "maps": 2, "scores": 0, "collections": 4 })));
        assert_eq!((together(Some(lazer.clone()), None), together(None, None)), (Some(lazer), None));
    }

    #[test]
    fn whether_lazer_was_read() {
        let db = db::open(":memory:".as_ref()).unwrap();
        let lazer = LazerInstall { path: String::new(), storage: "here".into(), realm_modified: 5, realm_size: 6 };
        let set = |what: &str, value: &str| db::set_meta(&db, &format!("lazer.{what}"), value).unwrap();
        for what in ["maniaSettings", "skins", "setSounds", "setFiles", "mapFiles"] {
            set(what, "[]");
        }
        for (what, value) in [("storage", "here"), ("realmModified", "5"), ("realmSize", "6")] {
            set(what, value);
        }
        assert!(!lazer_is_current(&db, &lazer).unwrap());
        set("keyBindings", "{}");
        assert!(lazer_is_current(&db, &lazer).unwrap());
        assert!(!lazer_is_current(&db, &LazerInstall { realm_modified: 7, ..lazer }).unwrap());
    }
}
