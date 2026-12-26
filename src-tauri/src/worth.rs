//! What osu!mania plays are worth: how hard the chart is as fast as it was played, and the play as Etterna would
//! count it. It takes a while, so it's kept for the next time.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection};
use serde_json::{Map, Value};

use crate::chart::Chart;
use crate::error::Result;
use crate::paths::Files;
use crate::vibro::{self, Verdict};
use crate::{analysis, charts, db, parallel, stars, wife};

/// A chart's file and how fast it is, × 100.
pub type Fast = (String, u32);
/// The same with how good a play was, its Wife% × 10000.
pub type Played = (String, u32, u32);

/// How fast something is, × 100, if the library has no stars for that. It has them for 1, 0.75 and 1.5.
pub fn odd_rate(rate: Option<f64>) -> Option<u32> {
    Some((rate? * 100.0).round() as u32).filter(|rate| ![0, 75, 100, 150].contains(rate))
}

pub fn stars_at(chart: &Chart, rate: u32) -> f64 {
    stars::round2(stars::mania(chart, f64::from(rate) / 100.0)).into()
}

/// The stars that are known.
pub fn known_stars(db: &Connection) -> Result<HashMap<Fast, f64>> {
    let mut all = db.prepare("SELECT hash, rate, sr FROM rate_stars WHERE version = ?1")?;
    let all = all.query_map([analysis::VERSION], |row| Ok(((row.get(0)?, row.get(1)?), row.get(2)?)))?;
    Ok(all.collect::<rusqlite::Result<_>>()?)
}

/// And those that aren't yet. Charts that can't be read have none.
pub fn all_stars(db: &Connection, files: &Files, wanted: impl Iterator<Item = Fast>) -> Result<HashMap<Fast, f64>> {
    let mut known = known_stars(db)?;
    let new = by_chart(wanted.filter(|fast| !known.contains_key(fast)));
    let found = parallel::map(&new, parallel::threads(), |(key, rates)| {
        let chart = charts::load(files, key).ok()?;
        Some(rates.iter().map(|rate| ((key.clone(), *rate), stars_at(&chart, *rate))).filter(|(_, stars)| *stars > 0.0).collect::<Vec<_>>())
    });
    let mut keep = db::Rows::into(db, "REPLACE", "rate_stars", &["hash", "rate", "version", "sr"])?;
    for ((key, rate), stars) in found.into_iter().flatten() {
        keep.put(params![key, rate, analysis::VERSION, stars])?;
        known.insert((key, rate), stars);
    }
    Ok(known)
}

/// So that each chart is only read once.
fn by_chart<T: Eq + std::hash::Hash>(all: impl Iterator<Item = (String, T)>) -> Vec<(String, HashSet<T>)> {
    let mut charts: HashMap<String, HashSet<T>> = HashMap::new();
    for (chart, one) in all {
        charts.entry(chart).or_default().insert(one);
    }
    charts.into_iter().collect()
}

// ── Etterna ────────────────────────────────────────────────────────────────

/// What it says about a play.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Worth {
    /// its SSR: all in all, then stream, jumpstream, handstream, stamina, jackspeed, chordjack and technical
    pub ssr: Option<[f32; 8]>,
    /// vibro::Verdict's number
    pub vibro: u8,
}

/// Has to change when anything comes out differently. The first part is the version of the calculator and of
/// what wife.rs does.
const VERSION: i64 = 52_702 * 100_000 + vibro::VERSION;

/// How good a play was as Etterna counts, its Wife%. A play of another chart than the one in the file has none.
pub fn wife_of(hits: &Map<String, Value>, od: f64, mods: &[String], classic: bool) -> Option<f64> {
    let other_chart = |acronym: &str| {
        let keys = acronym.strip_suffix('K').is_some_and(|count| matches!(count.as_bytes(), [b'1'..=b'8']));
        keys || ["HO", "IN", "NR", "RD", "CS", "DS", "AT", "CN"].contains(&acronym)
    };
    if mods.iter().any(|acronym| other_chart(acronym)) {
        return None;
    }
    wife::estimate(hits, od, mods, classic)
}

/// What plays of a chart are worth, each as its speed and Wife%.
pub fn of<'p>(chart: &'p Chart, plays: impl IntoIterator<Item = (u32, f64)> + 'p) -> impl Iterator<Item = Worth> + 'p {
    let mut verdicts: HashMap<u32, Verdict> = HashMap::new();
    plays.into_iter().map(move |(rate, wife)| {
        let speed = f64::from(rate) / 100.0;
        let verdict = verdicts.entry(rate).or_insert_with(|| vibro::check(chart, speed));
        Worth { ssr: vibro::ssr(chart, speed, wife, verdict), vibro: verdict.code() }
    })
}

