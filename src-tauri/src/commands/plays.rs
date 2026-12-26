//! Plays: the ones that were, those that are just made, and their replays.

use std::fs;
use std::sync::atomic::Ordering;

use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::attempts::{self, Attempt, TryTime};
use crate::error::{Error, Result};
use crate::live::{self, LivePlay, New, PoolChoice, PoolRow};
use crate::osu_auth::{self, Endpoints};
use crate::replay::{self, OnlineEntry, Replay, ReplayEntry};
use crate::state::{hold, in_background, AppState};
use crate::{history, lazer, paths};

#[tauri::command]
pub async fn get_history(app: AppHandle) -> Result<Response> {
    in_background(app, |state| {
        let (account, files) = (osu_auth::account(&state.data_dir), state.files());
        Ok(Response::new(history::json(&state.db(), account.as_ref(), Some(&files))?))
    })
    .await
}

// ── new ones ───────────────────────────────────────────────────────────────

/// Has lazer's folder watched for them, wherever that is now. Every window hears of a new play.
pub fn watch(app: &AppHandle) {
    let state = app.state::<AppState>();
    let storage = state.storage();
    let mut watched = hold(&state.watched);
    if watched.as_ref().map(|(folder, _)| folder) == storage.as_ref() {
        return;
    }
    let app = app.clone();
    *watched = storage.and_then(|storage| {
        let watcher = live::watch(&storage, move |new| {
            if let Err(error) = hear_of(&app, new) {
                eprintln!("[live] {error}");
            }
        })?;
        Some((storage, watcher))
    });
}

fn hear_of(app: &AppHandle, new: New) -> Result<()> {
    let state = app.state::<AppState>();
    let New::Play(play) = new else {
        // the library doesn't have it until it's read again
        state.new_map_at.store(lazer::now_ms(), Ordering::SeqCst);
        return Ok(app.emit("lazer-maps", ())?);
    };
    let play = {
        let db = state.db();
        if !live::store(&db, &play)? {
            return Ok(());
        }
        live::with_library(&db, *play)?
    };
    Ok(app.emit("live-play", play)?)
}

#[tauri::command]
pub async fn live_plays(app: AppHandle, since: i64) -> Result<Vec<LivePlay>> {
    in_background(app, move |state| live::since(&state.db(), since)).await
}

#[tauri::command]
pub async fn live_play(app: AppHandle, id: String) -> Result<Option<LivePlay>> {
    in_background(app, move |state| live::get(&state.db(), &id)).await
}

/// How they went in a pool, which can be any collection.
#[tauri::command]
pub fn pool_rows(state: State<AppState>, id: String, since: i64) -> Result<Vec<PoolRow>> {
    live::pool(&state.db(), &id, since)
}

#[tauri::command]
pub fn pool_choices(state: State<AppState>) -> Result<Vec<PoolChoice>> {
    live::pool_choices(&state.db())
}

// ── tries, which aren't always finished ────────────────────────────────────

#[tauri::command]
pub fn save_attempt(state: State<AppState>, attempt: Attempt) -> Result<i64> {
    attempts::store(&state.db(), &attempt)
}

#[tauri::command]
pub fn attempts_for_map(state: State<AppState>, md5: String, limit: Option<u32>) -> Result<Vec<Attempt>> {
    attempts::for_map(&state.db(), &md5, limit.map_or(200, |most| most.min(2000)))
}

#[tauri::command]
pub fn attempts_since(state: State<AppState>, since: i64) -> Result<Vec<Attempt>> {
    attempts::since(&state.db(), since)
}

#[tauri::command]
pub fn tries_between(state: State<AppState>, from: i64, to: i64) -> Result<Vec<TryTime>> {
    attempts::between(&state.db(), from, to)
}

#[tauri::command]
pub fn heart_tries(state: State<AppState>) -> Result<Vec<attempts::HeartTry>> {
    attempts::heart_tries(&state.db())
}

// ── replays ────────────────────────────────────────────────────────────────

/// The ones that are on this computer.
#[tauri::command]
pub async fn replays_for_map(app: AppHandle, id: String) -> Result<Vec<ReplayEntry>> {
    in_background(app, move |state| replay::list(&state.db(), &id)).await
}

#[tauri::command]
pub async fn get_replay(app: AppHandle, id: String) -> Result<Replay> {
    in_background(app, move |state| {
        let storage = state.need_storage()?;
        replay::load(&state.db(), &storage, &id)
    })
    .await
}

/// Of a play that was just made: the library doesn't have it yet, but lazer has its file.
#[tauri::command]
pub async fn live_replay(app: AppHandle, id: String) -> Result<Replay> {
    in_background(app, move |state| {
        let file = paths::lazer_file(&state.need_storage()?, &id).and_then(|file| fs::read(file).ok());
        replay::parse(&file.ok_or_else(|| Error::known("replay-missing", "The replay file isn't in lazer's files any more."))?)
    })
    .await
}

#[tauri::command]
pub async fn online_replays_for_map(app: AppHandle, id: String) -> Result<Vec<OnlineEntry>> {
    in_background(app, move |state| replay::online_list(|| state.db(), &state.data_dir, &Endpoints::default(), &id)).await
}

/// osu! is only asked for it once.
#[tauri::command]
pub async fn get_online_replay(app: AppHandle, id: i64) -> Result<Replay> {
    in_background(app, move |state| replay::online_load(&state.data_dir, &Endpoints::default(), id)).await
}
