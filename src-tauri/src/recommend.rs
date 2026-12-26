//! Maps to get better at osu! with. The window sends the ones that might fit, from everything at osu! or from the
//! library; here their charts are looked at with several mods, for those that ask a bit more of a weak skill than
//! the player has shown yet.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::Result;
use crate::local_http::encoded;
use crate::osu_auth::{api_get, Endpoints};
use crate::osu_scores::list;
use crate::osu_std::{look_at, rounded, usual_rate, Asked, SKILLS};
use crate::player::{unless_cancelled, Progress, Sources};

/// So many of the weakest skills get maps, and each so many.
const WEAKEST: usize = 4;
const PICKS: usize = 6;
/// The mods each map is tried with. A list with any of them has some of each, in this order.
const WAYS: [&[&str]; 7] = [&[], &["DT"], &["HR"], &["HD"], &["HD", "DT"], &["HR", "DT"], &["HD", "HR"]];

#[derive(Deserialize)]
pub struct SkillNow {
    id: String,
    value: f64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
struct Titles {
    title: String,
    title_unicode: String,
    artist: String,
    artist_unicode: String,
    version: String,
}

/// A map that might fit.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Candidate {
    /// in the library, or empty
    map_id: String,
    beatmap_id: i64,
    set_id: i64,
    #[serde(flatten)]
    titles: Titles,
    stars: f64,
    /// how much it's like what they play, of 1
    similarity: f64,
    /// osu!'s, if it was found there
    #[serde(skip)]
    md5: Option<String>,
}

/// What the window wants to know.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Wish {
    skills: Vec<SkillNow>,
    /// what they usually play, and the hardest
    comfort_stars: f64,
    peak_stars: f64,
    maps: Vec<Candidate>,
    /// osu!'s numbers of what they've played
    played: HashSet<i64>,
    /// also look for some at osu!
    pub search: bool,
}

