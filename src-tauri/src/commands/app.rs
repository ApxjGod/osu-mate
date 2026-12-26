//! osu!mate itself: settings, the tray, files and backups, and what the system says about itself.

use std::fs;

use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_notification::NotificationExt;

use super::{files, plays};
use crate::error::{Error, Result};
use crate::local_http::decoded;
use crate::settings::Settings;
use crate::state::{aside, in_background, AppState};
use crate::{goals, kept, lazer, lazer_app, media_server, phone, webhook};

// ── settings, and what else is kept ────────────────────────────────────────

#[tauri::command]
pub fn get_settings(state: State<AppState>) -> Settings {
    state.settings()
}

#[tauri::command]
pub fn update_settings(app: AppHandle, state: State<AppState>, mut patch: Value) -> Result<Settings> {
    // there's more to do for this one, see set_online
    if let Some(patch) = patch.as_object_mut() {
        patch.remove("online");
    }
    let settings = state.change_settings(|settings| settings.apply_patch(patch))?;
    lazer_app::set_picked(settings.lazer_app_override());
    state.find_storage();
    plays::watch(&app);
    Ok(settings)
}

#[tauri::command]
pub fn get_kept(state: State<AppState>) -> Result<serde_json::Map<String, Value>> {
    kept::all(&state.db())
}

#[tauri::command]
pub fn set_kept(state: State<AppState>, key: String, value: Value) -> Result<()> {
    kept::set(&state.db(), &key, &value)
}

#[tauri::command]
pub fn get_goals(state: State<AppState>) -> Result<Vec<Value>> {
    goals::list(&state.db())
}

#[tauri::command]
pub fn put_goal(state: State<AppState>, goal: Value) -> Result<()> {
    goals::put(&state.db(), &goal)
}

#[tauri::command]
pub fn delete_goal(state: State<AppState>, id: String) -> Result<()> {
    goals::delete(&state.db(), &id)
}

/// All that only osu!mate knows, in a file.
#[tauri::command]
pub async fn save_backup(app: AppHandle, title: String, filter: String, name: String) -> Result<Option<String>> {
    in_background(app.clone(), move |state| {
        let Some(file) = files::save(&app, &title, &filter, &name, "json") else { return Ok(None) };
        let preferences = state.settings().ui.into_iter().collect();
        let backup = kept::backup(&state.db(), &preferences, lazer::now_ms())?;
        fs::write(&file, serde_json::to_vec(&backup)?)?;
        Ok(files::name_of(&file))
    })
    .await
}

#[tauri::command]
pub async fn restore_backup(app: AppHandle, title: String, filter: String) -> Result<Option<kept::Restored>> {
    in_background(app.clone(), move |state| {
        let Some(file) = files::open(&app, &title, &filter, "json") else { return Ok(None) };
        let other = || Error::known("bad-file", "That isn't a backup made by osu!mate.");
        if fs::metadata(&file)?.len() > kept::MAX_BACKUP {
            return Err(other());
        }
        let backup = serde_json::from_slice(&fs::read(&file)?).map_err(|_| other())?;
        let (restored, preferences) = kept::restore(&mut state.db(), &backup)?;
        state.change_settings(|settings| settings.apply_patch(json!({ "ui": preferences })))?;
        Ok(Some(restored))
    })
    .await
}

/// Saves something that the page made. That's what's sent; the rest is in the headers.
#[tauri::command]
pub async fn save_file(app: AppHandle, request: Request<'_>) -> Result<Option<String>> {
    const LARGEST: usize = 32 << 20;
    const KINDS: [&str; 3] = ["csv", "json", "png"];

    let said = |what: &str| request.headers().get(format!("x-osu-mate-{what}")).and_then(|value| value.to_str().ok()).map(decoded).unwrap_or_default();
    let [kind, name, title, filter] = ["kind", "name", "title", "filter"].map(said);
    let made = match request.body() {
        InvokeBody::Raw(made) if (1..=LARGEST).contains(&made.len()) && KINDS.contains(&&kind[..]) => made.clone(),
        _ => return Err(Error::known("bad-file", "There's nothing to save.")),
    };
    aside(move || {
        let Some(file) = files::save(&app, &title, &filter, &only_a_name(&name), &kind) else { return Ok(None) };
        fs::write(&file, made)?;
        Ok(files::name_of(&file))
    })
    .await
}

/// Nothing that would make it a path, or that Windows doesn't take.
fn only_a_name(name: &str) -> String {
    name.chars().filter(|letter| !letter.is_control() && !r#"/\:*?"<>|"#.contains(*letter)).take(120).collect()
}

// ── the window, the tray and beyond ────────────────────────────────────────

pub const TRAY: &str = "main";

/// Also for the companion, to show a score there.
#[tauri::command]
pub fn show_main(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        window.unminimize().and_then(|()| window.show()).and_then(|()| window.set_focus()).ok();
    }
}

