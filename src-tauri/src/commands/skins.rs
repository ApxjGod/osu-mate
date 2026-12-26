//! Skins: the installed ones, those that others have made, and the player's own.

use std::fs;
use std::path::Path;

use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State};

use super::{files, library, osu};
use crate::error::{Error, Result};
use crate::state::{aside, in_background, AppState};
use crate::{launch, lazer_app, paths, skin_catalog, skin_download, skin_pieces, skin_preview, skins};

#[tauri::command]
pub async fn get_skins(app: AppHandle) -> Result<skins::SkinList> {
    in_background(app, |state| {
        library::look_for_builtin_skins(state);
        let lazer = state.lazer();
        skins::list(&state.db(), lazer.as_ref(), &state.cache_dir)
    })
    .await
}

/// What each file is called in the skin, and its key.
#[tauri::command]
pub fn get_skin_files(state: State<AppState>, id: String) -> Result<Response> {
    let files = skins::files(&state.db(), &id)?;
    files.map(Response::new).ok_or_else(|| Error::known("skin-missing", "This skin isn't in lazer anymore."))
}

#[tauri::command]
pub async fn search_skin_catalog(wanted: skin_catalog::Wanted) -> Result<skin_catalog::Found> {
    aside(move || skin_catalog::search(&wanted)).await
}

/// To try one without installing it.
#[tauri::command]
pub async fn skin_preview(app: AppHandle, slug: String) -> Result<skin_preview::Preview> {
    in_background(app, move |state| skin_preview::get(&state.cache_dir, &slug)).await
}

/// What a ruleset needs of one that can be downloaded directly.
#[tauri::command]
pub async fn skin_pieces(app: AppHandle, slug: String, mode: u8, keys: Option<u8>, card: bool) -> Result<skin_pieces::Pieces> {
    in_background(app, move |state| skin_pieces::get(&state.cache_dir, &slug, mode, keys, card)).await
}

/// Lets the player pick a skin file to try, which stays where it is.
#[tauri::command]
pub async fn open_skin_file(app: AppHandle, title: String, filter: String) -> Result<Option<skin_pieces::Local>> {
    in_background(app.clone(), move |_| files::open(&app, &title, &filter, "osk").map(|picked| skin_pieces::open_local(&picked)).transpose()).await
}

// ── into the game ──────────────────────────────────────────────────────────

/// Has osu! install it, which deletes the file. That's lazer, unless there's only stable, or only that is open.
/// Says which.
fn install(state: &AppState, skin: &Path) -> Result<String> {
    let lazer = lazer_app::installed();
    let open = launch::running(lazer.as_ref().map(|lazer| &*lazer.dir));
    let stable = osu::stable_game(state).filter(|_| lazer.is_none() || open.stable && !open.lazer);
    let (started, game) = match stable {
        Some(folder) => (launch::stable(&folder, Some(skin)), "osu!stable"),
        None => (launch::lazer(Some(skin)), "osu!lazer"),
    };
    started.map(|()| game.into())
}

/// Where a skin went.
#[derive(Serialize)]
pub struct SkinGot {
    /// "osu", "file", or "page" if it can only be downloaded there
    to: &'static str,
    /// of the game or the file
    name: String,
}

/// Downloads one that somebody has made, for osu! or into the player's downloads. One that's tried from a file is only
/// copied.
#[tauri::command]
pub async fn get_skin(app: AppHandle, slug: String, name: String, to_osu: bool) -> Result<SkinGot> {
    in_background(app.clone(), move |state| {
        if let Some(own) = skin_pieces::local(&slug) {
            let copy = skin_download::copy_in(&own, &skin_download::waiting(&state.cache_dir)?)?;
            return Ok(SkinGot { to: "osu", name: install(state, &copy)? });
        }
        let tell = |done: u64, total: u64| drop(app.emit("skin-progress", (&slug, done, total)));
        let got = skin_download::get(&slug, &name, &skin_download::waiting(&state.cache_dir)?, &tell)?;
        let Some(skin) = got else { return Ok(SkinGot { to: "page", name: String::new() }) };
        if to_osu {
            return Ok(SkinGot { to: "osu", name: install(state, &skin)? });
        }
        let file = skin_download::free(&app.path().download_dir()?, &name);
        fs::copy(&skin, &file)?;
        fs::remove_file(skin).ok();
        Ok(SkinGot { to: "file", name: files::name_of(&file).unwrap_or_default() })
    })
    .await
}

/// One that the player has as a file, which stays.
#[tauri::command]
pub async fn add_skin_file(app: AppHandle, title: String, filter: String) -> Result<Option<String>> {
    in_background(app.clone(), move |state| {
        let Some(picked) = files::open(&app, &title, &filter, "osk") else { return Ok(None) };
        let copy = skin_download::copy_in(&picked, &skin_download::waiting(&state.cache_dir)?)?;
        install(state, &copy).map(Some)
    })
    .await
}

/// One that was put together here from the files of others: what each is called, and its key. Goes into the game or
/// into a file.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn save_skin(app: AppHandle, title: String, filter: String, name: String, files: Vec<(String, String)>, ini: String, to_osu: bool) -> Result<Option<String>> {
    in_background(app.clone(), move |state| {
        let storage = state.need_storage()?;
        let skin = skins::pack(&files, &ini, |key| fs::read(paths::lazer_file(&storage, key)?).ok())?;
        if to_osu {
            let file = skin_download::free(&skin_download::waiting(&state.cache_dir)?, &name);
            fs::write(&file, skin)?;
            return install(state, &file).map(Some);
        }
        let Some(file) = files::save(&app, &title, &filter, &format!("{name}.osk"), "osk") else { return Ok(None) };
        fs::write(&file, skin)?;
        Ok(files::name_of(&file))
    })
    .await
}