impl Wish {
    pub fn needs_internet(&self) -> bool {
        self.search || self.maps.iter().any(|map| map.map_id.is_empty())
    }
    fn usual_stars(&self) -> f64 {
        if self.comfort_stars > 0.0 { self.comfort_stars } else { 5.0 }
    }
    /// Above that it's no practice anymore, however well it fits.
    fn most_stars(&self) -> f64 {
        0.5 + if self.peak_stars > 0.0 { self.peak_stars } else { self.usual_stars() + 2.0 }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Pick {
    set_id: i64,
    beatmap_id: i64,
    #[serde(flatten)]
    titles: Titles,
    mods: &'static [&'static str],
    rate: f64,
    /// what it asks for, and about what the skill would be after a good pass
    value: f64,
    after: f64,
    in_library: bool,
}

/// A map with some mods that would be good for a skill.
#[derive(Debug)]
struct Fit {
    way: usize,
    score: f64,
    /// not quite: only if there's nothing better
    far: bool,
    pick: Pick,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    skill: &'static str,
    label: &'static str,
    from: f64,
    lo: f64,
    hi: f64,
    /// with any mods
    picks: Vec<Pick>,
    /// only with these: "", "DT", "HDDT" and so on
    by_mods: BTreeMap<String, Vec<Pick>>,
}

/// A skill to get better at.
struct Aim {
    skill: usize,
    now: f64,
}

impl Aim {
    fn least(&self) -> f64 {
        self.now * 1.01
    }
    fn best(&self) -> f64 {
        self.now * 1.1 + 1.0
    }
    fn most(&self) -> f64 {
        self.now * 1.3 + 2.5
    }
    /// How good a chart is for it: it asks for about the best amount, and it's this skill that makes it hard and not
    /// another. Being like what they play helps a bit.
    fn score(&self, asks: &[f64], now: &[f64], similarity: f64) -> f64 {
        let close = 1.0 / (1.0 + (asks[self.skill] - self.best()).abs() / 2.5);
        close * (0.3 + 0.7 * share_of(self.skill, asks, now)) * (0.6 + 0.4 * similarity.clamp(0.0, 1.0))
    }
}

/// How hard a skill makes a chart for someone, beside the skill that makes it hardest. One they haven't shown at
/// all can't be told.
fn share_of(skill: usize, asks: &[f64], now: &[f64]) -> f64 {
    let hard: Vec<f64> = asks.iter().zip(now).map(|(asks, now)| if *now > 0.0 { asks / now } else { 0.0 }).collect();
    let hardest = hard.iter().copied().fold(0.0, f64::max);
    if hardest > 0.0 { hard[skill] / hardest } else { 0.0 }
}

/// The lists for all skills, with some of these ways. They take turns, so that the first one doesn't get all the good
/// maps, and so do the mods in each. A map is there only once as long as there are others, and those that are too far
/// away come last. All of `fits` are sorted, the best first.
fn deal(fits: &[Vec<Fit>], ways: &[usize]) -> Vec<Vec<Pick>> {
    let mut lists: Vec<Vec<Pick>> = vec![Vec::new(); fits.len()];
    let mut given = HashSet::new();
    for (far, twice) in [(false, false), (false, true), (true, true)] {
        let mut turns = vec![0; fits.len()];
        loop {
            let mut any = false;
            for ((list, fits), turn) in lists.iter_mut().zip(fits).zip(&mut turns).filter(|((list, _), _)| list.len() < PICKS) {
                let free = |set: i64| list.iter().all(|other| other.set_id != set) && (twice || !given.contains(&set));
                let best = |way: usize| fits.iter().find(|fit| fit.way == way && fit.far == far && free(fit.pick.set_id));
                let next = (*turn..*turn + ways.len()).find_map(|turn| Some((turn + 1, best(ways[turn % ways.len()])?)));
                if let Some((after, fit)) = next {
                    *turn = after;
                    given.insert(fit.pick.set_id);
                    list.push(fit.pick.clone());
                    any = true;
                }
            }
            if !any {
                break;
            }
        }
    }
    lists
}

/// `osu`: with a login, to look for more there.
pub fn recommend(db: &Mutex<Connection>, sources: &Sources, wish: &Wish, osu: Option<(&Endpoints, &str)>, cancel: &AtomicBool, tell: impl Fn(Progress) + Sync) -> Result<Vec<Group>> {
    let now: Vec<f64> = SKILLS.iter().map(|(id, _)| wish.skills.iter().find(|skill| skill.id == *id).map_or(0.0, |skill| skill.value)).collect();
    let mut aims: Vec<Aim> = now.iter().enumerate().filter(|(_, now)| **now > 0.0).map(|(skill, now)| Aim { skill, now: *now }).collect();
    aims.sort_by(|a, b| a.now.total_cmp(&b.now));
    aims.truncate(WEAKEST);
    if aims.is_empty() {
        return Ok(Vec::new());
    }

    let mut maps = wish.maps.clone();
    if let Some((osu, token)) = osu {
        maps.extend(search(osu, token, wish, cancel, &tell)?);
    }
    // what each one's file is known by. One that's gone from the library in the meantime is left out.
    let file_of = |map: &Candidate| -> Option<String> {
        if map.map_id.is_empty() {
            return Some(map.md5.clone().unwrap_or_else(|| format!("o{}", map.beatmap_id)));
        }
        let db = db.lock().unwrap_or_else(|broken| broken.into_inner());
        db.query_row("SELECT hash FROM maps WHERE id = ?1", [&map.map_id], |row| row.get(0)).optional().ok()??
    };
    let maps: Vec<(String, Candidate)> = maps.into_iter().filter_map(|map| Some((file_of(&map)?, map))).collect();
    let files: HashMap<&str, &Candidate> = maps.iter().map(|(file, map)| (file.as_str(), map)).collect();
    let ways = WAYS.map(|mods| mods.iter().map(|one| one.to_string()).collect::<Vec<_>>());
    let wanted = maps.iter().flat_map(|(file, _)| ways.iter().map(move |mods| Asked::new(file, mods, None)));
    let nth = AtomicUsize::new(0);
    let read = |file: &str| {
        unless_cancelled(cancel).ok()?;
        let map = files.get(file)?;
        if !map.map_id.is_empty() {
            return sources.files.read(file);
        }
        sources.kept.get(map.beatmap_id, map.md5.as_deref(), nth.fetch_add(1, Ordering::Relaxed)).map(String::into_bytes)
    };
    let charts = look_at(db, wanted, read, 4, |done, total| tell(Progress { stage: "charts", done, total }));
    unless_cancelled(cancel)?;

    let mut fits: Vec<Vec<Fit>> = aims.iter().map(|_| Vec::new()).collect();
    for (file, map) in &maps {
        for (way, mods) in ways.iter().enumerate() {
            let Some(chart) = charts.get(&Asked::new(file, mods, None)).filter(|chart| chart.stars <= wish.most_stars() + 0.6) else { continue };
            let asks = chart.ratings();
            for (aim, fits) in aims.iter().zip(&mut fits) {
                let value = asks[aim.skill];
                if value < aim.least() || value > aim.most() * 1.25 {
                    continue;
                }
                let pick = Pick {
                    set_id: map.set_id,
                    beatmap_id: map.beatmap_id,
                    titles: map.titles.clone(),
                    mods: WAYS[way],
                    rate: usual_rate(WAYS[way]),
                    value: rounded(value),
                    after: rounded(aim.now + (value - aim.now) * 0.3),
                    in_library: !map.map_id.is_empty(),
                };
                let far = value > aim.most() || chart.stars > wish.most_stars();
                fits.push(Fit { way, score: aim.score(&asks, &now, map.similarity), far, pick });
            }
        }
    }
    fits.iter_mut().for_each(|fits| fits.sort_by(|a, b| b.score.total_cmp(&a.score)));

    let any = deal(&fits, &(0..WAYS.len()).collect::<Vec<_>>());
    let mut groups: Vec<Group> = aims.iter().zip(any).map(|(aim, picks)| {
        let (skill, label) = SKILLS[aim.skill];
        Group { skill, label, from: aim.now, lo: rounded(aim.least()), hi: rounded(aim.most()), picks, by_mods: BTreeMap::new() }
    }).collect();
    for (way, mods) in WAYS.iter().enumerate() {
        for (group, picks) in groups.iter_mut().zip(deal(&fits, &[way])) {
            group.by_mods.insert(mods.concat(), picks);
        }
    }
    Ok(groups)
}

/// Some ranked maps that they haven't played, about as hard as they usually play. Nobody knows how much those are
/// like what they play, so they count as not much.
fn search(osu: &Endpoints, token: &str, wish: &Wish, cancel: &AtomicBool, tell: impl Fn(Progress)) -> Result<Vec<Candidate>> {
    const PAGES: usize = 3;
    const MOST: usize = 36;
    let usual = wish.usual_stars();
    let stars = (0.45 * usual).max(2.0)..=usual + 0.5;
    let mut known: HashSet<i64> = wish.maps.iter().map(|map| map.beatmap_id).chain(wish.played.iter().copied()).chain([0]).collect();
    let mut found = Vec::new();
    for order in ["plays_desc", "ranked_desc"] {
        let mut from = String::new();
        for _ in 0..PAGES {
            unless_cancelled(cancel)?;
            let page = api_get(osu, token, &format!("beatmapsets/search?m=0&s=ranked&sort={order}{from}"))?;
            for set in list(&page["beatmapsets"]) {
                let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
                for map in list(&set["beatmaps"]) {
                    let candidate = Candidate {
                        beatmap_id: map["id"].as_i64().unwrap_or_default(),
                        set_id: set["id"].as_i64().unwrap_or_default(),
                        titles: Titles {
                            title: text(&set["title"]),
                            title_unicode: text(&set["title_unicode"]),
                            artist: text(&set["artist"]),
                            artist_unicode: text(&set["artist_unicode"]),
                            version: text(&map["version"]),
                        },
                        stars: map["difficulty_rating"].as_f64().unwrap_or_default(),
                        similarity: 0.3,
                        md5: map["checksum"].as_str().map(String::from),
                        ..Candidate::default()
                    };
                    let for_osu = map["mode"] == "osu" || map["mode_int"] == 0;
                    if for_osu && stars.contains(&candidate.stars) && known.insert(candidate.beatmap_id) {
                        found.push(candidate);
                    }
                }
            }
            tell(Progress { stage: "scores", done: found.len(), total: 0 });
            let Some(next) = page["cursor_string"].as_str() else { break };
            from = format!("&cursor_string={}", encoded(next));
        }
    }
    found.sort_by(|a, b| (a.stars - usual).abs().total_cmp(&(b.stars - usual).abs()));
    found.truncate(MOST);
    Ok(found)
}

#[cfg(test)]
mod tests {
    use std::cmp::Reverse;

