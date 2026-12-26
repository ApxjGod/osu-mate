//! Adds beatmap sets by their links: finds out which they are, downloads them, and gives them to a
//! game. Downloads go on while earlier ones are being added.
//!
//! What a set goes to can be three things (`Game`): osu!stable's Songs folder, lazer's library if
//! lazer is closed, or lazer itself if it's open. lazer may be opened and closed while this goes on,
//! which is why it's looked at again and again.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use rusqlite::OptionalExtension;
use serde::Serialize;

use crate::downloads::{self, download_set, parse_link, set_of_beatmap, Pool, Target};
use crate::error::{Error, Result};
use crate::lazer_app::{installed, Installed};
use crate::lazer_import::{can_hand_over, clear_staging, hand_over, handed, status, Handed};
use crate::{launch, stable_import, AppState};

/// Sets downloaded at once: as many as there are fast mirrors.
const DOWNLOADS: usize = 5;
/// Sets that go into a closed lazer together, since each time costs a backup and a start.
const TOGETHER: usize = 20;
/// Sets an open lazer is given before it has added any of them, and those downloaded ahead.
const AHEAD: usize = 40;
/// If downloads get slow, fewer than `TOGETHER` will do after this long.
const LONG_ENOUGH: Duration = Duration::from_secs(15);
/// How often a set is offered to an open lazer that doesn't take it.
const OFFERS: u8 = 3;
const PLAYING: &str = "Waits until you're out of the map: osu!lazer adds nothing while you play";

/// How it goes with one of the lines.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub index: usize,
    /// "resolving": which set is it, "held": no mirror is free (for `total` more seconds),
    /// "downloading": `done` of `total` bytes, "ready": downloaded, "importing", and in the end "done",
    /// "skipped" or "error"
    pub stage: &'static str,
    pub set: Option<u32>,
    pub title: Option<String>,
    pub done: u64,
    pub total: u64,
    pub message: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub imported: usize,
    pub skipped: usize,
    pub failed: usize,
    pub cancelled: usize,
    /// why it ended early
    pub stopped: Option<String>,
}

/// A set, and the line it's from.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Wanted {
    line: usize,
    set: u32,
}

/// Tells the window, and counts.
struct Report<'a> {
    tell: &'a (dyn Fn(Progress) + Sync),
    summary: Mutex<Summary>,
}

impl Report<'_> {
    fn line(&self, index: usize, stage: &'static str, message: Option<String>) {
        (self.tell)(Progress { index, stage, set: None, title: None, done: 0, total: 0, message });
    }

    fn at(&self, wanted: Wanted, stage: &'static str, message: Option<String>) {
        self.titled(wanted, stage, None, message);
    }

    fn titled(&self, wanted: Wanted, stage: &'static str, title: Option<String>, message: Option<String>) {
        (self.tell)(Progress { index: wanted.line, stage, set: Some(wanted.set), title, done: 0, total: 0, message });
    }

    fn count(&self, count: impl FnOnce(&mut Summary)) {
        count(&mut self.summary.lock().unwrap_or_else(|e| e.into_inner()));
    }

    fn added(&self, wanted: Wanted) {
        self.at(wanted, "done", None);
        self.count(|summary| summary.imported += 1);
    }

    fn skipped(&self, wanted: Wanted, title: Option<String>, why: &str) {
        self.titled(wanted, "skipped", title, Some(why.into()));
        self.count(|summary| summary.skipped += 1);
    }

    fn failed(&self, wanted: Wanted, why: impl ToString) {
        self.at(wanted, "error", Some(why.to_string()));
        self.count(|summary| summary.failed += 1);
    }

    fn cancelled(&self, wanted: Wanted) {
        self.at(wanted, "skipped", Some("Cancelled".into()));
        self.count(|summary| summary.cancelled += 1);
    }
}

