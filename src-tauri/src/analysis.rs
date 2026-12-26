//! What there is to play in a chart: how many notes when, and in osu!mania which patterns. Every second of it
//! is one pattern, whichever there's most of, and a pattern's share is how many seconds it has.

use serde::Serialize;
use serde_json::Value;

use crate::chart::{Chart, HitObject, Kind};

/// What's kept of charts is made anew when this goes up. (It's also part of what the library has, so it
/// goes on from the number it had.)
pub const VERSION: i64 = 7;

/// ms
const SECOND: i32 = 1000;
/// A second with fewer than this has no pattern.
const FEW: usize = 4;
/// How much of a chart a pattern has to be to be named.
const NAMED: f32 = 0.15;
/// So long without a rest takes stamina.
const LONG: i32 = 60 * SECOND;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Pattern {
    Stream,
    Jumpstream,
    Handstream,
    Chordjack,
    Jacks,
    Ln,
}
use Pattern::{Chordjack, Handstream, Jacks, Jumpstream, Ln, Stream};

/// The library keeps shares in this order.
const PATTERNS: [(Pattern, &str); 6] = [(Stream, "stream"), (Jumpstream, "jumpstream"), (Handstream, "handstream"), (Chordjack, "chordjack"), (Jacks, "jacks"), (Ln, "ln")];

#[derive(Clone, Debug, Serialize)]
pub struct Share {
    pub pattern: Pattern,
    pub share: f32,
}

/// Times are ms.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    pub start: i32,
    pub end: i32,
    /// without the breaks
    pub drain: i32,
    pub notes: u32,
    /// how many of them are held
    pub holds: u32,
    /// notes a second: on average, and in the two seconds with the most
    pub nps_avg: f32,
    pub nps_peak: f32,
    /// how many notes each second has
    pub density: Vec<f32>,
    /// the longest time without a rest
    pub longest_burst: i32,

    // osu!mania's
    /// how many notes each column has
    pub lanes: Vec<u32>,
    /// how often it's one, two, three and more at a time
    pub chords: [u32; 4],
    /// how much of it has a column twice in a row
    pub jack_ratio: f32,
    /// how much of the time a long note is held
    pub ln_time: f32,
    /// from the biggest down
    pub patterns: Vec<Share>,
    /// what each second is, null if there isn't much
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub windows: Vec<Option<Pattern>>,
    pub tags: Vec<&'static str>,
}

/// The shares in percent, one for each pattern, from what's kept of a chart. None if it has none.
pub fn shares_percent(kept: &str) -> Option<[u8; 6]> {
    let shares: Vec<Value> = serde_json::from_str(kept).ok()?;
    let percent = PATTERNS.map(|(_, name)| {
        let share = shares.iter().find(|share| share["pattern"] == name).and_then(|share| share["share"].as_f64());
        (share.unwrap_or(0.0) * 100.0).round().clamp(0.0, 100.0) as u8
    });
    (percent != [0; 6]).then_some(percent)
}

pub fn analyse(chart: &Chart) -> Analysis {
    let notes = &chart.objects;
    let Some(start) = notes.first().map(|note| note.time) else { return Analysis::default() };
    let end = notes.iter().map(|note| note.end).max().unwrap_or(start);
    let rests: i32 = chart.breaks.iter().map(|(from, to)| (to.min(&end) - from.max(&start)).max(0)).sum();
    let drain = ((end - start).max(1) - rests).max(1);

    let mut density = vec![0.0; ((end - start).max(1) / SECOND + 1) as usize];
    for note in notes {
        density[((note.time - start) / SECOND) as usize] += 1.0;
    }
    // for each note, how many come within two seconds up to it
    let mut first = 0;
    let most = (0..notes.len()).map(|last| {
        first += notes[first..].iter().take_while(|note| notes[last].time - note.time >= 2 * SECOND).count();
        last - first + 1
    });
    let found = Analysis {
        start,
        end,
        drain,
        notes: notes.len() as u32,
        holds: notes.iter().filter(|note| note.kind != Kind::Circle).count() as u32,
        nps_avg: notes.len() as f32 / (drain as f32 / 1000.0),
        nps_peak: most.max().unwrap_or(0) as f32 / 2.0,
        longest_burst: longest(density.iter().map(|count| *count as usize >= FEW)),
        density,
        ..Analysis::default()
    };
    if chart.keys > 0 { patterns(chart, found) } else { found }
}

