//! Read a public osu!Collector collection. The app downloads beatmap sets itself through its
//! existing mirror importer; osu!Collector's paid desktop app isn't needed for that.
use serde::{Deserialize, Serialize};
use std::time::Duration;

use crate::downloads::USER_AGENT;
use crate::error::{Error, Result};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiCollection {
    id: u32,
    name: String,
    description: Option<String>,
    uploader: Uploader,
    beatmap_count: u32,
    favourites: u32,
    beatmapsets: Vec<ApiSet>,
}

#[derive(Debug, Deserialize)]
struct Uploader { username: String }

#[derive(Debug, Deserialize)]
struct ApiSet { id: u32, beatmaps: Vec<ApiMap> }

#[derive(Debug, Deserialize)]
struct ApiMap { id: u32 }

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: u32,
    pub name: String,
    pub description: Option<String>,
    pub uploader: String,
    pub beatmap_count: u32,
    pub favourites: u32,
    pub set_ids: Vec<u32>,
    pub beatmap_ids: Vec<u32>,
}

pub fn fetch(id: u32) -> Result<Collection> {
    crate::online::ensure()?;
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .user_agent(USER_AGENT)
        .timeout_global(Some(Duration::from_secs(20)))
        .https_only(cfg!(not(test)))
        .max_redirects(4)
        .http_status_as_error(false)
        .build()
        .into();
    let mut res = agent.get(&format!("https://osucollector.com/api/collections/{id}/")).call()
        .map_err(|e| Error::known("collector-network", format!("Couldn't reach osu!Collector: {e}")))?;
    if res.status().as_u16() == 404 {
        return Err(Error::known("collector-missing", "That osu!Collector collection wasn't found."));
    }
    if res.status().as_u16() != 200 {
        return Err(Error::known("collector-network", format!("osu!Collector returned HTTP {}.", res.status().as_u16())));
    }
    let body = res.body_mut().with_config().limit(8 * 1024 * 1024).read_to_string()
        .map_err(|e| Error::known("collector-response", format!("Couldn't read the osu!Collector response: {e}")))?;
    let raw: ApiCollection = serde_json::from_str(&body)
        .map_err(|e| Error::known("collector-response", format!("osu!Collector returned an unexpected response: {e}")))?;
    let mut set_ids = Vec::new();
    let mut beatmap_ids = Vec::new();
    for set in raw.beatmapsets {
        if !set_ids.contains(&set.id) { set_ids.push(set.id); }
        for map in set.beatmaps { if !beatmap_ids.contains(&map.id) { beatmap_ids.push(map.id); } }
    }
    Ok(Collection { id: raw.id, name: raw.name, description: raw.description, uploader: raw.uploader.username,
        beatmap_count: raw.beatmap_count, favourites: raw.favourites, set_ids, beatmap_ids })
}
