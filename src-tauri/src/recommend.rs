//! "What to play next" for osu!standard: charts to practise your weak skillsets on.
//!
//! Candidates are library-first: the frontend picks the difficulties most like the ones you play
//! (lib/similar.ts, metadata only) and sends them here with their similarity; those are read
//! locally and reuse the pattern your own skills already worked out, so scoring them is nearly
//! free. A smaller set of ranked maps you don't have is mixed in for discovery. Each is scored
//! with the standard model (osu_skills) at a few mod variants, so the heavy computation stays in
//! the backend. Per weak skillset we rank by how well a chart sits a little above where you are and
//! whether it's that skillset that makes it hard for you, weighted by how like your maps it is. Each
//! mod combination gets a list of its own beside the mixed one. The page can also send maps from the public catalog, which
//! are read from the mirrors; only looking on osu! itself needs the login.

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex};

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::osu_auth::{api_get, Endpoints};
use crate::osu_skills::{self, SKILLS};
use crate::paths::Files;
use crate::player::Progress;

/// weak skillsets picked, suggestions per skillset, ranked maps mixed in for discovery
const WEAK: usize = 4;
const PER_GROUP: usize = 6;
/// charts read and scored at once
const WORKERS: usize = 4;
/// a little further out than practice should be: only to fill a list that would stay short
const STRETCH: f64 = 1.25;
const STRETCH_STARS: f64 = 0.6;
const DISCOVERY_PAGES: usize = 3;
const DISCOVERY_MAX: usize = 36;
/// how like-your-maps a discovery pick counts as — below a typical library pick, so library leads
const DISCOVERY_SIM: f64 = 0.3;
/// how far above your hardest plays a pick (mods and all) may sit before it stops being practice —
/// the section aims "a little above your best", so this hangs off your peak stars, not your comfort
const STAR_HEADROOM: f64 = 0.5;
/// the mod combinations a candidate is tried at (nomod, then the popular difficulty-raising ones).
/// Order is the round-robin priority: picks rotate through the mods, so each skillset's list shows
/// the best of each (nomod, DT, HR, HD …) rather than six of whatever one mod fits best.
const VARIANTS: [&[&str]; 7] = [&[], &["DT"], &["HR"], &["HD"], &["HD", "DT"], &["HR", "DT"], &["HD", "HR"]];

#[derive(Deserialize)]
pub struct SkillValue {
    pub id: String,
    pub value: f64,
}

