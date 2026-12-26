//! Getting a community skin: its .osk from where its page on osuskins.org says it is, checked and
//! then handed to osu! or kept as a file.
//!
//! Only links straight to an .osk on a few known file hosts are followed. Anything else (MediaFire,
//! Google Drive, …) needs a person in a browser: the app opens the skin's page for those.

use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::error::{Error, Result};
use crate::skin_catalog;

/// hosts that answer a link to an .osk with the file itself
const HOSTS: [&str; 6] = ["dl.issou.best", "files.catbox.moe", "puu.sh", "osuskins.org", "cdn.osuskins.org", "www.dropbox.com"];
const MAX: u64 = 600 * 1024 * 1024;
/// a file osu! was given is gone by then (it deletes what it imported), or never taken
const STALE: Duration = Duration::from_secs(24 * 60 * 60);

fn failed(why: impl std::fmt::Display) -> Error {
    Error::known("skin-download", why.to_string())
}

/// The direct downloads on a skin's page, dead ones left out.
fn links_in(html: &str) -> Vec<String> {
    html.split("<div class=\"dl\">")
        .skip(1)
        .filter_map(|part| {
            let entry = part.split("</div>").next()?;
            let href = entry.split_once("href=\"")?.1.split_once('"')?.0;
            (!entry.contains("badge dead")).then(|| direct(&href.replace("&amp;", "&")))?
        })
        .collect()
}

/// The link as it's downloaded, over https; None when it isn't one straight to an .osk.
fn direct(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))?;
    let (host, path) = rest.split_once('/')?;
    let host = host.to_ascii_lowercase();
    let file = path.split(['?', '#']).next()?;
    if !HOSTS.contains(&host.as_str()) || !file.to_ascii_lowercase().ends_with(".osk") || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    if host == "www.dropbox.com" {
        // dl=0 is a page about the file, dl=1 the file
        let keep: Vec<&str> = path.split_once('?').map_or("", |(_, q)| q).split('&').filter(|kv| !kv.is_empty() && !kv.starts_with("dl=")).collect();
        let query = keep.into_iter().chain(["dl=1"]).collect::<Vec<_>>().join("&");
        return Some(format!("https://{host}/{file}?{query}"));
    }
    Some(format!("https://{host}/{path}"))
}

/// A name every file system takes.
pub fn file_name(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c }).collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    let clean: String = clean.trim_matches(|c| c == '.' || c == ' ').chars().take(100).collect();
    let clean = clean.trim_end_matches(|c| c == '.' || c == ' ');
    if clean.is_empty() { "skin".into() } else { clean.into() }
}

/// Whether it's an archive with a skin in it (not a host's "file not found" page).
fn is_skin(file: impl Read + Seek) -> bool {
    let Ok(zip) = zip::ZipArchive::new(file) else { return false };
    let found = zip.file_names().any(|n| {
        let Ok(n) = n else { return false };
        let n = n.to_ascii_lowercase();
        n.ends_with("skin.ini") || n.ends_with(".png")
    });
    found
}

/// The folder for files on their way to osu!, without the ones left from before.
pub fn waiting(cache_dir: &Path) -> Result<PathBuf> {
    let dir = cache_dir.join("skins-for-osu");
    std::fs::create_dir_all(&dir)?;
    for e in std::fs::read_dir(&dir)?.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|d| d > STALE));
        if old {
            let _ = std::fs::remove_file(e.path());
        }
    }
    Ok(dir)
}

/// `dir/name.osk`, or "name (2).osk" and so on when that's taken.
pub fn free(dir: &Path, name: &str) -> PathBuf {
    let name = file_name(name);
    let first = dir.join(format!("{name}.osk"));
    if !first.exists() {
        return first;
    }
    (2..).map(|n| dir.join(format!("{name} ({n}).osk"))).find(|p| !p.exists()).unwrap_or(first)
}

/// Where a skin can be had directly, as its page says.
pub fn links(slug: &str) -> Result<Vec<String>> {
    if slug.is_empty() || slug.len() > 160 || !slug.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
        return Err(failed("This skin's page wasn't found."));
    }
    let mut page = skin_catalog::agent().get(format!("https://osuskins.org/skin/{slug}")).call().map_err(failed)?;
    if page.status() != 200 {
        return Err(failed(format!("osuskins.org returned HTTP {}", page.status().as_u16())));
    }
    let html = page.body_mut().with_config().limit(4 * 1024 * 1024).read_to_string().map_err(failed)?;
    Ok(links_in(&html))
}

