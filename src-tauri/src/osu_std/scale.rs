//! From what a chart asks of a skill to a number that says something: 5 for every star that charts usually have
//! when they ask for that much. A 6 star chart is about 25 in what it's made for.

use super::SKILLS;

/// For each skill how many stars the first value stands for, and every half star from there what a chart asks for.
/// That's the middle of some 25,000 ranked and loved charts.
const HALF_STARS: [(f64, &[f64]); SKILLS.len()] = [
    (1.5, &[0.8432, 1.0351, 1.2021, 1.4497, 1.6694, 1.8338, 2.0587, 2.2478, 2.3953, 2.6219, 2.8345, 3.0296, 3.0648, 3.12, 3.1512, 3.201]), // wide-angle-aim
    (1.5, &[0.034069, 0.059754, 0.11435, 0.31025, 0.43884, 0.54199, 0.66806, 0.77126, 0.89342, 1.017, 1.1596, 1.2831, 1.4073, 1.4657, 1.5868, 1.6026, 1.6404]), // precision
    (1.5, &[0.44631, 0.49698, 0.56331, 0.75296, 0.82959, 1.1524, 1.53, 1.7398, 1.9567, 2.1504, 2.3249, 2.4742, 2.6202, 2.7252, 2.8308, 3.0134, 3.1062]), // accuracy
    (1.5, &[0.04397, 0.13636, 0.28427, 0.96148, 1.599, 1.9065, 2.3843, 2.809, 3.2128, 3.7497, 4.2159, 4.5911, 4.8902, 4.9729, 5.0227, 5.3925, 5.4464]), // snap-aim
    (2.5, &[0.26668, 0.47497, 0.53779, 0.7969, 1.098, 1.3779, 1.6639, 2.0755, 2.3436, 2.636, 2.7595, 2.7877, 3.3879, 3.8176]), // finger-control
    (1.5, &[0.07604, 0.30614, 0.59019, 0.62718, 0.69175, 0.80941, 0.93596, 1.0495, 1.224, 1.3036, 1.3358, 1.5417, 1.6513, 1.807, 2.2268, 2.2519, 2.71]), // aim-stamina
    (3.0, &[0.91452, 1.2245, 1.5061, 2.1557, 2.7331, 3.0166, 3.379, 3.7617, 4.0874, 4.2199, 4.2621, 4.3047, 4.3477, 4.3912]), // speed
    (1.5, &[1.094, 1.2632, 1.3713, 1.4699, 1.5423, 1.6296, 1.8162, 1.8493, 1.8857, 1.9513, 2.0506, 2.1049, 2.1926, 2.2145, 2.237, 2.2594, 2.312]), // density-reading
    (2.0, &[0.021644, 0.033374, 0.060839, 0.095438, 0.17047, 0.30062, 0.41057, 0.57252, 0.76872, 0.95833, 1.1417, 1.446, 1.6302, 1.6465, 1.8172, 1.8353]), // tapping-stamina
    (1.5, &[0.90091, 1.0204, 1.1266, 1.2334, 1.3351, 1.3997, 1.4788, 1.5644, 1.6533, 1.7654, 1.917, 2.0149, 2.1039, 2.1737, 2.2424, 2.2648, 2.414]), // slider-control
    (2.5, &[0.8401, 1.1738, 1.4639, 1.6862, 1.9223, 2.2227, 2.6075, 3.0096, 3.3612, 3.6784, 3.9751, 4.2475, 4.5135]), // flow-aim
];

pub fn rating(skill: usize, asked: f64) -> f64 {
    if !asked.is_finite() || asked <= 0.0 {
        return 0.0;
    }
    let (stars, values) = HALF_STARS[skill];
    let first = (stars - 1.0) * 5.0;
    let above = values.partition_point(|value| *value < asked);
    if above == values.len() {
        // there aren't enough charts that hard, so it goes on ever slower
        let last = first + 2.5 * (above - 1) as f64;
        return last * (1.0 + (asked / values[above - 1]).ln());
    }
    match above {
        0 => first * asked / values[0],
        _ => first + 2.5 * (above as f64 - 1.0 + (asked - values[above - 1]) / (values[above] - values[above - 1])),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn harder_is_more() {
        for (skill, (stars, values)) in HALF_STARS.iter().enumerate() {
            assert!(values.is_sorted_by(|a, b| a < b));
            for (step, value) in values.iter().enumerate() {
                let known = (stars - 1.0) * 5.0 + 2.5 * step as f64;
                assert!((rating(skill, *value) - known).abs() < 1e-9 && (rating(skill, value * 1.000_001) - known).abs() < 0.01, "{skill}: {value}");
            }
            let all: Vec<f64> = (0..2000).map(|step| rating(skill, f64::from(step) / 200.0)).collect();
            assert!(all.is_sorted_by(|a, b| a < b), "{skill}");
        }
        assert_eq!([-1.0, 0.0, f64::NAN, f64::INFINITY].map(|asked| rating(0, asked)), [0.0; 4]);
    }
}
