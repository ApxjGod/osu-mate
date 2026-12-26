//! Which dan a chart is. For 4K without (many) long notes it's Azusa's number, else the table for Sunny's stars.

use serde::Serialize;

use super::rating::{stars, Model};
use super::tables::{Table, LN_4K, LN_6K, LN_7K, RC_10K, RC_4K, RC_6K, RC_7K, STEPS};
use super::{azusa, notes};
use crate::chart::Chart;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Dan {
    /// "Gamma mid"
    pub rc: String,
    /// by the dans for long notes, if there are some
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ln: Option<String>,
    /// Azusa's number: -2 is Intro 1, 1 is Reform 1 and 11 is Alpha
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<f32>,
    /// who says so: "azusa" or "sunny"
    pub by: &'static str,
    pub sunny: f32,
}

impl Dan {
    /// The whole of it in one line.
    pub fn label(&self) -> String {
        [Some(&self.rc), self.ln.as_ref()].into_iter().flatten().map(String::as_str).collect::<Vec<_>>().join(" || ")
    }
}

/// None for charts that are too short or that there are no dans for.
pub fn rate(chart: &Chart, rate: f64) -> Option<Dan> {
    const SOME_LONG: f64 = 0.15;
    if chart.mode != 3 || chart.keys == 0 {
        return None;
    }
    let keys = usize::from(chart.keys);
    let (notes, long) = notes(chart);
    let sunny = stars(&notes, keys, chart.od, rate, Model::Sunny)?;
    if let Some(value) = azusa::number(&notes, keys, chart.od, long, rate, sunny) {
        return Some(Dan { rc: name(value), ln: None, value: Some(value as f32), by: "azusa", sunny: sunny as f32 });
    }
    let (rc, ln): (Table, Option<Table>) = match keys {
        4 => (RC_4K, Some(LN_4K)),
        6 => (RC_6K, Some(LN_6K)),
        7 => (RC_7K, Some(LN_7K)),
        10 => (RC_10K, None),
        _ => return None,
    };
    let ln = ln.filter(|_| long >= SOME_LONG).map(|table| table.find(sunny));
    Some(Dan { rc: rc.find(sunny), ln, value: None, by: "sunny", sunny: sunny as f32 })
}

/// The dan of one of Azusa's numbers. The steps are 0.2 apart, and the third is the number itself.
fn name(value: f64) -> String {
    let step = ((value.clamp(-2.4, 20.4) + 2.4) * 5.0).round() as usize;
    // it goes on where the table ends
    let dan = RC_4K.dans.iter().chain(&["Iota", "Kappa"]).nth(step / STEPS.len()).unwrap_or(&"Kappa");
    format!("{dan} {}", STEPS[step % STEPS.len()])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chart::parse;

    #[test]
    fn numbers_have_names() {
        for (value, dan) in [(13.0, "Gamma mid"), (12.45, "Beta high"), (12.62, "Gamma low"), (5.8, "Reform 6 mid/low"), (-1.4, "Intro 2 low"), (-9.0, "Intro 1 low"), (25.0, "Kappa high")] {
            assert_eq!(name(value), dan);
        }
    }

    #[test]
    fn stars_have_names() {
        for (table, stars, dan) in [(RC_4K, 7.65, "Gamma mid"), (RC_4K, 0.5, "< Intro 1 low"), (RC_4K, 12.0, "> CloverWisp Theta high"), (LN_4K, 1.0, "< LN 5 mid"), (LN_4K, 5.0, "LN 5 high"), (RC_10K, 8.99, "Level V high")] {
            assert_eq!(table.find(stars), dan);
        }
    }

    #[test]
    fn who_rates_what() {
        let chart = |keys: i32, long: i32| {
            let notes: String = (0..500).map(|n| format!("{},192,{},{}\n", (n * 7 % keys * 2 + 1) * 256 / keys, n * 90, if n % 10 < long { format!("128,0,{}:0:0:0:0:", n * 90 + 60) } else { "1,0".into() })).collect();
            rate(&parse(&format!("[General]\nMode: 3\n[Difficulty]\nCircleSize:{keys}\nOverallDifficulty:8\n[HitObjects]\n{notes}")), 1.0)
        };
        let plain = chart(4, 0).unwrap();
        assert!(plain.by == "azusa" && plain.value.is_some() && plain.ln.is_none() && plain.label() == plain.rc);
        let long = chart(4, 5).unwrap();
        assert!(long.by == "sunny" && long.value.is_none() && long.label().contains(" || "), "{long:?}");
        assert_eq!((chart(7, 0).unwrap().by, chart(5, 0), rate(&parse(""), 1.0)), ("sunny", None, None));
    }
}
