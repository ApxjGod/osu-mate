//! osu!mate: what isn't a page. The window asks for things with the commands, and everything else is behind them.

mod add_sets;
mod analysis;
mod archive;
mod attempts;
mod autoplay;
mod beatmap;
mod care;
mod catch;
mod chart;
mod charts;
mod clips;
mod collections;
mod collector;
mod commands;
mod companion;
mod curve;
mod dates;
mod db;
mod discord;
mod downloads;
mod entry;
mod error;
mod file_type;
mod goals;
mod heart;
mod history;
mod hitsounds;
mod kept;
mod kept_charts;
mod keys;
mod launch;
mod lazer;
mod lazer_app;
mod lazer_import;
#[cfg(test)]
mod lazer_verify;
mod library;
mod live;
mod local_http;
mod mania;
mod matches;
mod media_server;
mod mirror_search;
mod mirrors;
mod mods;
mod msd;
mod online;
mod osu;
mod osu_auth;
mod osu_scores;
mod osu_std;
mod overlay;
mod parallel;
mod paths;
mod phone;
mod played;
mod player;
mod pools;
mod pp;
mod pp_catalog;
mod profile;
mod protocol;
mod recommend;
mod remux;
mod replay;
mod same_sets;
mod secret;
mod set_files;
mod settings;
mod skin_catalog;
mod skin_download;
mod skin_labels;
mod skin_pieces;
mod skin_preview;
mod skins;
mod social;
#[allow(clippy::inconsistent_digit_grouping)] // dates
mod stable;
#[allow(clippy::inconsistent_digit_grouping)] // dates
mod stable_data;
mod stable_import;
mod stars;
mod state;
mod storyboard;
mod synced_scores;
mod taiko;
#[cfg(test)]
mod test_http;
mod thumbs;
mod tosu;
mod vibro;
mod video;
mod webhook;
mod wife;
mod worth;

use std::error::Error;
use std::thread;

use tauri::{App, AppHandle, Manager, Url, Window, WindowEvent, Wry};

use settings::Settings;
use state::AppState;

/// What the window may show. Links open in the browser, so anything else is a mistake or worse.
fn is_own(page: &Url) -> bool {
    match (page.scheme(), page.host_str()) {
        ("tauri", _) => true,
        // on Windows, and while osu!mate is worked on
        ("http" | "https", Some(host)) => ["tauri.localhost", "localhost", "127.0.0.1"].contains(&host),
        _ => page.as_str() == "about:blank",
    }
}

fn set_up(app: &mut App) -> Result<(), Box<dyn Error>> {
    let paths = app.path();
    let (data, cache, settings_file) = (paths.app_data_dir()?, paths.app_cache_dir()?, paths.app_config_dir()?.join("settings.json"));
    let settings = Settings::load(&settings_file);
    lazer_app::set_picked(settings.lazer_app_override());
    online::set(settings.online);
    let state = AppState::new(db::open(&data.join("library.db"))?, settings, settings_file, cache, data);
    state.find_storage();
    state.find_stable_files();
    app.manage(state);

    let app = app.handle();
    #[cfg(target_os = "linux")]
    {
        media_server::start(app.clone());
        always_draw_with_the_graphics_card(app);
    }
    commands::plays::watch(app);
    // there may be some left from the last time
    commands::library::analyse(app);
    Ok(())
}

/// WebKit would only do so when it thinks that it's needed.
#[cfg(target_os = "linux")]
fn always_draw_with_the_graphics_card(app: &AppHandle) {
    use webkit2gtk::{HardwareAccelerationPolicy, SettingsExt, WebViewExt};
    let Some(window) = app.get_webview_window("main") else { return };
    let set = window.with_webview(|view| {
        if let Some(settings) = view.inner().settings() {
            settings.set_hardware_acceleration_policy(HardwareAccelerationPolicy::Always);
        }
    });
    set.ok();
}

