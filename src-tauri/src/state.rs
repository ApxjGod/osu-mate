//! What osu!mate holds on to while it's open, and what all commands need of it.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, RwLock, TryLockError};
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::Connection;
use tauri::{AppHandle, Manager};

use crate::error::{Error, Result};
use crate::kept_charts::KeptCharts;
use crate::lazer_import::{Changer, Compat};
use crate::osu_auth::{self, Account, Endpoints};
use crate::paths::{self, Files, LazerInstall, StableFiles, StableInstall};
use crate::settings::Settings;
use crate::stable;

pub struct AppState {
    db: Mutex<Connection>,
    settings: Mutex<Settings>,
    settings_file: PathBuf,
    pub cache_dir: PathBuf,
    pub data_dir: PathBuf,
    /// where lazer's files are, as of the last look
    storage: RwLock<Option<PathBuf>>,
    /// stable's files by their keys, as of the last scan
    stable_files: RwLock<Arc<StableFiles>>,

    /// what only one can do at a time: change the library, log in, ask osu! for the scores
    pub scanning: AtomicBool,
    pub logging_in: AtomicBool,
    pub syncing: AtomicBool,
    /// charts are being analysed, and there may be more of them since that began
    pub analysing: AtomicBool,
    pub more_to_analyse: AtomicBool,
    /// these should stop
    pub stop_login: AtomicBool,
    pub stop_import: AtomicBool,
    pub stop_comparing: AtomicBool,
    comparing: Mutex<()>,

    /// when osu! was last asked for the scores on a difficulty, by osu!'s number for it
    pub asked_about: Mutex<HashMap<i64, Instant>>,
    /// the folder that's watched for new plays
    pub watched: Mutex<Option<(PathBuf, notify::RecommendedWatcher)>>,
    /// when lazer last got a map, and when the last scan began: before that, there's something new
    pub new_map_at: AtomicI64,
    pub scanned_from: AtomicI64,
}

/// What a lock is for, even if somebody panicked with it.
pub fn hold<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(|broken| broken.into_inner())
}

/// For as long as it's kept, nobody else gets this one.
pub struct Alone<'a>(&'a AtomicBool);

impl<'a> Alone<'a> {
    pub fn with(flag: &'a AtomicBool) -> Option<Self> {
        (!flag.swap(true, Ordering::SeqCst)).then_some(Self(flag))
    }
}

impl Drop for Alone<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl AppState {
    pub fn new(db: Connection, settings: Settings, settings_file: PathBuf, cache_dir: PathBuf, data_dir: PathBuf) -> Self {
        Self {
            db: db.into(),
            settings: settings.into(),
            settings_file,
            cache_dir,
            data_dir,
            storage: RwLock::default(),
            stable_files: RwLock::default(),
            scanning: AtomicBool::default(),
            logging_in: AtomicBool::default(),
            syncing: AtomicBool::default(),
            analysing: AtomicBool::default(),
            more_to_analyse: AtomicBool::default(),
            stop_login: AtomicBool::default(),
            stop_import: AtomicBool::default(),
            stop_comparing: AtomicBool::default(),
            comparing: Mutex::default(),
            asked_about: Mutex::default(),
            watched: Mutex::default(),
            new_map_at: AtomicI64::default(),
            scanned_from: AtomicI64::default(),
        }
    }