    use super::*;
    use crate::kept_charts::KeptCharts;
    use crate::paths::Files;

    /// All that fit a skill, by set, way, score and if they're too far.
    fn fits(all: impl IntoIterator<Item = (i64, usize, f64, bool)>) -> Vec<Fit> {
        let mut fits: Vec<Fit> = all.into_iter().map(|(set_id, way, score, far)| {
            let pick = Pick { set_id, beatmap_id: set_id, titles: Titles::default(), mods: WAYS[way], rate: 1.0, value: 0.0, after: 0.0, in_library: false };
            Fit { way, score, far, pick }
        }).collect();
        fits.sort_by_key(|fit| Reverse((fit.score * 1000.0) as i64));
        fits
    }
    fn sets(picks: &[Pick]) -> Vec<i64> {
        picks.iter().map(|pick| pick.set_id).collect()
    }

    #[test]
    fn dealt_in_turns() {
        // the same for two skills: 12 without mods, and 20 with Double Time that are better
        let both = [(); 2].map(|()| fits((0..12).map(|set| (set, 0, 0.5 - set as f64 / 100.0, false)).chain((20..40).map(|set| (set, 1, 0.9, false)))));
        let plain = deal(&both, &[0]);
        assert_eq!([sets(&plain[0]), sets(&plain[1])], [[0, 2, 4, 6, 8, 10], [1, 3, 5, 7, 9, 11]]);
        let any = deal(&both, &[0, 1, 2]);
        assert_eq!(any[0].iter().map(|pick| pick.mods.concat()).collect::<Vec<_>>(), ["", "DT", "", "DT", "", "DT"]);

        // with too few: one for both, and last what's too far away
        let few = deal(&[fits([(1, 0, 0.9, false), (2, 0, 0.8, false), (3, 0, 0.99, true)]), fits([(1, 0, 0.9, false)])], &[0]);
        assert_eq!([sets(&few[0]), sets(&few[1])], [vec![1, 2, 3], vec![1]]);
        assert!(deal(&[], &[0]).is_empty());
    }

