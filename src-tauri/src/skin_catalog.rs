//! Small, attributed index of community skins from osuskins.org. The skin preview is shown here;
//! skin_download.rs gets the skin itself from where its page there links to.
//!
//! The home page names the current index file in its search box (`data-index="/….json"`; the file
//! name changes with every site build). The index is a JSON array of positional rows:
//! `[slug, title, author, author slug, preview, uses, modes, kind, original title, rendered, …]`,
//! where an empty string or a zero stands for "unknown".
use serde::Serialize;
use serde_json::Value;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use crate::error::{Error, Result};

const SITE: &str = "https://osuskins.org";

#[derive(Clone)]
struct SourceSkin {
    slug: String,
    name: String,
    creator: Option<String>,
    preview: Option<String>,
    uses: Option<u64>,
    modes: Vec<String>,
    /// The site has the skin's own pieces for a preview (skin_preview.rs)
    playable: bool,
    /// The title as first posted, when the site shows a tidied one. Only searched.
    original_name: Option<String>,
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
    pub playable: bool,
}

fn format_changed() -> Error {
    Error::known("skin-catalog", "The skin catalog format changed.")
}

pub fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .user_agent("osu!mate skin browser (https://github.com/ApxjGod/osu-mate)")
        .timeout_global(Some(Duration::from_secs(20)))
        .https_only(true)
        .max_redirects(4)
        .http_status_as_error(false)
        .build()
        .into()
}

fn fetch(agent: &ureq::Agent, url: &str) -> Result<String> {
    let mut response = agent
        .get(url)
        .call()
        .map_err(|e| Error::known("skin-catalog", e.to_string()))?;
    if response.status() != 200 {
        return Err(Error::known(
            "skin-catalog",
            format!("osuskins.org returned HTTP {}", response.status()),
        ));
    }
    response
        .body_mut()
        .with_config()
        .limit(8 * 1024 * 1024)
        .read_to_string()
        .map_err(|e| Error::known("skin-catalog", e.to_string()))
}

/// The index file named by the home page. Only a path on the site itself is accepted.
fn index_url(html: &str) -> Result<String> {
    html.split_once("data-index=\"")
        .and_then(|(_, tail)| tail.split_once('"'))
        .map(|(path, _)| path)
        .filter(|path| path.starts_with('/') && !path.starts_with("//"))
        .map(|path| format!("{SITE}{path}"))
        .ok_or_else(format_changed)
}

