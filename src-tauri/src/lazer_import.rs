//! Changing osu!lazer's library: adding sets, writing collections, deleting. Nothing else in osu!mate
//! writes to lazer's data.
//!
//! lazer does the work itself. `osu-mate-import` (sidecar/LazerImport) is a small program that uses the
//! code of the installed lazer. For that it has to be in one folder with lazer's assemblies, so one is
//! made of hard links in osu!mate's cache, which costs no space and leaves lazer's own alone.
//!
//! What keeps a library safe:
//! - Only versions of lazer this was tried with are used (`lazer-compat.json`, see lazer_verify.rs). A
//!   new lazer has to be tried first.
//! - lazer has to be closed. While it's open, sets can be handed to it instead (`hand_over`).
//! - The library is copied before every change.
//! - The program refuses a library of another version than its lazer's, so it never converts one.

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::launch::lazer_running;
use crate::lazer::{now_ms, windowless};
use crate::lazer_app::{installed, picked, short_version, version_order, Installed, INSTALL_HINT};

const LIBRARY: &str = "client.realm";
/// How many copies of the library are kept.
const BACKUPS: usize = 5;

// ── which lazer ────────────────────────────────────────────────────────────

/// `lazer-compat.json`.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Compat {
    pub tested: Vec<Tested>,
    /// not to be used, tested or not
    pub blocked: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Tested {
    pub version: String,
    /// of the library's format
    pub schema: u32,
    /// like "2026-10-10"
    pub date: String,
}

impl Compat {
    pub fn bundled() -> Compat {
        let read = |list: &str| serde_json::from_str(list).ok();
        // while developing, the file as it is now
        let current = cfg!(debug_assertions).then(|| fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../lazer-compat.json")).ok()).flatten();
        current.and_then(|list| read(&list)).or_else(|| read(include_str!("../../lazer-compat.json"))).unwrap_or_default()
    }

    pub fn allows(&self, version: &str) -> bool {
        self.tested.iter().any(|tested| tested.version == version) && !self.blocked.iter().any(|blocked| blocked == version)
    }
}

/// What's in the way: its name, and in words.
type Obstacle = (&'static str, String);

fn refused((reason, why): Obstacle) -> Error {
    let code = match reason {
        "running" => "lazer-running",
        "untested" => "lazer-untested",
        "no-library" => "lazer-not-found",
        _ => "lazer-not-installed",
    };
    Error::known(code, why)
}

fn obstacle(lazer: Option<&Installed>, storage: Option<&Path>, compat: &Compat, running: bool) -> Option<Obstacle> {
    let Some(lazer) = lazer else {
        let why = match picked() {
            Some(_) => "osu!lazer isn't in the folder that's picked in Settings any more.".into(),
            None => format!("osu!mate can't find the game osu!lazer in {INSTALL_HINT}. Pick its folder in Settings."),
        };
        return Some(("not-installed", why));
    };
    if !storage.is_some_and(|storage| storage.join(LIBRARY).is_file()) {
        return Some(("no-library", "osu!mate doesn't know where lazer's files are. Pick the folder in Settings.".into()));
    }
    if !compat.allows(&lazer.version) {
        let version = short_version(&lazer.version);
        return Some(("untested", format!("osu!lazer {version} isn't tested with osu!mate's import yet; importing stays off until it is.")));
    }
    running.then(|| ("running", "That can't be done while osu!lazer is open.".into()))
}

/// Whether sets can be added, for the window.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub ready: bool,
    /// "not-installed", "no-library", "untested" or "running"
    pub reason: Option<&'static str>,
    pub message: Option<String>,
    pub version: Option<String>,
    /// where lazer is
    pub app: Option<String>,
    pub tested: bool,
    pub running: bool,
    /// it's open, and takes sets itself
    pub handoff: bool,
    /// newest first
    pub tested_versions: Vec<String>,
    /// how many sets in the library still lack what `repair` adds; filled in by the caller
    pub unfinished: usize,
}

pub fn status(storage: Option<&Path>, compat: &Compat) -> Status {
    let lazer = installed();
    let running = lazer.as_ref().is_some_and(|lazer| lazer_running(&lazer.dir));
    let obstacle = obstacle(lazer.as_ref(), storage, compat, running);
    let mut tested_versions: Vec<String> = compat.tested.iter().map(|tested| tested.version.clone()).collect();
    tested_versions.sort_by_key(|version| std::cmp::Reverse(version_order(version)));
    Status {
        ready: obstacle.is_none(),
        reason: obstacle.as_ref().map(|(reason, ..)| *reason),
        tested: lazer.as_ref().is_some_and(|lazer| compat.allows(&lazer.version)),
        running,
        handoff: running && storage.is_some_and(|storage| storage.join(LIBRARY).is_file()) && lazer.as_ref().is_some_and(can_hand_over),
        message: obstacle.map(|(_, why)| why),
        app: lazer.as_ref().map(|lazer| lazer.source.display().to_string()),
        version: lazer.map(|lazer| lazer.version),
        tested_versions,
        unfinished: 0,
    }
}

impl Status {
    /// What's in the way, as an error.
    pub fn check(&self) -> Result<()> {
        self.reason.map_or(Ok(()), |reason| Err(refused((reason, self.message.clone().unwrap_or_default()))))
    }
}

// ── lazer is open: it does it ──────────────────────────────────────────────

/// Whether this lazer takes sets while it's open. Started with an archive, `osu!.exe` gives it to the
/// one that's running, as a double click does. That works whatever its version. Windows only.
pub fn can_hand_over(lazer: &Installed) -> bool {
    cfg!(windows) && lazer.dir.join("osu!.exe").is_file()
}

/// Gives lazer an archive, which is moved to `staging`: lazer deletes it once it has added it. Returns
/// where it is. If lazer doesn't take it, it's back where it was.
pub fn hand_over(lazer: &Installed, archive: &Path, staging: &Path) -> Result<PathBuf> {
    fs::create_dir_all(staging)?;
    let name = archive.file_name().unwrap_or(OsStr::new("set.osz")).to_string_lossy();
    let staged = staging.join(format!("{}-{name}", now_ms()));
    // renaming doesn't work from one drive to another
    if fs::rename(archive, &staged).is_err() {
        fs::copy(archive, &staged)?;
        fs::remove_file(archive).ok();
    }
    let mut game = Command::new(lazer.dir.join("osu!.exe"));
    game.arg(&staged).current_dir(&lazer.dir).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());

