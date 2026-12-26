//! Community skins of three sites, in one list.
//!
//! - osuskins.org: the home page names the current index file in its search box (`data-index="/….json"`; the name
//!   changes with every site build). It's an array of positional rows: `[slug, title, author, author slug, preview,
//!   uses, modes, kind, original title, rendered, …]`, where an empty string or a zero stands for "unknown".
//! - the Skinship Compendium: `search.json`, with styles and screens. Its skins are downloaded from osu!'s forum. One
//!   that osuskins.org has too, by the same creator, is shown once, as osuskins.org's with what the Compendium knows.
//! - osuskins.net: only its search pages. It asks not to automate downloads, so its skins open there.
//!
//! A slug from another site than osuskins.org starts with that site's name and a slash.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::error::{Error, Result};
use crate::skin_labels::{good_for, ratios, words, EVERY};

const ORG: &str = "osuskins.org";
const COMPENDIUM: &str = "compendium.skinship.xyz";
const NET: &str = "osuskins.net";
/// how long a site that didn't answer is left alone
const REST: Duration = Duration::from_secs(60);
/// osuskins.net's pages have this many
const NET_PAGE: usize = 29;
const NET_PAGES: usize = 60;

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skin {
    pub slug: String,
    pub name: String,
    pub creator: String,
    pub preview: Option<String>,
    /// replays o!rdr made with it, says osuskins.org
    pub uses: Option<u64>,
    /// from osuskins.net
    pub downloads: Option<u64>,
    pub modes: Vec<String>,
    /// osuskins.org has the skin's own pieces for a preview (skin_preview.rs)
    pub playable: bool,
    /// "anime", "minimalistic", "game", "eyecandy", …
    pub styles: Vec<String>,
    /// "16:9", …, or "all"
    pub ratios: Vec<String>,
    pub good: Vec<&'static str>,
    /// when it came out, "2026-12-04"
    pub released: Option<String>,
    /// what's searched
    #[serde(skip)]
    text: String,
}

/// What to look for. Whatever is empty doesn't matter.
#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct Wanted {
    query: String,
    mode: String,
    site: String,
    style: String,
    ratio: String,
    good: String,
    newest: bool,
}

