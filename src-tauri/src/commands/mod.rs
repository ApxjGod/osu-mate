//! What the window can ask for, by what it's about. The names of the functions, of what they take and of what they
//! give back are the ones that src/lib/api knows.

pub mod account;
pub mod app;
pub mod charts;
pub mod collections;
pub mod library;
pub mod online;
pub mod osu;
pub mod plays;
pub mod pools;
pub mod skins;
pub mod stream;

/// The system's windows for picking a file. The page only says what's written in them: where something is saved or
/// read is up to the player.
mod files {
    use std::path::{Path, PathBuf};

    use tauri::AppHandle;
    use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};

    fn dialog(app: &AppHandle, title: &str, kinds: &str, ending: &str) -> FileDialogBuilder<tauri::Wry> {
        app.dialog().file().set_title(title).add_filter(kinds, &[ending])
    }

    /// None if they changed their mind.
    pub fn open(app: &AppHandle, title: &str, kinds: &str, ending: &str) -> Option<PathBuf> {
        dialog(app, title, kinds, ending).blocking_pick_file()?.into_path().ok()
    }

    /// The file always gets this ending.
    pub fn save(app: &AppHandle, title: &str, kinds: &str, name: &str, ending: &str) -> Option<PathBuf> {
        let picked = dialog(app, title, kinds, ending).set_file_name(name).blocking_save_file()?.into_path().ok()?;
        Some(ending_in(picked, ending))
    }

    fn ending_in(path: PathBuf, ending: &str) -> PathBuf {
        let right = path.extension().is_some_and(|has| has.eq_ignore_ascii_case(ending));
        if right { path } else { path.with_extension(ending) }
    }

    pub fn name_of(path: &Path) -> Option<String> {
        Some(path.file_name()?.to_string_lossy().into())
    }

    #[test]
    fn endings() {
        assert_eq!(["a.JSON", "a.txt", "a"].map(|name| ending_in(name.into(), "json")), ["a.JSON", "a.json", "a.json"].map(PathBuf::from));
    }
}