    let given = windowless(&mut game).spawn().and_then(|mut game| {
        // done as soon as the other one has it. If it stays, there was no other one any more: it's
        // lazer itself then, and adds the set
        let until = Instant::now() + Duration::from_secs(20);
        loop {
            match game.try_wait()? {
                Some(ended) => return Ok(ended.success()),
                None if Instant::now() > until => return Ok(true),
                None => std::thread::sleep(Duration::from_millis(100)),
            }
        }
    });
    let why = match given {
        Ok(true) => return Ok(staged),
        Ok(false) => "osu!lazer didn't take the beatmap.".into(),
        Err(e) => format!("osu!lazer couldn't be reached: {e}"),
    };
    fs::rename(&staged, archive).ok();
    Err(Error::known("lazer-handoff", why))
}

/// What has become of a set lazer was given.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Handed {
    /// lazer has added it
    In,
    Wait,
    /// lazer was closed before it got to it
    Back,
    /// lazer doesn't seem to do anything any more
    Lost,
}

/// `there`: the archive is still where it was put. `idle`: how long it has been since lazer was seen
/// to do something. During a map it adds nothing, and it has been seen to stop for minutes and go on.
pub fn handed(there: bool, open: bool, playing: bool, idle: Duration) -> Handed {
    if !there {
        Handed::In
    } else if !open {
        Handed::Back
    } else if playing || idle < Duration::from_secs(10 * 60) {
        Handed::Wait
    } else {
        Handed::Lost
    }
}

/// Removes archives lazer was given more than a day ago and never added.
pub fn clear_staging(staging: &Path) {
    for file in fs::read_dir(staging).into_iter().flatten().flatten() {
        let age = file.metadata().and_then(|file| file.modified()).ok().and_then(|time| time.elapsed().ok());
        if age.is_some_and(|age| age.as_secs() > 24 * 60 * 60) {
            fs::remove_file(file.path()).ok();
        }
    }
}

// ── lazer is closed: its code does it ──────────────────────────────────────