/// A difficulty the frontend chose (most like the ones you play): the library's, scored locally, or
/// one from osu!'s catalog, read from the mirrors.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibCandidate {
    /// the library difficulty id (empty: not in the library); the backend resolves its hash to read the `.osu` and reuse the
    /// pattern your own skills already cached under that hash
    pub map_id: String,
    pub beatmap_id: i64,
    pub set_id: i64,
    pub title: String,
    pub title_unicode: String,
    pub artist: String,
    pub artist_unicode: String,
    pub version: String,
    pub stars: f64,
    /// 0–1, how like your maps it is (lib/similar.ts)
    pub similarity: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Recommendation {
    set_id: i64,
    beatmap_id: i64,
    title: String,
    title_unicode: String,
    artist: String,
    artist_unicode: String,
    version: String,
    value: f64,
    mods: Vec<String>,
    rate: f64,
    after: f64,
    /// true when it's a difficulty from your library (the view opens it instead of offering to add)
    in_library: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Group {
    skill: String,
    label: String,
    from: Option<f64>,
    lo: f64,
    hi: f64,
    /// the best of every mod
    picks: Vec<Recommendation>,
    /// by mods put together ("", "DT", "HDDT" …)
    by_mods: BTreeMap<String, Vec<Recommendation>>,
}

/// A chart that would practise a skillset at some mods.
struct Fit {
    score: f64,
    variant: usize,
    /// in the band and under the star ceiling, not only near them
    within: bool,
    rec: Recommendation,
}

/// Deals each skillset its list, best first: at one variant, or rotating through all of them. A set
/// shows up under one skillset only as long as there are enough; then a list is filled with sets
/// others show too, then with charts just out of reach.
fn deal(fits: &[Vec<Fit>], only: Option<usize>) -> Vec<Vec<Recommendation>> {
    let mut lists: Vec<Vec<Recommendation>> = fits.iter().map(|_| Vec::new()).collect();
    let mut used: HashSet<i64> = HashSet::new();
    let variants: Vec<usize> = only.map_or_else(|| (0..VARIANTS.len()).collect(), |v| vec![v]);
    for (within, unique) in [(true, true), (true, false), (false, false)] {
        let mut queues: Vec<Vec<VecDeque<&Fit>>> = fits
            .iter()
            .map(|fits| {
                let mut sorted: Vec<&Fit> = fits.iter().filter(|f| f.within == within).collect();
                sorted.sort_by(|a, b| b.score.total_cmp(&a.score));
                variants.iter().map(|v| sorted.iter().copied().filter(|f| f.variant == *v).collect()).collect()
            })
            .collect();
        let mut turns = vec![0usize; fits.len()];
        // one each at a time, so the first skillset doesn't take the best of everything
        loop {
            let mut dealt = false;
            for (gi, list) in lists.iter_mut().enumerate() {
                if list.len() >= PER_GROUP {
                    continue;
                }
                'mods: for _ in 0..variants.len() {
                    let queue = &mut queues[gi][turns[gi] % variants.len()];
                    turns[gi] += 1;
                    while let Some(f) = queue.pop_front() {
                        let set = f.rec.set_id;
                        if list.iter().any(|r| r.set_id == set) || (unique && used.contains(&set)) {
                            continue;
                        }
                        used.insert(set);
                        list.push(f.rec.clone());
                        dealt = true;
                        break 'mods;
                    }
                }
            }
            if !dealt {
                break;
            }
        }
    }
    lists
}

/// 0–1: how much it's skillset `k` that makes a chart hard for this player, by what the chart asks
/// against what they have in each (0: no footing there, not compared).
fn focus(demand: &[f64], yours: &[f64], k: usize) -> f64 {
    let over = |j: usize| if yours[j] > 0.0 { demand[j] / yours[j] } else { 0.0 };
    let most = (0..demand.len()).map(over).fold(0.0, f64::max);
    if most > 0.0 { over(k) / most } else { 0.0 }
}

/// A candidate to score: from your library (read locally, `notes_key` set) or a ranked map to
/// discover (downloaded, `notes_key` empty).
struct Cand {
    beatmap_id: i64,
    set_id: i64,
    stars: f64,
    title: String,
    title_unicode: String,
    artist: String,
    artist_unicode: String,
    version: String,
    similarity: f64,
    /// Some: the library chart's hash, read locally; None: a discovery map, downloaded by beatmap id
    hash: Option<String>,
    md5: Option<String>,
}

/// A library difficulty's chart hash, for reading it locally and keying its cached pattern.
fn lib_hash(db: &Mutex<Connection>, id: &str) -> Option<String> {
    db.lock()
        .unwrap_or_else(|e| e.into_inner())
        .query_row("SELECT hash FROM maps WHERE id = ?1", [id], |r| r.get::<_, Option<String>>(0))
        .optional()
        .ok()
        .flatten()
        .flatten()
}

fn rate_of(mods: &[&str]) -> f64 {
    if mods.contains(&"DT") || mods.contains(&"NC") {
        1.5
    } else if mods.contains(&"HT") || mods.contains(&"DC") {
        0.75
    } else {
        1.0
    }
}

/// Percent-encodes a cursor for the query string (osu! cursors can hold `+`, `/`, `=` …).
fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