/// What all of these are worth, from the last time or worked out now.
pub fn all(db: &Connection, files: &Files, wanted: impl Iterator<Item = Played>) -> Result<HashMap<Played, Worth>> {
    let mut known = HashMap::new();
    let mut kept = db.prepare("SELECT hash, rate, wife, ssr, vibro FROM play_ssr WHERE version = ?1")?;
    let mut kept = kept.query([VERSION])?;
    while let Some(row) = kept.next()? {
        let ssr = row.get::<_, Option<String>>(3)?.and_then(|ssr| serde_json::from_str(&ssr).ok());
        known.insert((row.get(0)?, row.get(1)?, row.get(2)?), Worth { ssr, vibro: row.get::<_, Option<u8>>(4)?.unwrap_or_default() });
    }
    let new = by_chart(wanted.filter(|play| !known.contains_key(play)).map(|(chart, rate, wife)| (chart, (rate, wife))));
    let found = parallel::map(&new, parallel::threads(), |(key, plays)| {
        let chart = charts::load(files, key).ok()?;
        let worths = of(&chart, plays.iter().map(|(rate, wife)| (*rate, f64::from(*wife) / 10_000.0)));
        Some(plays.iter().map(|(rate, wife)| (key.clone(), *rate, *wife)).zip(worths).collect::<Vec<_>>())
    });
    let mut keep = db::Rows::into(db, "REPLACE", "play_ssr", &["hash", "rate", "wife", "version", "ssr", "vibro"])?;
    for (play, worth) in found.into_iter().flatten() {
        let ssr = worth.ssr.map(|ssr| serde_json::to_string(&ssr)).transpose()?;
        keep.put(params![play.0, play.1, play.2, VERSION, ssr, worth.vibro])?;
        known.insert(play, worth);
    }
    Ok(known)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worked_out_once() {
        let folder = std::env::temp_dir().join(format!("osu-mate-worth-{}", crate::entry::id()));
        let db = db::open(&folder.join("library.db")).unwrap();
        let hash = "ab".repeat(32);
        let file = crate::paths::lazer_file(&folder, &hash).unwrap();
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let notes: String = (0..400).map(|n| format!("{},192,{},1,0,0:0:0:0:\n", 64 + 128 * (n % 4), 1000 + n * 90)).collect();
        let text = format!("osu file format v14\n[General]\nMode: 3\n[Difficulty]\nCircleSize:4\nOverallDifficulty:8\n[TimingPoints]\n0,300,4,1,0,100,1,0\n[HitObjects]\n{notes}");
        std::fs::write(&file, &text).unwrap();
        let files = Files::lazer(&folder);

        let fast = [(hash.clone(), 90), (hash.clone(), 120), ("cd".repeat(32), 90)];
        let stars = all_stars(&db, &files, fast.iter().cloned()).unwrap();
        assert!(stars.len() == 2 && 0.0 < stars[&fast[0]] && stars[&fast[0]] < stars[&fast[1]], "{stars:?}");
        assert_eq!(stars[&fast[0]], stars_at(&crate::chart::parse(&text), 90));
        let plays = [(hash.clone(), 100, 9300), (hash.clone(), 100, 9700), (hash.clone(), 120, 9300)];
        let worth = all(&db, &files, plays.iter().cloned().chain(plays.iter().cloned())).unwrap();
        let ssr = |at: usize| worth[&plays[at]].ssr.unwrap()[0];
        assert!(worth.len() == 3 && 0.0 < ssr(0) && ssr(0) < ssr(1) && ssr(0) < ssr(2), "{worth:?}");

        // now it's known without the file
        std::fs::remove_file(&file).unwrap();
        assert_eq!(all_stars(&db, &files, fast.iter().cloned()).unwrap(), stars);
        assert_eq!(all(&db, &files, plays.iter().cloned()).unwrap(), worth);
        drop(db);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn which_plays() {
        assert_eq!([None, Some(1.0), Some(0.75), Some(1.5), Some(0.9), Some(1.204), Some(0.0)].map(odd_rate), [None, None, None, None, Some(90), Some(120), None]);
        let hits = serde_json::from_str(r#"{"perfect": 900, "great": 80, "miss": 2}"#).unwrap();
        let wife = |mods: &str| wife_of(&hits, 8.0, &mods.split_whitespace().map(String::from).collect::<Vec<_>>(), false).is_some();
        assert_eq!(["", "DT HD", "HO", "HD 7K", "9K", "K"].map(wife), [true, true, false, false, true, true]);
    }
}
