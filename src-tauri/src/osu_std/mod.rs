//! Skills in osu!, worked out from the plays someone has passed. osu!mania has Etterna's calculator for that, but
//! for osu! there's none, so this is one of osu!mate's own: chart.rs sees what a chart asks for, and whoever plays
//! it well has shown that they can do that. Showing it once isn't enough, though: a skill is the mean of the best
//! five charts for it.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::beatmap::Beatmap;
use crate::{parallel, pp};
use chart::Chart;

mod chart;
mod scale;

/// What each skill is called. The window has them in this order.
pub const SKILLS: [(&str, &str); 11] = [
    ("wide-angle-aim", "Wide angle aim"),
    ("precision", "Precision"),
    ("accuracy", "Accuracy"),
    ("snap-aim", "Snap aim"),
    ("finger-control", "Finger control"),
    ("aim-stamina", "Aim stamina"),
    ("speed", "Speed"),
    ("density-reading", "Density reading"),
    ("tapping-stamina", "Tapping stamina"),
    ("slider-control", "Slider control"),
    ("flow-aim", "Flow aim"),
];

/// The same in the same order.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Skill {
    WideAngle,
    Precision,
    Accuracy,
    Snap,
    FingerControl,
    AimStamina,
    Speed,
    Reading,
    TapStamina,
    Sliders,
    Flow,
}

impl Skill {
    const ALL: [Self; SKILLS.len()] = [
        Self::WideAngle, Self::Precision, Self::Accuracy, Self::Snap, Self::FingerControl, Self::AimStamina, Self::Speed, Self::Reading, Self::TapStamina,
        Self::Sliders, Self::Flow,
    ];
}

/// The mean of the highest values, each of which counts `less` than the one before. 0 without any.
fn top(values: impl IntoIterator<Item = f64>, less: f64, most: usize) -> f64 {
    let mut values: Vec<f64> = values.into_iter().filter(|value| value.is_finite()).collect();
    values.sort_by(|a, b| b.total_cmp(a));
    values.truncate(most);
    let weights = std::iter::successors(Some(1.0), |weight| Some(weight * less));
    let (sum, all) = values.iter().zip(weights).fold((0.0, 0.0), |(sum, all), (value, weight)| (sum + value * weight, all + weight));
    if all > 0.0 { sum / all } else { 0.0 }
}

/// The value that this part of the others isn't above.
fn at(values: &[f64], part: f64) -> f64 {
    let mut values = values.to_vec();
    values.sort_by(f64::total_cmp);
    values.get((values.len().saturating_sub(1) as f64 * part) as usize).copied().unwrap_or_default()
}

pub fn rounded(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

// ── charts ─────────────────────────────────────────────────────────────────

/// A chart as someone plays it.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct Asked {
    /// what its file is known by. The same file always has the same one.
    pub file: String,
    mods: Vec<String>,
    /// × 1000
    rate: i64,
}

impl Asked {
    /// Without a rate it's what the mods usually have.
    pub fn new(file: &str, mods: &[String], rate: Option<f64>) -> Self {
        let mut mods = mods.to_vec();
        mods.sort_unstable();
        let rate = rate.filter(|rate| rate.is_finite() && *rate > 0.0).unwrap_or_else(|| usual_rate(&mods));
        Self { file: file.into(), mods, rate: (rate * 1000.0).round() as i64 }
    }
}

pub fn usual_rate(mods: &[impl AsRef<str>]) -> f64 {
    let has = |names: [&str; 2]| mods.iter().any(|one| names.contains(&one.as_ref()));
    if has(["DT", "NC"]) {
        1.5
    } else if has(["HT", "DC"]) {
        0.75
    } else {
        1.0
    }
}

/// Has to change when anything in chart.rs comes out differently, so that all of them are looked at again.
const VERSION: i64 = 19;

