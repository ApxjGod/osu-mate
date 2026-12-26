//! For streams: the pages that OBS shows, what they're told, clips, the heart rate and Discord.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::error::Result;
use crate::keys::Code;
use crate::state::AppState;
use crate::{clips, db, discord, heart, keys, lazer, overlay, secret, thumbs};

// ── the pages ──────────────────────────────────────────────────────────────

/// Says at which port they are.
#[tauri::command]
pub fn overlay_start(app: AppHandle) -> Result<u16> {
    // while osu!mate is worked on, the pages aren't in it but at Vite
    let dev = app.config().build.dev_url.as_ref().filter(|_| cfg!(debug_assertions)).map(|url| url.as_str().trim_end_matches('/').to_string());
    let [for_art, for_files] = [app.clone(), app.clone()];
    let find = |app: &AppHandle, key: &str| app.state::<AppState>().files().path(key).filter(|path| path.is_file());
    overlay::start(overlay::Sources {
        art: Box::new(move |key, width| thumbs::get_or_create(&for_art.state::<AppState>().thumbs_dir(), &find(&for_art, key)?, key, width).ok()),
        file: Box::new(move |key| find(&for_files, key)),
        asset: Box::new(move |name| app.asset_resolver().get(name.into()).map(|asset| (asset.bytes, asset.mime_type))),
        dev,
    })
}

#[tauri::command]
pub fn overlay_stop() {
    keys::stop();
    overlay::stop();
}

#[tauri::command]
pub fn overlay_port() -> Option<u16> {
    overlay::port()
}

/// The match, and the backgrounds that belong to it: no others are given out.
#[tauri::command]
pub fn overlay_state(state: Value, art: Vec<String>) -> Result<()> {
    overlay::set_state(&state, art)
}

/// Something else that they show, and the backgrounds and songs for that.
#[tauri::command]
pub fn obs_part(part: String, value: Value, art: Vec<String>, audio: Vec<String>) -> Result<()> {
    overlay::set_obs(&part, &value, art, audio)
}

/// The same for what has neither.
fn show(part: &str, value: Value) -> Result<()> {
    overlay::set_obs(part, &value, Vec::new(), Vec::new())
}

/// Whether they show which of osu!'s keys are held. Says if that's so now.
#[tauri::command]
pub fn obs_keys(state: State<AppState>, on: bool) -> Result<bool> {
    let held = |down: &BTreeSet<Code>, count: &BTreeMap<Code, u64>| show("keys", json!({ "down": down, "count": count }));
    if !on {
        keys::stop();
        held(&BTreeSet::new(), &BTreeMap::new())?;
        return Ok(false);
    }
    let bindings = db::get_meta(&state.db(), "lazer.keyBindings")?.and_then(|bindings| serde_json::from_str(&bindings).ok()).unwrap_or_default();
    let map = keys::keymap(&bindings);
    let keys: BTreeSet<Code> = map.values().flatten().flatten().copied().collect();
    let names: BTreeMap<Code, String> = keys.iter().map(|key| (*key, keys::name_of(*key))).collect();
    show("keymap", json!({ "map": map, "names": names }))?;
    Ok(keys::start(keys, move |down, count| drop(held(down, count))))
}

// ── OBS ────────────────────────────────────────────────────────────────────

fn password_file(state: &AppState) -> PathBuf {
    state.data_dir.join("obs-password")
}

/// Sealed like the login to osu!. None forgets it.
#[tauri::command]
pub fn obs_password_set(state: State<AppState>, password: Option<String>) -> Result<()> {
    let file = password_file(&state);
    let Some(password) = password.filter(|password| !password.is_empty()) else {
        fs::remove_file(file).ok();
        return Ok(());
    };
    fs::create_dir_all(&state.data_dir)?;
    Ok(fs::write(file, secret::seal(password.as_bytes())?)?)
}

#[tauri::command]
pub fn obs_password_get(state: State<AppState>) -> Option<String> {
    let (password, _) = secret::open(&fs::read(password_file(&state)).ok()?)?;
    String::from_utf8(password).ok()
}

/// Names a clip after its map. Says where it is then.
#[tauri::command]
pub fn rename_clip(path: String, name: String) -> Result<String> {
    clips::rename(&path, &name)
}

#[tauri::command]
pub fn reveal_clip(path: String) -> Result<()> {
    clips::reveal(&path)
}

// ── the heart rate ─────────────────────────────────────────────────────────

#[tauri::command]
pub async fn heart_scan() -> Result<Vec<heart::Device>> {
    heart::scan().await
}

/// Both the window and the pages hear of every beat. Without a connection there's nothing on stream.
#[tauri::command]
pub fn heart_connect(app: AppHandle, id: String, name: String) {
    let window = app.clone();
    let status = move |status: heart::Status| {
        if status.state != "on" {
            show("heart", Value::Null).ok();
        }
        window.emit("heart-status", status).ok();
    };
    let reading = move |reading: heart::Reading| {
        show("heart", json!({ "bpm": reading.bpm, "contact": reading.contact, "at": lazer::now_ms() })).ok();
        app.emit("heart", reading).ok();
    };
    heart::connect(id, name, status, reading);
}

#[tauri::command]
pub fn heart_disconnect() {
    heart::disconnect();
    show("heart", Value::Null).ok();
}

// ── Discord ────────────────────────────────────────────────────────────────

/// What it says below the player's name.
#[tauri::command]
pub fn discord_set(activity: Option<Value>) {
    discord::set(activity);
}

#[tauri::command]
pub fn discord_status() -> Value {
    json!({ "configured": discord::configured(), "connected": discord::connected() })
}
