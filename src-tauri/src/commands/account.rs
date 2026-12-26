//! The player's account on osu!, whether osu!mate goes online at all, and what osu! knows about players.

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_opener::OpenerExt;

use crate::error::{Error, Result};
use crate::osu_auth::{self, Account, Endpoints};
use crate::played::{Played, PlayedSet};
use crate::settings::Settings;
use crate::state::{hold, in_background, Alone, AppState};
use crate::{online, osu_scores, profile, social};

/// Says that there are other plays now, and whether they can be the best ones on their maps.
fn tell_of_plays(app: &AppHandle, best: bool) {
    app.emit("history-changed", best).ok();
}

// ── logging in and out ─────────────────────────────────────────────────────

/// As osu!mate knows it, without asking.
#[tauri::command]
pub fn osu_account(state: State<AppState>) -> Option<Account> {
    osu_auth::account(&state.data_dir)
}

/// Takes until the player has said yes in their browser.
#[tauri::command]
pub async fn osu_login(app: AppHandle) -> Result<Account> {
    in_background(app.clone(), move |state| {
        online::ensure()?;
        let _alone = Alone::with(&state.logging_in).ok_or_else(|| Error::known("busy", "You're already logging in, look at your browser."))?;
        state.stop_login.store(false, Ordering::SeqCst);
        let open = |page: &str| app.opener().open_url(page, None::<&str>).map_err(|error| Error::known("open-failed", format!("The browser didn't open: {error}")));
        let account = osu_auth::login(&state.data_dir, &Endpoints::default(), &state.stop_login, open)?;
        // another player's plays go
        osu_scores::set_user(&state.db(), account.id as i64)?;
        tell_of_plays(&app, true);
        Ok(account)
    })
    .await
}

#[tauri::command]
pub fn osu_login_cancel(state: State<AppState>) {
    state.stop_login.store(true, Ordering::SeqCst);
}

/// As it is now. If osu! can't be asked, it's still the one that's known.
#[tauri::command]
pub async fn osu_refresh_account(app: AppHandle) -> Result<Option<Account>> {
    in_background(app, |state| {
        let Some(known) = osu_auth::account(&state.data_dir) else { return Ok(None) };
        Ok(match osu_auth::refresh_account(&state.data_dir, &Endpoints::default()) {
            Err(error) if error.code() == "osu-logged-out" => None,
            Err(error) => {
                eprintln!("[osu] account: {error}");
                Some(known)
            }
            Ok(account) => Some(account),
        })
    })
    .await
}

fn log_out(app: &AppHandle, state: &AppState) -> Result<()> {
    osu_auth::logout(&state.data_dir, &Endpoints::default())?;
    osu_scores::clear(&state.db())?;
    tell_of_plays(app, true);
    Ok(())
}

#[tauri::command]
pub async fn osu_logout(app: AppHandle) -> Result<()> {
    in_background(app.clone(), move |state| log_out(&app, state)).await
}

/// Without going online there's no account either.
#[tauri::command]
pub async fn set_online(app: AppHandle, on: bool) -> Result<Settings> {
    in_background(app.clone(), move |state| {
        if !on && osu_auth::account(&state.data_dir).is_some() {
            // osu! should hear of it, whatever the setting says
            online::set(true);
            let out = log_out(&app, state);
            online::set(state.settings().online);
            out?;
        }
        let settings = state.change_settings(|settings| {
            (settings.online, settings.terms_asked) = (on, true);
            Ok(())
        })?;
        online::set(on);
        Ok(settings)
    })
    .await
}

// ── the player's scores ────────────────────────────────────────────────────

#[tauri::command]
pub async fn sync_osu_scores(app: AppHandle) -> Result<osu_scores::SyncSummary> {
    in_background(app.clone(), move |state| {
        let _alone = Alone::with(&state.syncing).ok_or_else(|| Error::known("busy", "osu!mate is already reading your scores from osu!."))?;
        let account = state.account()?;
        let fetched = state.ask_osu(|osu, token| osu_scores::fetch(osu, token, &account))?;
        let summary = osu_scores::store(&mut state.db(), &fetched)?;
        tell_of_plays(&app, summary.added > 0);
        Ok(summary)
    })
    .await
}

