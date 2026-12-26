//! How hard an osu!mania chart is for Etterna ("MSD"), all in all and for each of its seven skillsets, and what
//! a play of it is worth there ("SSR"). It's Etterna's own calculator, built in from `minacalc/`. It's
//! made for 4K and knows 5K to 7K a little.

use std::ffi::{c_float, c_int, c_uint, c_void};

use serde::Serialize;

use crate::chart::Chart;

/// Everything that starts at one moment, a bit for each column.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
struct Row {
    columns: c_uint,
    seconds: c_float,
}

/// The order is the calculator's.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Msd {
    pub overall: c_float,
    pub stream: c_float,
    pub jumpstream: c_float,
    pub handstream: c_float,
    pub stamina: c_float,
    pub jackspeed: c_float,
    pub chordjack: c_float,
    pub technical: c_float,
}

/// 0.7 to 2.0 times the speed, a tenth apart.
const RATES: usize = 14;

// The calculator throws exceptions at some charts, and one that gets to Rust ends osu!mate. minacalc/Guarded.cpp
// catches them and gives another number than 0.
extern "C" {
    fn create_calc() -> *mut c_void;
    fn destroy_calc(calc: *mut c_void);
    fn guarded_calc_at_rate(calc: *mut c_void, rows: *const Row, count: usize, rate: c_float, goal: c_float, keys: c_uint, ssr: c_int, out: *mut Msd) -> c_int;
    fn guarded_calc_all_rates(calc: *mut c_void, rows: *const Row, count: usize, keys: c_uint, ssr: c_int, out: *mut [Msd; RATES]) -> c_int;
    #[cfg(test)]
    fn calc_version() -> c_int;
    #[cfg(test)]
    fn guarded_selftest() -> c_int;
}

/// It remembers things while it works, so every thread has its own.
struct Calculator(*mut c_void);

impl Drop for Calculator {
    fn drop(&mut self) {
        // SAFETY: it's from create_calc, and nobody else has it
        unsafe { destroy_calc(self.0) }
    }
}
thread_local! {
    // SAFETY: it needs nothing
    static CALCULATOR: Calculator = Calculator(unsafe { create_calc() });
}

impl Msd {
    const SKILLS: [&'static str; 7] = ["stream", "jumpstream", "handstream", "stamina", "jackspeed", "chordjack", "technical"];

    /// All in all, and then the skillsets.
    pub fn to_array(self) -> [f32; 8] {
        [self.overall, self.stream, self.jumpstream, self.handstream, self.stamina, self.jackspeed, self.chordjack, self.technical]
    }
    /// What it needs the most of.
    pub fn top_skill(&self) -> &'static str {
        let all = self.to_array();
        let most = all[1..].iter().copied().fold(f32::MIN, f32::max);
        Self::SKILLS.into_iter().zip(&all[1..]).find(|(_, skill)| **skill == most).map_or(Self::SKILLS[0], |(name, _)| name)
    }
    fn rounded(self) -> Self {
        let round = |value: f32| if value.is_finite() { (value * 100.0).round() / 100.0 } else { 0.0 };
        let [overall, stream, jumpstream, handstream, stamina, jackspeed, chordjack, technical] = self.to_array().map(round);
        Self { overall, stream, jumpstream, handstream, stamina, jackspeed, chordjack, technical }
    }
}

/// Where long notes end doesn't matter to Etterna.
fn rows(chart: &Chart) -> Vec<Row> {
    let mut notes: Vec<(i32, u8)> = chart.objects.iter().map(|note| (note.time, note.lane)).collect();
    notes.sort_unstable();
    let row = |notes: &[(i32, u8)]| Row { columns: notes.iter().fold(0, |columns, (_, lane)| columns | 1 << lane), seconds: notes[0].0 as f32 / 1000.0 };
    notes.chunk_by(|a, b| a.0 == b.0).map(row).collect()
}

/// The rows of a chart that can be rated.
fn rateable(chart: &Chart) -> Option<Vec<Row>> {
    let known = chart.mode == 3 && (4..=7).contains(&chart.keys);
    known.then(|| rows(chart)).filter(|rows| rows.len() > 1)
}

fn at(chart: &Chart, rate: f64, goal: f64, ssr: bool) -> Option<Msd> {
    let rows = rateable(chart)?;
    let (rate, goal) = (rate.clamp(0.5, 3.0) as f32, goal.clamp(0.0, 1.0) as f32);
    let mut out = Msd::default();
    // SAFETY: the calculator is this thread's, and the rows and what it writes to are there until it's done
    let failed = CALCULATOR.with(|calc| unsafe { guarded_calc_at_rate(calc.0, rows.as_ptr(), rows.len(), rate, goal, chart.keys.into(), ssr.into(), &mut out) });
    Some(out.rounded()).filter(|msd| failed == 0 && msd.overall > 0.0)
}