/// Adds the sets behind `links`. `stop` can become true at any time. Returns the ones lazer has added,
/// for `with_titles`, too.
pub fn add(state: &AppState, links: &[String], into_stable: bool, stop: &AtomicBool, tell: &(dyn Fn(Progress) + Sync)) -> Result<(Summary, Added)> {
    crate::online::ensure()?;
    let game = Game::find(state, into_stable)?;
    let report = Report { tell, summary: Mutex::default() };

    let mut wanted = resolve(links, &report);
    wanted.retain(|wanted| {
        let title = title_of(state, wanted.set, game.source());
        let waiting = matches!(&game, Game::Stable { songs } if stable_import::waiting(songs, wanted.set));
        if title.is_some() {
            report.skipped(*wanted, title, "Already in your library");
        } else if waiting {
            report.skipped(*wanted, None, "Already waiting in osu!stable's Songs folder");
        } else {
            return true;
        }
        false
    });

    let line = Queue::new(wanted, stop);
    let folder = state.cache_dir.join("downloads");
    let pool = Pool::default();
    let mut adding = Adding { state, report: &report, line: &line, game, ready: Vec::new(), last_ready: Instant::now(), added: Vec::new() };
    std::thread::scope(|threads| {
        let (send, downloaded) = channel();
        for _ in 0..DOWNLOADS.min(line.left()) {
            let send = send.clone();
            threads.spawn(|| line.download_all(&folder, &pool, &report, send));
        }
        drop(send);
        adding.run(downloaded);
    });
    let added = Added(std::mem::take(&mut adding.added));
    for wanted in line.take_rest() {
        report.cancelled(wanted);
    }
    let summary = report.summary.lock().unwrap_or_else(|e| e.into_inner()).clone();
    Ok((summary, added))
}

/// Sets that are in lazer now, but not yet in osu!mate's own library.
pub struct Added(Vec<Wanted>);

impl Added {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Once osu!mate has read the library again: says what they're called.
    pub fn with_titles(&self, state: &AppState, tell: &dyn Fn(Progress)) {
        for wanted in &self.0 {
            if let title @ Some(_) = title_of(state, wanted.set, "lazer") {
                tell(Progress { index: wanted.line, stage: "done", set: Some(wanted.set), title, done: 0, total: 0, message: None });
            }
        }
    }
}

fn title_of(state: &AppState, set: u32, source: &str) -> Option<String> {
    let db = state.db();
    let title = db.query_row("SELECT artist || ' - ' || title FROM sets WHERE online_id = ?1 AND source = ?2", (set, source), |row| row.get(0));
    title.optional().ok().flatten()
}

/// Which sets the lines mean, each one once.
fn resolve(lines: &[String], report: &Report) -> Vec<Wanted> {
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for (line, link) in lines.iter().enumerate() {
        let set = match parse_link(link) {
            Some(Target::Set(set)) => Ok(set),
            Some(Target::Beatmap(beatmap)) => {
                report.line(line, "resolving", None);
                set_of_beatmap(beatmap).map_err(|e| e.to_string())
            }
            None => Err("Not an osu! beatmap link".into()),
        };
        match set.map(|set| Wanted { line, set }) {
            Ok(wanted) if seen.insert(wanted.set) => found.push(wanted),
            Ok(again) => report.skipped(again, None, "Same set as above"),
            Err(why) => {
                report.line(line, "error", Some(why));
                report.count(|summary| summary.failed += 1);
            }
        }
    }
    found
}

// ── downloading ────────────────────────────────────────────────────────────

type Downloaded = (Wanted, Result<PathBuf>);

/// The sets still to be downloaded.
struct Queue<'a> {
    /// in order, and those that have to wait for a mirror: they let all others go first
    sets: Mutex<(VecDeque<Wanted>, VecDeque<Wanted>)>,
    /// downloaded, and not yet with the game
    ahead: AtomicUsize,
    stop: &'a AtomicBool,
}

