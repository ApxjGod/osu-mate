//! Finds osu!mania charts, or parts of them, that are "vibro": faster than fingers go, so they're shaken
//! instead of played. Etterna's calculator (msd.rs) rates them as if each note had been hit, which would make
//! the skills far too good. If it's a small part, it's cut out and the rest is rated; else the play doesn't
//! count at all. Nor do charts the calculator can't make sense of.
//!
//! What counts as too fast is mania-tracker's (github.com/Manolo-dl/mania-hub, `algorithms/vibro`, version 11;
//! MIT, © 2026 aleju03, see THIRD_PARTY.md), tried out by them on many charts. All numbers are theirs. One
//! thing differs: hands taking turns are looked for in 6K and 7K, too.
//!
//! Times are the file's, and limits are ms at the speed that's played.

use std::collections::BTreeMap;
use std::ops::Range;

use crate::chart::{Chart, Kind};
use crate::msd;

/// What's kept of plays is reckoned again when this goes up.
pub const VERSION: i64 = 1101;

/// What a play of a chart is good for.
#[derive(Clone, Debug, PartialEq)]
pub enum Verdict {
    Clean,
    /// Without these parts, which are that much of all there's to hit.
    Adjusted { sections: Vec<(f64, f64)>, judgement_share: f64 },
    Excluded,
    /// Hands can do it, but the calculator can't tell what it is.
    Unrateable,
}

impl Verdict {
    /// The number it has in the library.
    pub fn code(&self) -> u8 {
        match self {
            Self::Clean => 0,
            Self::Adjusted { .. } => 1,
            Self::Excluded => 2,
            Self::Unrateable => 3,
        }
    }
    /// The name of a number, if there's something to say.
    pub fn label(code: u8) -> Option<&'static str> {
        [None, Some("adjusted"), Some("vibro"), Some("unrateable")].get(usize::from(code)).copied().flatten()
    }
}

/// What a chart is at a speed. Only 4K with few long notes is looked at part by part.
pub fn check(chart: &Chart, rate: f64) -> Verdict {
    if chart.mode != 3 || !(4..=18).contains(&chart.keys) || chart.objects.is_empty() || !rate.is_finite() || rate <= 0.0 {
        return Verdict::Clean;
    }
    let map = Map::new(chart, rate);
    let held = map.notes.iter().filter(|note| note.hold).count();
    let by_parts = map.keys == 4 && held as f64 / map.notes.len() as f64 <= 0.1;
    let unrateable = map.stacked() || map.flams() || !by_parts && map.takes_turns();
    if unrateable {
        return Verdict::Unrateable;
    }
    let mut found = Found::default();
    if map.keys == 4 {
        found.past_a_hand(&map);
    }
    if by_parts {
        found.everything_else(&map.rows);
    }
    match map.without(found) {
        verdict if by_parts => verdict,
        Verdict::Excluded => Verdict::Excluded,
        _ if map.rolls() || map.walls() => Verdict::Excluded,
        _ => Verdict::Clean,
    }
}

/// What a play is worth, of a chart that was found to be `verdict` at that speed.
pub fn ssr(chart: &Chart, rate: f64, wife: f64, verdict: &Verdict) -> Option<[f32; 8]> {
    let worth = match verdict {
        Verdict::Adjusted { sections, judgement_share } => msd::ssr(&trimmed(chart, sections), rate, kept_accuracy(wife, *judgement_share)),
        _ => msd::ssr(chart, rate, wife),
    };
    worth.map(msd::Msd::to_array)
}

/// Without all notes that are somewhere in these parts.
fn trimmed(chart: &Chart, parts: &[(f64, f64)]) -> Chart {
    let mut rest = chart.clone();
    rest.objects.retain(|note| !in_any(note.time.into(), note.end.max(note.time).into(), parts));
    rest
}
fn in_any(from: f64, to: f64, parts: &[(f64, f64)]) -> bool {
    parts.get(parts.partition_point(|part| part.1 < from)).is_some_and(|part| part.0 <= to)
}

/// As if everything that went wrong had gone wrong in what's left.
fn kept_accuracy(accuracy: f64, cut: f64) -> f64 {
    if !accuracy.is_finite() || !cut.is_finite() || cut >= 1.0 {
        return 0.0;
    }
    (1.0 - (1.0 - accuracy) / (1.0 - cut.max(0.0))).clamp(0.0, 1.0)
}

/// Numbers up to `count` in runs: one goes with those before it if `together` says so, which gets the first
/// one of the run and the one.
fn runs(count: usize, together: impl Fn(usize, usize) -> bool) -> Vec<Range<usize>> {
    let mut runs: Vec<Range<usize>> = Vec::new();
    for n in 0..count {
        match runs.last_mut() {
            Some(run) if together(run.start, n) => run.end = n + 1,
            _ => runs.push(n..n + 1),
        }
    }
    runs
}

/// How many times are before this one.
fn before(times: &[f64], time: f64) -> usize {
    times.partition_point(|other| *other < time)
}

/// Why something is too fast, as far as it matters.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Why {
    /// the same chord over and over
    Wall,
    /// the same finger over and over
    Jack,
    /// one finger after the other
    Roll,
    /// it can't be cut out, there's too much of it
    Dense,
    /// hands taking turns, which the calculator doesn't get
    Turns,
    Other,
}

#[derive(Clone, Debug)]
struct Part {
    from: f64,
    to: f64,
    why: Why,
}

/// Parts that go over each other are one, and also those that only touch if `touching`.
fn merged(mut parts: Vec<Part>, touching: bool) -> Vec<Part> {
    parts.sort_by(|a, b| a.from.total_cmp(&b.from));
    let mut out: Vec<Part> = Vec::new();
    for part in parts {
        match out.last_mut() {
            Some(last) if part.from < last.to || touching && part.from == last.to => {
                last.to = last.to.max(part.to);
                // it's a roll only if it's nothing else
                if last.why == Why::Roll {
                    last.why = part.why;
                }
            }
            _ => out.push(part),
        }
    }
    out
}