/// What charts ask for, from the last time or looked at now. `read` gives a chart's text; those without one, or that
/// aren't for osu!, are left out. `tell`: how many of the new files are done, of how many.
pub fn look_at(db: &Mutex<Connection>, wanted: impl IntoIterator<Item = Asked>, read: impl Fn(&str) -> Option<Vec<u8>> + Sync, threads: usize, tell: impl Fn(usize, usize) + Sync) -> HashMap<Asked, Chart> {
    let wanted: HashSet<Asked> = wanted.into_iter().collect();
    let db = || db.lock().unwrap_or_else(|broken| broken.into_inner());
    let known = |asked: &Asked| {
        let db = db();
        let mut kept = db.prepare_cached("SELECT data FROM osu_skill_charts WHERE hash = ?1 AND mods = ?2 AND rate = ?3 AND version = ?4").ok()?;
        let kept: Vec<u8> = kept.query_row(params![asked.file, asked.mods.concat(), asked.rate, VERSION], |row| row.get(0)).optional().ok()??;
        serde_json::from_slice(&kept).ok()
    };
    let mut charts: HashMap<Asked, Chart> = HashMap::new();
    let mut new: BTreeMap<String, Vec<Asked>> = BTreeMap::new();
    for asked in wanted {
        match known(&asked) {
            Some(chart) => drop(charts.insert(asked, chart)),
            None => new.entry(asked.file.clone()).or_default().push(asked),
        }
    }
    let new: Vec<_> = new.into_iter().collect();
    let done = AtomicUsize::new(0);
    tell(0, new.len());
    let look_at_file = |(file, all): &(String, Vec<Asked>)| {
        let bytes = read(file)?;
        let text = String::from_utf8_lossy(&bytes);
        let map = Beatmap::read(&text);
        let look = |asked: &Asked| {
            let rate = asked.rate as f64 / 1000.0;
            let hard = pp::osu_difficulty_from(|| Ok(bytes.clone()), file, &asked.mods, rate).ok()??;
            let chart = chart::look(&map, &asked.mods, rate, &hard)?;
            // it can always be looked at again
            let _ = db().execute(
                "REPLACE INTO osu_skill_charts (hash, mods, rate, version, data) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![file, asked.mods.concat(), asked.rate, VERSION, serde_json::to_vec(&chart).ok()?],
            );
            Some((asked.clone(), chart))
        };
        Some(all.iter().filter_map(look).collect::<Vec<_>>())
    };
    let found = parallel::map(&new, threads, |file| {
        let found = look_at_file(file);
        tell(done.fetch_add(1, Ordering::Relaxed) + 1, new.len());
        found
    });
    charts.extend(found.into_iter().flatten());
    charts
}

impl Chart {
    /// What someone's skills would have to be.
    pub fn ratings(&self) -> [f64; SKILLS.len()] {
        std::array::from_fn(|skill| scale::rating(skill, self.asks[skill]))
    }
}

// ── plays ──────────────────────────────────────────────────────────────────

/// A play that was passed.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Pass {
    /// the difficulty, whatever it's known by
    pub map: String,
    pub mods: Vec<String>,
    pub rate: Option<f64>,
    pub stable: bool,
    /// how many of each judgement, by lazer's names
    pub hits: HashMap<String, f64>,
    /// ms since 1970
    pub date: f64,
}

impl Pass {
    /// Someone else did a part of it.
    fn helped(&self) -> bool {
        self.mods.iter().any(|one| ["RX", "AP", "AT", "CN", "TD"].contains(&one.as_str()))
    }

    /// What it shows of each skill.
    fn worth(&self, chart: &Chart) -> [f64; SKILLS.len()] {
        let count = |name: &str| self.hits.get(name).copied().unwrap_or_default();
        let [great, ok, meh, miss] = ["great", "ok", "meh", "miss"].map(count);
        let all = great + ok + meh + miss;
        if all <= 0.0 {
            return Default::default();
        }
        let steady = (-4.0 * miss / all).exp();
        let clean = ((great + ok / 3.0 + meh / 6.0) / all).powi(2) * steady;
        std::array::from_fn(|at| {
            let (asked, how) = match Skill::ALL[at] {
                // that's in how it was played, and not in the chart
                Skill::Accuracy if chart.asks[at] > 0.0 => (in_time(great, all, chart.window) * chart.load, steady),
                Skill::Sliders => (chart.asks[at], clean * self.followed(chart)),
                _ => (chart.asks[at], clean),
            };
            scale::rating(at, asked) * how
        })
    }

