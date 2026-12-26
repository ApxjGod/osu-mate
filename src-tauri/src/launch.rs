//! osu! as a program that runs: starting it, seeing which of the two is open and on which map, and
//! asking it to close. It's never stopped by force: lazer saves its library on the way out.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use crate::error::{Error, Result};
use crate::lazer_app;

// ── starting ───────────────────────────────────────────────────────────────

/// On its own: it goes on when osu!mate closes.
fn start(mut game: Command, name: &str) -> Result<()> {
    game.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut game, windows_sys::Win32::System::Threading::DETACHED_PROCESS);
    game.spawn().map(drop).map_err(|why| Error::known("launch-failed", format!("{name} couldn't be started: {why}")))
}

/// Starts osu!lazer. With a file it imports that; if it's already open, there.
pub fn lazer(file: Option<&Path>) -> Result<()> {
    let game = lazer_app::start(file).ok_or_else(|| Error::known("lazer-not-installed", "osu!lazer's installation wasn't found."))?;
    start(game, "osu!lazer")
}

/// The same with the osu!stable in the folder `dir`.
pub fn stable(dir: &Path, file: Option<&Path>) -> Result<()> {
    let refuse = |why: &str| Err(Error::known("stable-not-found", why));
    let program = dir.join("osu!.exe");
    if !program.is_file() {
        return refuse("osu!stable's osu!.exe wasn't found in its folder.");
    }
    if cfg!(not(windows)) {
        return refuse("osu!stable can only be started from osu!mate on Windows.");
    }
    let mut game = Command::new(program);
    game.current_dir(dir).args(file);
    start(game, "osu!stable")
}

// ── what runs ──────────────────────────────────────────────────────────────

pub struct Process {
    pub id: u32,
    /// its file; none if the system won't tell
    pub program: Option<PathBuf>,
}

/// All that go by the name of osu!. None if the system doesn't say what runs.
pub fn osu_processes() -> Option<Vec<Process>> {
    if cfg!(target_os = "macos") {
        let list = Command::new("/bin/ps").args(["-axo", "pid=,comm="]).output().ok().filter(|list| list.status.success())?;
        return Some(from_ps(&String::from_utf8_lossy(&list.stdout)));
    }
    // lazer has this name in an AppImage, a Flatpak and as a package, too
    processes_named("osu!")
}

/// Those with a name (without ".exe") on Windows and Linux.
pub fn processes_named(name: &str) -> Option<Vec<Process>> {
    #[cfg(windows)]
    return windows::processes_named(&format!("{name}.exe"));
    #[cfg(not(windows))]
    {
        let is_it = |id: &u32| std::fs::read_to_string(format!("/proc/{id}/comm")).is_ok_and(|its| its.trim() == name);
        let ids = std::fs::read_dir("/proc").ok()?.flatten().filter_map(|entry| entry.file_name().to_str()?.parse().ok());
        Some(ids.filter(is_it).map(|id| Process { id, program: std::fs::read_link(format!("/proc/{id}/exe")).ok() }).collect())
    }
}

/// lazer's among the lines "<id> <program>" of a Mac's process list.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn from_ps(list: &str) -> Vec<Process> {
    let split = list.lines().filter_map(|line| line.trim().split_once(' '));
    let osu = split.map(|(id, program)| (id, program.trim())).filter(|(_, program)| *program == "osu!" || program.to_lowercase().contains("osu!.app/contents/macos/"));
    osu.filter_map(|(id, program)| Some(Process { id: id.parse().ok()?, program: Some(program.into()) })).collect()
}

/// Whether this is lazer (installed in `lazer`) and not stable, whose program has the same name on
/// Windows. None: can't be told.
fn is_lazer(process: &Process, lazer: Option<&Path>) -> Option<bool> {
    if cfg!(not(windows)) {
        return Some(true);
    }
    let program = process.program.as_ref()?.to_string_lossy().to_lowercase();
    // the folder above has the updater's program
    Some(lazer.is_some_and(|dir| program.starts_with(&dir.parent().unwrap_or(dir).to_string_lossy().to_lowercase())))
}

/// Whether the lazer in `dir` may be running. Its library must not be touched then, so when in doubt
/// it is.
pub fn lazer_running(dir: &Path) -> bool {
    osu_processes().is_none_or(|all| all.iter().any(|process| is_lazer(process, Some(dir)) != Some(false)))
}

