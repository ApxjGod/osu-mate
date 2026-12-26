//! A community skin's pieces for trying it on the playfield, without downloading the skin.
//!
//! osuskins.org keeps a small bundle per rendered skin: `manifest.json` (its osu! sprites, a few hit
//! sounds and the skin.ini values that matter) beside the files. They're fetched once into
//! `<cache>/skin-previews/<slug>/` and served as `osumate://localhost/skin-preview/<slug>/<file>`,
//! so canvases can draw them. The manifest is written last: a folder with one is complete.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{Error, Result};
use crate::skin_catalog;

const BUNDLES: &str = "https://cdn.osuskins.org/data/bundles";
const MANIFEST: &str = "manifest.json";
const MAX_FILE: u64 = 6 * 1024 * 1024;
const MAX_FILES: usize = 400;
/// skins kept in the cache
const KEEP: usize = 60;
const WORKERS: usize = 6;

#[derive(Deserialize)]
struct Sprite {
    f: String,
    #[serde(default)]
    hd: bool,
}

#[derive(Deserialize)]
struct Manifest {
    #[serde(default)]
    sprites: BTreeMap<String, Sprite>,
    #[serde(default)]
    sounds: BTreeMap<String, String>,
    #[serde(default)]
    ini: Value,
}

#[derive(Serialize)]
pub struct Preview {
    /// `[name as in a skin ("hitcircle@2x.png"), file to ask for]`
    files: Vec<(String, String)>,
    ini: Value,
}

fn slug_ok(slug: &str) -> bool {
    !slug.is_empty() && slug.len() <= 160 && slug.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn extension(name: &str) -> Option<&str> {
    let (stem, ext) = name.rsplit_once('.')?;
    (!stem.is_empty() && ["png", "jpg", "webp", "wav", "mp3", "ogg"].contains(&ext)).then_some(ext)
}

fn name_ok(name: &str) -> bool {
    name.len() <= 100
        && !name.starts_with('.')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b'@'))
        && extension(name).is_some()
}

fn root(cache_dir: &Path) -> PathBuf {
    cache_dir.join("skin-previews")
}

/// A fetched piece's path, or `None` for names that could leave the folder.
pub fn file(cache_dir: &Path, slug: &str, name: &str) -> Option<PathBuf> {
    (slug_ok(slug) && name_ok(name)).then(|| root(cache_dir).join(slug).join(name))
}

fn no_preview() -> Error {
    Error::known("skin-preview", "This skin has no playable preview.")
}

fn parse(json: &[u8]) -> Result<Preview> {
    let m: Manifest = serde_json::from_slice(json).map_err(|_| no_preview())?;
    let sprites = m.sprites.into_iter().map(|(name, s)| (if s.hd { format!("{name}@2x") } else { name }, s.f));
    let mut files: Vec<(String, String)> = sprites
        .chain(m.sounds)
        .filter(|(_, f)| name_ok(f))
        .filter_map(|(name, f)| Some((format!("{name}.{}", extension(&f)?), f)))
        .collect();
    files.truncate(MAX_FILES);
    if !files.iter().any(|(n, _)| n.starts_with("hitcircle")) {
        return Err(no_preview());
    }
    Ok(Preview { files, ini: m.ini })
}

/// `None` when the site doesn't have it.
fn download(agent: &ureq::Agent, url: &str) -> Result<Option<Vec<u8>>> {
    let net = |e: ureq::Error| Error::known("skin-preview-net", e.to_string());
    let mut res = agent.get(url).call().map_err(net)?;
    match res.status().as_u16() {
        200 => Ok(Some(res.body_mut().with_config().limit(MAX_FILE).read_to_vec().map_err(net)?)),
        404 | 410 => Ok(None),
        s => Err(Error::known("skin-preview-net", format!("osuskins.org returned HTTP {s}"))),
    }
}

pub fn get(cache_dir: &Path, slug: &str) -> Result<Preview> {
    if !slug_ok(slug) {
        return Err(no_preview());
    }
    let dir = root(cache_dir).join(slug);
    if let Ok(json) = std::fs::read(dir.join(MANIFEST)) {
        return parse(&json);
    }
    let agent = skin_catalog::agent();
    let json = download(&agent, &format!("{BUNDLES}/{slug}/{MANIFEST}"))?.ok_or_else(no_preview)?;
    let preview = parse(&json)?;
    std::fs::create_dir_all(&dir)?;

    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..WORKERS)
            .map(|_| {
                scope.spawn(|| -> Result<()> {
                    while let Some((_, name)) = preview.files.get(next.fetch_add(1, Ordering::Relaxed)) {
                        // a piece the site lost: the playfield falls back to lazer's own
                        if let Some(bytes) = download(&agent, &format!("{BUNDLES}/{slug}/{name}"))? {
                            std::fs::write(dir.join(name), bytes)?;
                        }
                    }
                    Ok(())
                })
            })
            .collect();
        workers.into_iter().try_for_each(|w| w.join().unwrap_or_else(|_| Err(no_preview())))
    })?;
    std::fs::write(dir.join(MANIFEST), &json)?;
    prune(cache_dir);
    Ok(preview)
}

/// Drops the skins fetched longest ago.
fn prune(cache_dir: &Path) {
    let Ok(entries) = std::fs::read_dir(root(cache_dir)) else { return };
    let mut dirs: Vec<_> = entries.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, dir) in dirs.into_iter().skip(KEEP) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_names_become_skin_names() {
        let p = parse(br#"{"sprites":{"hitcircle":{"f":"hitcircle.png","w":128.0,"hd":true},"cursor":{"f":"cursor.png"},"bad":{"f":"../x.png"}},"sounds":{"soft-hitclap":"soft-hitclap.wav"},"ini":{"combo":[[1,2,3]]}}"#).unwrap();
        let names: Vec<&str> = p.files.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["cursor.png", "hitcircle@2x.png", "soft-hitclap.wav"]);
        assert_eq!(p.ini["combo"][0][2], 3);
    }

    #[test]
    fn a_manifest_without_circles_is_no_preview() {
        assert!(parse(b"{}").is_err());
        assert!(parse(b"<html>").is_err());
    }

    #[test]
    fn paths_stay_inside() {
        let c = Path::new("C");
        assert!(file(c, "paper-moon", "hit300@2x.png").is_some());
        assert!(file(c, "..", "a.png").is_none());
        assert!(file(c, "a/b", "a.png").is_none());
        assert!(file(c, "a", "../a.png").is_none());
        assert!(file(c, "a", "manifest.json").is_none());
        assert!(file(c, "a", ".png").is_none());
    }
}