fn parse_row(row: &[Value]) -> Option<SourceSkin> {
    let text = |i: usize| {
        row.get(i)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    Some(SourceSkin {
        slug: text(0)?,
        name: text(1)?,
        creator: text(2),
        preview: text(4).filter(|url| url.starts_with("https://")),
        uses: row.get(5).and_then(Value::as_u64).filter(|n| *n > 0),
        modes: row
            .get(6)?
            .as_array()?
            .iter()
            .map(|m| m.as_str().map(str::to_owned))
            .collect::<Option<_>>()?,
        playable: row.get(9).and_then(Value::as_bool).unwrap_or(false),
        original_name: text(8),
    })
}

fn parse_index(json: &str) -> Result<Vec<SourceSkin>> {
    let rows: Vec<Vec<Value>> = serde_json::from_str(json).map_err(|_| format_changed())?;
    let skins: Option<Vec<_>> = rows.iter().map(|row| parse_row(row)).collect();
    skins
        .filter(|skins| !skins.is_empty())
        .ok_or_else(format_changed)
}

fn filter(rows: &[SourceSkin], query: &str, mode: Option<&str>) -> Vec<Skin> {
    let query = query.trim().to_lowercase();
    rows.iter()
        .filter(|s| {
            (query.is_empty()
                || format!(
                    "{} {} {}",
                    s.name,
                    s.creator.as_deref().unwrap_or(""),
                    s.original_name.as_deref().unwrap_or("")
                )
                .to_lowercase()
                .contains(&query))
                && mode.map_or(true, |m| s.modes.iter().any(|x| x.eq_ignore_ascii_case(m)))
        })
        .cloned()
        .map(|s| Skin {
            slug: s.slug,
            name: s.name,
            creator: s.creator.unwrap_or_else(|| "Unknown creator".to_owned()),
            preview: s.preview,
            uses: s.uses,
            modes: s.modes,
            playable: s.playable,
        })
        .collect()
}

pub fn search(query: &str, mode: Option<&str>) -> Result<Vec<Skin>> {
    let cache = CATALOG.get_or_init(|| Mutex::new(None));
    let mut cached = cache.lock().unwrap_or_else(|e| e.into_inner());
    if cached.is_none() {
        let agent = agent();
        let index = index_url(&fetch(&agent, SITE)?)?;
        *cached = Some(parse_index(&fetch(&agent, &index)?)?);
    }
    Ok(filter(cached.as_deref().unwrap_or_default(), query, mode))
}

#[cfg(test)]
mod tests {
    use super::*;

    const INDEX: &str = r#"[
        ["paper-moon","Paper Moon","Example Maker","example-maker","https://cdn.osuskins.org/data/renders/paper-moon.png",1200,["standard","taiko"],"","[STD] Paper Moon v2",true,true],
        ["plain-keys","Plain Keys","","","",0,["mania"],"wip","",false,true],
        ["no-modes","No Modes","Someone","someone","",0,[],"remix","",false,false,"a later column"]
    ]"#;

    fn slugs(query: &str, mode: Option<&str>) -> Vec<String> {
        let rows = parse_index(INDEX).unwrap();
        filter(&rows, query, mode)
            .into_iter()
            .map(|s| s.slug)
            .collect()
    }

    #[test]
    fn index_rows_become_skins_with_unknown_values_left_out() {
        let skins = filter(&parse_index(INDEX).unwrap(), "", None);
        assert_eq!(skins.len(), 3);

        assert_eq!(skins[0].slug, "paper-moon");
        assert_eq!(skins[0].name, "Paper Moon");
        assert_eq!(skins[0].creator, "Example Maker");
        assert_eq!(
            skins[0].preview.as_deref(),
            Some("https://cdn.osuskins.org/data/renders/paper-moon.png")
        );
        assert_eq!(skins[0].uses, Some(1200));
        assert_eq!(skins[0].modes, ["standard", "taiko"]);
        assert!(skins[0].playable);
        assert!(!skins[1].playable);

        assert_eq!(skins[1].creator, "Unknown creator");
        assert!(skins[1].preview.is_none());
        assert!(skins[1].uses.is_none());
    }

    #[test]
    fn search_and_ruleset_filter_the_index() {
        assert_eq!(slugs(" paper ", None), ["paper-moon"]);
        assert_eq!(slugs("example maker", None), ["paper-moon"]);
        assert_eq!(slugs("[std]", None), ["paper-moon"]);
        assert_eq!(slugs("", Some("mania")), ["plain-keys"]);
        assert!(slugs("paper", Some("mania")).is_empty());
    }

    #[test]
    fn index_file_is_read_from_the_search_box() {
        let html = r#"<input type="search" id="q" data-index="/ab1/skin-catalogue.0123.json" data-total="3">"#;
        assert_eq!(
            index_url(html).unwrap(),
            "https://osuskins.org/ab1/skin-catalogue.0123.json"
        );
    }

    #[test]
    fn unknown_formats_give_a_clear_error() {
        for html in [
            "<html></html>",
            r#"<input data-index="//example.com/x.json">"#,
            r#"<input data-index="https://example.com/x.json">"#,
        ] {
            let error = index_url(html).err().unwrap();
            assert!(error.to_string().contains("format changed"));
        }
        for json in ["<html>", "{}", "[]", r#"[{"slug":"a"}]"#, r#"[["a","A"]]"#] {
            let error = parse_index(json).err().unwrap();
            assert!(error.to_string().contains("format changed"));
        }
    }
}