/// The longest run of seconds that are on, in ms.
fn longest(seconds: impl Iterator<Item = bool>) -> i32 {
    let run = |now: &mut i32, on: bool| {
        *now = if on { *now + SECOND } else { 0 };
        Some(*now)
    };
    seconds.scan(0, run).max().unwrap_or(0)
}

/// Notes at one time.
struct Row {
    time: i32,
    columns: u32,
    /// one of them was in the row before, too
    jack: bool,
}

fn rows(notes: &[HitObject]) -> Vec<Row> {
    let mut rows: Vec<Row> = Vec::new();
    for note in notes {
        let column = 1 << note.lane;
        match rows.last_mut() {
            // a ms later is still the same
            Some(row) if note.time - row.time <= 1 => row.columns |= column,
            _ => rows.push(Row { time: note.time, columns: column, jack: false }),
        }
    }
    for n in 1..rows.len() {
        rows[n].jack = rows[n].columns & rows[n - 1].columns != 0;
    }
    rows
}

/// When any long note is held.
fn held(notes: &[HitObject]) -> Vec<(i32, i32)> {
    let mut times: Vec<(i32, i32)> = Vec::new();
    // (they're in order already)
    for note in notes.iter().filter(|note| note.kind == Kind::Hold && note.end > note.time) {
        match times.last_mut() {
            Some((_, end)) if note.time <= *end => *end = note.end.max(*end),
            _ => times.push((note.time, note.end)),
        }
    }
    times
}

fn patterns(chart: &Chart, mut found: Analysis) -> Analysis {
    let notes = &chart.objects;
    found.lanes = vec![0; chart.keys.into()];
    notes.iter().for_each(|note| found.lanes[usize::from(note.lane)] += 1);
    let rows = rows(notes);
    rows.iter().for_each(|row| found.chords[row.columns.count_ones().min(4) as usize - 1] += 1);
    found.jack_ratio = rows.iter().filter(|row| row.jack).count() as f32 / rows.len() as f32;
    let held = held(notes);
    found.ln_time = (held.iter().map(|(from, to)| to - from).sum::<i32>() as f32 / found.drain as f32).min(1.0);

    let mut busy = Vec::new();
    let mut with_notes = 0;
    let (mut rows, mut held) = (&rows[..], &held[..]);
    for second in 0..=(found.end - found.start) / SECOND {
        let from = found.start + second * SECOND;
        let to = from + SECOND;
        let (here, later) = rows.split_at(rows.partition_point(|row| row.time < to));
        rows = later;
        held = &held[held.partition_point(|(_, end)| *end <= from)..];
        let holding: i32 = held.iter().take_while(|(start, _)| *start < to).map(|(start, end)| end.min(&to) - start.max(&from)).sum();
        let empty = here.is_empty() && holding == 0;
        let pattern = if empty { None } else { pattern_of(here, holding as f32 / SECOND as f32) };
        found.windows.push(pattern);
        with_notes += usize::from(!empty);
        // a break isn't a rest from what's before and after it
        if !(empty && chart.breaks.iter().any(|(start, end)| (*start..*end).contains(&from))) {
            busy.push(pattern.is_some());
        }
    }
    found.longest_burst = longest(busy.into_iter());

    let share = |pattern| found.windows.iter().filter(|window| **window == Some(pattern)).count() as f32 / with_notes.max(1) as f32;
    found.patterns = PATTERNS.iter().map(|(pattern, _)| Share { pattern: *pattern, share: share(*pattern) }).filter(|share| share.share > 0.0).collect();
    found.patterns.sort_by(|a, b| b.share.total_cmp(&a.share));
    let name = |share: &Share| PATTERNS.iter().find(|(pattern, _)| *pattern == share.pattern).map(|(_, name)| *name);
    found.tags = found.patterns.iter().filter(|share| share.share >= NAMED).take(3).filter_map(name).collect();
    if found.longest_burst >= LONG {
        found.tags.push("stamina");
    }
    found
}