#[derive(Clone, Copy, Debug, Default, serde::Serialize)]
pub struct Running {
    pub lazer: bool,
    pub stable: bool,
}

/// What's open; `lazer` is the folder lazer is installed in.
pub fn running(lazer: Option<&Path>) -> Running {
    let all = osu_processes().unwrap_or_default();
    let any = |wanted: bool| all.iter().any(|process| is_lazer(process, lazer) == Some(wanted));
    Running { lazer: any(true), stable: any(false) }
}

/// The map being played, "Artist - Title [Difficulty]"; none in the menus. Only on Windows.
pub fn playing() -> Option<String> {
    #[cfg(windows)]
    return windows::visible().into_iter().find_map(|window| {
        let map = map_in(&window.title())?.to_owned();
        // anything can have such a title, like a video about it
        let program = windows::program(window.process)?;
        program.file_name().is_some_and(|name| name.eq_ignore_ascii_case("osu!.exe")).then_some(map)
    });
    #[cfg(not(windows))]
    None
}

/// Both games add the map to their title, "osu!", while it's played.
#[cfg_attr(not(windows), allow(dead_code))]
fn map_in(title: &str) -> Option<&str> {
    let map = title.strip_prefix("osu!")?.trim_start().strip_prefix("- ")?.trim();
    (!map.is_empty()).then_some(map)
}

// ── closing ────────────────────────────────────────────────────────────────

