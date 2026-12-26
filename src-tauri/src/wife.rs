//! What an osu!mania play would be in Etterna: its "Wife" percentage, which msd.rs rates it by.
//!
//! Etterna goes by how far off each hit was. osu! only keeps how many were Perfect, Great and so on. But
//! hits are spread around the note like most things are, more of them close and fewer further away, and
//! there's one width of such a spread that fits the counts best. With that it's known how far off they
//! are on average, and what Etterna gives for it.

use serde_json::{Map, Value};

use crate::beatmap::from_difficulty;

/// Etterna's points for a perfect hit, and for a miss, at its usual judge 4.
const BEST: f64 = 2.0;
const MISS: f64 = -5.5;

/// Etterna's points for a hit that many ms off ("Wife3").
fn points(off: f64) -> f64 {
    match off {
        ..=5.0 => BEST,
        ..=65.0 => BEST * erf((65.0 - off) / 22.7),
        ..=180.0 => (off - 65.0) * MISS / (180.0 - 65.0),
        _ => MISS,
    }
}

/// The error function, as Abramowitz and Stegun have it (7.1.26), for 0 and more. It's off by
/// 0.00000015 at most.
fn erf(x: f64) -> f64 {
    let t = 1.0 / (1.0 + 0.327_591_1 * x);
    let sum = [1.061_405_429, -1.453_152_027, 1.421_413_741, -0.284_496_736, 0.254_829_592].into_iter().reduce(|sum, next| sum * t + next);
    1.0 - sum.unwrap_or(0.0) * t * (-x * x).exp()
}

/// How far off Perfect, Great, Good, Ok and Meh may be. lazer's own, or stable's for plays with those.
fn windows(od: f64, mods: &[String], classic: bool) -> [f64; 5] {
    let on = |name: &str| mods.iter().any(|on| on == name);
    let ms = if classic || on("CL") {
        let easier = 3.0 * (10.0 - od).clamp(0.0, 10.0);
        [16.0, 34.0 + easier, 67.0 + easier, 97.0 + easier, 121.0 + easier]
    } else {
        // at OD 0, 5 and 10
        [[22.4, 19.4, 13.9], [64.0, 49.0, 34.0], [97.0, 82.0, 67.0], [127.0, 112.0, 97.0], [151.0, 136.0, 121.0]].map(|three| from_difficulty(od, three))
    };
    let wider = match (on("HR"), on("EZ")) {
        (true, _) => 1.0 / 1.4,
        (_, true) => 1.4,
        _ => 1.0,
    };
    ms.map(|ms| (ms * wider).floor() + 0.5)
}

/// How well a spread that wide goes with the counts; more is better.
fn fits(width: f64, counts: &[f64; 5], windows: &[f64; 5]) -> f64 {
    const NEXT_TO_NOTHING: f64 = 1e-300;
    let within = windows.map(|ms| erf(ms / (width * std::f64::consts::SQRT_2)));
    let all = within[4].max(NEXT_TO_NOTHING);
    let before = [0.0, within[0], within[1], within[2], within[3]];
    let shares = within.iter().zip(before).map(|(to, from)| (to - from).max(NEXT_TO_NOTHING) / all);
    counts.iter().zip(shares).filter(|(count, _)| **count > 0.0).map(|(count, share)| count * share.ln()).sum()
}

/// The width that fits best: the space between two is made smaller by the golden ratio each time.
fn width(counts: &[f64; 5], windows: &[f64; 5]) -> f64 {
    let golden = (5f64.sqrt() - 1.0) / 2.0;
    let good = |log: f64| fits(log.exp(), counts, windows);
    let (mut low, mut high) = (0.5f64.ln(), 300f64.ln());
    let (mut a, mut b) = (high - golden * (high - low), low + golden * (high - low));
    let (mut good_a, mut good_b) = (good(a), good(b));
    for _ in 0..80 {
        if good_a > good_b {
            (high, b, good_b) = (b, a, good_a);
            a = high - golden * (high - low);
            good_a = good(a);
        } else {
            (low, a, good_a) = (a, b, good_b);
            b = low + golden * (high - low);
            good_b = good(b);
        }
    }
    ((low + high) / 2.0).exp()
}

