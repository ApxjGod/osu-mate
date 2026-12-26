//! What comes from the internet: maps to look for, to practise with and to add, and how others play.

use std::collections::HashMap;
use std::sync::atomic::Ordering;

use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use super::library;
use crate::error::Result;
use crate::osu_auth::Endpoints;
use crate::osu_std::{self, Pass, Skills};
use crate::player::{self, Progress, Sources};
use crate::recommend::{self, Group, Wish};
use crate::state::{aside, in_background, AppState};
use crate::{add_sets, collector, downloads, mirror_search, online, parallel, pp_catalog};

// ── looking for maps ───────────────────────────────────────────────────────

#[tauri::command]
pub async fn search_mirrors(query: mirror_search::Query) -> Result<mirror_search::Page> {
    aside(move || mirror_search::search(&mirror_search::Endpoints::default(), &query)).await
}

/// A set that isn't in the library, by its number or by that of one of its difficulties.
#[tauri::command]
pub async fn find_set(set: Option<u32>, beatmap: Option<u32>) -> Result<mirror_search::FoundSet> {
    aside(move || {
        let set = match (set, beatmap) {
            (Some(set), _) => set,
            (None, beatmap) => downloads::set_of_beatmap(beatmap.unwrap_or_default())?,
        };
        mirror_search::one(&mirror_search::Endpoints::default(), set)
    })
    .await
}

/// The list of osu-pps, which a page can't read itself.
#[tauri::command]
pub async fn get_pp_map_data(app: AppHandle, mode: u8) -> Result<pp_catalog::MapData> {
    in_background(app, move |state| pp_catalog::read(mode, &state.cache_dir.join("pp-catalog"))).await
}

#[tauri::command]
pub async fn get_collector_collection(id: u32) -> Result<collector::Collection> {
    aside(move || collector::fetch(id)).await
}

/// Maps to practise with.
#[tauri::command]
pub async fn osu_recommendations(app: AppHandle, wish: Wish) -> Result<Vec<Group>> {
    in_background(app.clone(), move |state| {
        if wish.needs_internet() {
            online::ensure()?;
        }
        let tell = |progress: Progress| drop(app.emit("recommend-progress", progress));
        state.instead_of_others(|cancel| {
            let files = state.files();
            let sources = Sources { files: &files, kept: state.kept_charts() };
            let find = |osu: Option<(&Endpoints, &str)>| recommend::recommend(state.db_mutex(), &sources, &wish, osu, cancel, tell);
            if wish.search { state.ask_osu(|osu, token| find(Some((osu, token)))) } else { find(None) }
        })
    })
    .await
}

/// osu!mania maps that aren't in the library, with what the library says about its own.
#[tauri::command]
pub async fn rate_charts(app: AppHandle, beatmaps: Vec<i64>) -> Result<Vec<Value>> {
    in_background(app, move |state| {
        online::ensure()?;
        Ok(player::rate(&state.kept_charts(), &beatmaps))
    })
    .await
}

// ── skills ─────────────────────────────────────────────────────────────────

/// One's own skills in osu!, by all the passes that the window knows of.
#[tauri::command]
pub async fn osu_standard(app: AppHandle, plays: Vec<Pass>) -> Result<Skills> {
    in_background(app, move |state| {
        let charts = {
            let db = state.db();
            let mut charts = db.prepare("SELECT id, hash FROM maps WHERE ruleset_id = 0 AND hash IS NOT NULL")?;
            let charts = charts.query_map([], |row| row.try_into())?;
            charts.collect::<rusqlite::Result<HashMap<String, String>>>()?
        };
        let file = |play: &Pass| charts.get(&play.map).map(String::as_str);
        let wanted = plays.iter().filter_map(|play| Some(osu_std::Asked::new(file(play)?, &play.mods, play.rate)));
        let files = state.files();
        let looked_at = osu_std::look_at(state.db_mutex(), wanted, |file| files.read(file), parallel::threads(), |_, _| {});
        Ok(osu_std::skills(&plays, &looked_at, |play| charts.get(&play.map).map(String::as_str)))
    })
    .await
}

/// Somebody else's plays in a mode, and what the window needs to compare them.
async fn compare(app: AppHandle, name: String, mode: i64) -> Result<Value> {
    in_background(app.clone(), move |state| {
        online::ensure()?;
        let tell = |progress: Progress| drop(app.emit("compare-progress", progress));
        state.instead_of_others(|cancel| {
            let found = state.ask_osu(|osu, token| player::fetch(osu, token, &name, mode, cancel, tell))?;
            let sources = Sources { files: &state.files(), kept: state.kept_charts() };
            let look = if mode == 0 { player::standard } else { player::mania };
            look(state.db_mutex(), &sources, &found, cancel, &tell)
        })
    })
    .await
}

#[tauri::command]
pub async fn compare_player(app: AppHandle, name: String) -> Result<Value> {
    compare(app, name, 3).await
}

#[tauri::command]
pub async fn compare_osu_standard(app: AppHandle, name: String) -> Result<Value> {
    compare(app, name, 0).await
}

#[tauri::command]
pub fn cancel_compare(state: State<AppState>) {
    state.stop_comparing.store(true, Ordering::SeqCst);
}

// ── adding maps ────────────────────────────────────────────────────────────

/// Downloads the sets behind links and gives them to the game. The window hears how each of them does.
#[tauri::command]
pub async fn import_beatmaps(app: AppHandle, links: Vec<String>, target: Option<String>) -> Result<add_sets::Summary> {
    in_background(app.clone(), move |state| {
        let _alone = library::only_one(state)?;
        state.stop_import.store(false, Ordering::SeqCst);
        let tell = |progress| drop(app.emit("import-progress", progress));
        let (summary, added) = add_sets::add(state, &links, target.as_deref() == Some("stable"), &state.stop_import, &tell)?;
        if !added.is_empty() {
            library::scan_after(&app, state, "import");
            added.with_titles(state, &tell);
        }
        Ok(summary)
    })
    .await
}

/// What's being added right now still is.
#[tauri::command]
pub fn cancel_import(state: State<AppState>) {
    state.stop_import.store(true, Ordering::SeqCst);
}
