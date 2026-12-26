//! pp for a chart, whatever the play: by rosu-pp (MaxOhn, MIT), which does what osu! does.
//!
//! The chart panel asks for many plays at once, and again with every number that's typed, always for the
//! same chart. How hard that is takes the longest, so it's remembered.

use std::collections::VecDeque;
use std::sync::{Mutex, PoisonError};

use rosu_pp::any::DifficultyAttributes;
use rosu_pp::catch::CatchPerformance;
use rosu_pp::mania::ManiaPerformance;
use rosu_pp::model::mods::rosu_mods::GameModsIntermode;
use rosu_pp::osu::{OsuPerformance, OsuScoreOrigin};
use rosu_pp::taiko::TaikoPerformance;
use rosu_pp::{Beatmap, Difficulty};
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::paths::Files;

/// Others make no difference to pp, except for the speed, which isn't one of the mods here.
const MODS: [&str; 5] = ["EZ", "NF", "HD", "HR", "FL"];

/// A play: what wasn't the best there is. In osu!mania that's Perfect, elsewhere Great.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Hits {
    pub great: u32,
    pub good: u32,
    pub ok: u32,
    pub meh: u32,
    pub miss: u32,
    /// osu!catch's tiny droplets
    pub tiny_miss: u32,
    /// the most there can be if it isn't said
    pub combo: Option<u32>,
    /// in percent: instead of all counts but the misses
    pub acc: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Outcome {
    pub pp: f64,
    /// from 0 to 1
    pub acc: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    pub mode: u8,
    pub stars: f64,
    /// for a perfect play
    pub max: f64,
    pub max_combo: u32,
    /// how much there is to hit. Long notes count twice, tiny droplets don't.
    pub total: u32,
    pub tiny: u32,
    /// for each of the plays
    pub plays: Vec<Outcome>,
}

/// What makes an osu! chart hard, for the skills.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OsuDiff {
    pub aim: f64,
    pub speed: f64,
    pub stars: f64,
    pub ar: f64,
    pub great_hit_window: f64,
    pub large_ticks: u32,
}

/// A chart at a speed and with mods.
#[derive(Clone, PartialEq)]
struct Asked {
    chart: String,
    mods: String,
    rate: f64,
}

impl Asked {
    fn new(chart: &str, mods: &[String], rate: f64) -> Self {
        let rate = rate.clamp(0.5, 2.0);
        let speed = if rate == 1.0 { None } else { Some(if rate > 1.0 { "DT" } else { "HT" }) };
        let on = MODS.into_iter().filter(|name| mods.iter().any(|on| on == name));
        Self { chart: chart.to_string(), mods: on.chain(speed).collect(), rate }
    }
    fn difficulty(&self) -> Difficulty {
        Difficulty::new().mods(GameModsIntermode::from_acronyms(&self.mods)).clock_rate(self.rate).lazer(true)
    }

    /// How hard it is. `read` gets the chart if it isn't known.
    fn reckon(&self, read: impl FnOnce() -> Result<Vec<u8>>) -> Result<DifficultyAttributes> {
        static KNOWN: Mutex<VecDeque<(Asked, DifficultyAttributes)>> = Mutex::new(VecDeque::new());
        const MOST: usize = 64;
        let known = || KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((_, hard)) = known().iter().find(|(asked, _)| asked == self) {
            return Ok(hard.clone());
        }
        let chart = Beatmap::from_bytes(&read()?).map_err(|_| Error::known("pp-unreadable", "Couldn't read this chart for pp."))?;
        // some would take forever, and osu! doesn't try either
        chart.check_suspicion().map_err(|_| Error::known("pp-suspicious", "There's no pp for this chart, it's too far from a normal one."))?;
        let hard = self.difficulty().calculate(&chart);
        let mut known = known();
        known.push_front((self.clone(), hard.clone()));
        known.truncate(MOST);
        Ok(hard)
    }
}

/// None if the chart isn't for osu!.
pub fn osu_difficulty_from(read: impl FnOnce() -> Result<Vec<u8>>, chart: &str, mods: &[String], rate: f64) -> Result<Option<OsuDiff>> {
    let DifficultyAttributes::Osu(hard) = Asked::new(chart, mods, rate).reckon(read)? else { return Ok(None) };
    Ok(Some(OsuDiff { aim: hard.aim, speed: hard.speed, stars: hard.stars, ar: hard.ar, great_hit_window: hard.great_hit_window, large_ticks: hard.n_large_ticks }))
}