/// All of them on one difficulty: the others only bring the latest and the best. How many are new.
#[tauri::command]
pub async fn sync_map_scores(app: AppHandle, beatmap_id: i64, modes: Vec<i64>) -> Result<usize> {
    const AGAIN_AFTER: Duration = Duration::from_secs(10 * 60);

    in_background(app.clone(), move |state| {
        let Some(account) = osu_auth::account(&state.data_dir) else { return Ok(0) };
        let now = Instant::now();
        let last = {
            let mut asked = hold(&state.asked_about);
            let last = asked.get(&beatmap_id).copied().filter(|last| now.duration_since(*last) < AGAIN_AFTER);
            asked.insert(beatmap_id, last.unwrap_or(now));
            last
        };
        if last.is_some() {
            return Ok(0);
        }
        let scores = state.ask_osu(|osu, token| osu_scores::fetch_map(osu, token, account.id, beatmap_id, &modes))?;
        let new = osu_scores::store_map(&mut state.db(), account.id as i64, &scores)?;
        if new > 0 {
            tell_of_plays(&app, true);
        }
        Ok(new)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Missing {
    #[serde(flatten)]
    set: PlayedSet,
    /// but stable has it
    in_stable: bool,
}

#[derive(Serialize)]
pub struct PlayedFound {
    /// the most played ones first
    missing: Vec<Missing>,
    /// how many were ever played
    played: usize,
    /// how much osu! said about that
    read: usize,
}

/// Which sets the player has played, but doesn't have in lazer.
#[tauri::command]
pub async fn find_played_sets(app: AppHandle) -> Result<PlayedFound> {
    in_background(app.clone(), move |state| {
        let account = osu_auth::account(&state.data_dir).ok_or_else(|| Error::known("osu-logged-out", "Log in to osu! in Settings first."))?;
        let mut played = Played::default();
        let read = state.ask_osu(|osu, token| played.ask_osu(osu, token, account.id, |count| drop(app.emit("played-progress", count))))?;
        let db = state.db();
        played.add_synced(&db, account.id as i64)?;
        let sets = played.sets();
        let mut in_games = db.prepare("SELECT COUNT(*) FILTER (WHERE source = 'lazer'), COUNT(*) FROM sets WHERE online_id = ?1")?;
        let mut found = PlayedFound { missing: Vec::new(), played: sets.len(), read };
        for set in sets {
            let (lazer, any): (i64, i64) = in_games.query_row([set.id], |row| row.try_into())?;
            if lazer == 0 {
                found.missing.push(Missing { set, in_stable: any > 0 });
            }
        }
        Ok(found)
    })
    .await
}

// ── what osu! says about players and maps ──────────────────────────────────

#[tauri::command]
pub async fn get_profile_extras(app: AppHandle, mode: String) -> Result<profile::Extras> {
    in_background(app, move |state| {
        let account = state.account()?;
        state.ask_osu(|osu, token| profile::extras(osu, token, &account, &mode))
    })
    .await
}

#[tauri::command]
pub async fn osu_friend(app: AppHandle, who: String, mode: String) -> Result<social::Friend> {
    in_background(app, move |state| state.ask_osu(|osu, token| social::friend(osu, token, &who, &mode))).await
}

#[tauri::command]
pub async fn osu_mapper(app: AppHandle, who: String) -> Result<social::Mapper> {
    in_background(app, move |state| state.ask_osu(|osu, token| social::mapper(osu, token, &who))).await
}

#[tauri::command]
pub async fn osu_beatmap(app: AppHandle, id: i64) -> Result<social::MapInfo> {
    in_background(app, move |state| state.ask_osu(|osu, token| social::beatmap(osu, token, id))).await
}

/// Somebody's best on a difficulty.
#[tauri::command]
pub async fn osu_user_score(app: AppHandle, beatmap: i64, user: i64, mode: String) -> Result<Option<social::OtherScore>> {
    in_background(app, move |state| state.ask_osu(|osu, token| social::user_score(osu, token, beatmap, user, &mode))).await
}

/// The rank that so much pp would be, or how much a rank takes, as far as the player's country goes.
#[tauri::command]
pub async fn osu_place(app: AppHandle, mode: String, pp: Option<f64>, rank: Option<i64>) -> Result<Option<social::Place>> {
    in_background(app, move |state| {
        let country = state.account()?.country.unwrap_or_default();
        state.ask_osu(|osu, token| social::place(osu, token, &country, &mode, pp, rank))
    })
    .await
}
