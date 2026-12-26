//! Which patterns an osu!mania chart has, how fast they are and which of them it's about. ManiaMapAnalyser has this
//! from Interlude (YAVSRG), and added those with long notes.
//!
//! From every row of the chart it's looked whether a pattern begins there. All that's found is put together by
//! pattern and speed. What counts is for how long that goes on, how fast it is and how hard patterns like it
//! are.

use std::collections::HashMap;

use serde::Serialize;

use super::notes;
use crate::chart::Chart;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Serialize)]
pub enum Core {
    Stream,
    Chordstream,
    Jacks,
    // those with long notes
    Coordination,
    Density,
    Wildcard,
}
use Core::{Chordstream, Coordination, Density, Jacks, Stream, Wildcard};

impl Core {
    fn long(self) -> bool {
        matches!(self, Coordination | Density | Wildcard)
    }
}

/// Which notes there are: short ones, long ones, both at the same time or both.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub enum Mode {
    RC,
    LN,
    HB,
    Mix,
}

/// A pattern at a speed.
#[derive(Clone, Debug, Serialize)]
pub struct Cluster {
    pub pattern: Core,
    /// what it is exactly, and how much of it is that, from the most down
    pub specific: Vec<(&'static str, f32)>,
    /// as 1/4 notes. 0 if it's not about speed
    pub bpm: u32,
    /// it changes its speed
    pub mixed: bool,
    /// ms
    pub amount: f32,
    #[serde(skip)]
    counts: f64,
}

impl Cluster {
    fn importance(&self) -> f64 {
        f64::from(self.amount) * self.counts * f64::from(self.bpm)
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// what it's about: "Jumpstream", or "Jacks Tech"
    pub category: String,
    pub mode: Mode,
    /// how many of the notes are long, from 0 to 1
    pub ln_ratio: f32,
    /// for how many ms notes are faster or slower than usual
    pub sv_amount: f32,
    /// the most important first
    pub clusters: Vec<Cluster>,
    /// what each second is, as a place in `labels`. -1 is nothing.
    pub seconds: Vec<i16>,
    pub labels: Vec<String>,
    /// when the first second begins, in ms
    pub start: f32,
}

/// That many ms of other speeds make it a chart that's about them.
const MUCH_SV: f64 = 2000.0;

impl Report {
    pub fn sv(&self) -> bool {
        f64::from(self.sv_amount) >= MUCH_SV
    }
    /// What it's about, and if that's the speeds, too.
    pub fn label(&self) -> String {
        if self.sv() { format!("{} SV", self.category) } else { self.category.clone() }
    }
}

/// None for other modes, and if there's nothing in it.
pub fn report(chart: &Chart) -> Option<Report> {
    if chart.mode != 3 || chart.keys == 0 {
        return None;
    }
    let (notes, _) = notes(chart);
    let rows = rows(&notes, chart.keys.into());
    let (first, last) = (rows.first()?.time, rows.last()?.time);
    let speeds = Speeds::new(chart, last)?;

    let count = |columns: fn(&Row) -> u32| rows.iter().map(|row| columns(row).count_ones()).sum::<u32>();
    let (short, long) = (count(|row| row.short), count(|row| row.heads));
    let long = f64::from(long) / f64::from((short + long).max(1));
    let both = rows.iter().filter(|row| row.short != 0 && row.heads != 0).count() as f64 / rows.len() as f64;
    let mode = match long {
        ..=0.15 => Mode::RC,
        0.9.. => Mode::LN,
        _ if both >= 0.1 => Mode::HB,
        _ => Mode::Mix,
    };

    let mut found = find(&steps(&rows, &speeds.beats, chart.keys.into()), chart.keys.into(), last - first);
    // a few long ones aren't what it's about
    found.retain(|found| mode != Mode::RC || !found.core.long());
    let clusters = most_important(put_together(&found, mode));
    let (labels, seconds) = by_seconds(&found, mode, last - first);
    Some(Report {
        category: clusters.first().map_or_else(|| "Uncategorised".to_string(), name),
        mode,
        ln_ratio: long as f32,
        sv_amount: speeds.changed(first, last) as f32,
        clusters,
        seconds,
        labels,
        start: first as f32,
    })
}

/// What happens at one time, with a bit for each column.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Row {
    time: f64,
    short: u32,
    /// long notes that begin, go on and end
    heads: u32,
    held: u32,
    tails: u32,
}

impl Row {
    fn starts(&self) -> u32 {
        self.short | self.heads
    }
    fn any(&self) -> u32 {
        self.starts() | self.held | self.tails
    }
    fn long(&self) -> bool {
        self.heads | self.held | self.tails != 0
    }
}

fn rows(notes: &[super::Note], keys: usize) -> Vec<Row> {
    let mut rows: Vec<Row> = Vec::new();
    // when the long note in each column ends
    let mut ends: Vec<Option<i32>> = vec![None; keys];

    /// The row at a time, which is never before the last one.
    fn at<'a>(rows: &'a mut Vec<Row>, ends: &[Option<i32>], time: f64) -> &'a mut Row {
        if rows.last().is_none_or(|row| row.time < time) {
            let held = ends.iter().enumerate().filter(|(_, end)| end.is_some()).map(|(column, _)| 1 << column).sum();
            rows.push(Row { time, held, ..Row::default() });
        }
        rows.last_mut().expect("there's one now")
    }
    let let_go = |rows: &mut Vec<Row>, ends: &mut Vec<Option<i32>>, until: Option<i32>| {
        while let Some(end) = ends.iter().flatten().copied().min().filter(|end| until.is_none_or(|until| *end < until)) {
            let row = at(rows, ends, end.into());
            for (column, held) in ends.iter_mut().enumerate().filter(|(_, held)| **held == Some(end)) {
                let bit = 1 << column;
                row.held &= !bit;
                row.tails |= bit & !row.starts();
                *held = None;
            }
        }
    };
    for note in notes {
        let bit = 1 << note.column;
        let_go(&mut rows, &mut ends, Some(note.time));
        let row = at(&mut rows, &ends, note.time.into());
        // where there's something already it's left out
        match note.end.filter(|end| *end > note.time) {
            Some(end) if (row.heads | row.held | row.tails) & bit == 0 => {
                row.short &= !bit;
                row.heads |= bit;
                ends[note.column] = Some(end);
            }
            None if row.any() & bit == 0 => row.short |= bit,
            _ => {}
        }
    }
    let_go(&mut rows, &mut ends, None);
    rows
}