/// Everything that starts at one time is a row, with a bit for each column.
struct Rows {
    times: Vec<f64>,
    columns: Vec<u32>,
    /// how many notes come before each row, and in the end all of them
    notes: Vec<usize>,
    rate: f64,
}

impl Rows {
    fn new<'a>(notes: impl Iterator<Item = &'a Note>, rate: f64) -> Self {
        let mut rows: BTreeMap<i64, u32> = BTreeMap::new();
        for note in notes {
            *rows.entry(note.time as i64).or_default() |= 1 << note.column;
        }
        let mut sum = 0;
        let counted = rows.values().map(|row| {
            sum += row.count_ones() as usize;
            sum
        });
        let notes = std::iter::once(0).chain(counted).collect();
        Self { times: rows.keys().map(|time| *time as f64).collect(), columns: rows.into_values().collect(), notes, rate }
    }
    fn len(&self) -> usize {
        self.times.len()
    }
    fn size(&self, row: usize) -> u32 {
        self.columns[row].count_ones()
    }
    /// How many notes these rows have, and all.
    fn count(&self, rows: Range<usize>) -> usize {
        self.notes[rows.end] - self.notes[rows.start]
    }
    fn all(&self) -> usize {
        self.count(0..self.len())
    }
    /// The rows with all of these columns.
    fn with(&self, columns: u32) -> Vec<usize> {
        (0..self.len()).filter(|row| self.columns[*row] & columns == columns).collect()
    }

    /// Is it at most that many ms from the one to the other?
    fn within(&self, from: usize, to: usize, ms: f64) -> bool {
        self.times[to] - self.times[from] <= ms * self.rate
    }
    fn after_last(&self, row: usize, ms: f64) -> bool {
        self.within(row - 1, row, ms)
    }
    fn same_as_last(&self, row: usize) -> bool {
        self.columns[row] == self.columns[row - 1]
    }
    /// ms between rows that follow each other. Where nothing happens it's never more than a second.
    fn gaps(&self, rows: Range<usize>) -> impl Iterator<Item = f64> + '_ {
        self.times[rows].windows(2).map(|two| (two[1] - two[0]).min(1000.0 * self.rate) / self.rate)
    }
    /// The rows from one time to another.
    fn between(&self, from: f64, to: f64) -> Range<usize> {
        before(&self.times, from)..self.times.partition_point(|time| *time <= to)
    }
    /// Each row as the last of a window that long, with the first one in it.
    fn windows(&self, ms: f64) -> impl Iterator<Item = Range<usize>> + '_ {
        let mut first = 0;
        (0..self.len()).map(move |last| {
            while (self.times[last] - self.times[first]) / self.rate > ms + 1e-6 {
                first += 1;
            }
            first..last + 1
        })
    }
    /// For each of these rows, how many fingers are back within that time.
    fn returns(&self, rows: Range<usize>, ms: f64) -> Vec<usize> {
        let mut last = [f64::NEG_INFINITY; 4];
        let back = |row: usize| {
            let on = last.iter_mut().enumerate().filter(|(column, _)| self.columns[row] & 1 << column != 0);
            on.filter_map(|(_, last)| (self.times[row] - std::mem::replace(last, self.times[row]) <= ms * self.rate).then_some(())).count()
        };
        rows.map(back).collect()
    }
    /// Runs of these rows with a finger's hits that far apart at most.
    fn hits(&self, rows: &[usize], ms: f64) -> Vec<Range<usize>> {
        runs(rows.len(), |first, n| n > first && self.within(rows[n - 1], rows[n], ms))
    }
    /// Runs of all four columns at once.
    fn quads(&self, ms: f64, least: usize) -> Vec<Range<usize>> {
        let mut quads = runs(self.len(), |first, n| self.columns[first] == QUAD && self.columns[n] == QUAD && self.after_last(n, ms));
        quads.retain(|run| run.len() >= least && self.columns[run.start] == QUAD);
        quads
    }
}

const QUAD: u32 = 0b1111;
const HANDS: [u32; 2] = [0b0011, 0b1100];
const PAIRS: [u32; 6] = [0b0011, 0b0101, 0b0110, 0b1001, 0b1010, 0b1100];

/// How fast a chord can be that comes again.
fn chord_again(columns: u32) -> f64 {
    if columns == QUAD { 95.0 } else { 92.0 }
}

struct Note {
    time: f64,
    end: f64,
    column: usize,
    hold: bool,
}

struct Map {
    keys: usize,
    notes: Vec<Note>,
    rows: Rows,
}

impl Map {
    fn new(chart: &Chart, rate: f64) -> Self {
        let note = |note: &crate::chart::HitObject| Note { time: note.time.into(), end: note.end.max(note.time).into(), column: note.lane.into(), hold: note.kind == Kind::Hold };
        let notes: Vec<Note> = chart.objects.iter().map(note).collect();
        Self { keys: chart.keys.into(), rows: Rows::new(notes.iter(), rate), notes }
    }
    fn taps(&self) -> Rows {
        Rows::new(self.notes.iter().filter(|note| !note.hold), self.rows.rate)
    }

    /// Is there a pile of notes in one place?
    fn stacked(&self) -> bool {
        let mut places: Vec<(i64, usize)> = self.notes.iter().map(|note| (note.time as i64, note.column)).collect();
        places.sort_unstable();
        places.chunk_by(|a, b| a == b).any(|pile| pile.len() >= 8)
    }