    #[test]
    fn what_makes_it_hard() {
        let now = [20.0, 40.0, 0.0];
        assert_eq!([share_of(0, &[24.0, 40.0, 90.0], &now), share_of(0, &[20.0, 80.0, 0.0], &now), share_of(0, &[0.0; 3], &now)], [1.0, 0.5, 0.0]);
        let aim = Aim { skill: 0, now: 20.0 };
        let score = |asks: [f64; 3], similarity: f64| aim.score(&asks, &now, similarity);
        assert!(score([23.0, 10.0, 0.0], 1.0) == 1.0 && score([23.0, 10.0, 0.0], 0.0) > score([23.0, 90.0, 0.0], 0.0) && score([23.0, 10.0, 0.0], 0.0) > score([28.0, 10.0, 0.0], 0.0));
    }

    #[test]
    fn a_bit_more_than_now() {
        let folder = std::env::temp_dir().join(format!("osu-mate-practice-{}", crate::entry::id()));
        std::fs::create_dir_all(&folder).unwrap();
        for map in 1..=5 {
            // faster and faster streams
            let notes: String = (0..400).map(|n| format!("{},192,{},1,0\n", 100 + 60 * (n % 2), n * (130 - 10 * map))).collect();
            std::fs::write(folder.join(format!("{map}-x.osu")), format!("osu file format v14\n[Difficulty]\nCircleSize:4\nOverallDifficulty:8\n[TimingPoints]\n0,300,4,1,0,100,1,0\n[HitObjects]\n{notes}")).unwrap();
        }
        let db = Mutex::new(crate::db::open(":memory:".as_ref()).unwrap());
        let files = Files { lazer: None, stable: Default::default() };
        let sources = Sources { files: &files, kept: KeptCharts::at(&folder) };
        let maps: Vec<Value> = (1..=5).map(|map| serde_json::json!({ "mapId": "", "beatmapId": map, "setId": map, "title": "Song", "stars": 4.0, "similarity": 0.5 })).collect();
        let wish = |speed: f64| -> Wish {
            serde_json::from_value(serde_json::json!({ "skills": [{ "id": "speed", "value": speed }, { "id": "flow-aim", "value": 0 }], "comfortStars": 5, "peakStars": 9, "maps": maps, "played": [], "search": false })).unwrap()
        };
        let find = |speed: f64| recommend(&db, &sources, &wish(speed), None, &AtomicBool::new(false), |_| {}).unwrap();
        assert!(find(0.0).is_empty() && wish(1.0).needs_internet());
        let groups = find(10.0);
        let all: Vec<&Pick> = groups.iter().flat_map(|group| group.by_mods.values().flatten()).collect();
        assert!(groups.len() == 1 && groups[0].by_mods.len() == 7 && !all.is_empty());
        assert!(all.iter().all(|pick| pick.value >= 10.1 && pick.after > 10.0 && pick.after < pick.value && !pick.in_library), "{all:?}");
        let json = serde_json::to_value(&groups).unwrap();
        assert!(json[0]["byMods"]["DT"].is_array() && json[0]["skill"] == "speed" && json[0]["label"] == "Speed");
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn found_at_osu() {
        let site = crate::test_http::mock(Box::new(|_, path, _, _| {
            let map = |id: i64, mode: &str, stars: f64| serde_json::json!({ "id": id, "mode": mode, "difficulty_rating": stars, "version": "Hard", "checksum": "ab" });
            let sets = if path.contains("cursor_string=a%2Fb") { vec![map(7, "osu", 5.0)] } else { vec![map(1, "osu", 4.0), map(2, "mania", 5.0), map(3, "osu", 9.0), map(4, "osu", 5.0), map(5, "osu", 4.9)] };
            let next = if path.contains("plays_desc") && !path.contains("cursor") { Some("a/b") } else { None };
            (200, serde_json::json!({ "beatmapsets": [{ "id": 70, "title": "Song", "beatmaps": sets }], "cursor_string": next }).to_string())
        }));
        let osu = Endpoints { osu: site.clone(), site };
        let wish = Wish { skills: Vec::new(), comfort_stars: 0.0, peak_stars: 0.0, maps: Vec::new(), played: [4].into(), search: true };
        let found = search(&osu, "t", &wish, &AtomicBool::new(false), |_| {}).unwrap();
        assert_eq!(found.iter().map(|map| map.beatmap_id).collect::<Vec<_>>(), [7, 5, 1]);
        assert!(found[0].set_id == 70 && found[0].titles.title == "Song" && wish.most_stars() == 7.5);
    }
}