/// Our program, made for the system osu!mate is made for.
const PROGRAM: [(&str, &[u8]); 2] = [
    ("osu-mate-import.dll", include_bytes!("../binaries/osu-mate-import/osu-mate-import.dll")),
    #[cfg(windows)]
    ("osu-mate-import.exe", include_bytes!("../binaries/osu-mate-import/osu-mate-import.exe")),
    #[cfg(not(windows))]
    ("osu-mate-import", include_bytes!("../binaries/osu-mate-import/osu-mate-import")),
];

/// The program next to `lazer`'s assemblies, in the cache. It's made once for each lazer.
pub(crate) fn workshop(cache: &Path, lazer: &Installed) -> Result<PathBuf> {
    let all = cache.join("lazer-host");
    let dir = all.join(&lazer.version);
    let complete = dir.join(".osu-mate-ready");
    let current = |(name, content): &(&str, &[u8])| fs::read(dir.join(name)).is_ok_and(|there| there == *content);
    if complete.is_file() && PROGRAM.iter().all(current) {
        return Ok(dir);
    }
    // other versions' too: a hard link keeps a file that lazer has long replaced
    if all.exists() {
        fs::remove_dir_all(&all).ok();
    }
    link_all(&lazer.dir, &dir)?;
    for (name, content) in PROGRAM {
        // never into a file that's also lazer's
        fs::remove_file(dir.join(name)).ok();
        fs::write(dir.join(name), content)?;
    }
    #[cfg(unix)]
    fs::set_permissions(dir.join(PROGRAM[1].0), std::os::unix::fs::PermissionsExt::from_mode(0o755))?;
    // .NET reads from these which version of it to use and where everything is: the same as for lazer
    for settings in ["runtimeconfig.json", "deps.json"] {
        fs::copy(lazer.dir.join("osu!").with_extension(settings), dir.join("osu-mate-import").with_extension(settings))?;
    }
    fs::write(complete, "")?;
    Ok(dir)
}

fn link_all(from: &Path, to: &Path) -> Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)?.flatten() {
        let (from, to) = (entry.path(), to.join(entry.file_name()));
        if from.is_dir() {
            link_all(&from, &to)?;
        } else if fs::hard_link(&from, &to).is_err() {
            // another drive
            fs::copy(from, to)?;
        }
    }
    Ok(())
}

/// Copies the library to `backups`, and lets go of the oldest ones.
fn back_up(storage: &Path, backups: &Path) -> Result<()> {
    fs::create_dir_all(backups)?;
    fs::copy(storage.join(LIBRARY), backups.join(format!("client-{}.realm", now_ms())))?;
    let is_backup = |path: &PathBuf| path.file_name().is_some_and(|name| name.to_string_lossy().starts_with("client-")) && path.extension() == Some(OsStr::new("realm"));
    let mut all: Vec<PathBuf> = fs::read_dir(backups)?.flatten().map(|entry| entry.path()).filter(is_backup).collect();
    // their names have the time
    all.sort();
    for old in all.iter().rev().skip(BACKUPS) {
        fs::remove_file(old).ok();
    }
    Ok(())
}

/// A line of what the program says; each command fills in its own.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct Said {
    pub file: Option<PathBuf>,
    pub ok: bool,
    /// lazer's ids of the sets an archive has become
    pub sets: Vec<String>,
    /// lazer's id of a set, and whether its details were worked out
    pub set: Option<String>,
    pub processed: Option<bool>,
    pub status: Option<i64>,
    /// how many sets lacked them
    pub repair: Option<u64>,
    pub key: Option<String>,
    pub id: Option<String>,
    pub created: bool,
    pub done: bool,
    pub reason: Option<String>,
    pub message: Option<String>,
    pub schema: Option<u32>,
    pub runtime: Option<String>,
}

/// Runs the program in `workshop`. `doing`: for the error, if there is one.
pub(crate) fn run(workshop: &Path, doing: &str, arguments: &[&OsStr]) -> Result<Vec<Said>> {
    let mut program = Command::new(workshop.join(PROGRAM[1].0));
    program.args(arguments).current_dir(workshop).stdin(Stdio::null());
    let output = windowless(&mut program).output()?;
    // lazer says things of its own
    let text = String::from_utf8_lossy(&output.stdout);
    let said: Vec<Said> = text.lines().filter_map(|line| serde_json::from_str(line.strip_prefix("@osu-mate ")?).ok()).collect();
    if output.status.success() {
        return Ok(said);
    }
    let why = said.into_iter().rev().find_map(|line| line.message).unwrap_or_else(|| "the importer stopped without saying why".into());
    Err(if output.status.code() == Some(3) { Error::known("lazer-schema", why) } else { Error::known("import-failed", format!("{doing} failed: {why}")) })
}