/// Asks "lazer" or "stable" to close, a few times: lazer first goes back to its menu and then wants
/// to know if you're sure, to which asking again is a yes. Returns how often something was asked:
/// 0 if it isn't open. It may still take a moment to go.
pub fn close(game: &str, lazer: Option<&Path>) -> usize {
    let wanted = game != "stable";
    let open = || osu_processes().unwrap_or_default().into_iter().filter(|process| is_lazer(process, lazer) == Some(wanted)).map(|process| process.id).collect::<Vec<_>>();
    let mut asked = 0;
    for _ in 0..4 {
        let now = ask_to_close(&open());
        asked += now;
        // gone within a second, or asked again
        for _ in 0..9 {
            if now == 0 || open().is_empty() {
                return asked;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    asked
}

/// What the close button does, once.
fn ask_to_close(processes: &[u32]) -> usize {
    if processes.is_empty() {
        return 0;
    }
    #[cfg(windows)]
    return windows::visible().iter().filter(|window| processes.contains(&window.process) && window.close()).count();
    #[cfg(not(windows))]
    {
        let done = |command: &mut Command| command.status().is_ok_and(|ended| ended.success());
        if cfg!(target_os = "macos") {
            usize::from(done(Command::new("/usr/bin/osascript").args(["-e", "tell application \"osu!\" to quit"])))
        } else {
            processes.iter().filter(|id| done(Command::new("kill").args(["-TERM", &id.to_string()]))).count()
        }
    }
}

#[cfg(windows)]
pub use windows::{end, program};

/// Windows' processes and windows.
#[cfg(windows)]
mod windows {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::path::PathBuf;

    use windows_sys::Win32::Foundation::{HWND, INVALID_HANDLE_VALUE, LPARAM};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible, PostMessageW, WM_CLOSE};

    use super::Process;

    pub fn processes_named(name: &str) -> Option<Vec<Process>> {
        // SAFETY: the snapshot belongs to nobody else, so the handle may close it
        let snapshot = unsafe {
            let handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            (handle != INVALID_HANDLE_VALUE).then(|| OwnedHandle::from_raw_handle(handle))?
        };
        // SAFETY: all zeros are a valid entry
        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut found = Vec::new();
        // SAFETY: the entry says how big it is, the handle is open
        let mut more = unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut entry) } != 0;
        while more {
            let length = entry.szExeFile.iter().position(|unit| *unit == 0).unwrap_or(entry.szExeFile.len());
            if String::from_utf16_lossy(&entry.szExeFile[..length]).eq_ignore_ascii_case(name) {
                found.push(Process { id: entry.th32ProcessID, program: program(entry.th32ProcessID) });
            }
            // SAFETY: as above
            more = unsafe { Process32NextW(snapshot.as_raw_handle(), &mut entry) } != 0;
        }
        Some(found)
    }

    /// None if that isn't allowed.
    fn opened(process: u32, to: u32) -> Option<OwnedHandle> {
        // SAFETY: the handle is new, so it's this one's to close
        unsafe {
            let handle = OpenProcess(to, 0, process);
            (!handle.is_null()).then(|| OwnedHandle::from_raw_handle(handle))
        }
    }

    /// Ends a process at once, without asking it. Whether that worked.
    pub fn end(process: u32) -> bool {
        // SAFETY: the handle is open
        opened(process, PROCESS_TERMINATE).is_some_and(|process| unsafe { TerminateProcess(process.as_raw_handle(), 0) } != 0)
    }

    /// The file a process runs.
    pub fn program(process: u32) -> Option<PathBuf> {
        let mut path = [0u16; 1024];
        let mut length = path.len() as u32;
        let process = opened(process, PROCESS_QUERY_LIMITED_INFORMATION)?;
        // SAFETY: `length` is the buffer's, then the path's
        let known = unsafe { QueryFullProcessImageNameW(process.as_raw_handle(), PROCESS_NAME_WIN32, path.as_mut_ptr(), &mut length) != 0 };
        known.then(|| OsString::from_wide(&path[..length as usize]).into())
    }

    pub struct Window {
        handle: HWND,
        pub process: u32,
    }

    impl Window {
        pub fn title(&self) -> String {
            let mut title = [0u16; 512];
            // SAFETY: the buffer is as long as said; a window that's gone has no title
            let length = unsafe { GetWindowTextW(self.handle, title.as_mut_ptr(), title.len() as i32) };
            String::from_utf16_lossy(&title[..length.max(0) as usize])
        }

        /// Whether it got the message.
        pub fn close(&self) -> bool {
            // SAFETY: only a message, and one to a window that's gone just fails
            unsafe { PostMessageW(self.handle, WM_CLOSE, 0, 0) != 0 }
        }
    }

    pub fn visible() -> Vec<Window> {
        unsafe extern "system" fn add(handle: HWND, list: LPARAM) -> i32 {
            // SAFETY: `list` is the one below, which nobody else uses until EnumWindows returns
            unsafe {
                if IsWindowVisible(handle) != 0 {
                    let mut process = 0;
                    GetWindowThreadProcessId(handle, &mut process);
                    (*(list as *mut Vec<Window>)).push(Window { handle, process });
                }
            }
            1
        }
        let mut list = Vec::new();
        // SAFETY: `add` gets what it expects
        unsafe { EnumWindows(Some(add), &raw mut list as LPARAM) };
        list
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_in_titles() {
        for (title, map) in [
            ("osu! - xi - FREEDOM DiVE [FOUR DIMENSIONS]", Some("xi - FREEDOM DiVE [FOUR DIMENSIONS]")),
            // stable's
            ("osu!  - xi - Halcyon [Extra]", Some("xi - Halcyon [Extra]")),
            ("osu!", None),
            ("osu! - ", None),
            ("osu!mate - Library", None),
            ("Notes - osu! - xi", None),
        ] {
            assert_eq!(map_in(title), map, "{title}");
        }
    }

    #[test]
    fn a_macs_processes() {
        let list = "  1 /sbin/launchd\n 20 /Applications/osu!.app/Contents/MacOS/osu!\n 31 osu!\n 44 /Applications/osu!mate.app/Contents/MacOS/osu-mate\n";
        assert_eq!(from_ps(list).iter().map(|process| process.id).collect::<Vec<_>>(), [20, 31]);
    }

    #[test]
    #[cfg(windows)]
    fn lazer_is_told_from_stable() {
        let process = |program: Option<&str>| Process { id: 1, program: program.map(PathBuf::from) };
        let lazer = Some(Path::new(r"C:\Apps\osulazer\current"));
        for (program, is) in [(Some(r"c:\apps\OSULAZER\osu!.exe"), Some(true)), (Some(r"C:\Apps\osulazer\current\osu!.exe"), Some(true)), (Some(r"C:\Apps\osu!\osu!.exe"), Some(false)), (None, None)] {
            assert_eq!(is_lazer(&process(program), lazer), is, "{program:?}");
        }
        assert_eq!(is_lazer(&process(Some("osu!.exe")), None), Some(false));
        // this test itself
        let own = std::env::current_exe().unwrap();
        let mine = windows::processes_named(&own.file_name().unwrap().to_string_lossy()).unwrap();
        assert!(mine.iter().any(|process| process.id == std::process::id() && process.program.as_ref() == Some(&own)));
    }
}