    /// Is much of it quads that were written as two chords, one a few ms after the other? Then each finger is
    /// free for a while after both.
    fn flams(&self) -> bool {
        if self.keys != 4 {
            return false;
        }
        let taps = self.taps();
        let mut next = [f64::INFINITY; 4];
        let mut again = vec![f64::INFINITY; taps.len()];
        for row in (0..taps.len()).rev() {
            for (_, next) in next.iter_mut().enumerate().filter(|(column, _)| taps.columns[row] & 1 << column != 0) {
                again[row] = again[row].min(std::mem::replace(next, taps.times[row]));
            }
        }
        let as_one = runs(taps.len(), |first, n| {
            taps.within(first, n, 40.0) && (first..n).all(|other| taps.columns[other] & taps.columns[n] == 0 && again[other] - taps.times[n] >= 100.0 * taps.rate)
        });
        let flams = as_one.into_iter().filter(|run| run.len() > 1 && run.clone().all(|row| taps.size(row) > 1));
        flams.map(|run| taps.count(run)).sum::<usize>() as f64 >= self.notes.len() as f64 * 0.3
    }

    /// Is much of it one hand after the other? With an odd number of keys the one in the middle can be
    /// either's.
    fn takes_turns(&self) -> bool {
        let half = self.keys / 2;
        let left = (1 << half) - 1;
        let hands = [left, left << (self.keys - half)];
        let middle = if self.keys % 2 == 1 { 1 << half } else { 0 };
        let (_, notes) = if self.keys == 4 { turns(&self.taps(), hands, middle, 65.0) } else { turns(&self.rows, hands, middle, 75.0) };
        notes as f64 >= self.notes.len() as f64 * 0.3
    }

    /// Is much of 4K one finger quickly after the other, and each soon back?
    fn rolls(&self) -> bool {
        let rows = &self.rows;
        if self.keys != 4 || self.notes.len() < 300 {
            return false;
        }
        let gaps = |ms| (0..4).flat_map(|column| rows.with(1 << column).windows(2).map(|two| rows.within(two[0], two[1], ms)).collect::<Vec<_>>()).collect::<Vec<bool>>();
        let back = gaps(70.0);
        let soon = back.iter().filter(|soon| **soon).count() as f64;
        let quick = (1..rows.len()).filter(|row| rows.after_last(*row, 25.0) && rows.columns[*row] & rows.columns[row - 1] == 0).count() as f64;
        !back.is_empty() && soon / back.len() as f64 >= 0.25 && quick / (rows.len() - 1) as f64 >= 0.3
    }

    /// Is half of it (almost) all keys at once, and fast?
    fn walls(&self) -> bool {
        let rows = &self.rows;
        let wall = |row: usize| rows.size(row) as usize >= self.keys - 1;
        let walls = (1..rows.len()).filter(|row| rows.after_last(*row, 70.0) && wall(*row) && wall(row - 1)).count();
        self.notes.len() >= 200 && rows.len() > 1 && walls as f64 / (rows.len() - 1) as f64 >= 0.5
    }

    /// Can what was found be cut out, and is there enough left then?
    fn without(&self, found: Found) -> Verdict {
        if found.parts.is_empty() {
            return Verdict::Clean;
        }
        let rows = &self.rows;
        let has = |why| found.parts.iter().any(|part| part.why == why);
        let (dense, only_turns) = (has(Why::Dense), found.parts.iter().all(|part| part.why == Why::Turns));
        let parts: Vec<(f64, f64)> = merged(found.parts, true).into_iter().map(|part| (part.from, part.to)).collect();

        let (mut cut, mut cut_hits) = (0, 0);
        for note in self.notes.iter().filter(|note| in_any(note.time, note.end, &parts)) {
            cut += 1;
            // the end of a long note counts, too
            cut_hits += 1 + usize::from(note.hold);
        }
        let left = self.notes.len() - cut;
        let time: f64 = rows.gaps(0..rows.len()).sum();
        let cut_time: f64 = parts.iter().flat_map(|(from, to)| rows.gaps(rows.between(*from, *to))).sum();
        let most = if again_and_again(rows) >= 0.25 { 0.13 } else { 0.25 };
        let fine = !dense
            && same_chords(rows) < 0.3
            && cut_time / time <= 0.15
            && cut as f64 / self.notes.len() as f64 <= most
            && left >= 300
            && time - cut_time >= 20_000.0;
        match (fine, only_turns) {
            (true, _) => Verdict::Adjusted { sections: parts, judgement_share: cut_hits as f64 / (cut_hits + left) as f64 },
            (_, true) => Verdict::Unrateable,
            _ => Verdict::Excluded,
        }
    }
}

/// How much of a chart is in rows where some finger has four hits in a row. At higher speeds it's still
/// the chart as it was written that matters.
fn again_and_again(rows: &Rows) -> f64 {
    let limit = 95.0 * rows.rate.min(1.0);
    let mut on = vec![false; rows.len()];
    for column in 0..4 {
        let hits = rows.with(1 << column);
        for run in runs(hits.len(), |first, n| n > first && hits[n] == hits[n - 1] + 1 && rows.times[hits[n]] - rows.times[hits[n - 1]] <= limit) {
            if run.len() >= 4 {
                on[hits[run.start]..=hits[run.end - 1]].fill(true);
            }
        }
    }
    let notes: usize = (0..rows.len()).filter(|row| on[*row]).map(|row| rows.count(row..row + 1)).sum();
    notes as f64 / rows.all() as f64
}

/// How much of a chart is one chord four times or more.
fn same_chords(rows: &Rows) -> f64 {
    let limit = 95.0 * rows.rate.min(1.0);
    let same = runs(rows.len(), |first, n| n > first && rows.same_as_last(n) && rows.times[n] - rows.times[n - 1] <= limit);
    let notes: usize = same.into_iter().filter(|run| run.len() >= 4 && rows.size(run.start) > 1).map(|run| rows.count(run)).sum();
    notes as f64 / rows.all() as f64
}