/// What became of an archive.
#[derive(Clone, Debug)]
pub struct Imported {
    pub file: PathBuf,
    pub ok: bool,
    pub sets: Vec<String>,
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PutCollection {
    /// osu!mate's id
    pub key: String,
    /// lazer's
    pub id: String,
    /// there was none to change
    pub created: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deleted {
    pub set: String,
    pub done: bool,
    /// why not: "gone", "protected" (it comes with lazer) or "unchanged" (it was deleted already)
    pub reason: Option<String>,
}

/// lazer's library, ready to be changed.
pub struct Changer<'a> {
    pub storage: &'a Path,
    /// for `workshop`
    pub cache: &'a Path,
    pub backups: &'a Path,
    pub compat: &'a Compat,
}

impl Changer<'_> {
    /// Checks that it's safe right now, backs up and has it done.
    fn change(&self, doing: &str, command: &str, arguments: &[&OsStr]) -> Result<Vec<Said>> {
        let lazer = installed();
        let running = lazer.as_ref().is_some_and(|lazer| lazer_running(&lazer.dir));
        if let Some(obstacle) = obstacle(lazer.as_ref(), Some(self.storage), self.compat, running) {
            return Err(refused(obstacle));
        }
        let workshop = workshop(self.cache, &lazer.expect("no obstacle"))?;
        back_up(self.storage, self.backups)?;
        run(&workshop, doing, &[&[OsStr::new(command), self.storage.as_os_str()], arguments].concat())
    }

    /// With something to do for the program that's too long for a command line.
    fn change_by_list(&self, doing: &str, command: &str, list: &[impl Serialize]) -> Result<Vec<Said>> {
        let file = self.cache.join(format!("{command}-{}.json", now_ms()));
        fs::write(&file, serde_json::to_vec(list)?)?;
        let said = self.change(doing, command, &[file.as_os_str()]);
        fs::remove_file(&file).ok();
        said
    }

    /// Adds archives. With `repair` it first does what the function of that name does.
    pub fn import(&self, archives: &[PathBuf], repair: bool) -> Result<Vec<Imported>> {
        let repair = repair.then_some(OsStr::new("--repair"));
        let arguments: Vec<&OsStr> = repair.into_iter().chain(archives.iter().map(|archive| archive.as_os_str())).collect();
        let said = self.change("Importing into lazer", "import", &arguments)?;
        Ok(said.into_iter().filter_map(|line| Some(Imported { file: line.file?, ok: line.ok, sets: line.sets, message: line.message })).collect())
    }

    /// osu!mate once added sets without stars, length and tempo, and lazer only works them out when it
    /// gets to it. This does it for such sets: how many it did, and how many it couldn't.
    pub fn repair(&self) -> Result<(usize, usize)> {
        let said = self.change("Importing into lazer", "import", &[OsStr::new("--repair")])?;
        for line in said.iter().filter(|line| line.processed == Some(false)) {
            eprintln!("[repair] {}: {}", line.set.as_deref().unwrap_or("?"), line.message.as_deref().unwrap_or("?"));
        }
        let count = |done: bool| said.iter().filter(|line| line.processed == Some(done)).count();
        Ok((count(true), count(false)))
    }

    /// Writes collections: over the one of lazer's each went to before, or one with its name, or as a
    /// new one.
    pub fn put_collections(&self, collections: &[crate::collections::Outgoing]) -> Result<Vec<PutCollection>> {
        let said = self.change_by_list("Writing lazer's collections", "collections", collections)?;
        Ok(said.into_iter().filter_map(|line| Some(PutCollection { key: line.key?, id: line.id?, created: line.created })).collect())
    }