#[derive(Serialize)]
pub struct Found {
    skins: Vec<Skin>,
    /// sites that didn't answer
    missing: Vec<&'static str>,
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

fn fetch(agent: &ureq::Agent, site: &str, path: &str) -> Result<String> {
    let mut response = agent
        .get(format!("https://{site}{path}"))
        .call()
        .map_err(|e| Error::known("skin-catalog", e.to_string()))?;
    if response.status() != 200 {
        return Err(Error::known("skin-catalog", format!("{site} returned HTTP {}", response.status().as_u16())));
    }
    response
        .body_mut()
        .with_config()
        .limit(8 * 1024 * 1024)
        .read_to_string()
        .map_err(|e| Error::known("skin-catalog", e.to_string()))
}

// ── osuskins.org ──

/// The index file named by the home page. Only a path on the site itself is accepted.
fn index_path(html: &str) -> Result<&str> {
    html.split_once("data-index=\"")
        .and_then(|(_, tail)| tail.split_once('"'))
        .map(|(path, _)| path)
        .filter(|path| path.starts_with('/') && !path.starts_with("//"))
        .ok_or_else(format_changed)
}

fn parse_row(row: &[Value]) -> Option<Skin> {
    let text = |i: usize| row.get(i).and_then(Value::as_str).filter(|s| !s.is_empty());
    let name = text(1)?;
    // the title as first posted, when the site shows a tidied one
    let title = format!("{name} {}", text(8).unwrap_or_default());
    let mut good = good_for(name, &[]);
    good.extend(good_for(text(8).unwrap_or_default(), &[]).into_iter().filter(|g| !good_for(name, &[]).contains(g)));
    Some(Skin {
        slug: text(0)?.into(),
        name: name.into(),
        creator: text(2).unwrap_or("Unknown creator").into(),
        preview: text(4).filter(|url| url.starts_with("https://")).map(Into::into),
        uses: row.get(5).and_then(Value::as_u64).filter(|n| *n > 0),
        modes: row.get(6)?.as_array()?.iter().map(|m| m.as_str().map(Into::into)).collect::<Option<_>>()?,
        playable: row.get(9).and_then(Value::as_bool).unwrap_or(false),
        ratios: ratios(&title),
        good,
        text: format!("{title} {}", text(2).unwrap_or_default()).to_lowercase(),
        ..Skin::default()
    })
}

fn parse_index(json: &str) -> Result<Vec<Skin>> {
    let rows: Vec<Vec<Value>> = serde_json::from_str(json).map_err(|_| format_changed())?;
    let skins: Option<Vec<_>> = rows.iter().map(|row| parse_row(row)).collect();
    skins.filter(|skins| !skins.is_empty()).ok_or_else(format_changed)
}

fn read_org() -> Result<Vec<Skin>> {
    let agent = agent();
    let home = fetch(&agent, ORG, "/")?;
    parse_index(&fetch(&agent, ORG, index_path(&home)?)?)
}

// ── the Compendium ──

#[derive(Deserialize)]
struct Entry {
    skin_name: String,
    url: String,
    forum_thread_id: u64,
    date_released: Option<String>,
    author: Option<Vec<String>>,
    game_modes: Option<Vec<String>>,
    ratios: Option<Vec<String>>,
    tags: Option<Vec<String>>,
    categories: Option<Vec<String>>,
}

struct Compendium {
    skins: Vec<Skin>,
    /// [style, words that only skins of it have], to know it in other titles
    marks: Vec<(&'static str, HashSet<String>)>,
}

/// Tags that say nothing about a title they're in.
const VAGUE: [&str; 9] = ["default", "lazer", "non weeb", "arcade", "ch en", "saint cecilia", "persona", "vtuber", "game"];

fn parse_compendium(json: &str) -> Result<Compendium> {
    let entries: Vec<Entry> = serde_json::from_str(json).map_err(|_| format_changed())?;
    if entries.is_empty() {
        return Err(format_changed());
    }
    let marks = ["anime", "game"].map(|style| {
        // of each tag: how many skins have it, and how many of those are of this style
        let mut seen: HashMap<String, (u32, u32)> = HashMap::new();
        for entry in &entries {
            let is = entry.categories.iter().flatten().any(|c| c == style);
            for tag in entry.tags.iter().flatten() {
                let count = seen.entry(words(tag).trim().to_owned()).or_default();
                count.0 += 1;
                count.1 += u32::from(is);
            }
        }
        let sure = |(tag, (all, of)): &(String, (u32, u32))| {
            all == of && !VAGUE.contains(&&**tag) && (tag.contains(' ') && tag.len() >= 7 || tag.len() >= 6 && *all > 1)
        };
        (style, seen.into_iter().filter(sure).map(|(tag, _)| tag).collect())
    });
    let skin = |entry: Entry| {
        let tags = entry.tags.unwrap_or_default();
        let creator = entry.author.unwrap_or_default().join(", ");
        Skin {
            text: format!("{} {creator} {}", entry.skin_name, tags.join(" ").replace('_', " ")).to_lowercase(),
            good: good_for(&entry.skin_name, &tags),
            slug: format!("{COMPENDIUM}{}", entry.url),
            preview: Some(format!("https://{COMPENDIUM}/assets/img/covers/{}.webp", entry.forum_thread_id)),
            name: entry.skin_name,
            creator: if creator.is_empty() { "Unknown creator".into() } else { creator },
            modes: entry.game_modes.unwrap_or_default(),
            styles: entry.categories.unwrap_or_default(),
            ratios: entry.ratios.unwrap_or_default(),
            released: entry.date_released.and_then(|date| date.get(..10).map(Into::into)),
            ..Skin::default()
        }
    };
    let fits = |url: &str| url.starts_with('/') && url.bytes().all(|b| b.is_ascii_alphanumeric() || b"/-_".contains(&b));
    Ok(Compendium { skins: entries.into_iter().filter(|e| fits(&e.url)).map(skin).collect(), marks: marks.into() })
}

impl Compendium {
    /// Gives a skin the styles its title shows.
    fn style(&self, skin: &mut Skin) {
        let text = words(&skin.text);
        let parts: Vec<&str> = text.split_whitespace().collect();
        let mut is = |style: &str| {
            if !skin.styles.iter().any(|s| s == style) {
                skin.styles.push(style.into());
            }
        };
        for (style, marks) in &self.marks {
            // no series has a longer name than this
            if (1..=7).any(|n| parts.windows(n).any(|some| marks.contains(&some.join(" ")))) {
                is(style);
            }
        }
        if parts.contains(&"anime") {
            is("anime");
        }
        if parts.iter().any(|word| word.starts_with("minimal")) {
            is("minimalistic");
        }
    }
}

/// A title without what's in brackets, only its letters and digits.
fn plain(name: &str) -> String {
    let mut deep = 0;
    let mut out = String::new();
    for c in name.chars() {
        match c {
            '[' | '(' => deep += 1,
            ']' | ')' => deep = (deep - 1).max(0),
            c if deep == 0 && c.is_alphanumeric() => out.extend(c.to_lowercase()),
            _ => {}
        }
    }
    out
}

/// Both in one, the most used first, then those with a date from the newest on, then the others.
fn merge(mut org: Vec<Skin>, compendium: Option<&Compendium>) -> Vec<Skin> {
    if let Some(compendium) = compendium {
        let mut by_name: HashMap<String, Vec<usize>> = HashMap::new();
        for (i, skin) in org.iter().enumerate() {
            by_name.entry(plain(&skin.name)).or_default().push(i);
        }
        let mut others = Vec::new();
        for skin in &compendium.skins {
            let name = plain(&skin.name);
            let same = by_name.get(&name).filter(|_| name.chars().count() > 2).and_then(|all| {
                all.iter().copied().find(|&i| {
                    let creator = org[i].creator.to_lowercase();
                    skin.creator.to_lowercase().split(", ").any(|one| !one.is_empty() && creator.contains(one))
                })
            });
            let Some(i) = same.filter(|&i| org[i].released.is_none()) else {
                others.push(skin.clone());
                continue;
            };
            let one = &mut org[i];
            one.styles = skin.styles.clone();
            if !skin.ratios.is_empty() {
                one.ratios = skin.ratios.clone();
            }
            one.good.extend(skin.good.iter().copied().filter(|g| !one.good.contains(g)).collect::<Vec<_>>());
            if one.preview.is_none() {
                one.preview = skin.preview.clone();
            }
            if one.modes.is_empty() {
                one.modes = skin.modes.clone();
            }
            one.released = skin.released.clone();
            one.text = format!("{} {}", one.text, skin.text);
        }
        for skin in &mut org {
            compendium.style(skin);
        }
        org.extend(others);
    }
    org.sort_by(|a, b| b.uses.cmp(&a.uses).then_with(|| b.released.cmp(&a.released)));
    org
}

// ── osuskins.net ──

fn unescaped(text: &str) -> String {
    text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&#x27;", "'").replace("&amp;", "&")
}

fn parse_net(html: &str, mode: &str) -> Vec<Skin> {
    let between = |text: &str, from: &str, to: &str| Some(text.split_once(from)?.1.split_once(to)?.0.to_owned());
    html.split("<a ")
        .filter_map(|link| {
            let link = link.split("</a>").next()?;
            let id = between(link, "href=\"/skin/", "\"")?;
            if id.is_empty() || id.len() > 24 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
                return None;
            }
            let title = link.split_once("<h2")?.1;
            let name = unescaped(between(title, ">", "</h2>")?.trim());
            Some(Skin {
                preview: Some(format!("https://cdn.{NET}/screenshots/thumbnails/{id}.webp")),
                slug: format!("{NET}/skin/{id}"),
                downloads: between(link, "title=\"", " downloads\"").and_then(|n| n.replace(',', "").parse().ok()),
                modes: if mode.is_empty() { Vec::new() } else { vec![mode.into()] },
                ratios: ratios(&name),
                good: good_for(&name, &[]),
                text: name.to_lowercase(),
                name,
                ..Skin::default()
            })
        })
        .collect()
}

/// All that its own search finds.
fn search_net(wanted: &Wanted) -> Result<Vec<Skin>> {
    static SEEN: Mutex<Option<HashMap<(String, String), Vec<Skin>>>> = Mutex::new(None);
    let key = (wanted.query.trim().to_lowercase(), wanted.mode.clone());
    if let Some(skins) = SEEN.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|seen| seen.get(&key)) {
        return Ok(skins.clone());
    }
    let agent = agent();
    let query = encoded(&key.0);
    let page = |n: usize| -> Result<Vec<Skin>> {
        let mode = if key.1.is_empty() { String::new() } else { format!("&mode={}", encoded(&key.1)) };
        Ok(parse_net(&fetch(&agent, NET, &format!("/?p={n}&q={query}{mode}"))?, &key.1))
    };
    let mut skins = page(1)?;
    if skins.is_empty() && key.0.is_empty() {
        return Err(format_changed());
    }
    let mut last = skins.len();
    let mut n = 2;
    while last >= NET_PAGE && n <= NET_PAGES {
        // a few at a time, the site is small
        let some: Vec<Result<Vec<Skin>>> = std::thread::scope(|scope| {
            let jobs: Vec<_> = (n..n + 3).map(|n| scope.spawn(move || page(n))).collect();
            jobs.into_iter().map(|job| job.join().unwrap_or_else(|_| Err(format_changed()))).collect()
        });
        for more in some {
            let more = more?;
            last = more.len();
            skins.extend(more);
        }
        n += 3;
    }
    let mut had = HashSet::new();
    skins.retain(|skin| had.insert(skin.slug.clone()));
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    let seen = seen.get_or_insert_with(HashMap::new);
    if seen.len() > 60 {
        seen.clear();
    }
    seen.insert(key, skins.clone());
    Ok(skins)
}