/// Where hands take turns, mostly with all their fingers, and how many notes that is.
fn turns(rows: &Rows, hands: [u32; 2], middle: u32, ms: f64) -> (Vec<Part>, usize) {
    /// Fingers of a hand that come down as good as together.
    struct Press {
        from: f64,
        to: f64,
        hand: usize,
        columns: u32,
    }
    let mut presses: Vec<Press> = Vec::new();
    // the last one of each hand
    let mut last: [Option<usize>; 2] = [None; 2];
    for (time, columns) in rows.times.iter().zip(&rows.columns) {
        let open = |presses: &[Press], last: Option<usize>, columns: u32| last.filter(|n| time - presses[*n].from <= 30.0 * rows.rate && presses[*n].columns & columns == 0);
        let mut sides = hands.map(|hand| columns & hand);
        if columns & middle != 0 {
            let with = match sides {
                [0, 0] => (0..2).find(|hand| open(&presses, last[*hand], middle).is_some()),
                [_, 0] => Some(0),
                [0, _] => Some(1),
                _ => None,
            };
            if let Some(hand) = with {
                sides[hand] |= middle;
            }
        }
        for (hand, columns) in sides.into_iter().enumerate().filter(|(_, columns)| *columns != 0) {
            if let Some(n) = open(&presses, last[hand], columns) {
                presses[n].columns |= columns;
                presses[n].to = *time;
            } else {
                last[hand] = Some(presses.len());
                presses.push(Press { from: *time, to: *time, hand, columns });
            }
        }
    }
    let taking_turns = runs(presses.len(), |first, n| n > first && presses[n].hand != presses[n - 1].hand && presses[n].from - presses[n - 1].from <= ms * rows.rate);
    let mut parts = Vec::new();
    let mut notes = 0;
    for run in taking_turns.into_iter().map(|run| &presses[run]) {
        let whole = run.iter().filter(|press| press.columns & hands[press.hand] == hands[press.hand]).count();
        if run.len() >= 8 && whole as f64 >= run.len() as f64 * 0.75 {
            parts.push(Part { from: run[0].from, to: run[run.len() - 1].to, why: Why::Turns });
            notes += run.iter().map(|press| press.columns.count_ones() as usize).sum::<usize>();
        }
    }
    (parts, notes)
}

/// What's too fast in a 4K chart.
#[derive(Default)]
struct Found {
    parts: Vec<Part>,
    /// too short to matter, unless they keep coming
    short: Vec<Part>,
}

impl Found {
    fn add(&mut self, from: f64, to: f64, why: Why) {
        if to > from {
            self.parts.push(Part { from, to, why });
        }
    }
    fn add_rows(&mut self, rows: &Rows, run: Range<usize>, why: Why) {
        self.add(rows.times[run.start], rows.times[run.end - 1], why);
    }

    /// By how fast fingers and hands go, whatever they play.
    fn past_a_hand(&mut self, map: &Map) {
        self.split_doubles(&map.rows);
        self.cycles(map);
        self.fingers(map);
        for hand in HANDS {
            let on = map.rows.columns.iter().zip(&map.rows.times).filter(|(columns, _)| *columns & hand != 0);
            let times: Vec<f64> = on.map(|(_, time)| *time).collect();
            self.too_often(&times, map.rows.rate, |_, _| 23.0);
        }
    }

    /// By what's played.
    fn everything_else(&mut self, rows: &Rows) {
        self.same_rows(rows);
        self.quads(rows);
        self.locked_hands(rows);
        self.trills(rows);
        let (parts, notes) = turns(rows, HANDS, 0, 65.0);
        if notes as f64 >= rows.all() as f64 * 0.3 {
            self.parts.extend(parts);
        }
        self.big_chords(rows);
        self.one_finger(rows);
        self.short_jacks_all_along(rows);
        self.fixed_fingers(rows);
        self.jacks(rows);
        self.rolls(rows);
        for window in rows.windows(1000.0).filter(|window| window.len() >= 65) {
            self.add_rows(rows, window, Why::Other);
        }
        // each finger 12.2 times a second for ten seconds
        for window in rows.windows(10_000.0).filter(|window| rows.count(window.clone()) as f64 >= 12.2 * 4.0 * 10.0) {
            self.add_rows(rows, window, Why::Dense);
        }
        self.keeps_coming(rows);
    }

    /// Where there's more than `most` a second for a second. It gets the first and the last one.
    fn too_often(&mut self, times: &[f64], rate: f64, most: impl Fn(usize, usize) -> f64) {
        let mut first = 0;
        for last in 0..times.len() {
            while (times[last] - times[first]) / rate > 1000.0 {
                first += 1;
            }
            let ms = (times[last] - times[first]) / rate;
            if ms >= 900.0 && (last - first) as f64 / (ms / 1000.0) >= most(first, last) {
                self.add(times[first], times[last], Why::Other);
            }
        }
    }

    fn fingers(&mut self, map: &Map) {
        let rows = &map.rows;
        let fast: Vec<usize> = (1..rows.len()).filter(|row| (rows.times[*row] - rows.times[row - 1]) / rows.rate <= 95.0).collect();
        let quads = fast.iter().filter(|row| rows.columns[**row] == QUAD).count();
        let many_quads = !fast.is_empty() && quads as f64 / fast.len() as f64 >= 0.2;
        for column in 0..4 {
            let times: Vec<f64> = map.notes.iter().filter(|note| note.column == column).map(|note| note.time).collect();
            // if it's in every row, the others go along, and that's a bit easier
            let every_row = |first: usize, last: usize| before(&rows.times, times[last]) - before(&rows.times, times[first]) == last - first;
            self.too_often(&times, rows.rate, |first, last| if many_quads && every_row(first, last) { 14.1 } else { 13.5 });
        }
    }

    /// Both fingers of a hand a few ms apart, over and over.
    fn split_doubles(&mut self, rows: &Rows) {
        for hand in HANDS {
            let mut hits: Vec<(f64, bool)> = Vec::new();
            for (time, _) in rows.times.iter().zip(&rows.columns).filter(|(_, columns)| *columns & hand != 0) {
                match hits.last_mut() {
                    Some((first, double)) if (time - *first) / rows.rate <= 30.0 => *double = true,
                    _ => hits.push((*time, false)),
                }
            }
            let doubles = runs(hits.len(), |first, n| hits[first].1 && hits[n].1 && (hits[n].0 - hits[n - 1].0) / rows.rate <= 250.0);
            for run in doubles.into_iter().filter(|run| run.len() >= 16 && hits[run.start].1) {
                let (from, to) = (hits[run.start].0, hits[run.end - 1].0);
                if (run.len() - 1) as f64 / ((to - from) / rows.rate / 1000.0) >= 12.0 {
                    self.add(from, to, Why::Other);
                }
            }
        }
    }