/// For a chart of the library.
pub fn sheet(files: &Files, chart: &str, mods: &[String], rate: f64, plays: &[Hits]) -> Result<Sheet> {
    let read = || files.read(chart).ok_or_else(|| Error::known("chart-missing", "This difficulty's .osu file is missing."));
    sheet_with(read, chart, mods, rate, plays)
}

/// As many of each as were asked for, but never more than there are together. What's left is the last.
fn share_out<const N: usize>(total: u32, counts: [u32; N]) -> ([u32; N], u32) {
    let mut left = total;
    let shares = counts.map(|count| {
        let share = count.min(left);
        left -= share;
        share
    });
    (shares, left)
}

/// What a play is worth, for any of rosu-pp's calculators: they have the same names, but nothing else in
/// common.
macro_rules! outcome {
    ($play:expr, |$state:ident| $acc:expr) => {{
        let failed = |_| Error::known("pp-failed", "Couldn't work out pp for this chart.");
        let mut play = $play;
        let $state = play.generate_state().map_err(failed)?;
        let acc = $acc;
        Ok(Outcome { pp: play.state($state).calculate().map_err(failed)?.pp, acc })
    }};
}

/// For any chart. `chart` is only a name for it.
pub fn sheet_with(read: impl FnOnce() -> Result<Vec<u8>>, chart: &str, mods: &[String], rate: f64, plays: &[Hits]) -> Result<Sheet> {
    let asked = Asked::new(chart, mods, rate);
    let hard = asked.reckon(read)?;
    let (mode, total, tiny) = match &hard {
        DifficultyAttributes::Osu(hard) => (0, hard.n_circles + hard.n_sliders + hard.n_spinners, 0),
        DifficultyAttributes::Taiko(hard) => (1, hard.max_combo, 0),
        DifficultyAttributes::Catch(hard) => (2, hard.n_fruits + hard.n_droplets, hard.n_tiny_droplets),
        // a long note's beginning and end are two
        DifficultyAttributes::Mania(hard) => (3, hard.n_objects + hard.n_hold_notes, 0),
    };
    let worth = |play: &Hits| -> Result<Outcome> {
        let misses = play.miss.min(total);
        match hard.clone() {
            DifficultyAttributes::Osu(hard) => {
                let slider_ends = OsuScoreOrigin::WithSliderAcc { max_large_ticks: hard.n_large_ticks, max_slider_ends: hard.n_sliders };
                let ([miss, meh, ok], great) = share_out(total, [play.miss, play.meh, play.ok]);
                let of = OsuPerformance::new(hard).difficulty(asked.difficulty());
                let of = match play.acc {
                    Some(acc) => of.accuracy(acc).misses(misses),
                    None => of.n300(great).n100(ok).n50(meh).misses(miss),
                };
                let of = if let Some(combo) = play.combo { of.combo(combo) } else { of };
                outcome!(of, |state| state.hitresults.accuracy(slider_ends))
            }
            DifficultyAttributes::Taiko(hard) => {
                let ([miss, ok], great) = share_out(total, [play.miss, play.ok]);
                let of = TaikoPerformance::new(hard).difficulty(asked.difficulty());
                let of = match play.acc {
                    Some(acc) => of.accuracy(acc).misses(misses),
                    None => of.n300(great).n100(ok).misses(miss),
                };
                outcome!(of, |state| state.hitresults.accuracy())
            }
            DifficultyAttributes::Catch(hard) => {
                let of = CatchPerformance::new(hard).difficulty(asked.difficulty()).misses(misses);
                let of = match play.acc {
                    Some(acc) => of.accuracy(acc),
                    None => of.tiny_droplet_misses(play.tiny_miss.min(tiny)),
                };
                let of = if let Some(combo) = play.combo { of.combo(combo) } else { of };
                outcome!(of, |state| state.hitresults.accuracy())
            }
            DifficultyAttributes::Mania(hard) => {
                let ([miss, meh, ok, good, great], perfect) = share_out(total, [play.miss, play.meh, play.ok, play.good, play.great]);
                let of = ManiaPerformance::new(hard).difficulty(asked.difficulty());
                let of = match play.acc {
                    Some(acc) => of.accuracy(acc).misses(misses),
                    None => of.n320(perfect).n300(great).n200(good).n100(ok).n50(meh).misses(miss),
                };
                outcome!(of, |state| state.accuracy(false))
            }
        }
    };
    let max = worth(&Hits::default())?.pp;
    let plays = plays.iter().map(worth).collect::<Result<_>>()?;
    Ok(Sheet { mode, stars: hard.stars(), max, max_combo: hard.max_combo(), total, tiny, plays })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 600 objects, every fifth of them held.
    fn chart(mode: u8) -> Vec<u8> {
        let mut text = format!("osu file format v14\n\n[General]\nMode: {mode}\n\n[Difficulty]\nHPDrainRate:8\nCircleSize:4\nOverallDifficulty:8\nApproachRate:9\nSliderMultiplier:1.4\nSliderTickRate:1\n\n[TimingPoints]\n0,300,4,2,0,100,1,0\n\n[HitObjects]\n");
        for n in 0..600 {
            let (x, time) = (64 + n * 3 % 4 * 128, 1000 + n * 75);
            text += &match (n % 5, mode) {
                (0, 3) => format!("{x},192,{time},128,0,{}:0:0:0:0:\n", time + 60),
                _ => format!("{x},192,{time},1,0,0:0:0:0:\n"),
            };
        }
        text.into_bytes()
    }
    fn of(mode: u8, mods: &[&str], rate: f64, plays: &[Hits]) -> Sheet {
        let mods: Vec<String> = mods.iter().map(|name| name.to_string()).collect();
        sheet_with(|| Ok(chart(mode)), &format!("test {mode}"), &mods, rate, plays).unwrap()
    }

    #[test]
    fn manias_plays() {
        let no = Hits::default;
        let plays = [no(), Hits { good: 10, ..no() }, Hits { good: 20, ..no() }, Hits { miss: 10, ..no() }, Hits { miss: 5000, ..no() }, Hits { acc: Some(98.0), ..no() }];
        let sheet = of(3, &[], 1.0, &plays);
        assert_eq!((sheet.mode, sheet.total, sheet.tiny), (3, 720, 0));
        let [perfect, ten, twenty, missed, all_missed, _] = [0, 1, 2, 3, 4, 5].map(|n: usize| sheet.plays[n].pp);
        assert!(perfect == sheet.max && perfect > 1.0 && sheet.plays[0].acc == 1.0);
        assert!((perfect - 2.0 * ten + twenty).abs() < 1e-9 && missed < ten && all_missed == 0.0);
        assert!((sheet.plays[5].acc - 0.98).abs() < 0.005);
        assert!((of(3, &["NF"], 1.0, &[]).max / sheet.max - 0.75).abs() < 1e-9);
        assert!((of(3, &["EZ", "??"], 1.0, &[]).max / sheet.max - 0.5).abs() < 1e-9);
        let faster = of(3, &[], 1.5, &[]);
        assert!(faster.stars > sheet.stars && faster.max > sheet.max);
    }

    #[test]
    fn the_other_modes() {
        for mode in 0..3 {
            let plays = [Hits { miss: 3, combo: Some(200), ..Hits::default() }, Hits { ok: 9, tiny_miss: 9, ..Hits::default() }, Hits { acc: Some(95.0), ..Hits::default() }];
            let sheet = of(mode, &["HD"], 1.0, &plays);
            assert_eq!((sheet.mode, sheet.total, sheet.max_combo), (mode, 600, 600));
            assert!(sheet.max > 0.0 && sheet.plays[0].pp < sheet.max, "{sheet:?}");
        }
        assert!(osu_difficulty_from(|| Ok(chart(0)), "test 0", &[], 1.0).unwrap().is_some_and(|hard| hard.ar == 9.0));
        assert!(osu_difficulty_from(|| Ok(chart(3)), "test 3", &[], 1.0).unwrap().is_none());
    }

    #[test]
    fn what_is_not_there() {
        let error = sheet(&Files::lazer(std::env::temp_dir().join("no osu here")), &"0".repeat(64), &[], 1.0, &[]).unwrap_err();
        assert_eq!(error.code(), "chart-missing");
        assert_eq!(share_out(10, [4, 8, 3]), ([4, 6, 0], 0));
    }
}
