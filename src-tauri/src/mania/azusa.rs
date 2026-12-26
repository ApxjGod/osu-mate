//! "Azusa", ManiaMapAnalyser's number for which dan a 4K chart is, if it has few long notes. -2 to 0 are the Intro
//! dans, 1 to 10 the Reform ones, 11 is Alpha and 20 Kappa.
//!
//! It goes through the notes and follows five skills, each a strain that wears off. Their peaks and averages
//! give a number, which is mixed with the stars of Daniel and Sunny. What comes out is then moved to where
//! charts with a known dan are.

use super::rating::{stars, Model};
use super::Note;

/// None for charts it isn't made for. `sunny` is the stars it has by Sunny.
pub fn number(notes: &[Note], keys: usize, od: f64, long: f64, rate: f64, sunny: f64) -> Option<f64> {
    if keys != 4 || long > 0.18 || notes.len() < 80 {
        return None;
    }
    let rate = if rate.is_finite() && rate > 0.0 { rate } else { 1.0 };
    let shape = Shape::new(&taps(notes, 1.0 / rate));
    let own = shape.number();
    let sunny = if long == 0.0 { sunny } else { stars(notes, keys, od, rate, Model::SunnyWithoutLong)? };
    let sunny = round((2.85 + 1.33 * sunny).clamp(-2.0, 20.0));
    let daniels = stars(notes, keys, od, rate, Model::Daniel)?;
    let daniel = daniels_dan(daniels).unwrap_or_else(|| {
        // it's not made for easier and harder ones, so it's only for how much the speed changes
        let guess = if daniels >= 6.56 { 11.0 + ((daniels - 6.56) / 0.58).min(9.99) } else { -2.0 + 13.0 * (daniels / 6.56).max(0.0).powf(1.72) };
        let guess = round(guess);
        let faster = rate - 1.0;
        let share = if faster < 0.0 { -faster * 0.43 } else { faster * 0.35 };
        if own.max(sunny).max(guess) < 14.0 { guess * share.min(1.0) } else { guess }
    });

    let mixed = mix(own, daniel, sunny, &shape);
    let there = on_lines(mixed.clamp(-2.0, 20.0), &KNOWN);
    let dan = (there + towards(there, daniel, sunny)).clamp(-2.0, 20.0);
    dan.is_finite().then_some(dan)
}