fn encoded(text: &str) -> String {
    text.bytes().map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// Adds osuskins.net's to the others. One that's there already stays as it is, as it can be installed from here, and
/// gets the number of downloads. That site doesn't say who made them, so names have to be the same, and only once.
fn join(skins: &mut Vec<Skin>, net: Vec<Skin>) {
    let whole = |name: &str| words(name).replace(' ', "");
    let mut full: HashMap<String, usize> = HashMap::new();
    let mut short: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, skin) in skins.iter().enumerate().filter(|(_, skin)| skin.uses.is_some()) {
        full.entry(whole(&skin.name)).or_insert(i);
        short.entry(plain(&skin.name)).or_default().push(i);
    }
    let mut often: HashMap<String, u32> = HashMap::new();
    for skin in &net {
        *often.entry(plain(&skin.name)).or_default() += 1;
    }
    for skin in net {
        let name = plain(&skin.name);
        let only = || short.get(&name).filter(|all| all.len() == 1 && often[&name] == 1 && name.chars().count() > 3).map(|all| all[0]);
        match full.get(&whole(&skin.name)).copied().or_else(only).filter(|&i| skins[i].downloads.is_none()) {
            Some(i) => skins[i].downloads = skin.downloads,
            None => skins.push(skin),
        }
    }
}

