//! osu!mania's star rating at any speed, as lazer reckons it (MIT, ppy Pty Ltd).
//!
//! Every note is a strain on its column and one on both hands, and both wear off with time. The hardest
//! moment of each 0.4 seconds counts, the very hardest the most.

use crate::chart::Chart;

/// The speeds the chart panel has, in twentieths.
const RATES: std::ops::RangeInclusive<u8> = 10..=40;

/// How much is left of a strain after a second.
const COLUMN: f64 = 0.125;
const HANDS: f64 = 0.3;
/// ms at a time of which the hardest moment counts
const SECTION: f64 = 400.0;

fn after(strain: f64, ms: f64, left: f64) -> f64 {
    strain * left.powf(ms / 1000.0)
}
/// Less than a ms is no difference.
fn later(a: f64, b: f64) -> bool {
    a - 1.0 > b
}

#[derive(Clone, Default)]
struct Column {
    start: f64,
    end: f64,
    strain: f64,
}

/// 0 if there's nothing to rate, or if it's for another mode.
pub fn mania(chart: &Chart, rate: f64) -> f64 {
    if chart.mode != 3 || chart.keys == 0 || chart.objects.len() < 2 || rate <= 0.0 {
        return 0.0;
    }
    let mut columns = vec![Column::default(); chart.keys.into()];
    // the strain on the column that's played, and on the hands
    let (mut column_now, mut hands) = (0.0, 1.0);
    let mut hardest = Vec::with_capacity(chart.objects.len() / 4 + 1);
    let mut peak = 0.0f64;
    let at = |ms: i32| f64::from(ms) / rate;
    // the first note is only where the time begins
    let mut section_end = (at(chart.objects[1].time) / SECTION).ceil() * SECTION;
    for two in chart.objects.windows(2) {
        let (before, start, end) = (at(two[0].time), at(two[1].time), at(two[1].end));
        while start > section_end {
            hardest.push(peak);
            // what's left of the last note is what the next section begins with
            let gone = section_end - before;
            peak = after(column_now, gone, COLUMN) + after(hands, gone, HANDS);
            section_end += SECTION;
        }

        // while others are held it's harder, and so is letting go of one before the others
        let held_longer = columns.iter().any(|other| later(other.end, end) && later(start, other.start));
        let harder = if held_longer { 1.25 } else { 1.0 };
        let let_go_between = columns.iter().any(|other| later(other.end, start) && later(end, other.end) && later(start, other.start));
        let alone = columns.iter().map(|other| (end - other.end).abs()).fold((end - start).abs(), f64::min);
        let letting_go = if let_go_between { 1.0 / (1.0 + (0.27 * (30.0 - alone)).exp()) } else { 0.0 };

        let gap = start - before;
        let lane = usize::from(two[1].lane).min(columns.len() - 1);
        let column = &mut columns[lane];
        let strain = after(column.strain, start - column.start, COLUMN) + 2.0 * harder;
        *column = Column { start, end, strain };
        // of a chord it's the hardest one
        column_now = if gap <= 1.0 { strain.max(column_now) } else { strain };
        hands = after(hands, gap, HANDS) + (1.0 + letting_go) * harder;
        peak = peak.max(column_now + hands);
    }
    hardest.push(peak);
    hardest.retain(|strain| *strain > 0.0);
    hardest.sort_unstable_by(|a, b| b.total_cmp(a));
    let (sum, _) = hardest.iter().fold((0.0, 1.0), |(sum, weight), strain| (sum + strain * weight, weight * 0.9));
    sum * 0.018
}

/// The stars at half to double speed, nothing outside osu!mania.
pub fn mania_rates(chart: &Chart) -> Vec<f32> {
    let rates = RATES.filter(|_| chart.mode == 3);
    rates.map(|twentieths| round2(mania(chart, f64::from(twentieths) * 0.05))).collect()
}

pub fn round2(stars: f64) -> f32 {
    ((stars * 100.0).round() / 100.0) as f32
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chart::parse;

    fn chart(notes: &str) -> Chart {
        parse(&format!("[General]\nMode: 3\n[Difficulty]\nCircleSize:4\n[HitObjects]\n{notes}"))
    }
    fn stream(gap: i32) -> Chart {
        let notes: String = (0..400).map(|n| format!("{},192,{},1,0\n", 64 + n % 4 * 128, 1000 + n * gap)).collect();
        chart(&notes)
    }

    #[test]
    fn two_notes_are_easy_to_reckon() {
        let stars = mania(&chart("64,192,0,1,0\n192,192,500,1,0\n"), 1.0);
        assert!((stars - (2.0 + 1.0 + 0.3f64.sqrt()) * 0.018).abs() < 1e-12);
        assert_eq!(mania(&chart("64,192,0,1,0\n"), 1.0), 0.0);
    }

    #[test]
    fn faster_is_harder() {
        let (slow, fast) = (stream(120), stream(80));
        let rates = mania_rates(&slow);
        assert_eq!((rates.len(), rates[10]), (31, round2(mania(&slow, 1.0))));
        assert!(rates.windows(2).all(|two| two[0] < two[1]));
        assert!((mania(&fast, 1.0) - mania(&slow, 1.5)).abs() < 0.01);
        assert!(mania_rates(&parse("")).is_empty());
    }

    #[test]
    fn holding_is_harder() {
        let rest = "192,192,1200,1,0\n320,192,1400,1,0\n448,192,1600,1,0\n";
        let with = |note| mania(&chart(&format!("448,192,800,1,0\n64,192,1000,{note}\n{rest}")), 1.0);
        assert!(with("128,0,1900:0:0:0:0:") > with("1,0"));
    }
}