/// None for charts it isn't made for.
pub fn rate(chart: &Chart, rate: f64) -> Option<Msd> {
    at(chart, rate, 0.93, false)
}
/// What a play is worth, by its Wife percentage from 0 to 1 (see wife.rs). More than 96.5% is worth no more.
pub fn ssr(chart: &Chart, rate: f64, wife: f64) -> Option<Msd> {
    at(chart, rate, wife, true)
}

/// At 0.7, 0.8 … 2.0 times the speed.
pub fn all_rates(chart: &Chart) -> Option<Vec<Msd>> {
    let rows = rateable(chart)?;
    let mut out = [Msd::default(); RATES];
    // SAFETY: as above
    let failed = CALCULATOR.with(|calc| unsafe { guarded_calc_all_rates(calc.0, rows.as_ptr(), rows.len(), chart.keys.into(), 0, &mut out) });
    let rates = out.map(Msd::rounded);
    (failed == 0 && rates.iter().any(|msd| msd.overall > 0.0)).then(|| rates.to_vec())
}

/// The same for every speed a chart was made faster or slower to, and for one that was uploaded twice: the
/// notes one after the other, without their times (FNV-1a).
pub fn notes_key(chart: &Chart) -> Option<String> {
    if chart.mode != 3 || chart.objects.is_empty() {
        return None;
    }
    let numbers = std::iter::once(u32::from(chart.keys)).chain(rows(chart).into_iter().map(|row| row.columns));
    let mix = |hash: u64, byte: u8| (hash ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3);
    Some(format!("{:016x}", numbers.flat_map(u32::to_le_bytes).fold(0xcbf2_9ce4_8422_2325, mix)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chart::{HitObject, Kind};

    fn chart(keys: u8, notes: &[(i32, u8)]) -> Chart {
        let objects = notes.iter().map(|&(time, lane)| HitObject { time, end: time, x: 0, kind: Kind::Circle, lane }).collect();
        Chart { mode: 3, keys, od: 8.0, timing: vec![], objects, breaks: vec![] }
    }
    /// A minute with two notes and one in turn.
    fn jumpstream() -> Chart {
        let notes: Vec<_> = (0..720).flat_map(|n| [Some((n * 83, (n % 4) as u8)), (n % 2 == 0).then_some((n * 83, ((n + 2) % 4) as u8))]).flatten().collect();
        chart(4, &notes)
    }

    #[test]
    fn the_calculator_is_the_right_one_and_guarded() {
        // SAFETY: neither needs anything
        assert_eq!(unsafe { (calc_version(), guarded_selftest()) }, (527, 1));
    }

    #[test]
    fn notes_of_one_moment_are_a_row() {
        let rows = rows(&chart(4, &[(0, 0), (0, 2), (125, 1), (250, 3)]));
        assert_eq!(rows.iter().map(|row| (row.columns, row.seconds)).collect::<Vec<_>>(), [(0b101, 0.0), (0b10, 0.125), (0b1000, 0.25)]);
    }

    #[test]
    fn ratings_go_together() {
        let chart = jumpstream();
        let one = rate(&chart, 1.0).unwrap();
        assert!((5.0..40.0).contains(&one.overall) && rate(&chart, 1.5).unwrap().overall > one.overall * 1.2, "{one:?}");
        let all = all_rates(&chart).unwrap();
        assert!(all.len() == 14 && (all[3].overall - one.overall).abs() < 0.05);
        let [poor, good, best] = [0.85, 0.965, 0.99].map(|wife| ssr(&chart, 1.0, wife).unwrap());
        assert!(poor.overall < one.overall && good.overall > one.overall && best == good);
        let skill = Msd::SKILLS.iter().position(|name| *name == one.top_skill()).unwrap();
        assert!(one.to_array()[1..].iter().all(|other| *other <= one.to_array()[skill + 1]));
        assert_eq!((rate(&super::tests::chart(4, &[(0, 0)]), 1.0), rate(&super::tests::chart(9, &[(0, 0), (9, 1)]), 1.0)), (None, None));
    }

    #[test]
    fn the_key_is_for_the_notes_alone() {
        let notes: Vec<(i32, u8)> = (0..200).map(|n| (1000 + n * 120, (n * 7 % 4) as u8)).collect();
        let faster: Vec<_> = notes.iter().map(|(time, lane)| (time * 10 / 11, *lane)).collect();
        let mut other = notes.clone();
        other[50].1 = (other[50].1 + 1) % 4;
        let key = notes_key(&chart(4, &notes));
        assert_eq!(key, notes_key(&chart(4, &faster)));
        assert_ne!(key, notes_key(&chart(4, &other)));
        assert_ne!(key, notes_key(&chart(5, &notes)));
        assert_eq!(notes_key(&chart(4, &[])), None);
    }
}