// ── all ──

#[derive(Default)]
struct Lists {
    org: Option<Vec<Skin>>,
    compendium: Option<Arc<Compendium>>,
    all: Option<Arc<Vec<Skin>>>,
    /// why the last try didn't get both, and when
    failed: Option<(Instant, Error)>,
}

/// osuskins.org's and the Compendium's, kept until the app closes.
fn lists() -> Result<(Arc<Vec<Skin>>, Option<Arc<Compendium>>, Vec<&'static str>)> {
    static LISTS: OnceLock<Mutex<Lists>> = OnceLock::new();
    let mut lists = LISTS.get_or_init(Mutex::default).lock().unwrap_or_else(|e| e.into_inner());
    let rested = lists.failed.as_ref().map_or(true, |(at, _)| at.elapsed() > REST || lists.all.is_none());
    if (lists.org.is_none() || lists.compendium.is_none()) && rested {
        let (no_org, no_compendium) = (lists.org.is_none(), lists.compendium.is_none());
        let (org, compendium) = std::thread::scope(|scope| {
            let compendium = no_compendium.then(|| scope.spawn(|| parse_compendium(&fetch(&agent(), COMPENDIUM, "/search.json")?)));
            let org = no_org.then(read_org);
            (org, compendium.map(|job| job.join().unwrap_or_else(|_| Err(format_changed()))))
        });
        lists.failed = None;
        match org {
            Some(Ok(org)) => lists.org = Some(org),
            Some(Err(e)) => lists.failed = Some((Instant::now(), e)),
            None => {}
        }
        match compendium {
            Some(Ok(compendium)) => lists.compendium = Some(Arc::new(compendium)),
            Some(Err(e)) => lists.failed = Some((Instant::now(), e)),
            None => {}
        }
        if lists.org.is_some() || lists.compendium.is_some() {
            lists.all = Some(Arc::new(merge(lists.org.clone().unwrap_or_default(), lists.compendium.as_deref())));
        }
    }
    let missing = [(ORG, lists.org.is_none()), (COMPENDIUM, lists.compendium.is_none())];
    match &lists.all {
        Some(all) => Ok((all.clone(), lists.compendium.clone(), missing.into_iter().filter(|m| m.1).map(|m| m.0).collect())),
        None => Err(lists.failed.take().map_or_else(format_changed, |(_, e)| e)),
    }
}