/// What a second is, by its rows and how much of it a long note is held.
fn pattern_of(rows: &[Row], holding: f32) -> Option<Pattern> {
    let share = |is: fn(&Row) -> bool| rows.iter().filter(|row| is(row)).count() as f32 / rows.len() as f32;
    let (jacks, two, three) = (share(|row| row.jack), share(|row| row.columns.count_ones() > 1), share(|row| row.columns.count_ones() > 2));
    match () {
        _ if holding >= 0.5 => Some(Ln),
        _ if rows.len() < FEW => None,
        _ if jacks >= 0.4 => Some(if two >= 0.5 { Chordjack } else { Jacks }),
        _ if three >= 0.25 => Some(Handstream),
        _ if two >= 0.2 => Some(Jumpstream),
        _ => Some(Stream),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Rows of a 4K chart, over and over for some seconds.
    fn chart(rows: &[&[u8]], gap: i32, seconds: i32) -> Chart {
        let times = (0..seconds * SECOND).step_by(gap as usize).zip(rows.iter().cycle());
        let objects = times.flat_map(|(time, row)| row.iter().map(move |lane| HitObject { time, end: time, x: 0, kind: Kind::Circle, lane: *lane })).collect();
        Chart { mode: 3, keys: 4, od: 8.0, timing: vec![], objects, breaks: vec![] }
    }
    const STREAM: &[&[u8]] = &[&[0], &[1], &[2], &[3]];
    /// The same again 20 seconds later.
    fn twice(mut chart: Chart) -> Chart {
        let again: Vec<_> = chart.objects.iter().map(|note| HitObject { time: note.time + 20_000, end: note.end + 20_000, ..*note }).collect();
        chart.objects.extend(again);
        chart
    }

    #[test]
    fn patterns_are_told_apart() {
        for (rows, gap, pattern) in [
            (STREAM, 100, Stream),
            (&[&[0, 1], &[2], &[3], &[0, 2], &[1], &[3]], 100, Jumpstream),
            (&[&[0, 1, 2], &[3], &[0, 1, 2], &[3], &[1], &[0, 2, 3], &[1], &[3]], 100, Handstream),
            (&[&[0, 1], &[1, 2], &[2, 3], &[0, 3]], 120, Chordjack),
            (&[&[0], &[0], &[0], &[1]], 120, Jacks),
        ] {
            assert_eq!(analyse(&chart(rows, gap, 10)).patterns[0].pattern, pattern);
        }
        let easy = analyse(&chart(&[&[0], &[2]], 500, 30));
        assert!(easy.patterns.is_empty() && easy.tags.is_empty() && easy.longest_burst == 0);
        assert_eq!(analyse(&chart(&[], 100, 0)).notes, 0);
    }

    #[test]
    fn long_notes() {
        let mut chart = chart(STREAM, 250, 20);
        chart.objects.iter_mut().for_each(|note| (note.kind, note.end) = (Kind::Hold, note.time + 600));
        let found = analyse(&chart);
        assert_eq!((found.tags, found.lanes, found.chords, found.holds), (vec!["ln"], vec![20; 4], [80, 0, 0, 0], 80));
        assert!(found.ln_time > 0.9);
    }

    #[test]
    fn how_much_when() {
        let found = analyse(&chart(STREAM, 100, 70));
        assert_eq!((found.density.len(), found.density[5], found.nps_peak, found.longest_burst), (70, 10.0, 10.0, 70_000));
        assert_eq!(found.tags, ["stream", "stamina"]);
    }

    #[test]
    fn a_gap_is_a_rest_and_a_break_is_not() {
        let mut chart = twice(chart(STREAM, 100, 10));
        let found = analyse(&chart);
        assert_eq!([3, 15, 25].map(|second: usize| found.windows[second]), [Some(Stream), None, Some(Stream)]);
        assert_eq!((found.windows.len(), found.longest_burst), (found.density.len(), 10_000));
        chart.breaks = vec![(10_000, 20_000)];
        let found = analyse(&chart);
        assert_eq!((found.longest_burst, found.drain), (20_000, 19_900));
    }

    #[test]
    fn kept_shares() {
        assert_eq!(shares_percent(r#"[{"pattern":"jacks","share":0.254},{"pattern":"stream","share":0.5}]"#), Some([50, 0, 0, 0, 25, 0]));
        assert_eq!([shares_percent("[]"), shares_percent("?")], [None, None]);
    }
}