    pub fn db(&self) -> MutexGuard<'_, Connection> {
        hold(&self.db)
    }
    /// For those who take long, and need it for a moment now and then.
    pub fn db_mutex(&self) -> &Mutex<Connection> {
        &self.db
    }

    // ── settings ──

    pub fn settings(&self) -> Settings {
        hold(&self.settings).clone()
    }
    /// Changes them and keeps that.
    pub fn change_settings(&self, change: impl FnOnce(&mut Settings) -> Result<()>) -> Result<Settings> {
        let mut settings = hold(&self.settings);
        change(&mut settings)?;
        settings.save(&self.settings_file)?;
        Ok(settings.clone())
    }

    // ── osu! on this computer ──

    pub fn lazer(&self) -> Option<LazerInstall> {
        let picked = self.settings().lazer_override();
        paths::inspect_lazer(&picked.or_else(paths::default_lazer_dir)?)
    }
    /// None if it isn't wanted, too.
    pub fn stable(&self) -> Option<StableInstall> {
        self.settings().use_stable.then(|| self.stable_folder())?.and_then(|folder| paths::inspect_stable(&folder))
    }
    /// Where stable should be, wanted or not.
    pub fn stable_folder(&self) -> Option<PathBuf> {
        self.settings().stable_override().or_else(paths::default_stable_dir)
    }

    pub fn storage(&self) -> Option<PathBuf> {
        self.storage.read().ok()?.clone()
    }
    /// The same for what can't be done without lazer.
    pub fn need_storage(&self) -> Result<PathBuf> {
        self.storage().ok_or_else(|| Error::known("lazer-not-found", "osu!mate doesn't know where osu!lazer's files are. Pick the folder in Settings."))
    }
    /// Where the library's files are.
    pub fn files(&self) -> Files {
        let stable = self.stable_files.read().map(|files| Arc::clone(&files)).unwrap_or_default();
        Files { lazer: self.storage(), stable }
    }
    /// Looks again where lazer's are.
    pub fn find_storage(&self) {
        let storage = self.lazer().map(|lazer| lazer.storage.into());
        if let Ok(mut known) = self.storage.write() {
            *known = storage;
        }
    }
    /// The same for stable's, after a scan.
    pub fn find_stable_files(&self) {
        let found = stable::load_files(&self.db());
        match (found, self.stable_files.write()) {
            (Ok(files), Ok(mut known)) => *known = files.into(),
            (Err(error), _) => eprintln!("[stable] {error}"),
            _ => {}
        }
    }

    /// Changes something in lazer's own library.
    pub fn change_lazer<T>(&self, change: impl FnOnce(Changer) -> Result<T>) -> Result<T> {
        let (storage, backups) = (self.need_storage()?, self.data_dir.join("lazer-backups"));
        change(Changer { storage: &storage, cache: &self.cache_dir, backups: &backups, compat: &Compat::bundled() })
    }

    // ── the cache ──

    pub fn thumbs_dir(&self) -> PathBuf {
        self.cache_dir.join("thumbs")
    }
    /// Charts of maps that aren't in the library.
    pub fn kept_charts(&self) -> KeptCharts {
        KeptCharts::at(&self.cache_dir.join("osu-charts"))
    }

    // ── osu!'s website ──

    pub fn account(&self) -> Result<Account> {
        osu_auth::account(&self.data_dir).ok_or_else(|| Error::known("osu-logged-out", "You're not logged in to osu!."))
    }
    /// Asks osu! something as the player.
    pub fn ask_osu<T>(&self, ask: impl FnOnce(&Endpoints, &str) -> Result<T>) -> Result<T> {
        let osu = Endpoints::default();
        osu_auth::with_token(&self.data_dir, &osu, |token| ask(&osu, token))
    }

    /// For what reads a lot from osu! and the mirrors: only one of them goes on at a time, and a new one stops the
    /// one before.
    pub fn instead_of_others<T>(&self, work: impl FnOnce(&AtomicBool) -> Result<T>) -> Result<T> {
        let late = Instant::now() + Duration::from_secs(10);
        let _only_one = loop {
            self.stop_comparing.store(true, Ordering::SeqCst);
            match self.comparing.try_lock() {
                Ok(free) => break free,
                Err(TryLockError::Poisoned(broken)) => break broken.into_inner(),
                Err(TryLockError::WouldBlock) if Instant::now() > late => return Err(Error::known("busy", "The last comparison isn't over yet, wait a moment.")),
                Err(TryLockError::WouldBlock) => thread::sleep(Duration::from_millis(50)),
            }
        };
        self.stop_comparing.store(false, Ordering::SeqCst);
        work(&self.stop_comparing)
    }
}

/// For what takes a while: commands that aren't in the background stop the whole window.
pub async fn in_background<T: Send + 'static>(app: AppHandle, work: impl FnOnce(&AppState) -> Result<T> + Send + 'static) -> Result<T> {
    aside(move || work(&app.state::<AppState>())).await
}

/// The same without the app.
pub async fn aside<T: Send + 'static>(work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    let done = tauri::async_runtime::spawn_blocking(work);
    done.await.map_err(|error| Error::known("internal", error.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one() {
        let flag = AtomicBool::default();
        let first = Alone::with(&flag);
        assert!(first.is_some() && Alone::with(&flag).is_none());
        drop(first);
        assert!(Alone::with(&flag).is_some());
    }

    #[test]
    fn a_new_one_stops_the_last() {
        let folder = std::env::temp_dir();
        let state = AppState::new(crate::db::open(":memory:".as_ref()).unwrap(), Settings::default(), folder.join("none.json"), folder.clone(), folder);
        let begun = AtomicBool::default();
        thread::scope(|scope| {
            let first = scope.spawn(|| {
                state.instead_of_others(|stop| {
                    begun.store(true, Ordering::SeqCst);
                    while !stop.load(Ordering::SeqCst) {
                        thread::yield_now();
                    }
                    Ok("stopped")
                })
            });
            while !begun.load(Ordering::SeqCst) {
                thread::yield_now();
            }
            assert!(!state.instead_of_others(|stop| Ok(stop.load(Ordering::SeqCst))).unwrap());
            assert_eq!(first.join().unwrap().unwrap(), "stopped");
        });
    }
}