impl Queue<'_> {
    fn new(sets: Vec<Wanted>, stop: &AtomicBool) -> Queue<'_> {
        Queue { sets: Mutex::new((sets.into(), VecDeque::new())), ahead: AtomicUsize::new(0), stop }
    }

    fn sets(&self) -> std::sync::MutexGuard<'_, (VecDeque<Wanted>, VecDeque<Wanted>)> {
        self.sets.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn left(&self) -> usize {
        let sets = self.sets();
        sets.0.len() + sets.1.len()
    }

    fn next(&self) -> Option<Wanted> {
        let mut sets = self.sets();
        let first = sets.0.pop_front();
        first.or_else(|| sets.1.pop_front())
    }

    fn take_rest(&self) -> Vec<Wanted> {
        std::iter::from_fn(|| self.next()).collect()
    }

    fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    /// Several threads do this at once.
    fn download_all(&self, folder: &Path, pool: &Pool, report: &Report, send: Sender<Downloaded>) {
        while !self.stopped() {
            if self.ahead.load(Ordering::SeqCst) >= AHEAD {
                std::thread::sleep(Duration::from_millis(200));
                continue;
            }
            let Some(wanted) = self.next() else { return };
            let mut pace = Pace::default();
            let mut later = false;
            let result = download_set(wanted.set, folder, pool, |progress| {
                let (stage, done, total) = match progress {
                    downloads::Progress::Loading(done, total) => ("downloading", done, total.unwrap_or(0)),
                    downloads::Progress::Waiting(until) => {
                        let wait = until.saturating_duration_since(Instant::now());
                        later = wait > downloads::SOON && !self.sets().0.is_empty() && pool.opens_soon();
                        if later {
                            return false;
                        }
                        ("held", 0, wait.as_secs())
                    }
                };
                if pace.is_due(stage, done, total) {
                    (report.tell)(Progress { index: wanted.line, stage, set: Some(wanted.set), title: None, done, total, message: None });
                }
                !self.stopped()
            });
            if later {
                report.at(wanted, "held", None);
                self.sets().1.push_back(wanted);
                continue;
            }
            if result.is_ok() {
                self.ahead.fetch_add(1, Ordering::SeqCst);
            }
            send.send((wanted, result.map(|(file, _)| file))).ok();
        }
    }
}

/// So that the window isn't told of every few bytes.
#[derive(Default)]
struct Pace(Option<(Instant, &'static str, u64)>);

impl Pace {
    fn is_due(&mut self, stage: &'static str, done: u64, total: u64) -> bool {
        let due = match self.0 {
            Some((when, before, was)) if before == stage => match stage {
                // a countdown
                "held" => was != total,
                _ => done == total || when.elapsed() > Duration::from_millis(120),
            },
            _ => true,
        };
        if due {
            self.0 = Some((Instant::now(), stage, total));
        }
        due
    }
}

// ── adding ─────────────────────────────────────────────────────────────────

#[allow(clippy::large_enum_variant)] // there is one
enum Game {
    Stable { songs: PathBuf },
    Lazer(Lazer),
}

struct Lazer {
    storage: PathBuf,
    /// where it gets its sets from while it's open
    staging: PathBuf,
    open: Option<Installed>,
    playing: bool,
    looked: Instant,
    /// Sets it was given and hasn't added yet, and where they are.
    given: Vec<(Wanted, PathBuf)>,
    /// when it last did something, or couldn't
    active: Instant,
    offers: HashMap<u32, u8>,
    /// it didn't take one just now
    not_before: Instant,
    /// Sets an old osu!mate left unfinished were looked for.
    repaired: bool,
}

impl Game {
    /// Fails if nothing could be added to it.
    fn find(state: &AppState, stable: bool) -> Result<Game> {
        if stable {
            if !state.settings().stable_import {
                return Err(Error::known("stable-import-off", "Importing into osu!stable is turned off (Settings › osu!stable)."));
            }
            let stable = state.stable_install().ok_or_else(|| Error::known("stable-not-found", "osu!stable wasn't found. Pick its folder in Settings."))?;
            return Ok(Game::Stable { songs: stable.songs.into() });
        }
        let storage = state.storage().ok_or_else(|| Error::known("lazer-not-found", "osu!lazer's data folder wasn't found. Pick it in Settings."))?;
        let status = status(Some(&storage), &state.compat());
        if !status.handoff {
            status.check()?;
        }
        let staging = state.cache_dir.join("handoff");
        clear_staging(&staging);
        let now = Instant::now();
        let mut lazer =
            Lazer { storage, staging, open: None, playing: false, looked: now, given: Vec::new(), active: now, offers: HashMap::new(), not_before: now, repaired: false };
        lazer.look();
        Ok(Game::Lazer(lazer))
    }

    fn source(&self) -> &'static str {
        match self {
            Game::Stable { .. } => "stable",
            Game::Lazer(_) => "lazer",
        }
    }
}

impl Lazer {
    /// Whether it's open, and in a map.
    fn look(&mut self) {
        self.open = installed().filter(|lazer| can_hand_over(lazer) && launch::lazer_running(&lazer.dir));
        self.playing = self.open.is_some() && launch::playing().is_some();
        self.looked = Instant::now();
    }

    /// Whether it should get no more right now.
    fn is_full(&self) -> bool {
        Instant::now() < self.not_before || self.open.is_some() && (self.playing || self.given.len() + TOGETHER > AHEAD)
    }

    fn why_waiting(&self) -> Option<String> {
        self.playing.then(|| PLAYING.into())
    }
}

/// What the main thread does while others download.
struct Adding<'a> {
    state: &'a AppState,
    report: &'a Report<'a>,
    line: &'a Queue<'a>,
    game: Game,
    ready: Vec<(Wanted, PathBuf)>,
    last_ready: Instant,
    added: Vec<Wanted>,
}

