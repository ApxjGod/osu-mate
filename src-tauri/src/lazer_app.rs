//! Where osu!lazer itself is: its program, not its library.
//!
//! What osu!mate needs is the folder with lazer's assemblies, and its version. That folder is easy
//! to find on Windows and macOS. On Linux lazer comes as a Flatpak, as a distribution's package or as an
//! AppImage, a single file that's put anywhere and has to be unpacked first.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, RwLock};

/// The assembly that makes a folder lazer's.
const GAME: &str = "osu.Game.dll";

/// For messages: where it's looked for.
#[cfg(windows)]
pub const INSTALL_HINT: &str = r"%LOCALAPPDATA%\osulazer";
#[cfg(target_os = "macos")]
pub const INSTALL_HINT: &str = "the Applications folder (osu!.app)";
#[cfg(not(any(windows, target_os = "macos")))]
pub const INSTALL_HINT: &str = "the usual places for osu.AppImage (~, ~/Applications, ~/Downloads, ~/.local/bin) or as the Flatpak sh.ppy.osu";

#[derive(Clone, Debug, PartialEq)]
pub struct Installed {
    /// the folder with its assemblies and its .NET
    pub dir: PathBuf,
    /// like "2026.1005.0-lazer"
    pub version: String,
    /// what a player knows it as: the same folder, or the AppImage it came out of
    pub source: PathBuf,
}

// ── the player's choice ────────────────────────────────────────────────────

static PICKED: RwLock<Option<PathBuf>> = RwLock::new(None);

/// The place chosen in Settings; without one it's looked for.
pub fn set_picked(place: Option<PathBuf>) {
    *PICKED.write().unwrap_or_else(|poisoned| poisoned.into_inner()) = place;
}

pub fn picked() -> Option<PathBuf> {
    PICKED.read().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
}

/// The lazer to use.
pub fn installed() -> Option<Installed> {
    if let Some(place) = picked() {
        return installed_at(&place);
    }
    let home = |name: &str| std::env::var_os(name).map(PathBuf::from);
    if cfg!(windows) {
        lazer_in(&home("LOCALAPPDATA")?.join("osulazer").join("current"))
    } else if cfg!(target_os = "macos") {
        [PathBuf::from("/"), home("HOME")?].iter().find_map(|root| lazer_in(&root.join("Applications/osu!.app/Contents/MacOS")))
    } else if cfg!(target_os = "linux") {
        linux::installed(&home("HOME")?)
    } else {
        None
    }
}

/// The lazer at a place: a folder it's in, not too deep, or any file next to it. An AppImage, or a
/// folder with one, on Linux.
pub fn installed_at(place: &Path) -> Option<Installed> {
    if cfg!(target_os = "linux") {
        if let Some(image) = linux::image_at(place) {
            return linux::unpacked(&image);
        }
    }
    let folder = if place.is_file() { place.parent()? } else { place };
    lazer_in(&assemblies_below(folder, 3)?)
}

fn lazer_in(dir: &Path) -> Option<Installed> {
    let version = dir.join(GAME).is_file().then(|| version_of(dir))??;
    Some(Installed { dir: dir.into(), version, source: dir.into() })
}

/// The first folder with lazer's assemblies, `folder` or one up to `levels` below.
fn assemblies_below(folder: &Path, levels: usize) -> Option<PathBuf> {
    if folder.join(GAME).is_file() {
        return Some(folder.into());
    }
    let mut below: Vec<_> = std::fs::read_dir(folder).ok()?.flatten().map(|entry| entry.path()).filter(|path| levels > 0 && path.is_dir()).collect();
    below.sort();
    below.iter().find_map(|folder| assemblies_below(folder, levels - 1))
}

/// lazer's updater keeps the version in `sq.version`, next to the assemblies or a little above; a Mac
/// app also has it in its Info.plist.
fn version_of(dir: &Path) -> Option<String> {
    let read = |file: PathBuf| std::fs::read_to_string(file).ok();
    let from_updater = dir.ancestors().take(3).find_map(|above| read(above.join("sq.version")).and_then(|xml| between(&xml, "<version>", "</version>")));
    from_updater.or_else(|| {
        let plist = read(dir.parent()?.join("Info.plist"))?;
        let version = between(plist.split_once("<key>CFBundleVersion</key>")?.1, "<string>", "</string>")?;
        Some(if version.contains('-') { version } else { version + "-lazer" })
    })
}