pub fn recommend(
    files: &Files,
    cache: &Path,
    db: &Mutex<Connection>,
    ep: &Endpoints,
    // with one, ranked maps are looked for on osu! as well
    token: Option<&str>,
    skills: &[SkillValue],
    comfort_stars: f64,
    peak_stars: f64,
    library: &[LibCandidate],
    played: &HashSet<i64>,
    cancel: &AtomicBool,
    mut progress: impl FnMut(Progress),
) -> Result<Vec<u8>> {
    // the weakest skillsets you have any footing in
    let mut weak: Vec<&SkillValue> = skills.iter().filter(|s| s.value > 0.0).collect();
    weak.sort_by(|a, b| a.value.partial_cmp(&b.value).unwrap());
    weak.truncate(WEAK);
    if weak.is_empty() {
        return Ok(b"[]".to_vec());
    }
    let target = if comfort_stars > 0.0 { comfort_stars } else { 5.0 };
    // with the mods on, a pick harder than this is no practice — DT turns a 5★ map into ~9★. It
    // sits a little above your hardest plays (falls back to comfort + 2 when peak is unknown).
    let star_ceiling = if peak_stars > 0.0 { peak_stars } else { target + 2.0 } + STAR_HEADROOM;

    // 1. candidates: your library picks first (only those still in the library, by hash), then
    //    ranked maps you don't have for discovery
    let mut cands: Vec<Cand> = library
        .iter()
        .filter_map(|c| {
            Some(Cand {
                beatmap_id: c.beatmap_id,
                set_id: c.set_id,
                stars: c.stars,
                title: c.title.clone(),
                title_unicode: c.title_unicode.clone(),
                artist: c.artist.clone(),
                artist_unicode: c.artist_unicode.clone(),
                version: c.version.clone(),
                similarity: c.similarity.clamp(0.0, 1.0),
                hash: if c.map_id.is_empty() { None } else { Some(lib_hash(db, &c.map_id)?) },
                md5: None,
            })
        })
        .collect();
    let mut seen: HashSet<i64> = cands.iter().map(|c| c.beatmap_id).filter(|&id| id != 0).collect();
    if let Some(token) = token {
        discover(ep, token, target, played, &mut seen, &mut cands, cancel, &mut progress)?;
    }

    let mut groups: Vec<Group> = weak
        .iter()
        .map(|s| {
            let label = SKILLS.iter().find(|(id, ..)| *id == s.id).map(|(_, l, ..)| *l).unwrap_or(s.id.as_str());
            // a band a little above where the skillset stands now; picks are ranked within it
            Group { skill: s.id.clone(), label: label.to_string(), from: Some(s.value), lo: s.value * 1.01, hi: s.value * 1.3 + 2.5, picks: Vec::new(), by_mods: BTreeMap::new() }
        })
        .collect();
    let yours: Vec<f64> = SKILLS.iter().map(|(id, ..)| skills.iter().find(|s| s.id == *id).map_or(0.0, |s| s.value)).collect();
    // the point in each band we aim for, and what fits it
    let targets: Vec<f64> = weak.iter().map(|s| s.value * 1.1 + 1.0).collect();
    let mut fits: Vec<Vec<Fit>> = weak.iter().map(|_| Vec::new()).collect();

    // 2. read/download each candidate and work it out at the mod variants, a few at once
    let total = cands.len();
    let next = AtomicUsize::new(0);
    let mut worked: Vec<Vec<(usize, Vec<f64>, f64)>> = cands.iter().map(|_| Vec::new()).collect();
    std::thread::scope(|scope| {
        let (tx, rx) = mpsc::channel();
        for _ in 0..WORKERS.min(total) {
            let (tx, cands, next) = (tx.clone(), &cands, &next);
            scope.spawn(move || {
                let agent = crate::downloads::chart_agent();
                loop {
                    let i = next.fetch_add(1, Ordering::SeqCst);
                    if i >= cands.len() || cancel.load(Ordering::SeqCst) {
                        break;
                    }
                    let c = &cands[i];
                    let bytes = match &c.hash {
                        Some(h) => files.read(h),
                        None => crate::player::cached_chart(cache, c.beatmap_id, c.md5.as_deref(), || crate::downloads::download_chart(&agent, c.beatmap_id, i % 4))
                            .ok()
                            .flatten()
                            .map(String::into_bytes),
                    };
                    let rated = bytes.map_or_else(Vec::new, |bytes| {
                        let read = |_: &str| Some(bytes.clone());
                        // library charts score off the pattern your own skills already cached (keyed by hash)
                        let hash = c.hash.clone().unwrap_or_else(|| {
                            use md5::Digest;
                            format!("{:x}", md5::Md5::digest(&bytes))
                        });
                        VARIANTS
                            .iter()
                            .enumerate()
                            .filter_map(|(vi, variant)| {
                                let mods: Vec<String> = variant.iter().map(|m| m.to_string()).collect();
                                let (demand, stars) = osu_skills::rated_demand(&read, db, &hash, &mods)?;
                                Some((vi, demand.to_vec(), stars))
                            })
                            .collect()
                    });
                    if tx.send((i, rated)).is_err() {
                        break;
                    }
                }
            });
        }
        drop(tx);
        for (done, (i, rated)) in rx.iter().enumerate() {
            worked[i] = rated;
            progress(Progress { stage: "charts", done: done + 1, total });
        }
    });
    if cancel.load(Ordering::SeqCst) {
        return Err(Error::known("cancelled", "Cancelled"));
    }

    // 3. what each would do for each weak skillset
    for (c, rated) in cands.iter().zip(&worked) {
        for (vi, demand, stars) in rated {
            // the mods, at their real difficulty, keep it within reach — else it isn't practice
            if *stars > star_ceiling + STRETCH_STARS {
                continue;
            }
            for (gi, g) in groups.iter().enumerate() {
                let Some(k) = SKILLS.iter().position(|(id, ..)| *id == g.skill) else { continue };
                let value = demand[k];
                if value < g.lo || value > g.hi * STRETCH {
                    continue;
                }
                // mostly how well it sits at the band's aim and that it's hard because of this
                // skillset, not another; being like your maps only nudges it
                let closeness = 1.0 / (1.0 + (value - targets[gi]).abs() / 2.5);
                let score = closeness * (0.3 + 0.7 * focus(demand, &yours, k)) * (0.6 + 0.4 * c.similarity);
                let from = g.from.unwrap_or(0.0);
                fits[gi].push(Fit {
                    score,
                    variant: *vi,
                    within: value <= g.hi && *stars <= star_ceiling,
                    rec: Recommendation {
                        set_id: c.set_id,
                        beatmap_id: c.beatmap_id,
                        title: c.title.clone(),
                        title_unicode: c.title_unicode.clone(),
                        artist: c.artist.clone(),
                        artist_unicode: c.artist_unicode.clone(),
                        version: c.version.clone(),
                        value: round2(value),
                        mods: VARIANTS[*vi].iter().map(|m| m.to_string()).collect(),
                        rate: rate_of(VARIANTS[*vi]),
                        after: round2(from + (value - from) * 0.3),
                        in_library: c.hash.is_some(),
                    },
                });
            }
        }
    }

    for (g, picks) in groups.iter_mut().zip(deal(&fits, None)) {
        g.picks = picks;
        g.lo = round2(g.lo);
        g.hi = round2(g.hi);
    }
    for (vi, variant) in VARIANTS.iter().enumerate() {
        for (g, picks) in groups.iter_mut().zip(deal(&fits, Some(vi))) {
            g.by_mods.insert(variant.concat(), picks);
        }
    }
    Ok(serde_json::to_vec(&groups)?)
}