fn site(skin: &Skin) -> &'static str {
    [COMPENDIUM, NET].into_iter().find(|site| skin.slug.starts_with(&format!("{site}/"))).unwrap_or(ORG)
}

fn fits(skin: &Skin, wanted: &Wanted) -> bool {
    let any = |has: &[String], one: &str| one.is_empty() || has.iter().any(|x| x.eq_ignore_ascii_case(one));
    let query = wanted.query.to_lowercase();
    // what a Compendium skin is called on osuskins.org is found under both
    let here = wanted.site.is_empty() || site(skin) == wanted.site || wanted.site == COMPENDIUM && skin.released.is_some();
    here && query.split_whitespace().all(|word| skin.text.contains(word))
        && any(&skin.modes, &wanted.mode)
        && any(&skin.styles, &wanted.style)
        && (any(&skin.ratios, &wanted.ratio) || skin.ratios.iter().any(|r| r == EVERY))
        && (wanted.good.is_empty() || skin.good.iter().any(|good| *good == wanted.good))
}

pub fn search(wanted: &Wanted) -> Result<Found> {
    let (all, compendium, mut missing) = match lists() {
        Ok(lists) => lists,
        Err(_) if wanted.site == NET => (Arc::default(), None, Vec::new()),
        Err(e) => return Err(e),
    };
    let mut skins: Vec<Skin> = all.iter().filter(|skin| fits(skin, wanted)).cloned().collect();
    if wanted.site == NET || wanted.site.is_empty() {
        match search_net(wanted) {
            Ok(mut net) => {
                if let Some(compendium) = compendium {
                    net.iter_mut().for_each(|skin| compendium.style(skin));
                }
                // its search has found them, also by creators and players it doesn't show here
                let wanted = Wanted { query: String::new(), mode: String::new(), ..wanted.clone() };
                net.retain(|skin| fits(skin, &wanted));
                join(&mut skins, net);
            }
            Err(e) if wanted.site == NET => return Err(e),
            Err(_) => missing.push(NET),
        }
    }
    if wanted.site == NET || wanted.site == ORG || wanted.site == COMPENDIUM {
        missing.retain(|site| *site == wanted.site);
    }
    skins.sort_by_key(|skin| std::cmp::Reverse(skin.downloads.max(skin.uses)));
    if !wanted.mode.is_empty() && wanted.mode != "standard" {
        // those made only for it first
        skins.sort_by_key(|skin| skin.modes.len() != 1 || site(skin) == NET);
    }
    if wanted.newest {
        skins.sort_by(|a, b| b.released.cmp(&a.released));
    }
    Ok(Found { skins, missing })
}

#[cfg(test)]
mod tests {
    use super::*;

