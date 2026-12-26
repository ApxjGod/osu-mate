//! What someone set, in `settings.json`. The window's own preferences are in there too, and only it
//! knows what they mean.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::Result;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    // where things are, if osu!mate isn't to look for them itself
    /// osu!lazer's data
    pub lazer_path: Option<String>,
    /// the program: maps are imported by its own code
    pub lazer_app_path: Option<String>,
    pub stable_path: Option<String>,
    /// also set when tosu was seen running
    pub tosu_path: Option<String>,

    /// read lazer's library again when it has changed
    pub auto_rescan: bool,
    /// show osu!stable's maps as well
    pub use_stable: bool,
    /// new maps may be put into stable's Songs folder. Nothing else is ever written there
    pub stable_import: bool,

    /// the question about going online was answered, and how. `set_online` is the only way to change
    /// the answer (online.rs)
    pub terms_asked: bool,
    pub online: bool,

    /// the window's
    pub ui: Map<String, Value>,
}

impl Default for Settings {
    fn default() -> Self {
        let (yes, no) = (true, false);
        Settings {
            auto_rescan: yes,
            use_stable: yes,
            stable_import: no,
            terms_asked: no,
            online: no,
            lazer_path: None,
            lazer_app_path: None,
            stable_path: None,
            tosu_path: None,
            ui: Map::new(),
        }
    }
}

/// A folder someone picked; an empty field isn't one.
fn picked(path: &Option<String>) -> Option<PathBuf> {
    path.as_ref().filter(|path| !path.trim().is_empty()).map(PathBuf::from)
}

impl Settings {
    /// As they were left, or as they are at first.
    pub fn load(file: &Path) -> Settings {
        let text = std::fs::read(file).unwrap_or_default();
        serde_json::from_slice(&text).unwrap_or_default()
    }

    /// Either all of it gets written or nothing.
    pub fn save(&self, file: &Path) -> Result<()> {
        let part = file.with_extension("json.tmp");
        file.parent().map_or(Ok(()), std::fs::create_dir_all)?;
        std::fs::write(&part, serde_json::to_string_pretty(self)?)?;
        Ok(std::fs::rename(part, file)?)
    }

    /// Changes what's in `patch` and leaves the rest. Of the window's preferences, null takes one away.
    pub fn apply_patch(&mut self, mut patch: Value) -> Result<()> {
        let Some(changes) = patch.as_object_mut() else { return Ok(()) };
        let mut ui = self.ui.clone();
        if let Some(Value::Object(of_window)) = changes.remove("ui") {
            ui.extend(of_window);
            ui.retain(|_, value| !value.is_null());
        }
        let mut all = serde_json::to_value(&*self)?;
        if let Some(all) = all.as_object_mut() {
            all.append(changes);
        }
        // only if all of it makes sense
        *self = Settings { ui, ..serde_json::from_value(all)? };
        Ok(())
    }

    pub fn lazer_override(&self) -> Option<PathBuf> {
        picked(&self.lazer_path)
    }
    pub fn lazer_app_override(&self) -> Option<PathBuf> {
        picked(&self.lazer_app_path)
    }
    pub fn stable_override(&self) -> Option<PathBuf> {
        picked(&self.stable_path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_patch_changes_only_what_it_names() {
        let mut settings = Settings::default();
        settings.apply_patch(json!({ "stablePath": "D:/osu!", "ui": { "theme": "dark", "volume": 0.5 } })).unwrap();
        settings.apply_patch(json!({ "autoRescan": false, "ui": { "theme": null } })).unwrap();
        assert_eq!(settings.stable_override(), Some(PathBuf::from("D:/osu!")));
        assert!(settings.use_stable && !settings.auto_rescan);
        assert_eq!(Value::Object(settings.ui.clone()), json!({ "volume": 0.5 }));
        assert!(settings.apply_patch(json!({ "useStable": "maybe", "ui": { "volume": 1 } })).is_err());
        assert_eq!(settings.ui["volume"], 0.5, "a broken patch changes nothing");
        settings.apply_patch(json!({ "stablePath": " " })).unwrap();
        assert_eq!(settings.stable_override(), None);
    }

    #[test]
    fn they_are_the_same_after_a_restart() {
        let file = std::env::temp_dir().join(format!("osu-mate-settings-{}", std::process::id())).join("settings.json");
        assert!(Settings::load(&file).auto_rescan);
        let settings = Settings { online: true, tosu_path: Some("tosu.exe".into()), ..Settings::default() };
        settings.save(&file).unwrap();
        let again = Settings::load(&file);
        assert_eq!((again.online, again.tosu_path, again.auto_rescan), (true, settings.tosu_path, true));
        std::fs::write(&file, "{").unwrap();
        assert!(!Settings::load(&file).online);
        std::fs::remove_dir_all(file.parent().unwrap()).ok();
    }
}