/// Adds ranked maps you don't have, near your comfort stars, for discovery.
fn discover(
    ep: &Endpoints,
    token: &str,
    target: f64,
    played: &HashSet<i64>,
    seen: &mut HashSet<i64>,
    cands: &mut Vec<Cand>,
    cancel: &AtomicBool,
    progress: &mut impl FnMut(Progress),
) -> Result<()> {
    let (lo_star, hi_star) = ((target * 0.45).max(2.0), target + 0.5);
    let mut found: Vec<Cand> = Vec::new();
    for sort in ["plays_desc", "ranked_desc"] {
        let mut cursor: Option<String> = None;
        for _ in 0..DISCOVERY_PAGES {
            if cancel.load(Ordering::SeqCst) {
                return Err(Error::known("cancelled", "Cancelled"));
            }
            let path = match &cursor {
                Some(c) => format!("beatmapsets/search?m=0&s=ranked&sort={sort}&cursor_string={}", enc(c)),
                None => format!("beatmapsets/search?m=0&s=ranked&sort={sort}"),
            };
            let res = api_get(ep, token, &path)?;
            for set in res["beatmapsets"].as_array().into_iter().flatten() {
                let set_id = set["id"].as_i64().unwrap_or(0);
                for b in set["beatmaps"].as_array().into_iter().flatten() {
                    let id = b["id"].as_i64().unwrap_or(0);
                    let is_osu = b["mode_int"].as_i64() == Some(0) || b["mode"].as_str() == Some("osu");
                    let stars = b["difficulty_rating"].as_f64().unwrap_or(0.0);
                    if id == 0 || !is_osu || played.contains(&id) || !seen.insert(id) || stars < lo_star || stars > hi_star {
                        continue;
                    }
                    found.push(Cand {
                        beatmap_id: id,
                        set_id,
                        stars,
                        title: set["title"].as_str().unwrap_or_default().to_string(),
                        title_unicode: set["title_unicode"].as_str().unwrap_or_default().to_string(),
                        artist: set["artist"].as_str().unwrap_or_default().to_string(),
                        artist_unicode: set["artist_unicode"].as_str().unwrap_or_default().to_string(),
                        version: b["version"].as_str().unwrap_or_default().to_string(),
                        similarity: DISCOVERY_SIM,
                        hash: None,
                        md5: b["checksum"].as_str().map(str::to_string),
                    });
                }
            }
            progress(Progress { stage: "scores", done: found.len(), total: 0 });
            cursor = res["cursor_string"].as_str().map(str::to_string);
            if cursor.is_none() {
                break;
            }
        }
    }
    // nearest comfort stars first, capped
    found.sort_by(|a, b| (a.stars - target).abs().partial_cmp(&(b.stars - target).abs()).unwrap());
    found.truncate(DISCOVERY_MAX);
    cands.extend(found);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fit(set: i64, variant: usize, score: f64, within: bool) -> Fit {
        let s = String::new;
        let mods = VARIANTS[variant].iter().map(|m| m.to_string()).collect();
        Fit { score, variant, within, rec: Recommendation { set_id: set, beatmap_id: set, title: s(), title_unicode: s(), artist: s(), artist_unicode: s(), version: s(), value: 0.0, mods, rate: 1.0, after: 0.0, in_library: false } }
    }
    fn sets(list: &[Recommendation]) -> Vec<i64> {
        list.iter().map(|r| r.set_id).collect()
    }

    #[test]
    fn one_mod_fills_its_list() {
        // twelve sets that fit both skillsets without mods, and DT ones that score better
        let group = || (0..12).map(|i| fit(i, 0, 0.5 - i as f64 / 100.0, true)).chain((20..40).map(|i| fit(i, 1, 0.9, true))).collect::<Vec<_>>();
        let lists = deal(&[group(), group()], Some(0));
        assert!(lists.iter().all(|l| l.len() == PER_GROUP && l.iter().all(|r| r.mods.is_empty())));
        // shared out: none under both
        assert!(sets(&lists[0]).iter().all(|s| !sets(&lists[1]).contains(s)));
        // mixed: more than one mod
        let any = deal(&[group()], None);
        assert!(any[0].iter().any(|r| r.mods.is_empty()) && any[0].iter().any(|r| r.mods == ["DT"]));
    }

    #[test]
    fn short_lists_are_filled() {
        let own = vec![fit(1, 0, 0.9, true), fit(2, 0, 0.8, true), fit(3, 0, 0.99, false)];
        let other = vec![fit(1, 0, 0.9, true)];
        let lists = deal(&[own, other], Some(0));
        // the one out of reach last, however well it scores; the shared set under both rather than none
        assert_eq!(sets(&lists[0]), [1, 2, 3]);
        assert_eq!(sets(&lists[1]), [1]);
    }

    #[test]
    fn focus_is_on_what_makes_it_hard() {
        let yours = [20.0, 40.0, 0.0];
        assert_eq!(focus(&[24.0, 40.0, 90.0], &yours, 0), 1.0);
        assert_eq!(focus(&[20.0, 80.0, 0.0], &yours, 0), 0.5);
    }
}