/// How fast a chart is where.
struct Speeds {
    /// from when a beat is how long, in ms
    beats: Vec<(f64, f64)>,
    /// from when notes are how fast. 1 is as most of the chart.
    notes: Vec<(f64, f64)>,
}

impl Speeds {
    /// None if it has only green lines.
    fn new(chart: &Chart, end: f64) -> Option<Self> {
        if chart.timing.is_empty() {
            return Some(Self { beats: vec![(0.0, 500.0)], notes: vec![(0.0, 1.0)] });
        }
        let beats: Vec<(f64, f64)> = chart.timing.iter().filter(|line| line.red).map(|line| (line.time, line.beat.max(0.0))).collect();
        let last = beats.last()?.0;
        // the one it has for the longest is the usual one
        let mut lasts: Vec<(f64, f64)> = Vec::new();
        let until = beats.iter().skip(1).map(|(time, _)| *time).chain([end.max(last)]);
        for ((from, beat), to) in beats.iter().zip(until) {
            match lasts.iter_mut().find(|(other, _)| other == beat) {
                Some((_, ms)) => *ms += to - from,
                None => lasts.push((*beat, to - from)),
            }
        }
        lasts.sort_by(|a, b| b.1.total_cmp(&a.1));
        let usual = lasts[0].0;

        let mut notes: Vec<(f64, f64)> = Vec::new();
        let mut by_beat = 1.0;
        for line in chart.timing.iter().filter(|line| line.red || line.beat != 0.0) {
            if line.red {
                by_beat = if line.beat > 0.0 { usual / line.beat } else { 1.0 };
            }
            let speed = if line.red { by_beat } else { by_beat * -100.0 / line.beat };
            // of those at one time, only the last one matters
            notes.retain(|(time, _)| *time != line.time);
            notes.push((line.time, speed));
        }
        let mut now = 1.0;
        notes.retain(|(_, speed)| {
            let changes = (speed - now).abs() > 0.005;
            if changes {
                now = *speed;
            }
            changes
        });
        Some(Self { beats, notes })
    }