/// The text between two others, if there's any.
fn between(text: &str, start: &str, end: &str) -> Option<String> {
    let text = text.split_once(start)?.1.split_once(end)?.0.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

/// A version without the "-lazer" all of them end with.
pub fn short_version(version: &str) -> &str {
    version.trim_end_matches("-lazer")
}

/// To sort versions by.
pub fn version_order(version: &str) -> Vec<u64> {
    short_version(version).split('.').map(|part| part.parse().unwrap_or(0)).collect()
}

/// How lazer is started, with a file for it to import if there is one.
pub fn start(file: Option<&Path>) -> Option<Command> {
    let mut command = if cfg!(target_os = "linux") {
        return linux::start(file);
    } else if cfg!(target_os = "macos") {
        let bundle = installed().and_then(|lazer| lazer.dir.ancestors().find(|above| above.extension() == Some(OsStr::new("app"))).map(Path::to_owned));
        let mut open = Command::new("/usr/bin/open");
        // without a bundle whatever macOS knows by that name
        open.arg("-a").arg(bundle.unwrap_or_else(|| "osu!".into()));
        open
    } else {
        let dir = installed()?.dir;
        // the updater's program above the folder updates lazer first, but doesn't pass files on
        let updater = dir.parent().filter(|above| file.is_none() && above.join("Update.exe").is_file()).map(|above| above.join("osu!.exe"));
        let program = [updater, Some(dir.join("osu!.exe"))].into_iter().flatten().find(|program| program.is_file())?;
        let mut game = Command::new(&program);
        game.current_dir(program.parent()?);
        game
    };
    command.args(file);
    Some(command)
}

// Compiled everywhere, so that its tests run everywhere.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub mod linux {
    use super::*;

    const FLATPAK: &str = "sh.ppy.osu";

    /// `$variable`, or the usual place in the home folder.
    fn xdg(variable: &str, home: &Path, usual: &str) -> PathBuf {
        std::env::var_os(variable).filter(|dir| !dir.is_empty()).map_or_else(|| home.join(usual), PathBuf::from)
    }

    fn home() -> Option<PathBuf> {
        std::env::var_os("HOME").map(PathBuf::from)
    }

    /// Where lazer keeps its library, unless told otherwise.
    pub fn data_dir() -> Option<PathBuf> {
        let home = home()?;
        let places = [xdg("XDG_DATA_HOME", &home, ".local/share").join("osu"), home.join(".var/app").join(FLATPAK).join("data/osu")];
        let used = places.iter().position(|dir| dir.join("client.realm").is_file() || dir.join("storage.ini").is_file());
        places.into_iter().nth(used.unwrap_or(0))
    }

    /// Folders of the Flatpak and of packages; the AppImage that's running; the newest one there is.
    pub fn installed(home: &Path) -> Option<Installed> {
        let flatpaks = [home.join(".local/share/flatpak"), "/var/lib/flatpak".into()].map(|root| root.join("app").join(FLATPAK).join("current/active/files"));
        let packages = ["/opt/osu-lazer", "/usr/lib/osu-lazer", "/usr/share/osu-lazer", "/opt/osu"].map(PathBuf::from);
        let folders = || flatpaks.iter().chain(&packages).find_map(|folder| lazer_in(&assemblies_below(folder, 3)?));
        folders().or_else(|| unpacked(&running_image().or_else(|| newest(images(home)))?))
    }

    pub fn is_image(path: &Path) -> bool {
        let name = path.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
        name.starts_with("osu") && name.ends_with(".appimage") && !name.starts_with("osu!mate")
    }

    fn images_in(folder: &Path) -> impl Iterator<Item = PathBuf> {
        std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()).filter(|path| is_image(path))
    }

    /// AppImages where people put them, and those with an entry in the menu, wherever they are.
    fn images(home: &Path) -> Vec<PathBuf> {
        let mine = ["", "Applications", "AppImages", ".local/bin", "Downloads", "Desktop", "Games"].map(|folder| home.join(folder));
        let shared = ["/opt", "/opt/osu-lazer", "/usr/local/bin"].map(PathBuf::from);
        let menu = std::fs::read_dir(xdg("XDG_DATA_HOME", home, ".local/share").join("applications")).into_iter().flatten().flatten();
        let started = menu.filter_map(|entry| std::fs::read_to_string(entry.path()).ok()).flat_map(|entry| entry.lines().filter_map(started_by).collect::<Vec<_>>());
        mine.iter().chain(&shared).flat_map(|folder| images_in(folder)).chain(started.filter(|program| is_image(program))).collect()
    }

    /// The program a line of a menu entry starts.
    pub fn started_by(line: &str) -> Option<PathBuf> {
        let command = line.strip_prefix("Exec=")?.trim();
        let program = match command.strip_prefix('"') {
            Some(quoted) => quoted.split('"').next(),
            None => command.split_whitespace().next(),
        };
        program.filter(|program| !program.is_empty()).map(PathBuf::from)
    }

    fn newest(images: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
        let dated = images.into_iter().filter_map(|image| Some((std::fs::metadata(&image).ok().filter(|file| file.is_file())?.modified().ok()?, image)));
        dated.max().map(|(_, image)| image)
    }

    /// An AppImage tells the program inside where it is.
    fn running_image() -> Option<PathBuf> {
        crate::launch::osu_processes()?.iter().find_map(|process| {
            let environment = std::fs::read(format!("/proc/{}/environ", process.id)).ok()?;
            let image = environment.split(|byte| *byte == 0).find_map(|variable| variable.strip_prefix(b"APPIMAGE="))?;
            Some(PathBuf::from(String::from_utf8_lossy(image).into_owned())).filter(|image| image.is_file())
        })
    }

    /// The AppImage a place is, or has in it. A folder with an unpacked lazer isn't about AppImages.
    pub fn image_at(place: &Path) -> Option<PathBuf> {
        if place.is_file() {
            return is_image(place).then(|| place.into());
        }
        assemblies_below(place, 3).is_none().then(|| newest(images_in(place)))?
    }

    /// The lazer in an AppImage. It's unpacked into osu!mate's cache, once for each AppImage.
    pub fn unpacked(image: &Path) -> Option<Installed> {
        // two at once would get into each other's way
        static UNPACKING: Mutex<()> = Mutex::new(());
        let _alone = UNPACKING.lock();

        let file = std::fs::metadata(image).ok()?;
        let changed = file.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
        let cache = xdg("XDG_CACHE_HOME", &home()?, ".cache").join("dev.osumate.desktop/lazer-appimage");
        let dir = cache.join(format!("{}-{changed}", file.len()));
        let complete = dir.join(".osu-mate-ready");
        if !complete.is_file() {
            // of an older lazer, or not finished
            std::fs::remove_dir_all(&cache).ok();
            std::fs::create_dir_all(&dir).ok()?;
            let quiet = || Stdio::null();
            let unpacking = Command::new(image).arg("--appimage-extract").current_dir(&dir).stdin(quiet()).stdout(quiet()).stderr(quiet()).status();
            if !unpacking.is_ok_and(|ended| ended.success()) {
                std::fs::remove_dir_all(&dir).ok();
                return None;
            }
            std::fs::write(&complete, "").ok()?;
        }
        let lazer = lazer_in(&assemblies_below(&dir.join("squashfs-root"), 3)?)?;
        Some(Installed { source: image.into(), ..lazer })
    }

    pub fn start(file: Option<&Path>) -> Option<Command> {
        let lazer = super::installed();
        let source = lazer.as_ref().map(|lazer| lazer.source.clone());
        if source.as_ref().is_some_and(|source| source.components().any(|part| part.as_os_str() == FLATPAK)) {
            let mut flatpak = Command::new("flatpak");
            flatpak.arg("run");
            // it sees only the files it's given like this
            match file {
                Some(file) => flatpak.args(["--file-forwarding", FLATPAK, "@@"]).arg(file).arg("@@"),
                None => flatpak.arg(FLATPAK),
            };
            return Some(flatpak);
        }
        let image = source.filter(|source| source.is_file());
        // one that can't be unpacked may still start
        let image = image.or_else(|| if lazer.is_none() && picked().is_none() { newest(images(&home()?)) } else { None });
        // a package's own way to start it knows more than osu!mate, but it's not the one picked
        let on_path = || std::env::split_paths(&std::env::var_os("PATH")?).flat_map(|dir| [dir.join("osu-lazer"), dir.join("osu!")]).find(|program| program.is_file());
        let packaged = || on_path().filter(|_| picked().is_none());
        let program = image.or_else(packaged).or_else(|| lazer.map(|lazer| lazer.dir.join("osu!")).filter(|program| program.is_file()))?;
        let mut command = Command::new(program);
        command.args(file);
        Some(command)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("osu-mate-app-{name}-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn found_below_a_folder_and_beside_a_file() {
        let root = folder("find");
        let bin = root.join("squashfs-root/usr/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join(GAME), "").unwrap();
        assert_eq!(installed_at(&root), None, "no version, no lazer");
        std::fs::write(root.join("squashfs-root/sq.version"), "<package><id>osulazer</id><version> 2026.1005.0-lazer </version></package>").unwrap();
        let lazer = installed_at(&root).unwrap();
        assert_eq!((&lazer.dir, lazer.version.as_str()), (&bin, "2026.1005.0-lazer"));
        assert_eq!(installed_at(&bin.join(GAME)), Some(lazer));
        assert_eq!(assemblies_below(&root, 2), None);
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_mac_app_says_its_version() {
        let app = folder("plist").join("osu!.app/Contents");
        std::fs::create_dir_all(app.join("MacOS")).unwrap();
        for (text, version) in [("2026.1005.0", Some("2026.1005.0-lazer")), ("2026.1005.0-tachyon", Some("2026.1005.0-tachyon")), (" ", None)] {
            let plist = format!("<dict><key>CFBundleName</key><string>osu!</string><key>CFBundleVersion</key>\n<string>{text}</string></dict>");
            std::fs::write(app.join("Info.plist"), plist).unwrap();
            assert_eq!(version_of(&app.join("MacOS")).as_deref(), version);
        }
    }

    #[test]
    fn versions_in_order() {
        assert_eq!(short_version("2026.1005.0-lazer"), "2026.1005.0");
        let mut versions = ["2026.1005.1-lazer", "2026.926.0-lazer", "2026.1005.0-lazer"];
        versions.sort_by_key(|version| version_order(version));
        assert_eq!(versions, ["2026.926.0-lazer", "2026.1005.0-lazer", "2026.1005.1-lazer"]);
    }

    #[test]
    fn appimages_and_menu_entries() {
        for (name, is) in [("osu.AppImage", true), ("osu-lazer.appimage", true), ("osu!.AppImage", true), ("osu!mate.AppImage", false), ("osu.zip", false)] {
            assert_eq!(linux::is_image(&Path::new("some").join(name)), is, "{name}");
        }
        assert_eq!(linux::started_by("Exec=/apps/osu.appimage %U"), Some("/apps/osu.appimage".into()));
        assert_eq!(linux::started_by("Exec=\"/my apps/osu.AppImage\" %U"), Some("/my apps/osu.AppImage".into()));
        assert_eq!((linux::started_by("Name=osu!"), linux::started_by("Exec=")), (None, None));

        let dir = folder("images");
        std::fs::write(dir.join("osu.AppImage"), "").unwrap();
        assert_eq!(linux::image_at(&dir), Some(dir.join("osu.AppImage")));
        std::fs::write(dir.join(GAME), "").unwrap();
        assert_eq!(linux::image_at(&dir), None, "there's an unpacked one");
        std::fs::remove_dir_all(dir).ok();
    }
}
