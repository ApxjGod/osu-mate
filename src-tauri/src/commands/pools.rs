//! Tournaments: pools of maps, and the matches played with them.

use rusqlite::OptionalExtension;
use tauri::{AppHandle, State};

use crate::error::{Error, Result};
use crate::matches::{self, Match, MatchPatch};
use crate::pools::{self, Category, Pool, PoolPatch};
use crate::state::{in_background, AppState};

type Held<'a> = State<'a, AppState>;

#[tauri::command]
pub fn get_pools(state: Held) -> Result<Vec<Pool>> {
    pools::list(&state.db())
}

#[tauri::command]
pub fn create_pool(state: Held, name: String, mode: i64, keys: Option<i64>, categories: Vec<Category>) -> Result<String> {
    pools::create(&state.db(), &name, mode, keys, &categories)
}

#[tauri::command]
pub fn update_pool(state: Held, id: String, patch: PoolPatch) -> Result<()> {
    pools::update(&mut state.db(), &id, &patch)
}

#[tauri::command]
pub fn delete_pool(state: Held, id: String) -> Result<()> {
    pools::delete(&state.db(), &id)
}

// ── what's in a pool ───────────────────────────────────────────────────────

#[tauri::command]
pub fn set_pool_slot(state: Held, id: String, slot: String, map: String) -> Result<()> {
    pools::set_slot(&mut state.db(), &id, &slot, &map)
}

/// By a link to osu!. If the library doesn't have the map, its chart comes from the mirrors.
#[tauri::command]
pub async fn set_pool_slot_online(app: AppHandle, id: String, slot: String, link: String) -> Result<()> {
    in_background(app, move |state| {
        let online = pools::beatmap_of(&link).ok_or_else(|| Error::known("bad-link", "Paste the link to a difficulty on osu!, or type its number."))?;
        {
            let mut db = state.db();
            pools::check_slot(&db, &id, &slot)?;
            let own: Option<String> = db.query_row("SELECT id FROM maps WHERE online_id = ?1", [online], |row| row.get(0)).optional()?;
            if let Some(map) = own {
                return pools::set_slot(&mut db, &id, &slot, &map);
            }
        }
        let (chart, _) = pools::online_chart(&state.cache_dir.join("pool-charts"), online, None)?;
        let (md5, about) = pools::describe(online, &chart)?;
        pools::set_online(&mut state.db(), &id, &slot, &md5, &about)
    })
    .await
}

#[tauri::command]
pub fn set_pool_slot_note(state: Held, id: String, slot: String, note: String) -> Result<()> {
    pools::set_slot_note(&state.db(), &id, &slot, &note)
}

#[tauri::command]
pub fn swap_pool_slots(state: Held, id: String, a: String, b: String) -> Result<()> {
    pools::swap_slots(&mut state.db(), &id, &a, &b)
}

#[tauri::command]
pub fn clear_pool_slot(state: Held, id: String, slot: String) -> Result<()> {
    pools::clear_slot(&state.db(), &id, &slot)
}

// ── matches ────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn get_matches(state: Held) -> Result<Vec<Match>> {
    matches::list(&state.db())
}

#[tauri::command]
pub fn create_match(state: Held, pool: String, patch: MatchPatch) -> Result<String> {
    matches::create(&state.db(), &pool, &patch)
}

#[tauri::command]
pub fn update_match(state: Held, id: String, patch: MatchPatch) -> Result<()> {
    matches::update(&state.db(), &id, &patch)
}

#[tauri::command]
pub fn delete_match(state: Held, id: String) -> Result<()> {
    matches::delete(&state.db(), &id)
}

/// Where it's played on osu!. Nothing takes that away again.
#[tauri::command]
pub fn set_match_room(state: Held, id: String, link: String) -> Result<()> {
    let room = match link.trim() {
        "" => 0,
        link => matches::mp_of(link).ok_or_else(|| Error::known("bad-room", "Paste the link to a multiplayer room on osu!, or type its number."))?,
    };
    matches::update(&state.db(), &id, &MatchPatch { mp_id: Some(room), ..MatchPatch::default() })
}

/// Asks osu! how it's going there.
#[tauri::command]
pub async fn refresh_match(app: AppHandle, id: String) -> Result<Match> {
    in_background(app, move |state| {
        let room = matches::get(&state.db(), &id)?.mp_id;
        let room = room.ok_or_else(|| Error::known("no-room", "This match has no multiplayer room yet."))?;
        let now = state.ask_osu(|osu, token| matches::fetch(osu, token, room))?;
        let db = state.db();
        matches::store_result(&db, &id, &now)?;
        matches::get(&db, &id)
    })
    .await
}