impl Adding<'_> {
    fn run(&mut self, downloaded: Receiver<Downloaded>) {
        let mut downloading = true;
        while downloading || !self.ready.is_empty() || matches!(&self.game, Game::Lazer(lazer) if !lazer.given.is_empty()) {
            self.look();
            match downloaded.recv_timeout(Duration::from_millis(100)) {
                Ok((wanted, result)) => self.receive(wanted, result),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    // it's not waited for any more
                    if !downloading {
                        std::thread::sleep(Duration::from_millis(100));
                    }
                    downloading = false;
                }
            }
            self.see_what_lazer_did();
            if !self.line.stopped() {
                self.give(downloading);
            } else if !downloading && self.leave_to_lazer() {
                break;
            }
        }
        for (wanted, file) in self.ready.drain(..) {
            fs::remove_file(file).ok();
            self.report.cancelled(wanted);
        }
    }

    fn look(&mut self) {
        let Game::Lazer(lazer) = &mut self.game else { return };
        if lazer.looked.elapsed() > Duration::from_secs(2) {
            let was = lazer.playing;
            lazer.look();
            if was != lazer.playing {
                for (wanted, _) in &lazer.given {
                    self.report.at(*wanted, "importing", lazer.why_waiting());
                }
                for (wanted, _) in &self.ready {
                    self.report.at(*wanted, "ready", lazer.why_waiting());
                }
            }
        }
        if lazer.playing {
            lazer.active = Instant::now();
        }
    }

    fn receive(&mut self, wanted: Wanted, result: Result<PathBuf>) {
        match result {
            Ok(file) => {
                let why = if let Game::Lazer(lazer) = &self.game { lazer.why_waiting() } else { None };
                self.report.at(wanted, "ready", why);
                self.ready.push((wanted, file));
                self.last_ready = Instant::now();
            }
            Err(e) if e.code() == "cancelled" => self.report.cancelled(wanted),
            Err(e) => self.report.failed(wanted, e),
        }
    }

    fn see_what_lazer_did(&mut self) {
        let Game::Lazer(lazer) = &mut self.game else { return };
        let given: Vec<_> = lazer.given.drain(..).map(|(wanted, file)| (wanted, file.exists(), file)).collect();
        // of all of them first: when it has done anything, none is given up on
        if given.iter().any(|(_, there, _)| !there) {
            lazer.active = Instant::now();
        }
        for (wanted, there, file) in given {
            match handed(there, lazer.open.is_some(), lazer.playing, lazer.active.elapsed()) {
                Handed::Wait => lazer.given.push((wanted, file)),
                Handed::In => {
                    self.report.added(wanted);
                    self.added.push(wanted);
                }
                Handed::Back => {
                    self.report.at(wanted, "ready", None);
                    self.line.ahead.fetch_add(1, Ordering::SeqCst);
                    self.ready.push((wanted, file));
                }
                // the file stays, in case it does come round
                Handed::Lost => self.report.failed(wanted, "osu!lazer hasn't added it for 10 minutes. It may still come; if not, try again with osu!lazer closed."),
            }
        }
    }

    /// After it was cancelled: waits a little for what lazer has, then says it's lazer's.
    fn leave_to_lazer(&mut self) -> bool {
        let Game::Lazer(lazer) = &mut self.game else { return true };
        let enough = lazer.given.is_empty() || lazer.playing || lazer.active.elapsed() > Duration::from_secs(30);
        if enough {
            for (wanted, _) in lazer.given.drain(..) {
                self.report.skipped(wanted, None, "osu!lazer has it and adds it by itself");
            }
        }
        enough
    }

    /// Gives the game what's ready, if it's time.
    fn give(&mut self, downloading: bool) {
        let enough = self.ready.len() >= TOGETHER || !downloading || self.last_ready.elapsed() > LONG_ENOUGH;
        let some = match &self.game {
            Game::Stable { .. } => self.ready.len(),
            Game::Lazer(lazer) if enough && !lazer.is_full() => self.ready.len().min(TOGETHER),
            Game::Lazer(_) => 0,
        };
        if some == 0 {
            return;
        }
        let sets: Vec<_> = self.ready.drain(..some).collect();
        for (wanted, _) in &sets {
            self.report.at(*wanted, "importing", None);
        }
        self.line.ahead.fetch_sub(some, Ordering::SeqCst);
        match &mut self.game {
            Game::Stable { songs } => {
                for (wanted, file) in sets {
                    match stable_import::put(&file, songs, wanted.set) {
                        Ok(()) => self.report.added(wanted),
                        Err(e) => {
                            fs::remove_file(file).ok();
                            self.report.failed(wanted, e);
                        }
                    }
                }
            }
            Game::Lazer(lazer) => {
                // it may have been opened or closed a moment ago
                lazer.look();
                match lazer.open.clone() {
                    Some(open) => self.give_open(&open, sets),
                    None => self.give_closed(sets),
                }
            }
        }
    }

    fn give_open(&mut self, open: &Installed, sets: Vec<(Wanted, PathBuf)>) {
        let Game::Lazer(lazer) = &mut self.game else { return };
        for (wanted, file) in sets {
            match hand_over(open, &file, &lazer.staging) {
                Ok(staged) => {
                    lazer.active = Instant::now();
                    lazer.given.push((wanted, staged));
                }
                Err(e) => {
                    let offers = lazer.offers.entry(wanted.set).or_default();
                    *offers += 1;
                    if *offers < OFFERS && file.is_file() {
                        // it's starting, closing or busy
                        lazer.not_before = Instant::now() + Duration::from_secs(5);
                        self.report.at(wanted, "ready", None);
                        self.line.ahead.fetch_add(1, Ordering::SeqCst);
                        self.ready.push((wanted, file));
                    } else {
                        fs::remove_file(file).ok();
                        self.report.failed(wanted, e);
                    }
                }
            }
        }
    }

    fn give_closed(&mut self, sets: Vec<(Wanted, PathBuf)>) {
        let Game::Lazer(lazer) = &mut self.game else { return };
        let files: Vec<PathBuf> = sets.iter().map(|(_, file)| file.clone()).collect();
        let repair = !std::mem::replace(&mut lazer.repaired, true);
        let imported = self.state.change_lazer(&lazer.storage, |changer| changer.import(&files, repair));
        for file in &files {
            fs::remove_file(file).ok();
        }
        let imported = match imported {
            Ok(imported) => imported,
            Err(e) => {
                // the next ones would fail as well
                for (wanted, _) in sets {
                    self.report.failed(wanted, &e);
                }
                self.report.count(|summary| summary.stopped = Some(e.to_string()));
                self.line.stop.store(true, Ordering::SeqCst);
                return;
            }
        };
        for (wanted, file) in sets {
            match imported.iter().find(|imported| imported.file.file_name() == file.file_name()) {
                Some(done) if done.ok && !done.sets.is_empty() => {
                    self.report.added(wanted);
                    self.added.push(wanted);
                }
                Some(done) => self.report.failed(wanted, done.message.as_deref().unwrap_or("lazer found no beatmaps in the download")),
                None => self.report.failed(wanted, "The importer didn't report on this set"),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_set_once() {
        let told = Mutex::new(Vec::new());
        let tell = |progress: Progress| told.lock().unwrap().push((progress.index, progress.stage));
        let report = Report { tell: &tell, summary: Mutex::default() };
        let lines = ["osu://s/7", "what", "https://osu.ppy.sh/beatmapsets/7", "8"].map(String::from);
        assert_eq!(resolve(&lines, &report), [Wanted { line: 0, set: 7 }, Wanted { line: 3, set: 8 }]);
        assert_eq!(*told.lock().unwrap(), [(1, "error"), (2, "skipped")]);
        assert_eq!(*report.summary.lock().unwrap(), Summary { skipped: 1, failed: 1, ..Summary::default() });
    }

    #[test]
    fn those_that_wait_come_last() {
        let stop = AtomicBool::new(false);
        let [a, b, c] = [1, 2, 3].map(|set| Wanted { line: 0, set });
        let queue = Queue::new(vec![a, b], &stop);
        assert_eq!(queue.next(), Some(a));
        queue.sets().1.extend([a, c]);
        assert_eq!(queue.left(), 3);
        assert_eq!(queue.take_rest(), [b, a, c]);
    }

    #[test]
    fn not_every_byte_is_told() {
        let mut pace = Pace::default();
        assert!(pace.is_due("held", 0, 9) && !pace.is_due("held", 0, 9) && pace.is_due("held", 0, 8));
        assert!(pace.is_due("downloading", 1, 9) && !pace.is_due("downloading", 2, 9) && pace.is_due("downloading", 9, 9));
    }

    /// From the links to lazer's library and stable's folder, with lazer closed. `OSU_MATE_TRY_LAZER` is
    /// the folder of a copy of a library, which gets a set more.
    #[test]
    #[ignore = "needs the internet and a copy of a library"]
    fn for_real() {
        let storage = PathBuf::from(std::env::var_os("OSU_MATE_TRY_LAZER").unwrap());
        let root = std::env::temp_dir().join(format!("osu-mate-add-{}", std::process::id()));
        let songs = root.join("stable/Songs");
        fs::create_dir_all(&songs).unwrap();
        fs::write(root.join("stable/osu!.db"), "").unwrap();
        let settings = crate::settings::Settings { lazer_path: Some(storage.display().to_string()), stable_path: Some(root.join("stable").display().to_string()), stable_import: true, use_stable: true, ..Default::default() };
        let state = AppState::new(crate::db::open(&root.join("library.db")).unwrap(), settings, root.join("settings.json"), root.join("cache"), root.join("data"));
        state.refresh_storage();
        let tell = |progress: Progress| println!("{progress:?}");
        let links = ["https://osu.ppy.sh/b/75", "2585470", "4000000000", "osu://s/1"].map(String::from);
        for stable in [true, false] {
            let (summary, added) = add(&state, &links, stable, &AtomicBool::new(false), &tell).unwrap();
            println!("{summary:?}, {} added", added.0.len());
            assert_eq!((summary.imported, summary.skipped, summary.failed), (2, 1, 1));
        }
        assert_eq!(fs::read_dir(&songs).unwrap().count(), 2);
        assert_eq!(fs::read_dir(root.join("cache/downloads")).unwrap().count(), 0);
        fs::remove_dir_all(root).ok();
    }
}