/// With an icon in the tray, osu!mate stays there when it's closed.
#[tauri::command]
pub fn set_tray(app: AppHandle, on: bool, open: String, quit: String) -> Result<()> {
    app.remove_tray_by_id(TRAY);
    if !on {
        return Ok(());
    }
    let [open, quit] = [("open", open), ("quit", quit)].map(|(id, text)| MenuItemBuilder::with_id(id, text).build(&app));
    let menu = MenuBuilder::new(&app).items(&[&open?, &quit?]).build()?;
    let tray = TrayIconBuilder::with_id(TRAY).tooltip("osu!mate").menu(&menu).show_menu_on_left_click(false);
    let tray = tray.on_menu_event(|app, item| if item.id() == "quit" { app.exit(0) } else { show_main(app.clone()) });
    let tray = tray.on_tray_icon_event(|tray, event| {
        if matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
            show_main(tray.app_handle().clone());
        }
    });
    match app.default_window_icon() {
        Some(icon) => tray.icon(icon.clone()),
        None => tray,
    }
    .build(&app)?;
    Ok(())
}

#[tauri::command]
pub fn notify(app: AppHandle, title: String, body: String) -> Result<()> {
    app.notification().builder().title(title).body(body).show().map_err(|error| Error::known("internal", error.to_string()))
}

/// Switches the page for the phone on or off, or only says how it is.
#[tauri::command]
pub fn phone_page(on: Option<bool>) -> Result<Option<phone::Phone>> {
    match on {
        None => return phone::status(),
        Some(true) => return phone::start().map(Some),
        Some(false) => phone::stop(),
    }
    Ok(None)
}

#[tauri::command]
pub fn set_phone(state: Value) -> Result<()> {
    phone::set(&state)
}

/// Into a channel of the player's.
#[tauri::command]
pub async fn discord_post(url: String, post: webhook::Post) -> Result<()> {
    aside(move || webhook::post(&url, &post)).await
}

// ── Linux ──────────────────────────────────────────────────────────────────

/// Where songs can be loaded from, if they can't be like everywhere else.
#[tauri::command]
pub fn media_base() -> Option<String> {
    media_server::base()
}

/// WebKit's shows what a slow frame took so long for.
#[tauri::command]
pub fn open_inspector(window: WebviewWindow) {
    #[cfg(any(target_os = "linux", debug_assertions))]
    window.open_devtools();
    #[cfg(not(any(target_os = "linux", debug_assertions)))]
    drop(window);
}

/// For a report on how fast it draws: what there is, and which. Only of what can be found out.
#[tauri::command]
pub fn system_info() -> Vec<(&'static str, String)> {
    #[cfg(target_os = "linux")]
    return linux::about();
    #[cfg(not(target_os = "linux"))]
    Vec::new()
}

#[cfg(target_os = "linux")]
mod linux {
    use std::{env, fs};

    /// What comes after this at the beginning of a line.
    fn after(file: &str, start: &str) -> Option<String> {
        let text = fs::read_to_string(file).ok()?;
        text.lines().find_map(|line| line.strip_prefix(start)).map(|rest| rest.trim_matches(|letter: char| letter.is_whitespace() || letter == ':' || letter == '"').to_string())
    }

    /// The one word in NVIDIA's long line that's a version.
    fn nvidia() -> Option<String> {
        let line = after("/proc/driver/nvidia/version", "NVRM version")?;
        line.split_whitespace().find(|word| word.starts_with(|first: char| first.is_ascii_digit()) && word.contains('.')).map(String::from)
    }

    fn memory() -> Option<String> {
        let kib: f64 = after("/proc/meminfo", "MemTotal")?.split_whitespace().next()?.parse().ok()?;
        Some((kib / f64::from(1 << 20)).round().to_string() + " GB")
    }

    fn webkit() -> String {
        use webkit2gtk::ffi::{webkit_get_major_version, webkit_get_micro_version, webkit_get_minor_version};
        let [major, minor, micro] = unsafe { [webkit_get_major_version(), webkit_get_minor_version(), webkit_get_micro_version()] };
        format!("{major}.{minor}.{micro}")
    }

    pub fn about() -> Vec<(&'static str, String)> {
        let set = |name: &str| env::var(name).ok().filter(|value| !value.is_empty());
        let package = if set("APPIMAGE").is_some() { "AppImage" } else { "package (.deb or Arch)" };
        let about = [
            ("System", after("/etc/os-release", "PRETTY_NAME=")),
            ("Kernel", after("/proc/sys/kernel/osrelease", "")),
            ("Session", set("XDG_SESSION_TYPE")),
            ("Desktop", set("XDG_CURRENT_DESKTOP")),
            ("WebKitGTK", Some(webkit())),
            ("NVIDIA driver", nvidia()),
            ("CPU", after("/proc/cpuinfo", "model name")),
            ("RAM", memory()),
            ("Installed as", Some(package.into())),
        ];
        // these change how WebKit draws
        let set_by_hand = ["WEBKIT_DISABLE_DMABUF_RENDERER", "WEBKIT_DISABLE_COMPOSITING_MODE", "GDK_BACKEND", "__NV_PRIME_RENDER_OFFLOAD"];
        about.into_iter().chain(set_by_hand.map(|name| (name, set(name)))).filter_map(|(what, which)| Some((what, which?))).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_for_files() {
        assert_eq!(only_a_name(&decoded("RPRO%20Cup%20%E2%98%85.png")), "RPRO Cup ★.png");
        assert_eq!(only_a_name("..\\a/b:c\n\"d\"?.csv"), "..abcd.csv");
        assert_eq!(only_a_name(&"x".repeat(500)).len(), 120);
        // what isn't a code stays
        assert_eq!(["100%", "%zz%4"].map(decoded), ["100%", "%zz%4"]);
    }
}