fn round(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

struct Tap {
    ms: f64,
    column: usize,
    /// how many are hit with it, and it
    together: usize,
}

fn taps(notes: &[Note], each: f64) -> Vec<Tap> {
    let mut notes: Vec<(i32, usize)> = notes.iter().map(|note| (note.time, note.column.min(3))).collect();
    notes.sort_unstable();
    let mut taps: Vec<Tap> = notes.iter().map(|(time, column)| Tap { ms: f64::from(*time) * each, column: *column, together: 1 }).collect();
    let mut first = 0;
    for n in 1..=taps.len() {
        if taps.get(n).is_none_or(|tap| tap.ms - taps[first].ms > 2.0 * each) {
            taps[first..n].iter_mut().for_each(|tap| tap.together = n - first);
            first = n;
        }
    }
    taps
}

/// What there is to a chart.
struct Shape {
    /// speed, stamina, chords, technique and jacks, at each note
    skills: [Vec<f64>; 5],
    /// notes a second, for a quarter and for half a second
    quarter: Vec<f64>,
    half: Vec<f64>,
    seconds: f64,
    /// how much more one column has than the others, from 0 to 1
    anchor: f64,
    /// how many notes are in chords, from 0 to 1
    chords: f64,
    /// how fast most of the jacks are
    jacks: f64,
}

impl Shape {
    fn new(taps: &[Tap]) -> Self {
        /// in ms, and how much each counts
        const WEARS_OFF: [(f64, f64); 4] = [(140.0, 0.34), (280.0, 0.30), (560.0, 0.22), (980.0, 0.14)];
        const LONG_AGO: f64 = -1e9;
        let mut skills: [Vec<f64>; 5] = Default::default();
        let [mut quarter, mut half, mut jacks] = [(); 3].map(|()| Vec::with_capacity(taps.len()));
        let mut strains = [[0.0; WEARS_OFF.len()]; 5];
        let mut columns = [LONG_AGO; 4];
        let mut hands = [LONG_AGO; 2];
        let (mut last, mut before_last, mut last_column) = (LONG_AGO, LONG_AGO, 0);
        for (n, tap) in taps.iter().enumerate() {
            let a_second = |ms: f64| {
                let first = taps[..n].partition_point(|other| tap.ms - other.ms > ms);
                (n - first + 1) as f64 / (ms / 1000.0)
            };
            let (in_quarter, in_half) = (a_second(250.0), a_second(500.0));
            let since = |time: f64| tap.ms - time;
            let hand = tap.column / 2;

            let jack = (190.0 / (since(columns[tap.column]) + 35.0)).powf(1.16);
            let stream = (170.0 / (since(last) + 30.0)).powf(1.07);
            let by_hand = (185.0 / (since(hands[hand]) + 42.0)).powf(1.08);
            let moved = tap.column.abs_diff(last_column) as f64 / 3.0;
            let rhythm = (since(last).max(1.0) / since(before_last).max(1.0)).clamp(0.2, 5.0).log2().abs();
            let others = tap.together as f64 - 1.0;
            let chord = (others + 1.0).powf(1.22) - 1.0;
            let with_others = if others > 0.0 { 1.0 + 0.3 * others } else { 0.0 };
            let added = [
                0.6 * stream + 0.3 * by_hand + 0.1 * jack,
                0.48 * (in_half / 11.0) + 0.27 * (in_quarter / 15.0) + 0.25 * stream,
                chord * (1.0 + 0.1 * stream.min(1.5)),
                0.45 * rhythm + 0.3 * moved + 0.25 * with_others,
                jack * (1.0 + 0.15 * chord),
            ];
            for ((strains, skill), added) in strains.iter_mut().zip(&mut skills).zip(added) {
                for (strain, (wears_off, _)) in strains.iter_mut().zip(WEARS_OFF) {
                    let left = if n == 0 { 1.0 } else { (-since(last) / wears_off).exp() };
                    *strain = *strain * left + added;
                }
                skill.push(strains.iter().zip(WEARS_OFF).map(|(strain, (_, counts))| strain * counts).sum());
            }
            quarter.push(in_quarter);
            half.push(in_half);
            jacks.push(jack);
            (before_last, last, last_column) = (last, tap.ms, tap.column);
            (columns[tap.column], hands[hand]) = (tap.ms, tap.ms);
        }

        let count = taps.len() as f64;
        let share = |is: &dyn Fn(&Tap) -> bool| taps.iter().filter(|tap| is(tap)).count() as f64 / count;
        let most = (0..4).map(|column| share(&|tap| tap.column == column)).fold(0.0, f64::max);
        jacks.sort_unstable_by(f64::total_cmp);
        Self {
            skills,
            quarter,
            half,
            seconds: ((taps[taps.len() - 1].ms - taps[0].ms) / 1000.0).max(1.0),
            anchor: (most - 0.25) / 0.75,
            chords: share(&|tap| tap.together > 1),
            jacks: at(&jacks, 0.95),
        }
    }

    fn number(&self) -> f64 {
        let count = self.half.len() as f64;
        // how much of each skill counts: at its peaks (97%), a bit below (90%), what lasts (75%), the hardest
        // notes on average and the middle
        const COUNTS: [[f64; 5]; 5] = [
            [0.26, 0.06, 0.18, 0.10, 0.16],
            [0.22, 0.04, 0.16, 0.08, 0.13],
            [0.10, 0.02, 0.08, 0.04, 0.06],
            [0.10, 0.02, 0.06, 0.04, 0.06],
            [0.10, 0.02, 0.08, 0.04, 0.06],
        ];
        let mut sums = [0.0; 5];
        for (skill, counts) in self.skills.iter().zip(COUNTS) {
            let mut skill = skill.clone();
            skill.sort_unstable_by(f64::total_cmp);
            let hardest = &skill[skill.len() - ((count * 0.04) as usize).max(8).min(skill.len())..];
            let average = hardest.iter().sum::<f64>() / hardest.len() as f64;
            let values = [at(&skill, 0.97), at(&skill, 0.9), at(&skill, 0.75), average, at(&skill, 0.5)];
            for ((sum, value), counts) in sums.iter_mut().zip(values).zip(counts) {
                *sum += value * counts;
            }
        }
        let [peaks, below, lasting, hardest, middle] = sums;
        let mean = |values: &[f64], power: f64| (values.iter().map(|value| value.powf(power)).sum::<f64>() / count).powf(1.0 / power);
        let dense = 0.14 * mean(&self.quarter, 1.18).ln_1p() + 0.22 * mean(&self.half, 1.12).ln_1p();
        let long = (count / 600.0).powf(0.22).min(3.5);
        let all = 0.52 * (peaks + below) + 0.26 * (lasting + hardest) + 0.1 * dense + 0.08 * middle + 0.04 * long;

        // many chords, and they're jacks
        let part = |value: f64| value.clamp(0.0, 1.0);
        let chordjacks = 2.5 * part((self.chords - 0.4) * 3.5) * part((self.jacks - 1.25) * 2.8) * part(1.0 - self.anchor * 8.0);
        let speed = count / self.seconds;
        let quite_fast = ((speed - 9.0) * 0.04).clamp(0.0, 0.35) * part((19.0 - speed) * 0.25);
        (0.82 + 0.43 * all + chordjacks.min(2.2) + quite_fast).clamp(-2.0, 20.0)
    }
}

/// The value that such a share of these are below. They're in order.
fn at(values: &[f64], share: f64) -> f64 {
    let place = share * (values.len() - 1) as f64;
    let below = place as usize;
    let part = place - below as f64;
    values[below] * (1.0 - part) + values[(below + 1).min(values.len() - 1)] * part
}

/// Daniel's own dans, from Alpha up to CloverWisp Theta. These are the stars in the middle of each.
fn daniels_dan(stars: f64) -> Option<f64> {
    const DANS: [f64; 8] = [6.562, 6.957, 7.459, 7.939, 9.095, 9.473, 10.162, 10.782];
    let below = |n: usize| match n {
        0 => DANS[0] - (DANS[1] - DANS[0]) / 2.0,
        8 => DANS[7] + (DANS[7] - DANS[6]) / 2.0,
        _ => (DANS[n - 1] + DANS[n]) / 2.0,
    };
    let dan = (0..DANS.len()).find(|n| (below(*n)..below(n + 1)).contains(&stars))?;
    Some(round(11.0 + dan as f64 + (stars - below(dan)) / (below(dan + 1) - below(dan))))
}

/// All three together. Up to about Reform 10 it's mostly Sunny's, and above that Daniel's.
fn mix(own: f64, daniel: f64, sunny: f64, shape: &Shape) -> f64 {
    let over = |value: f64, from: f64| (value - from).max(0.0);
    let Shape { anchor, chords, jacks, .. } = *shape;
    let easy = ((9.61 - daniel) / 4.94).clamp(0.0, 1.0);
    let hard = 1.0 - easy;

    let when_easy = -8.317 + 1.536 * sunny + 0.011 * own + 0.049 * daniel + easy * (0.442 * over(sunny, 9.84) + 0.016 * over(own, 10.4) + 0.235 * over(7.935, sunny).powi(2));
    let very_hard = ((daniel - 14.83) / 2.667).clamp(0.0, 1.0);
    let one_finger = (0.2 * over(jacks, 2.08) * over(0.24, chords) * over(anchor, 0.1)).min(0.25);
    let when_hard = 0.809 * daniel + 0.057 * own + 0.165 * sunny + 0.183 + very_hard * (0.081 * over(sunny, daniel) - 0.154 * over(own, daniel)) + one_finger;
    let mixed = easy * when_easy + hard * (when_hard + 0.257 * over(9.889, daniel));
    let mixed = easy * on_blocks(mixed, &EASY) + hard * on_blocks(mixed, &HARD);

    // what's still off, by what kind of chart it is
    let (apart, from_own) = (daniel - sunny, sunny - own);
    let off = 4.335282 - 0.170459 * mixed - 1.622303 * over(11.0, mixed) + 1.328125 * over(12.5, mixed) - 0.042829 * over(14.0, mixed)
        + 0.409922 * apart
        + 0.041072 * from_own
        + 3.466868 * anchor
        - 1.743778 * chords
        - 0.094758 * jacks
        + 2.626366 * anchor * jacks
        + 1.836357 * chords * jacks
        + hard * (3.060352 * over(11.0, mixed) - 0.834997 - 1.744638 * over(12.5, mixed) - 0.388231 * apart - 0.170185 * from_own - 2.612648 * anchor - 2.493596 * chords);
    mixed + off.clamp(-1.2, 1.2)
}

/// Around the first Greek dans, a bit closer to what the others say.
fn towards(dan: f64, daniel: f64, sunny: f64) -> f64 {
    let (daniels, sunnys) = match dan {
        10.0..11.5 => (0.10, 0.06),
        11.5..12.5 => (0.20, 0.13),
        12.5..16.0 => (0.40, 0.25),
        16.0..=17.5 => (0.28, 0.17),
        _ => return 0.0,
    };
    // more and more of it, and less again
    let share = ((dan - 10.0) / 1.5).min((17.5 - dan) / 1.5).clamp(0.0, 1.0);
    (share * (daniels * (daniel - dan) + sunnys * (sunny - dan))).clamp(-1.2, 1.2)
}

/// On the lines from each of these to the next.
fn on_lines(value: f64, points: &[(f64, f64)]) -> f64 {
    match points.partition_point(|point| point.0 < value) {
        0 => points[0].1,
        n if n == points.len() => points[n - 1].1,
        n => {
            let ((from, a), (to, b)) = (points[n - 1], points[n]);
            a + (value - from) / (to - from) * (b - a)
        }
    }
}

/// Everything from the first to the second is the third, and between them it goes over.
fn on_blocks(value: f64, blocks: &[(f64, f64, f64)]) -> f64 {
    match blocks.partition_point(|block| block.1 < value) {
        n if n == blocks.len() => blocks[n - 1].2,
        0 => blocks[0].2,
        n => {
            let ((_, from, a), (to, _, b)) = (blocks[n - 1], blocks[n]);
            if value >= to { b } else { a + (value - from) / (to - from) * (b - a) }
        }
    }
}

#[rustfmt::skip]
const EASY: [(f64, f64, f64); 17] = [
    (1.922, 1.922, 1.0), (2.366, 2.7684, 1.6667), (2.8394, 2.8394, 2.0), (2.8584, 3.7162, 2.3333), (3.7798, 3.7798, 3.0),
    (3.8667, 3.8667, 3.0), (4.2067, 5.2039, 4.3333), (5.2506, 5.7713, 5.0667), (5.8603, 6.1512, 5.3333), (6.3292, 6.8785, 6.0),
    (7.1715, 7.3617, 6.2), (7.4079, 7.8734, 7.2), (8.016, 8.4003, 8.25), (8.4133, 8.4133, 9.0), (8.9031, 9.4775, 9.5667),
    (9.6488, 9.6488, 10.0), (9.8301, 9.8301, 10.3),
];
#[rustfmt::skip]
const HARD: [(f64, f64, f64); 43] = [
    (11.4336, 11.4336, 10.4), (11.4436, 11.4436, 10.5), (11.6012, 11.6665, 10.65), (11.6696, 12.2317, 11.5), (12.3295, 12.3919, 11.75),
    (12.5238, 12.5238, 12.0), (12.5318, 12.8329, 12.14), (12.8605, 12.9781, 12.28), (12.9868, 13.117, 12.78), (13.2003, 13.4418, 12.7857),
    (13.466, 13.5829, 12.925), (13.6044, 13.9924, 13.3667), (14.0583, 14.0583, 13.4), (14.0795, 14.2266, 13.46), (14.2346, 14.2346, 13.6),
    (14.2414, 14.2414, 13.7), (14.2903, 14.2903, 14.0), (14.3258, 14.476, 14.12), (14.5365, 14.6006, 14.1333), (14.7269, 14.8716, 14.1333),
    (15.0048, 15.0048, 14.4), (15.0521, 15.0521, 14.4), (15.0521, 15.0521, 14.4), (15.095, 15.095, 14.4), (15.2335, 15.2335, 14.4),
    (15.2388, 15.5821, 14.7385), (15.6977, 15.7002, 14.85), (15.7535, 16.1593, 15.0667), (16.2009, 16.2958, 15.1), (16.3172, 16.4748, 15.76),
    (16.562, 16.9083, 15.9833), (16.9485, 16.9485, 16.0), (17.0216, 17.3799, 16.1), (17.4616, 17.4616, 16.4), (17.5167, 17.5167, 16.4),
    (17.5306, 17.9077, 16.64), (18.1973, 18.1973, 17.2), (18.2026, 18.2026, 17.2), (18.4562, 19.3477, 17.95), (19.3477, 20.5, 18.2),
    (20.5, 22.0, 18.6), (22.0, 24.0, 19.2), (24.0, 27.0, 20.0),
];
/// What came out for charts with a known dan, and that dan.
#[rustfmt::skip]
const KNOWN: [(f64, f64); 84] = [
    (1.3868, 1.0), (1.4574, 1.0), (1.5361, 1.0), (1.632, 1.5), (1.9833, 2.58), (2.2465, 2.6), (2.3344, 2.8),
    (2.5779, 3.45), (3.8277, 3.6), (4.2824, 4.3429), (4.5665, 4.625), (4.8016, 4.675), (4.9529, 5.15), (5.1029, 5.4),
    (5.2475, 5.475), (5.5039, 5.9), (5.6951, 6.0143), (5.9213, 6.4), (6.0093, 6.9), (6.1337, 7.2), (6.7092, 7.44),
    (7.2846, 7.5), (7.4233, 7.8), (7.979, 8.6), (8.2927, 8.6143), (9.0829, 9.5), (9.4639, 9.6154), (9.8115, 10.0),
    (9.8344, 10.4), (10.0013, 10.4), (10.0778, 10.5), (10.1054, 10.5), (10.1435, 10.6), (10.4782, 10.6462), (10.8866, 10.8),
    (11.0934, 11.1727), (11.3266, 11.2867), (11.497, 11.4), (11.6024, 11.475), (11.6947, 11.6), (11.8932, 12.0636), (12.0076, 12.3),
    (12.2947, 12.415), (12.7583, 12.45), (12.8756, 12.9), (12.9268, 12.9), (13.0042, 13.2), (13.2387, 13.2694), (13.462, 13.44),
    (13.5467, 13.5), (13.6016, 13.7375), (13.9609, 13.95), (14.1414, 14.025), (14.2226, 14.0762), (14.3178, 14.1273), (14.3786, 14.1643),
    (14.4421, 14.2182), (14.4825, 14.3), (14.5063, 14.375), (14.5452, 14.4778), (14.6359, 14.585), (14.7301, 14.6389), (14.8846, 14.7906),
    (15.0424, 14.9263), (15.2159, 15.0944), (15.3942, 15.1875), (15.538, 15.33), (15.8096, 15.532), (16.0262, 16.1), (16.0702, 16.1),
    (16.2738, 16.1267), (16.4723, 16.3579), (16.7156, 16.8), (17.1446, 17.06), (17.5478, 17.2), (17.6403, 17.2), (17.7603, 17.2),
    (17.8264, 17.6), (18.1258, 17.975), (18.5, 18.2), (19.2, 18.7), (20.0, 19.2), (21.2, 19.8), (22.5, 20.0),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[track_caller]
    fn near(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-9, "{a} isn't {b}");
    }

    #[test]
    fn tables_are_read_right() {
        assert_eq!([0.0, 3.0, 9.7, 99.0].map(|value| on_blocks(value, &EASY)), [1.0, 2.3333, on_lines(9.7, &[(9.6488, 10.0), (9.8301, 10.3)]), 10.3]);
        near(on_blocks((3.7162 + 3.7798) / 2.0, &EASY), (2.3333 + 3.0) / 2.0);
        assert_eq!([0.0, 1.9833, 30.0].map(|value| on_lines(value, &KNOWN)), [1.0, 2.58, 20.0]);
        near(at(&[0.0, 10.0], 0.25), 2.5);
        assert_eq!(at(&[3.0], 0.9), 3.0);
    }

    #[test]
    fn daniels_dans() {
        assert_eq!([5.0, 11.2].map(daniels_dan), [None, None]);
        assert!(daniels_dan(6.562).is_some_and(|dan| (dan - 11.5).abs() < 0.01));
        assert!(daniels_dan(10.782).is_some_and(|dan| (dan - 18.5).abs() < 0.01));
    }

    #[test]
    fn what_a_chart_is_like() {
        let note = |time, column| Note { column, time, end: None };
        let notes: Vec<Note> = (0..100).flat_map(|n| [note(n * 200, 0), note(n * 200 + 1, 3), note(n * 200 + 100, 1)]).collect();
        let shape = Shape::new(&taps(&notes, 1.0));
        near(shape.chords, 2.0 / 3.0);
        near(shape.anchor, (1.0 / 3.0 - 0.25) / 0.75);
        near(shape.seconds, 19.9);
        assert!(number(&notes, 4, 8.0, 0.0, 1.5, 5.0) > number(&notes, 4, 8.0, 0.0, 1.0, 5.0));
        assert_eq!([number(&notes[..79], 4, 8.0, 0.0, 1.0, 5.0), number(&notes, 7, 8.0, 0.0, 1.0, 5.0), number(&notes, 4, 8.0, 0.2, 1.0, 5.0)], [None; 3]);
    }
}