    /// Every finger once in each of many beats, and hardly a note that isn't part of it: whatever it looks
    /// like, it's one motion over and over. Beats of all lengths are tried, from eight places each.
    fn cycles(&mut self, map: &Map) {
        const LEAST: usize = 12;
        let rate = map.rows.rate;
        let all: Vec<f64> = map.notes.iter().map(|note| note.time).collect();
        let columns = [0, 1, 2, 3].map(|column| map.notes.iter().filter(|note| note.column == column).map(|note| note.time).collect::<Vec<f64>>());
        // most charts don't have it, and that's quicker to see
        let longest = (LEAST as u32 * 105) as f64 * rate;
        let enough = |times: &[f64], from: f64| times.get(before(times, from) + LEAST - 2).is_some_and(|time| *time <= from + longest);
        if !columns[0].iter().any(|from| columns.iter().all(|times| enough(times, *from))) {
            return;
        }
        let count = |from: f64, to: f64| before(&all, to + 1e-6) - before(&all, from);
        let off = 43.0 * rate;
        let mut parts = Vec::new();
        for beat in (55..=105).step_by(2).map(|ms| f64::from(ms) * rate) {
            for place in 0..8 {
                let mut next = [0; 4];
                let mut time = all[0] - off + f64::from(place) * (beat / 8.0);
                // the beats up to now: from when to when, how many, and how far apart the fingers were at most
                let mut run: Option<(f64, f64, usize, f64)> = None;
                while time <= all[all.len() - 1] + off {
                    let (mut first, mut last, mut complete) = (f64::INFINITY, f64::NEG_INFINITY, true);
                    for (times, next) in columns.iter().zip(&mut next) {
                        while times.get(*next).is_some_and(|note| *note < time - off) {
                            *next += 1;
                        }
                        match times.get(*next).filter(|note| **note <= time + off) {
                            Some(note) => {
                                (first, last) = (first.min(*note), last.max(*note));
                                *next += 1;
                            }
                            None => complete = false,
                        }
                    }
                    time += beat;
                    if complete {
                        let (from, to, beats, spread) = run.unwrap_or((first, last, 0, 0.0));
                        run = Some((from.min(first), to.max(last), beats + 1, spread.max(last - first)));
                        if time <= all[all.len() - 1] + off {
                            continue;
                        }
                    }
                    let Some((from, to, beats, spread)) = run.take() else { continue };
                    // quads can be a little slower, but then there have to be more
                    let slow_quads = spread <= 10.0 * rate && (to - from) / (beats as f64 - 1.0).max(1.0) > 95.0 * rate;
                    let least = if slow_quads { 24 } else { LEAST };
                    if beats >= least && (beats * 4) as f64 >= count(from, to) as f64 * 0.98 {
                        parts.push(Part { from, to, why: Why::Other });
                    }
                }
            }
        }
        let notes: usize = merged(parts.clone(), true).iter().map(|part| count(part.from, part.to)).sum();
        if notes as f64 >= all.len() as f64 * 0.12 {
            self.parts.extend(parts);
        }
    }

    fn same_rows(&mut self, rows: &Rows) {
        let mut same = |least: usize, why, again: &dyn Fn(usize) -> bool| {
            for run in runs(rows.len(), |first, n| n > first && again(n)).into_iter().filter(|run| run.len() >= least) {
                self.add_rows(rows, run, why);
            }
        };
        same(12, Why::Wall, &|n| rows.same_as_last(n) && rows.size(n) > 1 && rows.after_last(n, chord_again(rows.columns[n])));
        same(25, Why::Other, &|n| rows.same_as_last(n) && rows.after_last(n, 92.0));
        for pair in PAIRS {
            same(12, Why::Wall, &|n| rows.columns[n] & rows.columns[n - 1] & pair == pair && rows.after_last(n, 70.0));
        }
    }

    fn quads(&mut self, rows: &Rows) {
        // slower ones if there are many in a row
        let mut walls = rows.quads(105.0, 24);
        // or if there's nothing much around them, more than once
        let alone = |wall: &Range<usize>| {
            let around: Vec<usize> = (wall.start.saturating_sub(16).max(1)..wall.start).chain(wall.end..rows.len().min(wall.end + 16)).collect();
            let chords = around.iter().filter(|row| rows.size(**row) > 1 && !rows.same_as_last(**row)).count();
            !around.is_empty() && (chords as f64 / around.len() as f64) < 0.4
        };
        walls.extend(Some(rows.quads(105.0, 12).into_iter().filter(alone).collect::<Vec<_>>()).filter(|alone| alone.len() > 1).into_iter().flatten());
        // or if they're much of the chart
        for (ms, least, share) in [(125.0, 12, 0.25), (100.0, 3, 0.3)] {
            let many = rows.quads(ms, least);
            if many.iter().map(|run| run.len() * 4).sum::<usize>() as f64 >= rows.all() as f64 * share {
                walls.extend(many);
            }
        }
        walls.into_iter().for_each(|run| self.add_rows(rows, run, Why::Wall));
    }

    /// Only both fingers of a hand together, or all four, and never a change without one that stays.
    fn locked_hands(&mut self, rows: &Rows) {
        let locked = |row: usize| HANDS.contains(&rows.columns[row]) || rows.columns[row] == QUAD;
        let mut found = runs(rows.len(), |first, n| n > first && locked(first) && locked(n) && rows.columns[n] & rows.columns[n - 1] != 0 && rows.after_last(n, 95.0));
        found.retain(|run| run.len() >= 24 && HANDS.iter().all(|hand| rows.columns[run.clone()].contains(hand)));
        let notes: usize = found.iter().map(|run| rows.count(run.clone())).sum();
        let much = notes as f64 >= rows.all() as f64 * 0.4;
        for run in found.into_iter().filter(|run| much || run.len() >= 64) {
            self.add_rows(rows, run, Why::Other);
        }
    }

