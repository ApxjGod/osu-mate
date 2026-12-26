//! osu! itself: starting and closing it, tosu, which says what it plays, and changing what's in lazer.

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, State};

use super::library;
use crate::collections::{self, Pick};
use crate::error::{Error, Result};
use crate::lazer_import::{self, Compat};
use crate::settings::Settings;
use crate::state::{aside, in_background, AppState};
use crate::tosu::{self, Tosu};
use crate::{launch, lazer_app};

// ── starting and closing ───────────────────────────────────────────────────

/// stable's folder, if the game is in there.
pub fn stable_game(state: &AppState) -> Option<PathBuf> {
    state.stable_folder().filter(|folder| folder.join("osu!.exe").is_file())
}

fn lazer_folder() -> Option<PathBuf> {
    lazer_app::installed().map(|lazer| lazer.dir)
}

#[tauri::command]
pub fn launch_osu(state: State<AppState>, client: String) -> Result<()> {
    if client != "stable" {
        return launch::lazer(None);
    }
    let folder = stable_game(&state).ok_or_else(|| Error::known("stable-not-found", "osu!mate doesn't know where osu!stable is. Pick its folder in Settings."))?;
    launch::stable(&folder, None)
}

/// Asks it to, as if somebody clicked the X. How many windows were asked.
#[tauri::command]
pub async fn close_osu(client: String) -> Result<usize> {
    aside(move || Ok(launch::close(&client, lazer_folder().as_deref()))).await
}

#[tauri::command]
pub async fn close_lazer() -> Result<usize> {
    close_osu("lazer".into()).await
}

#[tauri::command]
pub async fn osu_running() -> Result<launch::Running> {
    aside(|| Ok(launch::running(lazer_folder().as_deref()))).await
}

// ── tosu ───────────────────────────────────────────────────────────────────

fn find_tosu(state: &AppState) -> Tosu {
    Tosu::find(state.settings().tosu_path.map(Into::into))
}

fn remember_tosu(state: &AppState, path: String) -> Result<Settings> {
    let settings = state.settings();
    if settings.tosu_path.as_ref() == Some(&path) {
        return Ok(settings);
    }
    state.change_settings(|settings| {
        settings.tosu_path = Some(path);
        Ok(())
    })
}

/// Where tosu is and if it's open. If it is, osu!mate remembers where, to start it another time.
#[tauri::command]
pub async fn tosu_status(app: AppHandle) -> Result<Tosu> {
    in_background(app, |state| {
        let found = find_tosu(state);
        if let Some(path) = found.path.as_ref().filter(|_| found.running) {
            remember_tosu(state, path.to_string_lossy().into())?;
        }
        Ok(found)
    })
    .await
}

/// The one that's picked in Settings.
#[tauri::command]
pub fn set_tosu_path(state: State<AppState>, path: String) -> Result<Settings> {
    if tosu::is_tosu(path.as_ref()) { remember_tosu(&state, path) } else { Err(tosu::not_tosu()) }
}

#[tauri::command]
pub async fn start_tosu(app: AppHandle) -> Result<()> {
    in_background(app, |state| match find_tosu(state) {
        Tosu { running: true, .. } => Ok(()),
        Tosu { path, .. } => tosu::start(&path.ok_or_else(|| Error::known("tosu-not-found", "osu!mate doesn't know where tosu is. Pick tosu.exe in Settings."))?),
    })
    .await
}

#[tauri::command]
pub async fn tosu_let_in(app: AppHandle) -> Result<tosu::LetIn> {
    in_background(app, |state| find_tosu(state).let_in()).await
}

// ── changing lazer's library ───────────────────────────────────────────────

/// Whether that can be done now, and how many sets there are that an old version of osu!mate left unfinished.
#[tauri::command]
pub async fn lazer_import_status(app: AppHandle) -> Result<lazer_import::Status> {
    in_background(app, |state| {
        let status = lazer_import::status(state.storage().as_deref(), &Compat::bundled());
        let unfinished: i64 = state.db().query_row(
            "SELECT COUNT(*) FROM sets WHERE source = 'lazer' AND EXISTS
             (SELECT 1 FROM maps WHERE set_id = sets.id AND (sr < 0 OR objects > 0 AND bpm = 0 AND length = 0))",
            [],
            |row| row.get(0),
        )?;
        Ok(lazer_import::Status { unfinished: unfinished as usize, ..status })
    })
    .await
}

#[derive(Serialize)]
pub struct RepairSummary {
    finished: usize,
    failed: usize,
}

/// Finishes them.
#[tauri::command]
pub async fn repair_lazer_sets(app: AppHandle) -> Result<RepairSummary> {
    in_background(app.clone(), move |state| {
        let _alone = library::only_one(state)?;
        let (finished, failed) = state.change_lazer(|lazer| lazer.repair())?;
        if finished > 0 {
            library::scan_after(&app, state, "repair");
        }
        Ok(RepairSummary { finished, failed })
    })
    .await
}

#[derive(Default, Serialize)]
pub struct LazerSetsDeleted {
    deleted: usize,
    /// they were gone already, or belong to lazer
    skipped: usize,
}

/// As if they were deleted in lazer. There's no such thing for stable's.
#[tauri::command]
pub async fn delete_sets_in_lazer(app: AppHandle, ids: Vec<String>) -> Result<LazerSetsDeleted> {
    in_background(app.clone(), move |state| {
        let _alone = library::only_one(state)?;
        state.need_storage()?;
        let ids = {
            let db = state.db();
            let mut known = db.prepare("SELECT 1 FROM sets WHERE source = 'lazer' AND id = ?1")?;
            ids.into_iter().filter_map(|id| known.exists([&id]).map(|is| is.then_some(id)).transpose()).collect::<rusqlite::Result<Vec<_>>>()?
        };
        if ids.is_empty() {
            return Ok(LazerSetsDeleted::default());
        }
        let done = state.change_lazer(|lazer| lazer.delete_sets(&ids))?;
        library::scan_after(&app, state, "delete");
        let deleted = done.iter().filter(|set| set.done).count();
        Ok(LazerSetsDeleted { deleted, skipped: done.len() - deleted })
    })
    .await
}

#[derive(Serialize)]
pub struct LazerCollectionsPut {
    created: usize,
    updated: usize,
}

/// osu!mate's collections, for playing them there. The next time it's the same ones that change.
#[tauri::command]
pub async fn put_collections_into_lazer(app: AppHandle, picks: Vec<Pick>) -> Result<LazerCollectionsPut> {
    in_background(app.clone(), move |state| {
        let _alone = library::only_one(state)?;
        state.need_storage()?;
        let collections = collections::outgoing(&state.db(), &picks)?;
        let put = state.change_lazer(|lazer| lazer.put_collections(&collections))?;
        put.iter().try_for_each(|one| collections::set_lazer_id(&state.db(), &one.key, &one.id))?;
        library::scan_after(&app, state, "collections");
        let created = put.iter().filter(|one| one.created).count();
        Ok(LazerCollectionsPut { created, updated: put.len() - created })
    })
    .await
}
