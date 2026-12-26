//! What osu!mania charts are made of and how hard they are, the way ManiaMapAnalyser by Leo_Black tells it
//! (<https://github.com/LeoBlackMT/osumania_map_analyser>, MIT, see LICENSE here).
//!
//! `patterns` finds the patterns and how fast they are. `rating` has two star ratings that go by them more
//! than osu!'s own does. `dan` makes them a dan, for 4K without long notes with `azusa`'s help. All of the
//! numbers are the analyser's, so the results are, too, with two exceptions: a note inside a long
//! one is left out where the analyser gives up, and charts of more than five minutes aren't corrected
//! by Etterna's calculator.

mod azusa;
pub mod dan;
pub mod patterns;
mod rating;
mod tables;

use crate::chart::{Chart, Kind};

#[derive(Clone, Copy)]
struct Note {
    column: usize,
    time: i32,
    /// of a long note
    end: Option<i32>,
}

/// In order. And how many of them are long notes, from 0 to 1.
fn notes(chart: &Chart) -> (Vec<Note>, f64) {
    let note = |note: &crate::chart::HitObject| Note { column: note.lane.into(), time: note.time, end: (note.kind == Kind::Hold).then_some(note.end) };
    let notes: Vec<Note> = chart.objects.iter().map(note).collect();
    let long = notes.iter().filter(|note| note.end.is_some()).count();
    let share = long as f64 / notes.len().max(1) as f64;
    (notes, share)
}