    /// Deletes sets the way lazer does: they're marked, and gone with their files when it starts the
    /// next time. Scores stay.
    pub fn delete_sets(&self, ids: &[String]) -> Result<Vec<Deleted>> {
        let said = self.change_by_list("Deleting in lazer", "delete", ids)?;
        Ok(said.into_iter().filter_map(|line| Some(Deleted { set: line.set?, done: line.done, reason: line.reason })).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("osu-mate-change-{name}-{}", std::process::id()));
        fs::remove_dir_all(&dir).ok();
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_list_of_versions() {
        let list = Compat::bundled();
        assert!(!list.tested.is_empty() && list.tested.iter().all(|tested| tested.schema > 0 && list.allows(&tested.version)));
        let some = &list.tested[0].version;
        assert!(!Compat { blocked: vec![some.clone()], ..list.clone() }.allows(some));
        assert!(!list.allows("2020.1.0-lazer"));
    }

    #[test]
    fn everything_in_the_way() {
        let storage = folder("obstacles");
        let lazer = Installed { dir: "x".into(), version: "1.2.0-lazer".into(), source: "x".into() };
        let tested = Compat { tested: vec![Tested { version: lazer.version.clone(), schema: 1, date: String::new() }], blocked: vec![] };
        let reason = |lazer: Option<&Installed>, compat: &Compat, running| obstacle(lazer, Some(&storage), compat, running).map(|(reason, ..)| reason);
        assert_eq!(reason(None, &tested, false), Some("not-installed"));
        assert_eq!(reason(Some(&lazer), &tested, false), Some("no-library"));
        fs::write(storage.join(LIBRARY), "").unwrap();
        assert_eq!(reason(Some(&lazer), &tested, true), Some("running"));
        assert_eq!(reason(Some(&lazer), &Compat::default(), true), Some("untested"));
        assert_eq!(reason(Some(&lazer), &tested, false), None);
        fs::remove_dir_all(storage).ok();
    }

    #[test]
    fn a_set_waits_through_a_map() {
        let (short, long) = (Duration::from_secs(5 * 60), Duration::from_secs(60 * 60));
        assert_eq!([handed(false, true, false, long), handed(false, false, false, long)], [Handed::In; 2]);
        assert_eq!([handed(true, true, true, long), handed(true, true, false, short)], [Handed::Wait; 2]);
        assert_eq!(handed(true, true, false, long), Handed::Lost);
        assert_eq!(handed(true, false, false, Duration::ZERO), Handed::Back);
    }

    #[test]
    fn only_the_last_backups_stay() {
        let dir = folder("backups");
        let backups = dir.join("kept");
        for round in 0..BACKUPS + 2 {
            fs::write(dir.join(LIBRARY), round.to_string()).unwrap();
            back_up(&dir, &backups).unwrap();
            std::thread::sleep(Duration::from_millis(3));
        }
        fs::write(backups.join("mine.txt"), "").unwrap();
        back_up(&dir, &backups).unwrap();
        let mut kept: Vec<_> = fs::read_dir(&backups).unwrap().flatten().map(|entry| fs::read_to_string(entry.path()).unwrap()).collect();
        kept.sort();
        assert_eq!(kept, ["", "3", "4", "5", "6", "6"]);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn the_workshop_leaves_lazers_files_alone() {
        let root = folder("workshop");
        let app = root.join("app");
        fs::create_dir_all(app.join("runtimes")).unwrap();
        for name in ["osu.Game.dll", "osu!.runtimeconfig.json", "osu!.deps.json", "runtimes/native.dll"] {
            fs::write(app.join(name), name).unwrap();
        }
        let lazer = Installed { dir: app.clone(), version: "1".into(), source: app.clone() };
        let made = workshop(&root, &lazer).unwrap();
        assert_eq!(fs::read_to_string(made.join("runtimes/native.dll")).unwrap(), "runtimes/native.dll");
        assert_eq!(fs::read_to_string(made.join("osu-mate-import.deps.json")).unwrap(), "osu!.deps.json");
        // made anew when the program is another one, and for another version only that one is kept
        fs::write(made.join(PROGRAM[0].0), "old").unwrap();
        assert_eq!(fs::read(workshop(&root, &lazer).unwrap().join(PROGRAM[0].0)).unwrap(), PROGRAM[0].1);
        let next = workshop(&root, &Installed { version: "2".into(), ..lazer }).unwrap();
        assert!(next.is_dir() && !made.exists());
        assert_eq!(fs::read_dir(&app).unwrap().count(), 4);
        fs::remove_dir_all(root).ok();
    }
}