    /// How much of the sliders was followed to the end. stable doesn't say, so there it doesn't count.
    fn followed(&self, chart: &Chart) -> f64 {
        let part = |name: &str, all: u32| match self.hits.get(name) {
            _ if all == 0 => Some(1.0),
            Some(hit) if (0.0..=all.into()).contains(hit) => Some(hit / f64::from(all)),
            _ => None,
        };
        if self.stable || self.mods.iter().any(|one| one == "CL") {
            return 0.0;
        }
        part("slider_tail_hit", chart.sliders).zip(part("large_tick_hit", chart.ticks)).map_or(0.0, |(ends, ticks)| ends * ticks)
    }
}

/// How close to the right time the hits were, by how many of them were a 300 when that can be `window` ms off. A few
/// lucky hits don't say much, so it's what they were at least, with 95 % certainty.
fn in_time(great: f64, all: f64, window: f64) -> f64 {
    // Wilson's interval
    const SURE: f64 = 1.645;
    let part = great / all;
    let extra = SURE * SURE / all;
    let least = (part + extra / 2.0 - SURE * ((part * (1.0 - part) + extra / 4.0) / all).sqrt()) / (1.0 + extra);
    // which normal distribution has that many within the window (Winitzki's inverse error function)
    let least = least.clamp(0.001, 0.99999);
    let log = (1.0 - least * least).ln();
    let half = 2.0 / (std::f64::consts::PI * 0.147) + log / 2.0;
    let deviations = ((half * half - log / 0.147).sqrt() - half).sqrt() * std::f64::consts::SQRT_2;
    30.0 / (window / deviations).max(3.0)
}

// ── skills ─────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct Skills {
    pub skills: Vec<OneSkill>,
    pub overall: f64,
    /// after every day that made one of them better
    trend: Vec<Day>,
    summary: Summary,
}

#[derive(Debug, Serialize)]
pub struct OneSkill {
    id: &'static str,
    label: &'static str,
    value: f64,
    /// of 1; that's from ten charts on
    confidence: f64,
    /// the best five
    evidence: Vec<Evidence>,
}

#[derive(Debug, Serialize)]
struct Evidence {
    /// where it is in the plays
    play: usize,
    worth: f64,
}

#[derive(Debug, Serialize)]
struct Day {
    /// its last play
    date: f64,
    /// overall and then each skill
    values: Vec<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    plays: usize,
    /// how many charts could be looked at
    maps: usize,
    /// what they usually play, and the hardest
    comfort_stars: f64,
    peak_stars: f64,
}

/// The best that was shown on each chart.
type Best<'p> = HashMap<&'p str, (f64, usize)>;

fn best_five(best: &Best) -> Vec<(f64, usize)> {
    let mut best: Vec<_> = best.values().copied().collect();
    best.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    best.truncate(5);
    best
}

/// Five are needed, so with fewer the others are 0.
fn value(best: &Best) -> f64 {
    rounded(best_five(best).iter().map(|(worth, _)| worth).sum::<f64>() / 5.0)
}

fn overall(values: &[f64]) -> f64 {
    rounded(top(values.iter().copied().filter(|value| *value > 0.0), 0.8, SKILLS.len()))
}