    /// Two fingers in turn.
    fn trills(&mut self, rows: &Rows) {
        let single = |row: usize| rows.size(row) == 1;
        for run in runs(rows.len(), |first, n| n > first && single(n) && single(n - 1) && !rows.same_as_last(n) && rows.after_last(n, 45.0)) {
            let back = rows.columns[run.clone()].windows(3).filter(|three| three[0] == three[2]).count();
            if run.len() >= 48 && back as f64 >= (run.len() - 2) as f64 * 0.8 {
                self.add_rows(rows, run, Why::Other);
            }
        }
    }

    /// Three and more at a time, mostly the same three for a while.
    fn big_chords(&mut self, rows: &Rows) {
        let big = |row: usize| rows.size(row) > 2;
        for run in runs(rows.len(), |first, n| n > first && big(n) && big(n - 1) && rows.after_last(n, 92.0)).into_iter().filter(|run| run.len() >= 24) {
            let same: usize = rows.columns[run.clone()].chunk_by(|a, b| a == b).filter(|same| same.len() >= 4 && same[0].count_ones() == 3).map(<[u32]>::len).sum();
            if same as f64 >= run.len() as f64 * 0.66 {
                self.add_rows(rows, run, Why::Wall);
            }
        }
    }

    /// One finger in nearly every row, if much of the chart is that.
    fn one_finger(&mut self, rows: &Rows) {
        let mut on = vec![false; rows.len()];
        let mut found = Vec::new();
        for column in 0..4 {
            let hits = rows.with(1 << column);
            for run in rows.hits(&hits, 90.0).into_iter().filter(|run| run.len() >= 7) {
                let place = hits[run.start]..hits[run.end - 1] + 1;
                let count = run.len() as f64;
                if count / place.len() as f64 >= 0.9 && count / rows.count(place.clone()) as f64 >= 0.4 {
                    on[place.clone()].fill(true);
                    found.push(place);
                }
            }
        }
        let notes: usize = (0..rows.len()).filter(|row| on[*row]).map(|row| rows.count(row..row + 1)).sum();
        if notes as f64 >= rows.all() as f64 * 0.25 {
            found.into_iter().for_each(|run| self.add_rows(rows, run, Why::Jack));
        }
    }

    /// Rows that come a few times each, and then the next one does. Any 64 rows are looked at.
    fn short_jacks_all_along(&mut self, rows: &Rows) {
        const WINDOW: usize = 64;
        let mut again = vec![false; rows.len()];
        for run in runs(rows.len(), |first, n| n > first && rows.same_as_last(n) && rows.after_last(n, 100.0)) {
            let limit = chord_again(rows.columns[run.start]);
            if (3..12).contains(&run.len()) && (run.start + 1..run.end).all(|row| rows.after_last(row, limit)) {
                again[run].fill(true);
            }
        }
        for fast in runs(rows.len(), |first, n| n > first && rows.after_last(n, 100.0)) {
            for start in fast.start..(fast.end + 1).saturating_sub(WINDOW) {
                let window = start..start + WINDOW;
                let jacks = || window.clone().filter(|row| again[*row]);
                let chords = jacks().filter(|row| rows.size(*row) > 1).count();
                let different = jacks().any(|row| jacks().next().is_some_and(|first| rows.columns[first] != rows.columns[row]));
                if jacks().count() as f64 / WINDOW as f64 >= 0.7 && chords as f64 / WINDOW as f64 >= 0.35 && different {
                    self.add_rows(rows, window, Why::Other);
                }
            }
        }
    }

    /// The same one, two or four fingers so many times, that close together, whatever else is played.
    fn fixed_fingers(&mut self, rows: &Rows) {
        /// ms from one to the next, and on average
        struct Limit {
            most: f64,
            average: f64,
            hits: usize,
            why: Why,
        }
        const ONE: &[Limit] = &[Limit { most: 30.0, average: 30.0, hits: 4, why: Why::Other }, Limit { most: 85.0, average: 55.0, hits: 9, why: Why::Other }];
        const TWO: &[Limit] = &[
            Limit { most: 55.0, average: 55.0, hits: 4, why: Why::Other },
            Limit { most: 60.0, average: 60.0, hits: 6, why: Why::Other },
            Limit { most: 92.0, average: 92.0, hits: 12, why: Why::Wall },
        ];
        const FOUR: &[Limit] = &[Limit { most: 92.0, average: 92.0, hits: 8, why: Why::Wall }];
        for fingers in [1, 2, 4, 8, QUAD].into_iter().chain(PAIRS) {
            let count = fingers.count_ones() as usize;
            let hits = rows.with(fingers);
            let limits = [ONE, TWO, TWO, FOUR][count - 1];
            for limit in limits {
                for run in rows.hits(&hits, limit.most) {
                    let run = &hits[run];
                    for window in run.windows(limit.hits) {
                        let (first, last) = (window[0], window[limit.hits - 1]);
                        let fast = rows.within(first, last, (limit.hits - 1) as f64 * limit.average);
                        // for two fingers that's not much, so it has to be them that it's about
                        let slow_pair = count == 2 && limit.why == Why::Wall;
                        if fast && (!slow_pair || about_a_pair(rows, fingers, run, first..last + 1, limit.hits)) {
                            self.add_rows(rows, first..last + 1, limit.why);
                        }
                    }
                }
            }
            self.short_ones(rows, &hits, count);
        }
    }

