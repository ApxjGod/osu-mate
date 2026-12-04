//! osu-pps map catalog. Its R2 bucket grants CORS to osu-pps.com only, so the
//! desktop app retrieves these public CSVs through its native HTTP client.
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

pub fn fetch(mode: u8) -> Result<MapData> {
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
    use super::MODES;

    #[test]
    fn osu_pps_ruleset_paths_match_the_public_catalog() {
        assert_eq!(MODES, ["osu", "taiko", "fruits", "mania"]);
    }
}