    const INDEX: &str = r#"[
        ["paper-moon","Paper Moon","Example Maker","example-maker","https://cdn.osuskins.org/data/renders/paper-moon.png",1200,["standard","taiko"],"","[STD] Paper Moon v2 [16:9]",true,true],
        ["plain-keys","Plain Keys","","","",0,["mania"],"wip","",false,true],
        ["no-modes","Hatsune Miku skin","Someone","someone","",0,[],"remix","",false,false,"a later column"]
    ]"#;
    const COMPENDIUM_JSON: &str = r#"[
        {"date_released":"2026-12-04T00:00:00+00:00","author":["Maker"],"skin_name":"Paper Moon [HD]","forum_thread_id":7,"url":"/2026-12-04/7","game_modes":["standard"],"ratios":["21:9"],"tags":["moon"],"categories":["minimalistic"]},
        {"date_released":"2026-12-05T00:00:00+00:00","author":["Other"],"skin_name":"Voice","forum_thread_id":8,"url":"/2026-12-05/8","game_modes":null,"ratios":["all"],"tags":["hatsune_miku"],"categories":["anime"]},
        {"date_released":null,"author":null,"skin_name":"Bad","forum_thread_id":9,"url":"https://example.com/x","game_modes":null,"ratios":null,"tags":null,"categories":null}
    ]"#;

    fn both() -> Vec<Skin> {
        merge(parse_index(INDEX).unwrap(), Some(&parse_compendium(COMPENDIUM_JSON).unwrap()))
    }
    fn slugs(wanted: Wanted) -> Vec<String> {
        both().into_iter().filter(|skin| fits(skin, &wanted)).map(|skin| skin.slug).collect()
    }

    #[test]
    fn index_rows_become_skins_with_unknown_values_left_out() {
        let skins = parse_index(INDEX).unwrap();
        assert_eq!((skins.len(), &*skins[0].slug, &*skins[0].creator), (3, "paper-moon", "Example Maker"));
        assert_eq!(skins[0].preview.as_deref(), Some("https://cdn.osuskins.org/data/renders/paper-moon.png"));
        assert_eq!((skins[0].uses, skins[0].playable), (Some(1200), true));
        assert_eq!((&skins[0].modes[..], &skins[0].ratios[..]), (&["standard".to_owned(), "taiko".into()][..], &["16:9".to_owned()][..]));
        assert_eq!(skins[1].creator, "Unknown creator");
        assert!(skins[1].preview.is_none() && skins[1].uses.is_none() && !skins[1].playable);
    }

    #[test]
    fn a_skin_on_both_sites_is_there_once() {
        let skins = both();
        assert_eq!(skins.iter().map(|s| &*s.slug).collect::<Vec<_>>(), ["paper-moon", "compendium.skinship.xyz/2026-12-05/8", "plain-keys", "no-modes"]);
        assert_eq!((&skins[0].styles[..], &skins[0].ratios[..]), (&["minimalistic".to_owned()][..], &["21:9".to_owned()][..]));
        assert_eq!(skins[3].styles, ["anime"]);
    }

    #[test]
    fn every_wish_filters() {
        let wish = |set: fn(&mut Wanted)| {
            let mut wanted = Wanted::default();
            set(&mut wanted);
            slugs(wanted)
        };
        let voice = "compendium.skinship.xyz/2026-12-05/8";
        assert_eq!(wish(|w| w.query = " paper ".into()), ["paper-moon"]);
        assert_eq!(wish(|w| w.query = "[std] moon".into()), ["paper-moon"]);
        assert_eq!(wish(|w| w.query = "miku".into()), [voice, "no-modes"]);
        assert_eq!(wish(|w| w.mode = "mania".into()), ["plain-keys"]);
        assert_eq!(wish(|w| w.style = "anime".into()), [voice, "no-modes"]);
        assert_eq!(wish(|w| w.ratio = "4:3".into()), [voice]);
        assert_eq!(wish(|w| w.ratio = "21:9".into()), ["paper-moon", voice]);
        assert_eq!(wish(|w| w.site = COMPENDIUM.into()), ["paper-moon", voice]);
        assert_eq!(wish(|w| w.site = ORG.into()), ["paper-moon", "plain-keys", "no-modes"]);
        assert!(wish(|w| w.good = "streams".into()).is_empty());
    }

    #[test]
    fn osuskins_net_pages_are_read() {
        let html = r#"<a href="/terms">x</a><li><a href="/skin/KH69gJk" class="g"><img src="x"><h2 class="t">Rafis &amp; co</h2><li title="1,769,307 downloads"></li></a></li><a href="/skin/../x"><h2>no</h2></a>"#;
        let skins = parse_net(html, "mania");
        assert_eq!(skins.len(), 1);
        assert_eq!((&*skins[0].slug, &*skins[0].name, skins[0].downloads), ("osuskins.net/skin/KH69gJk", "Rafis & co", Some(1_769_307)));
        assert_eq!(skins[0].modes, ["mania"]);
        assert_eq!(encoded("a b&c"), "a%20b%26c");
    }

    #[test]
    fn a_skin_osuskins_net_has_too_gets_its_downloads() {
        let skin = |name: &str, uses: Option<u64>, downloads: Option<u64>| Skin { name: name.into(), uses, downloads, ..Skin::default() };
        let mut skins = vec![skin("YUGEN", Some(5), None), skin("WhiteCat (CK 1.0)", Some(4), None), skin("WhiteCat (CK 2.0)", Some(3), None), skin("Minimal", None, None)];
        join(&mut skins, vec![skin("- YUGEN -", None, Some(90)), skin("WhiteCat", None, Some(80)), skin("WhiteCat CK 2.0", None, Some(70)), skin("Minimal", None, Some(60))]);
        let all: Vec<_> = skins.iter().map(|s| (&*s.name, s.downloads)).collect();
        assert_eq!(all, [("YUGEN", Some(90)), ("WhiteCat (CK 1.0)", None), ("WhiteCat (CK 2.0)", Some(70)), ("Minimal", None), ("WhiteCat", Some(80)), ("Minimal", Some(60))]);
    }

    #[test]
    fn index_file_is_read_from_the_search_box() {
        let html = r#"<input type="search" id="q" data-index="/ab1/skin-catalogue.0123.json" data-total="3">"#;
        assert_eq!(index_path(html).unwrap(), "/ab1/skin-catalogue.0123.json");
    }

    #[test]
    fn unknown_formats_give_a_clear_error() {
        for html in ["<html></html>", r#"<input data-index="//example.com/x.json">"#, r#"<input data-index="https://example.com/x.json">"#] {
            assert!(index_path(html).err().unwrap().to_string().contains("format changed"));
        }
        for json in ["<html>", "{}", "[]", r#"[{"slug":"a"}]"#, r#"[["a","A"]]"#] {
            assert!(parse_index(json).err().unwrap().to_string().contains("format changed"));
            assert!(parse_compendium(json).err().unwrap().to_string().contains("format changed"));
        }
    }

    /// `cargo test real_catalog -- --ignored --nocapture`
    #[test]
    #[ignore = "asks the sites"]
    fn real_catalog() {
        let count = |what: &str, wanted: Wanted| {
            let at = Instant::now();
            let found = search(&wanted).unwrap();
            let home = found.skins.iter().filter(|s| site(s) == ORG).count();
            println!("{what}: {} ({home} to install), missing {:?}, {:?}", found.skins.len(), found.missing, at.elapsed());
            println!("    {}", found.skins.iter().take(14).map(|s| &*s.name).collect::<Vec<_>>().join(" | "));
            assert!(!found.skins.is_empty(), "{what}");
        };
        count("all", Wanted::default());
        for site in [ORG, COMPENDIUM, NET] {
            count(site, Wanted { site: site.into(), ..Wanted::default() });
        }
        for style in ["anime", "minimalistic", "game", "eyecandy", "joke"] {
            count(style, Wanted { style: style.into(), ..Wanted::default() });
        }
        for ratio in crate::skin_labels::RATIOS {
            count(ratio, Wanted { ratio: ratio.into(), ..Wanted::default() });
        }
        for good in ["streams", "aim", "tech", "dt", "hidden", "easy", "instafade", "players", "colourblind"] {
            count(good, Wanted { good: good.into(), ..Wanted::default() });
        }
    }
}