    fn short_ones(&mut self, rows: &Rows, hits: &[usize], fingers: usize) {
        let (least, most, why) = match fingers {
            1 => (6, 24, Why::Jack),
            2 => (4, 11, Why::Wall),
            _ => (4, 7, Why::Wall),
        };
        for run in rows.hits(hits, 100.0).into_iter().filter(|run| (least..=most).contains(&run.len())) {
            for window in hits[run].windows(least) {
                let place = window[0]..window[least - 1] + 1;
                let share = (least * fingers) as f64 / rows.count(place.clone()) as f64;
                let enough = match fingers {
                    1 => share > 0.5 && least as f64 / place.len() as f64 >= 0.9,
                    2 => share >= 2.0 / 3.0,
                    _ => true,
                };
                if enough && rows.within(place.start, place.end - 1, (least - 1) as f64 * 80.0) {
                    self.short.push(Part { from: rows.times[place.start], to: rows.times[place.end - 1], why });
                }
            }
        }
    }

    /// One finger for long, if there's little else at the time, or if there are many of them.
    fn jacks(&mut self, rows: &Rows) {
        let (mut mostly, mut notes) = (Vec::new(), 0);
        let mut slower: Vec<(Part, usize)> = Vec::new();
        for column in 0..4 {
            let hits = rows.with(1 << column);
            for run in rows.hits(&hits, 100.0).into_iter().filter(|run| run.len() >= 9) {
                let place = hits[run.start]..hits[run.end - 1] + 1;
                let (from, to, count) = (rows.times[place.start], rows.times[place.end - 1], run.len() as f64);
                let part = Part { from, to, why: Why::Jack };
                let share = count / rows.count(place.clone()) as f64;
                let nearly_alone = share > 0.5 && count / place.len() as f64 >= 0.9;
                let average = (to - from) / (count - 1.0);
                let long = run.len() >= 25;
                let fast = long && average <= 92.0 * rows.rate;
                if long && !fast && average <= 100.0 * rows.rate && nearly_alone {
                    slower.push((part.clone(), column));
                }
                if fast && (share >= 0.65 || nearly_alone) {
                    self.parts.push(part.clone());
                }
                if share >= 0.65 {
                    notes += run.len();
                    mostly.push(part);
                }
            }
        }
        if mostly.len() >= 4 && notes as f64 / rows.all() as f64 >= 0.2 {
            self.parts.extend(mostly);
        }

        // slower ones only if another finger does it, too, and there's a wall nearby
        let walls = merged(self.parts.iter().filter(|part| part.why == Why::Wall).cloned().collect(), true);
        let nearby = 2000.0 * rows.rate;
        slower.sort_by(|a, b| a.0.from.total_cmp(&b.0.from));
        for group in runs(slower.len(), |first, n| n > first && slower[n].0.from - slower[n - 1].0.to <= nearby) {
            let group = &slower[group];
            let (from, to) = (group[0].0.from - nearby, group[group.len() - 1].0.to + nearby);
            let wall = walls.iter().any(|wall| wall.to - wall.from >= 1000.0 * rows.rate && wall.from <= to && wall.to >= from);
            if wall && group.iter().any(|(_, column)| *column != group[0].1) {
                self.parts.extend(group.iter().map(|(part, _)| part.clone()));
            }
        }
    }

    /// One finger quickly after the other, and each soon back.
    fn rolls(&mut self, rows: &Rows) {
        let back = rows.returns(0..rows.len(), 70.0);
        let (mut found, mut all) = (Vec::new(), 0);
        for run in runs(rows.len(), |first, n| n > first && rows.columns[n] & rows.columns[n - 1] == 0 && rows.after_last(n, 25.0)).into_iter().filter(|run| run.len() > 8) {
            let rest = run.start + 1..run.end;
            let notes = rows.count(rest.clone());
            let part = Part { from: rows.times[run.start], to: rows.times[run.end - 1], why: Why::Roll };
            if rows.returns(run.clone(), 80.0).iter().sum::<usize>() as f64 / notes as f64 >= 0.25 {
                self.short.push(part.clone());
            }
            if back[rest].iter().sum::<usize>() as f64 / notes as f64 >= 0.25 {
                if run.len() > 24 {
                    self.parts.push(part.clone());
                }
                found.push(part);
                all += notes;
            }
        }
        if found.len() >= 4 && all as f64 / rows.all() as f64 >= 0.2 {
            self.parts.extend(found);
        }
    }

    /// Short ones that are most of what's played for a while.
    fn keeps_coming(&mut self, rows: &Rows) {
        // two chords in turn are such, too
        let two = |row: usize| rows.size(row) == 2;
        let in_turn = |first: usize, n: usize| {
            let other = n > first && two(n) && two(n - 1) && rows.columns[n] & rows.columns[n - 1] == 0 && rows.after_last(n, 50.0);
            other && (n == first + 1 || rows.columns[n] == rows.columns[n - 2] && rows.within(n - 2, n, 80.0))
        };
        let in_turn = runs(rows.len(), in_turn).into_iter().filter(|run| run.len() >= 8);
        self.short.extend(in_turn.map(|run| Part { from: rows.times[run.start], to: rows.times[run.end - 1], why: Why::Wall }));

        let short = merged(std::mem::take(&mut self.short), false);
        let mut keep = vec![false; short.len()];
        for first in 0..short.len() {
            let (mut time, mut count, mut others) = (0.0, 0, 0);
            for (n, part) in short.iter().enumerate().skip(first) {
                let last = (n > first).then(|| &short[n - 1]);
                let span = part.to - short[first].from;
                if span > 6400.0 * rows.rate || last.is_some_and(|last| part.from - last.to > 1000.0 * rows.rate) {
                    break;
                }
                time += part.to - part.from;
                // a row can be the end of one and the beginning of the next
                count += rows.between(part.from, part.to).len() - usize::from(last.is_some_and(|last| last.to == part.from));
                others += usize::from(part.why != Why::Roll);
                if n >= first + 2 && others >= 2 && count >= 24 && time / span >= 0.7 {
                    keep[first..=n].fill(true);
                }
            }
        }
        self.parts.extend(short.into_iter().zip(keep).filter(|(_, keep)| *keep).map(|(part, _)| part));
    }
}

