//! What's to know about one difficulty of the library: its notes, how hard it is, what it sounds and looks like.

use std::fs::File;
use std::io::Read;

use rusqlite::OptionalExtension;
use serde_json::value::RawValue;
use tauri::ipc::Response;
use tauri::{AppHandle, State};

use crate::chart::Chart;
use crate::error::{Error, Result};
use crate::mania::dan::{self, Dan};
use crate::mods::Mods;
use crate::msd::{self, Msd};
use crate::pp::{self, Hits, Sheet};
use crate::state::{in_background, AppState};
use crate::{analysis, charts, hitsounds, pools, remux, storyboard, video};

/// The key of its file.
fn file_of(state: &AppState, id: &str) -> Result<String> {
    let found = state.db().query_row("SELECT hash FROM maps WHERE id = ?1", [id], |row| row.get(0)).optional()?;
    found.flatten().ok_or_else(|| Error::known("chart-missing", "This difficulty isn't in the library anymore."))
}

fn chart_of(state: &AppState, id: &str) -> Result<Chart> {
    charts::load(&state.files(), &file_of(state, id)?)
}

/// By the MD5 of its file. If both games have it, it's lazer's.
#[tauri::command]
pub fn map_by_md5(state: State<AppState>, md5: String) -> Result<Option<String>> {
    let find = "SELECT maps.id FROM maps JOIN sets ON sets.id = set_id WHERE md5 = ?1 ORDER BY source = 'stable' LIMIT 1";
    Ok(state.db().query_row(find, [md5], |row| row.get(0)).optional()?)
}

/// All of it, with the mods that move notes.
#[tauri::command]
pub async fn get_chart(app: AppHandle, id: String, mods: Option<Mods>) -> Result<Response> {
    in_background(app, move |state| {
        let text = charts::read(&state.files(), &file_of(state, &id)?)?;
        Ok(Response::new(charts::json(&text, mods.unwrap_or_default())?))
    })
    .await
}

#[tauri::command]
pub async fn get_dan(app: AppHandle, id: String, rate: f64) -> Result<Option<Dan>> {
    in_background(app, move |state| Ok(dan::rate(&chart_of(state, &id)?, rate.clamp(0.25, 4.0)))).await
}

#[tauri::command]
pub async fn get_msd(app: AppHandle, id: String, rate: f64) -> Result<Option<Msd>> {
    in_background(app, move |state| Ok(msd::rate(&chart_of(state, &id)?, rate.clamp(0.5, 3.0)))).await
}

/// The same for all osu!mania maps with so many keys, at every rate that's worked out beforehand.
#[tauri::command]
pub async fn msd_rates(app: AppHandle, keys: u32) -> Result<Response> {
    in_background(app, move |state| {
        let db = state.db();
        let mut known = db.prepare(
            "SELECT maps.id, msd_rates FROM chart_stats JOIN maps USING (hash)
             WHERE version = ?1 AND msd_rates NOT NULL AND ruleset_id = 3 AND CAST(ROUND(cs) AS INTEGER) = ?2",
        )?;
        let known = known.query_map((analysis::VERSION, keys), |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
        // it's JSON already
        let known = known.map(|row| row.map_err(Error::from).and_then(|(id, rates)| Ok((id, RawValue::from_string(rates)?))));
        let known = known.collect::<Result<std::collections::BTreeMap<_, _>>>()?;
        Ok(Response::new(serde_json::to_vec(&known)?))
    })
    .await
}

/// What plays would be worth. A pool can have maps that aren't in the library: "o" and osu!'s number.
#[tauri::command]
pub async fn get_pp(app: AppHandle, id: String, mods: Vec<String>, rate: f64, plays: Vec<Hits>) -> Result<Sheet> {
    in_background(app, move |state| {
        let Some(online) = id.strip_prefix('o').and_then(|number| number.parse().ok()) else {
            return pp::sheet(&state.files(), &file_of(state, &id)?, &mods, rate, &plays);
        };
        let md5 = pools::online_md5(&state.db(), online)?;
        let (text, md5) = pools::online_chart(&state.cache_dir.join("pool-charts"), online, md5.as_deref())?;
        pp::sheet_with(|| Ok(text.into_bytes()), &md5, &mods, rate, &plays)
    })
    .await
}

#[tauri::command]
pub async fn get_hitsounds(app: AppHandle, id: String) -> Result<hitsounds::Sounds> {
    in_background(app, move |state| {
        let files = state.files();
        hitsounds::for_map(&state.db(), &files, &id)
    })
    .await
}

#[tauri::command]
pub async fn map_storyboard(app: AppHandle, id: String) -> Result<Option<storyboard::Storyboard>> {
    in_background(app, move |state| {
        let files = state.files();
        storyboard::for_map(&state.db(), &files, &id)
    })
    .await
}

/// None if there's none, or if no web view could play it.
#[tauri::command]
pub async fn map_video(app: AppHandle, id: String) -> Result<Option<video::Video>> {
    in_background(app, move |state| {
        let files = state.files();
        let video = video::for_map(&state.db(), &files, &id)?;
        let Some((video, path)) = video.and_then(|video| files.path(&video.file).map(|path| (video, path))) else { return Ok(None) };
        let mut start = Vec::new();
        File::open(&path).and_then(|file| file.take(12).read_to_end(&mut start)).ok();
        if !remux::wants(&start) {
            return Ok(Some(video));
        }
        Ok(remux::mp4_for(&state.cache_dir, &video.file, &path).map(|file| video::Video { file, ..video }))
    })
    .await
}