pub fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .user_agent("osu!mate skin browser (https://github.com/ApxjGod/osu-mate)")
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_global(Some(Duration::from_secs(15 * 60)))
        .https_only(true)
        .max_redirects(5)
        .http_status_as_error(false)
        .build()
        .into()
}

/// Downloads the skin into `dir`. None: its page has no direct link, or none that still works.
pub fn get(slug: &str, name: &str, dir: &Path, progress: &dyn Fn(u64, u64)) -> Result<Option<PathBuf>> {
    let links = links(slug)?;
    let agent = agent();
    std::fs::create_dir_all(dir)?;
    let part = dir.join(format!("{slug}.part"));
    for url in links {
        let ok = download(&agent, &url, &part, progress).unwrap_or(false);
        if ok && std::fs::File::open(&part).is_ok_and(is_skin) {
            let to = free(dir, name);
            std::fs::rename(&part, &to)?;
            return Ok(Some(to));
        }
        let _ = std::fs::remove_file(&part);
    }
    Ok(None)
}

fn download(agent: &ureq::Agent, url: &str, to: &Path, progress: &dyn Fn(u64, u64)) -> Result<bool> {
    let mut res = agent.get(url).call().map_err(failed)?;
    if res.status() != 200 {
        return Ok(false);
    }
    let total = res.body().content_length().unwrap_or(0);
    if total > MAX {
        return Ok(false);
    }
    let mut from = res.body_mut().with_config().limit(MAX).reader();
    let mut file = std::fs::File::create(to)?;
    let (mut buf, mut done, mut told) = (vec![0u8; 128 * 1024], 0u64, 0u64);
    loop {
        let n = from.read(&mut buf)?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n])?;
        done += n as u64;
        if done - told > 256 * 1024 {
            told = done;
            progress(done, total);
        }
    }
    file.flush()?;
    Ok(total == 0 || done == total)
}

/// Copies an .osk the user picked to where osu! may take (and delete) it.
pub fn copy_in(picked: &Path, dir: &Path) -> Result<PathBuf> {
    if !std::fs::File::open(picked).is_ok_and(is_skin) {
        return Err(failed("That file isn't an osu! skin."));
    }
    let to = free(dir, &picked.file_stem().unwrap_or_default().to_string_lossy());
    std::fs::copy(picked, &to)?;
    Ok(to)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_direct_links_that_still_work() {
        let html = r#"<h2>Download</h2> <div class="dl"><a href="https://dl.issou.best/ordr/skins/A.osk" rel="x">a</a><span class="badge ok">link works</span></div><div class="dl"><a href="https://puu.sh/x.osk">b</a><span class="badge dead">dead link</span></div><div class="dl"><a href="http://puu.sh/a/b.osk">c</a></div><div class="dl"><span>no link</span></div><div class="dl"><a href="https://www.mediafire.com/file/1/a.osk/file">d</a></div><div class="dl"><a href="https://www.dropbox.com/s/1/a.osk?rlkey=2&amp;dl=0">e</a></div>"#;
        assert_eq!(links_in(html), ["https://dl.issou.best/ordr/skins/A.osk", "https://puu.sh/a/b.osk", "https://www.dropbox.com/s/1/a.osk?rlkey=2&dl=1"]);
        assert_eq!(direct("https://dl.issou.best.evil.example/a.osk"), None);
        assert_eq!(direct("https://dl.issou.best/a.exe"), None);
        assert_eq!(direct("https://dl.issou.best/a.exe?x=.osk"), None);
        assert_eq!(direct("file:///a.osk"), None);
    }

    #[test]
    fn names_are_safe() {
        assert_eq!(file_name("a/b: \"c\"?"), "a b c");
        assert_eq!(file_name("..\\..\\x"), "x");
        assert_eq!(file_name(" . "), "skin");
    }

    #[test]
    fn a_page_is_no_skin() {
        assert!(!is_skin(std::io::Cursor::new(b"<html>not found</html>".to_vec())));
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file("Sub/skin.ini", zip::write::SimpleFileOptions::default()).unwrap();
        assert!(is_skin(zip.finish().unwrap()));
    }

    /// `cargo test real_skin -- --ignored --nocapture`
    #[test]
    #[ignore = "downloads a skin"]
    fn real_skin() {
        let dir = std::env::temp_dir().join("osumate-skin-test");
        let got = get("danser-default-skin-redd-glass", "Danser: default", &dir, &|d, t| println!("{d}/{t}")).unwrap().unwrap();
        println!("{} {}", got.display(), std::fs::metadata(&got).unwrap().len());
        assert!(got.ends_with("Danser default.osk"));
        assert!(get("one-piece-skin-std-hd", "x", &dir, &|_, _| ()).unwrap().is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
