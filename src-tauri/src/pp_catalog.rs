//! osu-pps map catalog. Its R2 bucket grants CORS to osu-pps.com only, so the
//! desktop app retrieves these public CSVs through its native HTTP client.
use std::path::Path;
use std::time::Duration;

use serde::Serialize;

use crate::error::{Error, Result};

const MODES: [&str; 4] = ["osu", "taiko", "fruits", "mania"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapData {
    pub diffs: String,
    pub sets: String,
}

/// The catalog changes slowly and is about 10 MB: a day-old copy does.
const FRESH: Duration = Duration::from_secs(24 * 3600);

/// The catalog from this computer when it's from today, else from osu-pps. A copy of any age beats
/// none when osu-pps can't be reached.
pub fn read(mode: u8, cache: &Path) -> Result<MapData> {
    let name = MODES.get(mode as usize).ok_or_else(|| Error::known("pp-catalog", "Unknown osu! ruleset."))?;
    let file = |kind: &str| cache.join(format!("{name}-{kind}.csv"));
    let kept = || -> Option<MapData> { Some(MapData { diffs: std::fs::read_to_string(file("diffs")).ok()?, sets: std::fs::read_to_string(file("mapsets")).ok()? }) };
    // the sets are written last: when they're there, both are
    let fresh = std::fs::metadata(file("mapsets")).and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|age| age < FRESH));
    if fresh {
        if let Some(data) = kept() {
            return Ok(data);
        }
    }
    match fetch(mode) {
        Ok(data) => {
            let write = || -> std::io::Result<()> {
                std::fs::create_dir_all(cache)?;
                for (kind, text) in [("diffs", &data.diffs), ("mapsets", &data.sets)] {
                    let part = cache.join(format!("{name}-{kind}.part"));
                    std::fs::write(&part, text)?;
                    std::fs::rename(&part, file(kind))?;
                }
                Ok(())
            };
            if let Err(e) = write() {
                eprintln!("[pp-catalog] {e}");
            }
            Ok(data)
        }
        Err(e) => kept().ok_or(e),
    }
}

fn fetch(mode: u8) -> Result<MapData> {
    let mode = MODES
        .get(mode as usize)
        .ok_or_else(|| Error::known("pp-catalog", "Unknown osu! ruleset."))?;
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .user_agent("osu!mate (https://github.com/ApxjGod/osu-mate)")
        .timeout_global(Some(Duration::from_secs(30)))
        .https_only(true)
        .max_redirects(4)
        .http_status_as_error(false)
        .build()
        .into();
    let fetch_csv = |kind: &str| -> Result<String> {
        let url = format!("https://data.osu-pps.com/maps/{mode}/{kind}.csv");
        let mut response = agent
            .get(&url)
            .call()
            .map_err(|e| Error::known("pp-catalog", e.to_string()))?;
        if response.status() != 200 {
            return Err(Error::known(
                "pp-catalog",
                format!("osu-pps returned HTTP {} for {kind} data.", response.status()),
            ));
        }
        response
            .body_mut()
            .with_config()
            .limit(32 * 1024 * 1024)
            .read_to_string()
            .map_err(|e| Error::known("pp-catalog", e.to_string()))
    };
    Ok(MapData {
        diffs: fetch_csv("diffs")?,
        sets: fetch_csv("mapsets")?,
    })
}

#[cfg(test)]
mod tests {
    use super::{read, MODES};

    #[test]
    fn todays_copy_is_used_without_asking_again() {
        let dir = std::env::temp_dir().join(format!("osumate-catalog-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("osu-diffs.csv"), "d").unwrap();
        std::fs::write(dir.join("osu-mapsets.csv"), "s").unwrap();
        let data = read(0, &dir).unwrap();
        assert_eq!((data.diffs.as_str(), data.sets.as_str()), ("d", "s"));
        assert!(read(9, &dir).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn osu_pps_ruleset_paths_match_the_public_catalog() {
        assert_eq!(MODES, ["osu", "taiko", "fruits", "mania"]);
    }
}