/// The skills that `passes` show. `file` says what a play's difficulty is known by in `charts`.
pub fn skills<'p>(passes: &'p [Pass], charts: &HashMap<Asked, Chart>, file: impl Fn(&'p Pass) -> Option<&'p str>) -> Skills {
    let chart_of = |pass: &'p Pass| charts.get(&Asked::new(file(pass)?, &pass.mods, pass.rate));
    let mut rated: Vec<_> = (0..).zip(passes).filter(|(_, pass)| !pass.helped()).filter_map(|(at, pass)| Some((at, pass, chart_of(pass)?))).collect();
    let stars: Vec<f64> = rated.iter().map(|(.., chart)| chart.stars).collect();
    rated.sort_by(|a, b| a.1.date.total_cmp(&b.1.date));

    let mut best: [Best; SKILLS.len()] = Default::default();
    let mut trend = Vec::new();
    let day = |pass: &Pass| (pass.date / 86_400_000.0).floor();
    for today in rated.chunk_by(|a, b| day(a.1) == day(b.1)) {
        let mut better = false;
        for (at, pass, chart) in today {
            for (best, worth) in best.iter_mut().zip(pass.worth(chart)).filter(|(_, worth)| *worth > 0.0) {
                let before = best.entry(&pass.map).or_default();
                if worth > before.0 {
                    *before = (worth, *at);
                    better = true;
                }
            }
        }
        if let Some((_, last, _)) = today.last().filter(|_| better) {
            let mut values: Vec<f64> = best.iter().map(value).collect();
            values.insert(0, overall(&values));
            trend.push(Day { date: last.date, values });
        }
    }

    let one = |((id, label), best): (&(&'static str, &'static str), &Best)| {
        let evidence = best_five(best).into_iter().map(|(worth, play)| Evidence { play, worth: rounded(worth) }).collect();
        OneSkill { id, label, value: value(best), confidence: (best.len() as f64 / 10.0).min(1.0), evidence }
    };
    let maps: HashSet<&str> = rated.iter().map(|(_, pass, _)| pass.map.as_str()).collect();
    Skills {
        skills: SKILLS.iter().zip(&best).map(one).collect(),
        overall: overall(&best.iter().map(value).collect::<Vec<_>>()),
        trend,
        summary: Summary { plays: passes.len(), maps: maps.len(), comfort_stars: rounded(at(&stars, 0.5)), peak_stars: rounded(at(&stars, 0.95)) },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chart() -> Chart {
        Chart { asks: [2.0; SKILLS.len()], stars: 5.0, load: 1.0, window: 20.0, objects: 1000, sliders: 137, ticks: 3 }
    }
    fn pass(hits: &[(&str, f64)]) -> Pass {
        Pass { map: "a".into(), hits: hits.iter().map(|(name, count)| (name.to_string(), *count)).collect(), ..Pass::default() }
    }

    #[test]
    fn means() {
        assert_eq!([top([], 0.5, 9), top([1.0, 3.0], 0.5, 9), top([1.0, 3.0, f64::NAN], 0.5, 1)], [0.0, 7.0 / 3.0, 3.0]);
        assert_eq!([at(&[], 0.5), at(&[3.0, 1.0, 2.0], 0.5), at(&[3.0, 1.0, 2.0], 0.95), at(&[3.0, 1.0, 2.0], 1.0)], [0.0, 2.0, 2.0, 3.0]);
        let asked = |mods: &[&str], rate| Asked::new("x", &mods.iter().map(|one| one.to_string()).collect::<Vec<_>>(), rate).rate;
        assert_eq!([asked(&["DT"], None), asked(&["DT"], Some(1.2)), asked(&["DC"], Some(f64::NAN)), asked(&["HD"], Some(0.0))], [1500, 1200, 750, 1000]);
        for (skill, (id, _)) in Skill::ALL.iter().zip(SKILLS) {
            assert_eq!(SKILLS[*skill as usize].0, id);
        }
    }

    #[test]
    fn what_a_play_shows() {
        let of = |skill: Skill, hits: &[(&str, f64)]| pass(hits).worth(&chart())[skill as usize];
        assert_eq!(of(Skill::Speed, &[("great", 1000.0)]), scale::rating(Skill::Speed as usize, 2.0));
        assert!(of(Skill::Speed, &[("great", 990.0), ("miss", 10.0)]) < of(Skill::Speed, &[("great", 990.0), ("ok", 10.0)]));
        let clean = of(Skill::Accuracy, &[("great", 990.0), ("ok", 10.0)]);
        assert!(clean > of(Skill::Accuracy, &[("great", 500.0), ("ok", 500.0)]) && clean > of(Skill::Accuracy, &[("great", 99.0), ("ok", 1.0)]));
        assert_eq!(pass(&[]).worth(&chart()), [0.0; SKILLS.len()]);

        let sliders = |ends: f64, ticks: Option<f64>| of(Skill::Sliders, &[("great", 1000.0), ("slider_tail_hit", ends), ("large_tick_hit", ticks.unwrap_or(-1.0))]);
        let all = sliders(137.0, Some(3.0));
        assert!(all > sliders(100.0, Some(3.0)) && sliders(100.0, Some(3.0)) > sliders(100.0, Some(2.0)) && sliders(100.0, Some(2.0)) > 0.0);
        // nobody knows, or it can't be
        assert_eq!([sliders(0.0, Some(3.0)), sliders(138.0, Some(3.0)), sliders(137.0, None), of(Skill::Sliders, &[("great", 1.0)])], [0.0; 4]);
        for (stable, mods) in [(true, vec![]), (false, vec!["CL".to_string()])] {
            let play = Pass { stable, mods, ..pass(&[("great", 1000.0), ("slider_tail_hit", 137.0), ("large_tick_hit", 3.0)]) };
            assert_eq!(play.worth(&chart())[Skill::Sliders as usize], 0.0);
        }
    }

    #[test]
    fn five_charts_make_a_skill() {
        const DAY: f64 = 86_400_000.0;
        let play = |map: &str, date: f64, misses: f64| Pass { map: map.into(), date, ..pass(&[("great", 1000.0 - misses), ("miss", misses)]) };
        let mut passes = vec![play("a", 9.0 * DAY, 0.0), play("a", DAY + 5.0, 50.0), play("b", DAY, 0.0), play("a", 5.0 * DAY, 200.0), play("gone", 0.0, 0.0)];
        passes.push(Pass { mods: vec!["RX".into()], ..play("c", 20.0 * DAY, 0.0) });
        let charts: HashMap<_, _> = ["a", "b", "c"].map(|file| (Asked::new(file, &[], None), chart())).into();
        let found = skills(&passes, &charts, |pass| Some(&pass.map));
        let speed = &found.skills[Skill::Speed as usize];
        let full = scale::rating(Skill::Speed as usize, 2.0);
        assert_eq!((speed.value, speed.confidence, speed.evidence.iter().map(|one| one.play).collect::<Vec<_>>()), (rounded(full * 0.4), 0.2, vec![0, 2]));
        // the day that wasn't better isn't there
        assert_eq!(found.trend.iter().map(|day| day.date).collect::<Vec<_>>(), [DAY + 5.0, 9.0 * DAY]);
        let last = found.trend.last().unwrap();
        assert!(last.values.len() == 12 && last.values[0] == found.overall && last.values[7] == speed.value && found.trend[0].values[7] < speed.value);
        assert_eq!((found.summary.plays, found.summary.maps, found.summary.peak_stars), (6, 2, 5.0));
    }

    #[test]
    fn looked_at_once() {
        let db = Mutex::new(crate::db::open(":memory:".as_ref()).unwrap());
        let notes: String = (0..100).map(|n| format!("{},192,{},1,0\n", 100 + 100 * (n % 2), n * 100)).collect();
        let text = format!("osu file format v14\n[Difficulty]\nCircleSize:4\nOverallDifficulty:8\n[TimingPoints]\n0,300,4,1,0,100,1,0\n[HitObjects]\n{notes}");
        let asked = |file: &str, mods: &[&str]| Asked::new(file, &mods.iter().map(|one| one.to_string()).collect::<Vec<_>>(), None);
        let wanted = [asked("a", &[]), asked("a", &["HD", "DT"]), asked("a", &["DT", "HD"]), asked("none", &[])];
        let found = look_at(&db, wanted.clone(), |file| (file == "a").then(|| text.clone().into()), 2, |_, _| {});
        assert!(found.len() == 2 && found[&wanted[1]].stars > found[&wanted[0]].stars);
        assert!(found[&wanted[1]].ratings()[Skill::Speed as usize] > found[&wanted[0]].ratings()[Skill::Speed as usize]);
        assert_eq!(look_at(&db, wanted, |file| if file == "a" { panic!("it's known") } else { None }, 2, |_, _| {}), found);
    }
}
