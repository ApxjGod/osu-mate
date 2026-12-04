//! Small, attributed index of community skins from osuskins.org. The skin preview is shown here;
//! the creator's original download page stays on the source site.
use serde::{Deserialize, Serialize};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use crate::error::{Error, Result};

#[derive(Clone, Deserialize)]
struct SourceSkin {
    #[serde(rename = "s")]
    slug: String,
    #[serde(rename = "n")]
    name: String,
    #[serde(rename = "a")]
    creator: Option<String>,
    #[serde(rename = "i")]
    preview: Option<String>,
    #[serde(rename = "u")]
    uses: Option<u64>,
    #[serde(rename = "m")]
    modes: Vec<String>,
}
static CATALOG: OnceLock<Mutex<Option<Vec<SourceSkin>>>> = OnceLock::new();

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skin {
    pub slug: String,
    pub name: String,
    pub creator: String,
    pub preview: Option<String>,
    pub uses: Option<u64>,
    pub modes: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::SourceSkin;

    #[test]
    fn catalog_entries_allow_missing_creator_preview_and_use_count() {
        let skin: SourceSkin = serde_json::from_str(
            r#"{"s":"example","n":"Example skin","a":null,"as":null,"i":null,"u":null,"m":["standard"]}"#,
        )
        .unwrap();

        assert_eq!(skin.slug, "example");
        assert!(skin.creator.is_none());
        assert!(skin.preview.is_none());
        assert!(skin.uses.is_none());
    }
}

pub fn search(query: &str, mode: Option<&str>) -> Result<Vec<Skin>> {
    let cache = CATALOG.get_or_init(|| Mutex::new(None));
    let mut cached = cache.lock().unwrap_or_else(|e| e.into_inner());
    if cached.is_none() {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .user_agent("osu!mate skin browser (https://github.com/ApxjGod/osu-mate)")
            .timeout_global(Some(Duration::from_secs(20)))
            .https_only(true)
            .max_redirects(4)
            .http_status_as_error(false)
            .build()
            .into();
        let mut response = agent
            .get("https://osuskins.org/")
            .call()
            .map_err(|e| Error::known("skin-catalog", e.to_string()))?;
        if response.status() != 200 {
            return Err(Error::known(
                "skin-catalog",
                format!("osuskins.org returned HTTP {}", response.status()),
            ));
        }
        let html = response
            .body_mut()
            .with_config()
            .limit(8 * 1024 * 1024)
            .read_to_string()
            .map_err(|e| Error::known("skin-catalog", e.to_string()))?;
        let script = html
            .split_once("window.__SKINS__=")
            .map(|(_, tail)| tail)
            .ok_or_else(|| Error::known("skin-catalog", "The skin catalog format changed."))?;
        let mut de = serde_json::Deserializer::from_str(script);
        *cached = Some(Vec::<SourceSkin>::deserialize(&mut de)?);
    }
    let rows = cached.as_ref().cloned().unwrap_or_default();
    drop(cached);
    let query = query.trim().to_lowercase();
    Ok(rows
        .into_iter()
        .filter(|s| {
            (query.is_empty()
                || format!("{} {}", s.name, s.creator.as_deref().unwrap_or(""))
                    .to_lowercase()
                    .contains(&query))
                && mode.map_or(true, |m| s.modes.iter().any(|x| x.eq_ignore_ascii_case(m)))
        })
        .take(500)
        .map(|s| Skin {
            slug: s.slug,
            name: s.name,
            creator: s.creator.unwrap_or_else(|| "Unknown creator".to_owned()),
            preview: s.preview,
            uses: s.uses,
            modes: s.modes,
        })
        .collect())
}
