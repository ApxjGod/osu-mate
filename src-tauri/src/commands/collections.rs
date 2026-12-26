//! osu!mate's own collections, see `crate::collections`.

use tauri::{AppHandle, State};

use super::files;
use crate::collections::{self, Collection, Deleted, Pick};
use crate::error::Result;
use crate::state::{in_background, AppState};

type Held<'a> = State<'a, AppState>;

#[tauri::command]
pub fn get_collections(state: Held) -> Result<Vec<Collection>> {
    collections::list(&state.db())
}

// ── making one ──

#[tauri::command]
pub fn create_collection(state: Held, name: String, maps: Vec<String>) -> Result<String> {
    collections::create(&mut state.db(), &name, &maps)
}

/// Whatever a search finds.
#[tauri::command]
pub fn create_smart_collection(state: Held, name: String, query: String) -> Result<String> {
    collections::create_smart(&state.db(), &name, &query)
}

/// lazer's can't be changed here, but copied.
#[tauri::command]
pub fn copy_lazer_collection(state: Held, id: String, name: String) -> Result<String> {
    collections::copy_lazer(&mut state.db(), &id, &name)
}

#[tauri::command]
pub fn duplicate_collection(state: Held, id: String, name: String) -> Result<String> {
    collections::duplicate(&mut state.db(), &id, &name)
}

#[tauri::command]
pub fn combine_collections(state: Held, picks: Vec<Pick>, name: String) -> Result<String> {
    collections::combine(&mut state.db(), &picks, &name)
}

// ── changing one ──

#[tauri::command]
pub fn rename_collection(state: Held, id: String, name: String) -> Result<()> {
    collections::rename(&state.db(), &id, &name)
}

#[tauri::command]
pub fn set_collection_query(state: Held, id: String, query: String) -> Result<()> {
    collections::set_query(&state.db(), &id, &query)
}

#[tauri::command]
pub fn add_to_collection(state: Held, id: String, maps: Vec<String>) -> Result<usize> {
    collections::add(&mut state.db(), &id, &maps)
}

#[tauri::command]
pub fn remove_from_collection(state: Held, id: String, maps: Vec<String>) -> Result<usize> {
    collections::remove(&mut state.db(), &id, &maps)
}

#[tauri::command]
pub fn arrange_collections(state: Held, order: Vec<String>) -> Result<()> {
    collections::arrange(&mut state.db(), &order)
}

/// What it gives back is for the other one, if it was a mistake.
#[tauri::command]
pub fn delete_collection(state: Held, id: String) -> Result<Deleted> {
    collections::delete(&mut state.db(), &id)
}

#[tauri::command]
pub fn bring_back_collection(state: Held, was: Deleted) -> Result<()> {
    collections::bring_back(&mut state.db(), &was)
}

/// As a file for stable. How many there are in it.
#[tauri::command]
pub async fn save_collection_db(app: AppHandle, title: String, filter: String, picks: Vec<Pick>) -> Result<Option<usize>> {
    in_background(app.clone(), move |state| {
        let Some(file) = files::save(&app, &title, &filter, "collection.db", "db") else { return Ok(None) };
        let collections = collections::outgoing(&state.db(), &picks)?;
        collections::save_collection_db(&file, &collections)?;
        Ok(Some(collections.len()))
    })
    .await
}