/// The points of a hit on average, by Simpson's rule. Further off than `most` there are none.
fn average(width: f64, most: f64) -> f64 {
    const STEPS: u32 = 400;
    let (mut sum, mut all) = (0.0, 0.0);
    for step in 0..=STEPS {
        let off = f64::from(step) * (most / f64::from(STEPS));
        let weight = match step {
            0 | STEPS => 1.0,
            _ if step % 2 == 1 => 4.0,
            _ => 2.0,
        };
        let many = weight * (-(off * off) / (2.0 * width * width)).exp();
        sum += many * points(off);
        all += many;
    }
    if all > 0.0 { sum / all } else { BEST }
}

/// From 0 to 1, by lazer's counts ("perfect" to "miss"). None if nothing was hit.
pub fn estimate(hits: &Map<String, Value>, od: f64, mods: &[String], classic: bool) -> Option<f64> {
    let count = |name: &str| hits.get(name).and_then(Value::as_f64).map_or(0.0, |count| count.max(0.0));
    let counts = ["perfect", "great", "good", "ok", "meh"].map(count);
    let (hit, missed) = (counts.iter().sum::<f64>(), count("miss"));
    if hit <= 0.0 {
        return None;
    }
    let windows = windows(od, mods, classic);
    let sum = hit * average(width(&counts, &windows), windows[4]) + missed * MISS;
    Some((sum / (BEST * (hit + missed))).clamp(0.0, 1.0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[track_caller]
    fn near(a: f64, b: f64, off: f64) {
        assert!((a - b).abs() < off, "{a} isn't {b}");
    }

    #[test]
    fn etternas_points() {
        assert_eq!([0.0, 5.0, 180.0, 400.0].map(points), [2.0, 2.0, -5.5, -5.5]);
        near(points(65.0), 0.0, 1e-6);
        near(points(122.5), -2.75, 1e-9);
        near(points(42.3), 2.0 * 0.842_700_8, 1e-6);
    }

    #[test]
    fn windows_of_each_kind() {
        let on = |mods: &[&str], classic| windows(8.0, &mods.iter().map(|name| name.to_string()).collect::<Vec<_>>(), classic);
        assert_eq!(on(&[], false), [16.5, 40.5, 73.5, 103.5, 127.5]);
        assert_eq!(on(&["CL"], false), [16.5, 40.5, 73.5, 103.5, 127.5]);
        assert_eq!(on(&[], true), on(&["CL"], false));
        assert_eq!((on(&["HR"], false)[1], on(&["EZ"], false)[1]), (28.5, 56.5));
    }

    #[test]
    fn a_known_spread_is_found_again() {
        let windows = windows(8.0, &[], false);
        for wide in [8.0, 14.0, 25.0] {
            let within = windows.map(|ms| erf(ms / (wide * std::f64::consts::SQRT_2)) * 10_000.0);
            let counts = [within[0], within[1] - within[0], within[2] - within[1], within[3] - within[2], within[4] - within[3]];
            near(width(&counts, &windows), wide, 0.1);
        }
    }

    #[test]
    fn better_plays_are_better() {
        let play = |hits: Value| estimate(hits.as_object().unwrap(), 8.0, &[], false);
        let [perfects, greats, missed] = [json!({ "perfect": 900, "great": 100 }), json!({ "perfect": 500, "great": 500 }), json!({ "perfect": 900, "great": 90, "miss": 10 })].map(|hits| play(hits).unwrap());
        assert!(perfects > greats && perfects > missed && missed > 0.9, "{perfects} {greats} {missed}");
        assert_eq!((play(json!({})), play(json!({ "miss": 5 }))), (None, None));
    }
}