fn on_window_event(window: &Window, event: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    let app: &AppHandle = window.app_handle();
    match event {
        // it goes on in the tray
        WindowEvent::CloseRequested { api, .. } if app.tray_by_id(commands::app::TRAY).is_some() && window.hide().is_ok() => api.prevent_close(),
        WindowEvent::Destroyed => companion::close(app),
        _ => {}
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let only_own_pages = tauri::plugin::Builder::<Wry>::new("only-own-pages").on_navigation(|_, page| is_own(page)).build();
    tauri::Builder::default()
        .plugin(only_own_pages)
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_asynchronous_uri_scheme_protocol("osumate", |context, asked, answer| {
            let app = context.app_handle().clone();
            thread::spawn(move || answer.respond(protocol::handle(&app, &asked)));
        })
        .on_window_event(on_window_event)
        .setup(set_up)
        .invoke_handler(tauri::generate_handler![
            commands::account::osu_account,
            commands::account::osu_login,
            commands::account::osu_login_cancel,
            commands::account::osu_refresh_account,
            commands::account::osu_logout,
            commands::account::set_online,
            commands::account::sync_osu_scores,
            commands::account::sync_map_scores,
            commands::account::find_played_sets,
            commands::account::get_profile_extras,
            commands::account::osu_friend,
            commands::account::osu_mapper,
            commands::account::osu_beatmap,
            commands::account::osu_user_score,
            commands::account::osu_place,
            commands::app::get_settings,
            commands::app::update_settings,
            commands::app::get_kept,
            commands::app::set_kept,
            commands::app::get_goals,
            commands::app::put_goal,
            commands::app::delete_goal,
            commands::app::save_backup,
            commands::app::restore_backup,
            commands::app::save_file,
            commands::app::show_main,
            commands::app::set_tray,
            commands::app::notify,
            commands::app::phone_page,
            commands::app::set_phone,
            commands::app::discord_post,
            commands::app::media_base,
            commands::app::open_inspector,
            commands::app::system_info,
            commands::charts::map_by_md5,
            commands::charts::get_chart,
            commands::charts::get_dan,
            commands::charts::get_msd,
            commands::charts::msd_rates,
            commands::charts::get_pp,
            commands::charts::get_hitsounds,
            commands::charts::map_storyboard,
            commands::charts::map_video,
            commands::collections::get_collections,
            commands::collections::create_collection,
            commands::collections::create_smart_collection,
            commands::collections::copy_lazer_collection,
            commands::collections::duplicate_collection,
            commands::collections::combine_collections,
            commands::collections::rename_collection,
            commands::collections::set_collection_query,
            commands::collections::add_to_collection,
            commands::collections::remove_from_collection,
            commands::collections::arrange_collections,
            commands::collections::delete_collection,
            commands::collections::bring_back_collection,
            commands::collections::save_collection_db,
            commands::library::get_library,
            commands::library::inspect_lazer_path,
            commands::library::inspect_stable_path,
            commands::library::inspect_lazer_app,
            commands::library::library_status,
            commands::library::scan_library,
            commands::library::library_care,
            commands::online::search_mirrors,
            commands::online::find_set,
            commands::online::get_pp_map_data,
            commands::online::get_collector_collection,
            commands::online::osu_recommendations,
            commands::online::rate_charts,
            commands::online::osu_standard,
            commands::online::compare_player,
            commands::online::compare_osu_standard,
            commands::online::cancel_compare,
            commands::online::import_beatmaps,
            commands::online::cancel_import,
            commands::osu::launch_osu,
            commands::osu::close_osu,
            commands::osu::close_lazer,
            commands::osu::osu_running,
            commands::osu::tosu_status,
            commands::osu::set_tosu_path,
            commands::osu::start_tosu,
            commands::osu::tosu_let_in,
            commands::osu::lazer_import_status,
            commands::osu::repair_lazer_sets,
            commands::osu::delete_sets_in_lazer,
            commands::osu::put_collections_into_lazer,
            commands::plays::get_history,
            commands::plays::live_plays,
            commands::plays::live_play,
            commands::plays::pool_rows,
            commands::plays::pool_choices,
            commands::plays::save_attempt,
            commands::plays::attempts_for_map,
            commands::plays::attempts_since,
            commands::plays::tries_between,
            commands::plays::heart_tries,
            commands::plays::replays_for_map,
            commands::plays::get_replay,
            commands::plays::live_replay,
            commands::plays::online_replays_for_map,
            commands::plays::get_online_replay,
            commands::pools::get_pools,
            commands::pools::create_pool,
            commands::pools::update_pool,
            commands::pools::delete_pool,
            commands::pools::set_pool_slot,
            commands::pools::set_pool_slot_online,
            commands::pools::set_pool_slot_note,
            commands::pools::swap_pool_slots,
            commands::pools::clear_pool_slot,
            commands::pools::get_matches,
            commands::pools::create_match,
            commands::pools::update_match,
            commands::pools::delete_match,
            commands::pools::set_match_room,
            commands::pools::refresh_match,
            commands::skins::get_skins,
            commands::skins::get_skin_files,
            commands::skins::search_skin_catalog,
            commands::skins::skin_preview,
            commands::skins::skin_pieces,
            commands::skins::open_skin_file,
            commands::skins::get_skin,
            commands::skins::add_skin_file,
            commands::skins::save_skin,
            commands::stream::overlay_start,
            commands::stream::overlay_stop,
            commands::stream::overlay_port,
            commands::stream::overlay_state,
            commands::stream::obs_part,
            commands::stream::obs_keys,
            commands::stream::obs_password_set,
            commands::stream::obs_password_get,
            commands::stream::rename_clip,
            commands::stream::reveal_clip,
            commands::stream::heart_scan,
            commands::stream::heart_connect,
            commands::stream::heart_disconnect,
            commands::stream::discord_set,
            commands::stream::discord_status,
            companion::open_companion,
            companion::close_companion,
            companion::fit_companion,
            companion::companion_moved,
            companion::place_companion,
            companion::companion_options,
        ])
        .run(tauri::generate_context!())
        .expect("osu!mate couldn't start");
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_own_pages() {
        let own = |page: &str| super::is_own(&page.parse().unwrap());
        assert!(["tauri://localhost/index.html", "http://tauri.localhost/", "http://localhost:1430/", "about:blank"].into_iter().all(own));
        assert!(!["https://osu.ppy.sh/beatmapsets/1", "https://localhost.example/", "file:///C:/Windows/", "javascript:alert(1)", "about:config"].into_iter().any(own));
    }
}