    /// For how many ms notes aren't as fast as usual.
    fn changed(&self, first: f64, last: f64) -> f64 {
        let other = |speed: f64| !((speed - 1.0).abs() <= 0.05);
        let from = [(first, 1.0)].into_iter().chain(self.notes.iter().copied());
        let to = self.notes.iter().map(|(time, _)| *time).chain([last]);
        let ms: f64 = from.zip(to).filter(|((_, speed), _)| other(*speed)).map(|((from, _), to)| to - from).sum();
        // once is only a slow part, or a fast one
        let parts = self.notes.chunk_by(|a, b| other(a.1) == other(b.1)).filter(|part| other(part[0].1)).count();
        if parts < 2 {
            return 0.0;
        }
        // beats nobody counts are there to move the notes
        let strange = |beat: f64| !(beat > 60_000.0 / 450.0 && beat < 60_000.0 / 20.0);
        let jumps = self.beats.windows(2).any(|two| (two[0].1 / two[1].1).max(two[1].1 / two[0].1) >= 4.0);
        if jumps || self.beats.iter().any(|(_, beat)| strange(*beat)) { ms.max(MUCH_SV + 1.0) } else { ms }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Way {
    Left,
    Right,
    /// apart, together, or not at all
    Other,
}

/// A row, and how fingers got there from the one before.
#[derive(Clone, Copy, Debug)]
struct Step {
    /// with ms from the first one
    row: Row,
    /// how long a beat is if it's a 1/4 since the last row, and how long it really is
    quarter: f64,
    beat: f64,
    /// the columns that are hit, how many there are and how many of them just were
    hit: u32,
    notes: u32,
    jacks: u32,
    way: Way,
    /// all of them are on one side of the last ones
    past: bool,
    keys: usize,
}

impl Step {
    fn new(row: Row, hit: u32, last: u32, quarter: f64, beat: f64, keys: usize) -> Self {
        let mut way = Way::Other;
        let mut past = false;
        if hit != 0 && last != 0 {
            let ends = |columns: u32| (columns.trailing_zeros(), columns.ilog2());
            let ((from, to), (was_from, was_to)) = (ends(hit), ends(last));
            if from > was_from && to > was_to {
                way = Way::Right;
            } else if from < was_from && to < was_to {
                way = Way::Left;
            }
            past = was_from > to || was_to < from;
        }
        Self { row, quarter, beat, hit, notes: hit.count_ones(), jacks: (hit & last).count_ones(), way, past, keys }
    }
}

fn steps(rows: &[Row], beats: &[(f64, f64)], keys: usize) -> Vec<Step> {
    let first = rows[0].time;
    let mut last = rows[0].starts();
    let step = |two: &[Row]| {
        let row = two[1];
        let beat = beats[beats.partition_point(|(from, _)| *from <= row.time).saturating_sub(1)].1;
        let step = Step::new(Row { time: row.time - first, ..row }, row.starts(), last, (row.time - two[0].time) * 4.0, beat, keys);
        if row.starts() != 0 {
            last = row.starts();
        }
        step
    };
    rows.windows(2).map(step).collect()
}

/// Says how many steps a pattern has that begins with the first of these. 0 is none.
type Pattern = fn(&[Step]) -> usize;

/// A pattern of as many steps as `is` asks for.
fn first<const N: usize>(steps: &[Step], is: impl Fn(&[Step; N]) -> bool) -> usize {
    steps.first_chunk().filter(|steps| is(steps)).map_or(0, |_| N)
}

fn no_jacks(steps: &[Step]) -> bool {
    steps.iter().all(|step| step.jacks == 0)
}

/// The patterns of these many keys: what they all are, and what they can be exactly.
fn patterns(keys: usize) -> [(Core, Pattern, Vec<(&'static str, Pattern)>); 6] {
    let stream: Pattern = |steps| first(steps, |all: &[Step; 5]| no_jacks(all) && all.iter().all(|step| step.notes == 1) && all[0].hit != all[4].hit);
    let chordstream: Pattern = |steps| first(steps, |all: &[Step; 4]| no_jacks(all) && all[0].notes > 1 && all[1..].iter().any(|step| step.notes > 1));
    let jacks: Pattern = |steps| first(steps, |[a]| a.jacks > 1 && a.quarter < 2000.0);
    let long: Pattern = |steps| first(steps, |[a]| a.row.long());
    let head: Pattern = |steps| first(steps, |[a]| a.row.heads != 0);

    let coordination: Vec<(_, Pattern)> = vec![("Column Lock", column_lock), ("Shield", shield), ("Release", release)];
    let wildcard: Vec<(_, Pattern)> = vec![("Speedy WC", speedy), ("Jacky WC", jacky)];
    let mut density: Vec<(_, Pattern)> = vec![("Inverse", inverse)];
    let mut streams: Vec<(_, Pattern)> = Vec::new();
    let mut chordstreams: Vec<(_, Pattern)> = Vec::new();
    let mut jack: Vec<(_, Pattern)> = vec![("Longjacks", |steps| first(steps, |all: &[Step; 5]| all.iter().all(|step| step.jacks > 0) && all.iter().fold(!0, |same, step| same & step.hit) != 0))];
    if keys == 4 {
        streams.extend::<[(_, Pattern); 3]>([
            ("Rolls", |steps| first(steps, |all: &[Step; 3]| all.iter().all(|step| step.notes == 1 && step.way == all[0].way && step.way != Way::Other))),
            ("Trills", |steps| first(steps, |[a, b, c, d]| no_jacks(&[*b, *c, *d]) && a.hit == c.hit && b.hit == d.hit)),
            ("Minitrills", |steps| first(steps, |[a, b, c, d]| no_jacks(&[*b, *c]) && a.hit == c.hit && b.hit != d.hit)),
        ]);
        chordstreams.extend::<[(_, Pattern); 4]>([
            ("Handstream", handstream),
            ("Split Trill", |steps| first(steps, |all: &[Step; 3]| all.iter().all(|step| step.notes == 2) && all[1..].iter().all(|step| step.jacks == 0 && !step.past))),
            ("Jumptrill", |steps| first(steps, |all: &[Step; 4]| all.iter().all(|step| step.notes == 2) && all[1..].iter().all(|step| step.past))),
            ("Jumpstream", jumpstream),
        ]);
        jack.extend::<[(_, Pattern); 2]>([
            ("Quadstream", |steps| first(steps, |[a, _, c, d]| a.notes == 4 && no_jacks(&[*c, *d]))),
            ("Gluts", |steps| first(steps, |[a, b, c]| b.jacks == 1 && c.jacks == 1 && a.hit & b.hit & c.hit == 0)),
        ]);
        density.extend::<[(_, Pattern); 2]>([("JS Density", |steps| of_heads(steps, 4, jumpstream)), ("HS Density", |steps| of_heads(steps, 4, handstream))]);
    } else {
        chordstreams.push(if keys == 7 { ("Brackets", brackets) } else { ("Chord Rolls", chord_rolls) });
        chordstreams.extend::<[(_, Pattern); 3]>([("Double Stream", double), ("Dense Chordstream", dense), ("Light Chordstream", light)]);
        density.extend::<[(_, Pattern); 3]>([
            ("DS Density", |steps| of_heads(steps, 2, double)),
            ("DCS Density", |steps| of_heads(steps, 2, dense)),
            ("LCS Density", |steps| of_heads(steps, 2, light)),
        ]);
    }
    jack.extend::<[(_, Pattern); 2]>([("Chordjacks", chordjacks), ("Minijacks", minijacks)]);
    [
        (Stream, stream, streams),
        (Chordstream, chordstream, chordstreams),
        (Jacks, jacks, jack),
        (Coordination, long, coordination),
        (Density, head, density),
        (Wildcard, head, wildcard),
    ]
}

fn chordjacks(steps: &[Step]) -> usize {
    first(steps, |[a, b]| a.notes > 2 && b.notes > 1 && b.jacks > 0 && (b.notes < a.notes || b.jacks < b.notes))
}
fn minijacks(steps: &[Step]) -> usize {
    first(steps, |[a, b]| a.jacks > 0 && b.jacks == 0)
}
fn handstream(steps: &[Step]) -> usize {
    first(steps, |all: &[Step; 4]| no_jacks(all) && all[0].notes == 3)
}
fn jumpstream(steps: &[Step]) -> usize {
    first(steps, |all: &[Step; 4]| no_jacks(all) && all[0].notes == 2 && all[1].notes == 1 && all[2].notes < 3 && all[3].notes < 3)
}
fn double(steps: &[Step]) -> usize {
    first(steps, |[a, b]| a.notes == 2 && b.notes == 2 && b.jacks == 0 && !b.past)
}
fn dense(steps: &[Step]) -> usize {
    first(steps, |[a, b]| a.notes > 1 && b.notes > 1 && b.jacks == 0)
}
fn light(steps: &[Step]) -> usize {
    first(steps, |[a, b]| a.notes > 1 && b.notes == 1 && b.jacks == 0)
}
fn chord_rolls(steps: &[Step]) -> usize {
    first(steps, |[a, b, c]| a.notes > 1 && [b, c].iter().all(|step| step.notes > 1 && step.past && step.way == b.way && step.way != Way::Other))
}
fn brackets(steps: &[Step]) -> usize {
    first(steps, |[a, b, c]| a.notes > 2 && [b, c].iter().all(|step| step.notes > 2 && step.jacks == 0 && !step.past) && a.notes + b.notes + c.notes > 9)
}

/// The steps as if only the beginnings of long notes were there.
fn only_heads(steps: &[Step]) -> Vec<Step> {
    let mut last = 0;
    let step = |step: &Step| {
        let heads = Step::new(step.row, step.row.heads, last, step.quarter, step.beat, step.keys);
        if heads.hit != 0 {
            last = heads.hit;
        }
        heads
    };
    steps.iter().map(step).collect()
}
fn of_heads(steps: &[Step], count: usize, pattern: Pattern) -> usize {
    match steps.get(..count) {
        Some(steps) if steps[0].row.heads != 0 => pattern(&only_heads(steps)),
        _ => 0,
    }
}

/// One finger holds, and the one next to it on the same hand has several notes, at least 90 BPM fast.
fn column_lock(steps: &[Step]) -> usize {
    let Some(holding) = steps.first().filter(|step| steps.len() > 2 && step.row.heads != 0).map(|step| step.row.heads.trailing_zeros()) else { return 0 };
    let left = steps[0].keys.div_ceil(2) as u32;
    let next_to = [holding.checked_sub(1), Some(holding + 1).filter(|other| *other < steps[0].keys as u32)];
    let same_hand = |other: &u32| (*other < left) == (holding < left);
    let locked = |other: u32| {
        let hits: Vec<f64> = steps.iter().filter(|step| step.row.held & 1 << holding != 0 && step.row.short & 1 << other != 0).map(|step| step.row.time).collect();
        hits.len() > 2 && hits.windows(2).any(|two| 15_000.0 / (two[1] - two[0]) >= 90.0)
    };
    if next_to.into_iter().flatten().filter(same_hand).any(locked) { 3 } else { 0 }
}

/// A long note right after a short one in the same column, or a short one right after a long one.
fn shield(steps: &[Step]) -> usize {
    first(steps, |[a, b]| b.row.time - a.row.time <= b.beat * 0.25 && (a.row.short & b.row.heads != 0 || a.row.tails & b.row.short != 0))
}

/// Letting go of one after the other.
fn release(steps: &[Step]) -> usize {
    if shield(steps) + inverse(steps) + jacky(steps) > 0 {
        return 0;
    }
    first(steps, |all: &[Step; 4]| all.iter().all(|step| step.row.tails.count_ones() == 1) && all[1].row.tails != all[2].row.tails)
}

/// Everything is held, but for short gaps that are all as long as each other.
fn inverse(steps: &[Step]) -> usize {
    first(steps, |all: &[Step; 5]| {
        let gaps = all.windows(2).filter(|two| two[0].row.tails != 0 && two[1].row.heads != 0).map(|two| two[1].row.time - two[0].row.time);
        let (count, least, most) = gaps.fold((0, f64::MAX, f64::MIN), |(count, least, most), gap| (count + 1, gap.min(least), gap.max(most)));
        all.iter().all(|step| step.row.short == 0) && all.iter().any(|step| step.row.held.count_ones() > 2) && count > 1 && most - least <= 5.0
    })
}

/// Jacks with long notes around.
fn jacky(steps: &[Step]) -> usize {
    let near = &steps[..steps.len().min(6)];
    if near.len() < 2 || !near.iter().any(|step| step.row.long()) {
        return 0;
    }
    let hits: Vec<Step> = near.iter().filter(|step| step.notes > 0).copied().collect();
    if chordjacks(&hits) + minijacks(&hits) > 0 {
        return 4;
    }
    let hits = &hits[..hits.len().min(4)];
    let jacks = hits.iter().filter(|step| step.jacks > 0).count();
    if jacks > 1 && hits.iter().any(|step| step.notes > 1 || step.quarter <= 185.0) { 3 } else { 0 }
}

/// Something fast with long notes around.
fn speedy(steps: &[Step]) -> usize {
    let near = &steps[..steps.len().min(4)];
    if near.len() < 2 || !near.iter().any(|step| step.row.long()) {
        return 0;
    }
    let four = steps[0].keys == 4;
    let fast = steps[0].quarter <= if four { 180.0 } else { 170.0 };
    if fast || !four && chord_rolls(&only_heads(near)) > 0 { 3 } else { 0 }
}

/// A pattern somewhere.
struct Found {
    core: Core,
    specific: Option<&'static str>,
    /// it isn't as fast all the time
    mixed: bool,
    /// ms from the first row
    from: f64,
    to: f64,
    /// how long a beat of 1/4 is. 0 if it's not about speed
    beat: f64,
}

fn find(steps: &[Step], keys: usize, end: f64) -> Vec<Found> {
    /// No pattern looks further.
    const MOST: usize = 8;
    let patterns = patterns(keys);
    let mut found = Vec::new();
    for n in 0..steps.len() {
        let next = &steps[n..steps.len().min(n + MOST)];
        for (core, is, all) in &patterns {
            let count = is(next);
            if count == 0 {
                continue;
            }
            let mut add = |specific, count: usize| {
                let its = &next[..count.min(next.len())];
                let beat = its.iter().map(|step| step.quarter).sum::<f64>() / its.len() as f64;
                let to = next.get(count).map_or(end, |step| step.row.time);
                let from = next[0].row.time;
                found.push(Found {
                    core: *core,
                    specific,
                    mixed: its.iter().any(|step| (step.quarter - beat).abs() >= 5.0),
                    from,
                    to: if *core == Jacks { to.max(from + next[0].quarter * 0.5) } else { to },
                    beat: if specific == Some("Inverse") { 0.0 } else { beat },
                });
            };
            let exactly: Vec<(&'static str, usize)> = all.iter().map(|(name, is)| (*name, is(next))).filter(|(_, count)| *count > 0).collect();
            if exactly.is_empty() {
                add(None, count);
            }
            exactly.into_iter().for_each(|(name, its)| add(Some(name), count.max(its)));
        }
    }
    found
}

/// How much a pattern counts in such a chart.
fn counts(core: Core, specific: Option<&str>, mode: Mode) -> f64 {
    let in_core = match core {
        Stream => 1.0 / 3.0,
        Chordstream => 0.65,
        Jacks => 0.9,
        Coordination => 0.75,
        Density => 0.9,
        Wildcard => 1.0,
    };
    if !core.long() {
        return if mode == Mode::LN { in_core * 0.3 } else { in_core };
    }
    // in charts of long notes, and of both
    let (all_long, some) = match specific {
        Some("Column Lock") => (1.5, 1.5),
        Some("Shield") => (0.8, 0.8),
        Some("Release") => (1.0, 0.3),
        Some("Inverse") => (1.5, 0.0),
        Some("Jacky WC") => (0.55, if mode == Mode::HB { 0.65 } else { 0.45 }),
        Some("Speedy WC") => (0.8, 0.45),
        _ => (in_core, in_core),
    };
    if mode == Mode::LN { all_long } else { some }
}

/// What's the same pattern at about the same speed is one cluster.
fn put_together(found: &[Found], mode: Mode) -> Vec<Cluster> {
    /// The beat it began with, and all of them.
    struct Speed {
        first: f64,
        core: Option<Core>,
        beats: Vec<f64>,
    }
    let mut speeds: Vec<Speed> = Vec::new();
    let mut place = |found: &Found| {
        // those that change have no speed to go by
        let core = found.mixed.then_some(found.core);
        let known = speeds.iter().position(|speed| speed.core == core && (core.is_some() || (speed.first - found.beat).abs() < 5.0));
        let place = known.unwrap_or_else(|| {
            speeds.push(Speed { first: found.beat, core, beats: Vec::new() });
            speeds.len() - 1
        });
        speeds[place].beats.push(found.beat);
        place
    };
    let places: Vec<usize> = found.iter().map(&mut place).collect();
    let bpm = |speed: &Speed| {
        let average = speed.beats.iter().sum::<f64>() / speed.beats.len() as f64;
        if average > 0.0 { (60_000.0 / average).round() as u32 } else { 0 }
    };
    let speeds: Vec<u32> = speeds.iter().map(bpm).collect();

    let mut groups: Vec<((Core, bool, u32), Vec<&Found>)> = Vec::new();
    let mut known: HashMap<(Core, bool, u32), usize> = HashMap::new();
    for (found, place) in found.iter().zip(places) {
        let key = (found.core, found.mixed, speeds[place]);
        let group = *known.entry(key).or_insert_with(|| {
            groups.push((key, Vec::new()));
            groups.len() - 1
        });
        groups[group].1.push(found);
    }

    let hard = groups.iter().any(|((core, ..), _)| matches!(core, Density | Wildcard));
    let cluster = |((core, mixed, bpm), found): ((Core, bool, u32), Vec<&Found>)| {
        let mut names: Vec<(&'static str, usize)> = Vec::new();
        for name in found.iter().filter_map(|found| found.specific) {
            match names.iter_mut().find(|(other, _)| *other == name) {
                Some((_, count)) => *count += 1,
                None => names.push((name, 1)),
            }
        }
        names.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
        let mut counts = counts(core, names.first().map(|(name, _)| *name), mode);
        // releases are a part of the harder ones
        if hard && names.iter().any(|(name, _)| *name == "Release") {
            counts *= 0.8;
        }
        let specific = names.into_iter().map(|(name, count)| (name, (count as f64 / found.len() as f64) as f32)).collect();
        Cluster { pattern: core, specific, bpm, mixed, amount: covered(&found) as f32, counts }
    };
    groups.into_iter().map(cluster).collect()
}

/// How many ms these are. Each that ends later than the last counts from its own beginning, so where they go over
/// each other it's more than it is. (They're in order.)
fn covered(found: &[&Found]) -> f64 {
    let (mut from, mut to) = (found[0].from, found[0].to);
    let mut sum = 0.0;
    for next in found {
        if next.to > to {
            sum += to - from;
            (from, to) = (next.from, next.to);
        }
    }
    sum + to - from
}

/// Up to three of each pattern.
fn most_important(mut clusters: Vec<Cluster>) -> Vec<Cluster> {
    clusters.retain(|cluster| cluster.bpm > 25 || cluster.bpm == 0);
    clusters.sort_by(|a, b| b.amount.total_cmp(&a.amount));
    // if there's twice as much of it that's faster, it doesn't matter
    let matters = |one: &Cluster| !clusters.iter().any(|other| other.pattern == one.pattern && other.amount * 0.5 > one.amount && other.bpm > one.bpm);
    let of = |core: Core| clusters.iter().filter(move |cluster| cluster.pattern == core && matters(cluster)).take(3);
    let mut best: Vec<Cluster> = [Stream, Chordstream, Jacks, Coordination, Density, Wildcard].into_iter().flat_map(of).cloned().collect();
    best.sort_by(|a, b| b.importance().total_cmp(&a.importance()));
    best
}

fn name(cluster: &Cluster) -> String {
    let name = match cluster.specific.first() {
        Some((name, share)) if *share > 0.05 => name.to_string(),
        _ => format!("{:?}", cluster.pattern),
    };
    if cluster.mixed { name + " Tech" } else { name }
}

/// The names of all that's there, and which of them each second is: whichever counts the most in it, by how long
/// and how fast it is.
fn by_seconds(found: &[Found], mode: Mode, end: f64) -> (Vec<String>, Vec<i16>) {
    const SECOND: f64 = 1000.0;
    let count = (end / SECOND) as usize + 1;
    let mut labels: Vec<String> = Vec::new();
    let mut seconds: Vec<Vec<(usize, f64)>> = vec![Vec::new(); count];
    for found in found {
        let name = found.specific.map_or_else(|| format!("{:?}", found.core), str::to_string);
        let label = labels.iter().position(|label| *label == name).unwrap_or_else(|| {
            labels.push(name);
            labels.len() - 1
        });
        let bpm = if found.beat > 0.0 { 60_000.0 / found.beat } else { 100.0 };
        let counts = counts(found.core, found.specific, mode) * bpm;
        let last = ((found.to / SECOND) as usize).min(count - 1);
        for (n, second) in seconds.iter_mut().enumerate().take(last + 1).skip((found.from / SECOND) as usize) {
            let from = n as f64 * SECOND;
            // at least one, if it's over at once
            let ms = if found.to > found.from { found.to.min(from + SECOND) - found.from.max(from) } else { 1.0 };
            match second.iter_mut().find(|(other, _)| *other == label) {
                _ if ms <= 0.0 => {}
                Some((_, sum)) => *sum += ms * counts,
                None => second.push((label, ms * counts)),
            }
        }
    }
    let most = |second: Vec<(usize, f64)>| second.into_iter().filter(|(_, sum)| *sum > 0.0).max_by(|a, b| a.1.total_cmp(&b.1)).map_or(-1, |(label, _)| label as i16);
    (labels, seconds.into_iter().map(most).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chart::{HitObject, Kind, TimingPoint};

    /// Rows of 4K over and over, all of them long notes if `long` is more than 0.
    fn chart(rows: &[&[u8]], gap: i32, count: i32, long: i32) -> Chart {
        let note = |time: i32, lane: u8| HitObject { time, end: time + long, x: 0, kind: if long > 0 { Kind::Hold } else { Kind::Circle }, lane };
        let objects = (0..count).zip(rows.iter().cycle()).flat_map(|(n, row)| row.iter().map(move |lane| note(1000 + n * gap, *lane))).collect();
        let timing = vec![TimingPoint { time: 0.0, beat: 500.0, meter: 4, red: true, kiai: false }];
        Chart { mode: 3, keys: 4, od: 8.0, timing, objects, breaks: vec![] }
    }

    #[test]
    fn patterns_and_their_speed() {
        for (rows, gap, core, specific, bpm) in [
            (&[&[0, 1][..], &[2], &[3], &[0, 2], &[1], &[3], &[1, 2], &[0], &[3]][..], 83, Chordstream, "Jumpstream", 181),
            (&[&[0], &[1], &[2], &[3], &[1], &[2]], 100, Stream, "Rolls", 150),
            (&[&[0, 1, 2], &[1, 2], &[0, 3], &[0, 1, 3]], 120, Jacks, "Chordjacks", 125),
            (&[&[0, 1, 2], &[3], &[0, 1, 2], &[3]], 100, Chordstream, "Handstream", 150),
        ] {
            let found = report(&chart(rows, gap, 400, 0)).unwrap();
            let first = &found.clusters[0];
            assert!(first.pattern == core && first.bpm == bpm && first.specific.iter().any(|(name, _)| *name == specific), "{first:?}");
            assert!(found.mode == Mode::RC && !found.sv() && found.seconds.iter().all(|second| *second >= 0));
        }
        assert_eq!(report(&chart(&[&[0, 1], &[2], &[3]], 83, 300, 0)).unwrap().category, "Jumpstream");
        assert!(report(&chart(&[&[0]], 100, 0, 0)).is_none());
    }

    #[test]
    fn long_notes() {
        let found = report(&chart(&[&[0], &[1], &[2], &[3]], 150, 300, 400)).unwrap();
        assert!(found.mode == Mode::LN && found.ln_ratio == 1.0 && found.clusters[0].pattern.long(), "{found:?}");
    }

    #[test]
    fn rows_of_long_notes() {
        let rows_of = |chart: &Chart| rows(&notes(chart).0, 4);
        let row = |time: f64| Row { time, ..Row::default() };
        let two = rows_of(&chart(&[&[0, 1]], 100, 2, 50));
        assert_eq!(two, [Row { heads: 3, ..row(1000.0) }, Row { tails: 3, ..row(1050.0) }, Row { heads: 3, ..row(1100.0) }, Row { tails: 3, ..row(1150.0) }]);
        // one in the middle of a long one isn't there, another one is
        let mut inside = chart(&[&[0]], 100, 1, 1000);
        inside.objects.extend(chart(&[&[0, 2]], 100, 1, 0).objects.into_iter().map(|note| HitObject { time: 1500, end: 1500, ..note }));
        assert_eq!(rows_of(&inside), [Row { heads: 1, ..row(1000.0) }, Row { short: 4, held: 1, ..row(1500.0) }, Row { tails: 1, ..row(2000.0) }]);
        assert!(report(&inside).is_some());
    }

    #[test]
    fn other_speeds() {
        let mut speeds = Speeds { beats: vec![(0.0, 500.0)], notes: vec![(1000.0, 0.5), (3000.0, 1.0)] };
        assert_eq!(speeds.changed(0.0, 10_000.0), 0.0);
        speeds.notes.extend([(5000.0, 2.0), (6000.0, 1.0)]);
        assert_eq!(speeds.changed(0.0, 10_000.0), 3000.0);
        speeds.notes[1].0 = 1500.0;
        assert_eq!(speeds.changed(0.0, 10_000.0), 1500.0);
        speeds.beats.push((500.0, 0.01));
        assert_eq!(speeds.changed(0.0, 10_000.0), 2001.0);
    }
}