/// Is a part of a chart mostly these two fingers? `run` is all of their hits around it.
fn about_a_pair(rows: &Rows, pair: u32, run: &[usize], part: Range<usize>, hits: usize) -> bool {
    let share = |hits: usize, part: Range<usize>| (hits * 2) as f64 / rows.count(part) as f64;
    let (first, last) = (part.start, part.end - 1);
    let sustained = run.len() >= 25 && share(run.len(), run[0]..run[run.len() - 1] + 1) >= 0.7;
    // when it's fast, others may go along
    let fast = (rows.times[last] - rows.times[first]) / (last - first) as f64 <= 85.0 * rows.rate;
    let theirs = part.clone().filter(|row| if fast { rows.columns[*row] & pair == pair } else { rows.columns[*row] == pair }).count();
    share(hits, part.clone()) >= 0.7 && (sustained || theirs as f64 / part.len() as f64 >= 2.0 / 3.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chart::HitObject;

    fn chart(keys: u8, notes: &[(i32, u8)]) -> Chart {
        let objects = notes.iter().map(|&(time, lane)| HitObject { time, end: time, x: 0, kind: Kind::Circle, lane }).collect();
        Chart { mode: 3, keys, od: 8.0, timing: vec![], objects, breaks: vec![] }
    }
    /// 1/4 at 180 BPM, which many can play.
    fn stream(from: i32, notes: i32) -> Vec<(i32, u8)> {
        let columns = [0, 2, 1, 3, 2, 0, 3, 1].into_iter().cycle();
        (0..notes).map(|n| from + n * 250 / 3).zip(columns).collect()
    }
    /// A stream with one finger alone in the middle, and when that begins.
    fn with_jack(around: i32, hits: i32, gap: i32) -> (Chart, f64) {
        let mut notes = stream(1000, around);
        let from = notes[notes.len() - 1].0 + 100;
        notes.extend((0..hits).map(|n| (from + n * gap, 0)));
        notes.extend(stream(from + hits * gap + 100, around));
        (chart(4, &notes), from.into())
    }

    #[test]
    fn what_hands_can_do_is_clean() {
        let chart = chart(4, &stream(1000, 2000));
        assert_eq!([1.0, 1.2, 0.0, f64::NAN].map(|rate| check(&chart, rate).code()), [0; 4]);
        assert_eq!(check(&super::tests::chart(4, &[]), 1.0), Verdict::Clean);
        assert_eq!(check(&super::tests::chart(4, &[(0, 0)]), 1.0), Verdict::Clean);
    }

    #[test]
    fn a_minute_of_fast_quads_is_not() {
        let quads: Vec<_> = (0..1500).flat_map(|n| (0..4).map(move |column| (n * 40, column))).collect();
        assert_eq!(check(&chart(4, &quads), 1.0), Verdict::Excluded);
        // all but one, another one each time
        let walls: Vec<_> = (0..1500).flat_map(|n| (0..7).filter(move |column| *column != n % 7).map(move |column| (n * 40, column as u8))).collect();
        assert_eq!(check(&chart(7, &walls), 1.0), Verdict::Excluded);
    }

    #[test]
    fn a_short_part_is_cut_out() {
        let (chart, from) = with_jack(1100, 160, 30);
        let verdict = check(&chart, 1.0);
        let Verdict::Adjusted { sections, judgement_share } = &verdict else { panic!("{verdict:?}") };
        assert!(sections.iter().any(|part| part.0 <= from + 100.0 && part.1 >= from + 4000.0), "{sections:?}");
        assert!((0.05..0.2).contains(judgement_share), "{judgement_share}");
        let [cut, whole] = [&verdict, &Verdict::Clean].map(|verdict| ssr(&chart, 1.0, 0.95, verdict).unwrap()[0]);
        assert!(cut < whole, "{cut} {whole}");
    }

    #[test]
    fn it_depends_on_the_speed() {
        let (chart, _) = with_jack(900, 20, 80);
        assert_eq!([1.0, 1.3].map(|rate| check(&chart, rate).code()), [0, 1]);
    }

    #[test]
    fn what_the_calculator_does_not_get() {
        let mut stacked = stream(0, 600);
        stacked.extend([(60_000, 1); 8]);
        assert_eq!(check(&chart(4, &stacked), 1.0), Verdict::Unrateable);
        let turns: Vec<_> = (0..800).flat_map(|n| (0..3).map(move |finger| (n * 60, finger + if n % 2 == 0 { 0 } else { 4 }))).collect();
        assert_eq!(check(&chart(7, &turns), 1.0), Verdict::Unrateable);
        // 1 and 2, and 20 ms later 3 and 4
        let flams: Vec<_> = (0..600).flat_map(|n| [(n * 200, 0), (n * 200, 1), (n * 200 + 20, 2), (n * 200 + 20, 3)]).collect();
        assert_eq!(check(&chart(4, &flams), 1.0), Verdict::Unrateable);
    }

    #[test]
    fn small_things() {
        let rest = trimmed(&chart(4, &[(0, 0), (100, 1), (200, 2), (300, 3)]), &[(90.0, 200.0)]);
        assert_eq!(rest.objects.iter().map(|note| note.time).collect::<Vec<_>>(), [0, 300]);
        assert!((kept_accuracy(0.95, 0.1) - (1.0 - 0.05 / 0.9)).abs() < 1e-9);
        assert_eq!([kept_accuracy(0.95, 1.0), kept_accuracy(f64::NAN, 0.1), kept_accuracy(0.5, 0.9)], [0.0; 3]);
        assert_eq!(runs(5, |first, n| n - first < 2), [0..2, 2..4, 4..5]);
        assert_eq!([0, 1, 2, 3, 9].map(Verdict::label), [None, Some("adjusted"), Some("vibro"), Some("unrateable"), None]);
    }
}
