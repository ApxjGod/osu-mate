//! What an osu! chart asks of a player, skill by skill. rosu-pp says how hard its aim and speed are; the rest is
//! seen in how the objects follow each other.
//!
//! Distances are in circles: 1 is as far as a circle is wide.

use std::collections::BTreeMap;
use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use super::{at, top, Skill, SKILLS};
use crate::beatmap::{from_difficulty, Beatmap, Timing};
use crate::osu::{Kind, Objects};
use crate::pp::OsuDiff;

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Chart {
    /// how much of each skill, before scale.rs. 0 if there's too little in the chart to say.
    pub asks: [f64; SKILLS.len()],
    pub stars: f64,
    /// how much there is to do while one tries to hit in time, from 0.5 to 1.25
    pub load: f64,
    /// how far off a 300 can be, in ms
    pub window: f64,
    pub objects: usize,
    pub sliders: u32,
    pub ticks: u32,
}

type Point = (f64, f64);

fn from_to(a: Point, b: Point) -> Point {
    (b.0 - a.0, b.1 - a.1)
}

/// How far something has to be turned to look along `b` instead of `a`: 0 to go on, π to go back.
fn turn(a: Point, b: Point) -> f64 {
    (a.0 * b.1 - a.1 * b.0).atan2(a.0 * b.0 + a.1 * b.1).abs()
}

struct Note {
    kind: Kind,
    /// as fast as it's played
    time: f64,
    end: f64,
    beat: f64,
    from: Point,
    to: Point,
}

/// From one object to the next.
struct Move {
    /// where the second one is in the chart
    at: usize,
    time: f64,
    /// ms since the first one began
    gap: f64,
    /// two circles
    taps: bool,
    beat: f64,
    distance: f64,
    /// in a second, 0 after a rest
    velocity: f64,
    /// how much it goes on in the same direction, from 0 for back to where it was to 1. Not always known.
    onward: Option<f64>,
    /// how much the velocity changes, in a second
    snap: f64,
}

/// After that long the hand has rested.
const REST: f64 = 1000.0;
/// Closer than this is a mistake or a joke, and not to be played one by one.
const TOO_CLOSE: f64 = 25.0;

impl Move {
    fn between(notes: &[Note], at: usize) -> Option<Self> {
        let (note, last) = (&notes[at], &notes[at.checked_sub(1)?]);
        let gap = note.time - last.time;
        if note.kind == Kind::Spinner || last.kind == Kind::Spinner || gap <= 0.0 {
            return None;
        }
        let way = from_to(last.to, note.from);
        let distance = way.0.hypot(way.1);
        let seconds = (note.time - last.end).max(TOO_CLOSE) / 1000.0;
        let mut found = Self {
            at,
            time: note.time,
            gap,
            taps: last.kind == Kind::Circle && note.kind == Kind::Circle,
            beat: note.beat,
            distance,
            velocity: if gap <= REST { distance / seconds } else { 0.0 },
            onward: None,
            snap: 0.0,
        };
        let Some(before) = at.checked_sub(2).map(|at| &notes[at]) else { return Some(found) };
        let pause = last.time - before.end;
        if before.kind == Kind::Spinner || pause >= REST {
            return Some(found);
        }
        let came = from_to(before.to, last.to);
        if distance > 0.0 && came.0.hypot(came.1) > 0.0 {
            found.onward = Some(1.0 - turn(came, way) / PI);
        }
        if pause > 0.0 {
            // a slider's own way isn't a jump
            let (came, pause) = (from_to(before.to, last.from), pause.max(TOO_CLOSE) / 1000.0);
            found.snap = (way.0 / seconds - came.0 / pause).hypot(way.1 / seconds - came.1 / pause) / ((pause + seconds) / 2.0);
        }
        Some(found)
    }

    fn follows(&self, last: &Self) -> bool {
        self.at == last.at + 1
    }
    fn is_jump(&self) -> bool {
        self.gap <= REST && self.distance >= 1.3
    }
    /// A jump is one or the other: wide if it opens up, or else a snap. Without a direction it's none.
    fn wide(&self) -> f64 {
        self.onward.filter(|onward| self.is_jump() && *onward > 0.5).map_or(0.0, |onward| self.velocity * onward.powi(2))
    }
    fn snap(&self) -> f64 {
        self.onward.filter(|onward| self.is_jump() && *onward <= 0.5).map_or(0.0, |_| self.snap)
    }
    /// On small circles that are close to each other.
    fn precise(&self, cs: f64) -> f64 {
        if self.gap > REST || self.distance <= 0.35 {
            return 0.0;
        }
        ((cs - 2.0) / 5.0).clamp(0.0, 1.0) * (self.velocity / 10.0).min(1.0) / (1.0 + (self.distance / 2.0).powi(2))
    }
    fn moves_on(&self) -> bool {
        self.velocity > 2.0
    }
    /// Eight in a second, or a bit less where that's still a stream for the song.
    fn is_fast(&self) -> bool {
        self.taps && self.gap >= TOO_CLOSE && (self.gap <= 125.0 || self.gap <= 180.0 && self.gap <= self.beat * 0.34)
    }
    fn flows(&self) -> bool {
        self.taps && (TOO_CLOSE..=350.0).contains(&self.gap) && (0.35..=3.5).contains(&self.distance) && self.onward > Some(0.5)
    }
    /// How much of a break the fingers don't get: all of it up to 180 ms, none from 250 ms on.
    fn tires(&self) -> f64 {
        if self.taps && self.gap >= TOO_CLOSE { ((250.0 - self.gap) / 70.0).clamp(0.0, 1.0) } else { 0.0 }
    }
    fn taps_per_second(&self) -> f64 {
        if self.taps && (TOO_CLOSE..=300.0).contains(&self.gap) { 1000.0 / self.gap } else { 0.0 }
    }
}

/// Parts of the chart with one good move after the other, `least` or more.
fn runs<'m>(moves: &'m [Move], least: usize, good: impl Fn(&Move) -> bool + Copy + 'm, alike: impl Fn(&Move, &Move) -> bool + 'm) -> impl Iterator<Item = &'m [Move]> {
    let on = move |a: &Move, b: &Move| b.follows(a) && good(a) && good(b) && alike(a, b);
    moves.chunk_by(on).filter(move |run| run.len() >= least && good(&run[0]))
}

/// The hardest 15 seconds, all in all. One move isn't more than a quarter of a second of it.
fn hardest_part(moves: &[Move], how: impl Fn(&Move) -> f64) -> f64 {
    let mut seconds: BTreeMap<i64, f64> = BTreeMap::new();
    for one in moves {
        *seconds.entry((one.time / 1000.0).floor() as i64).or_default() += how(one) * (one.gap / 1000.0).min(0.25);
    }
    let until = |last: &i64| seconds.range(last - 14..=*last).map(|(_, load)| load).sum::<f64>() / 15.0;
    seconds.keys().map(until).fold(0.0, f64::max)
}

/// How tired the fingers get at most, in seconds of tapping without a break. It wears off: within a minute while
/// tapping, within some seconds in a rest.
fn most_tired(moves: &[Move]) -> f64 {
    let (mut tired, mut most) = (0.0_f64, 0.0_f64);
    let mut now = moves.first().map_or(0.0, |first| first.time - first.gap);
    for one in moves {
        let rest = one.time - one.gap - now;
        now = one.time;
        tired *= (-rest.max(0.0) / 5000.0).exp();
        let how = one.tires();
        let lasts = 5.0 + 55.0 * how;
        let left = (-one.gap / 1000.0 / lasts).exp();
        tired = tired * left + how * lasts * (1.0 - left);
        most = most.max(tired);
    }
    most
}

/// Every change from one rhythm to another in the tapping, and how much one has to think for it.
fn rhythm_changes(moves: &[Move]) -> Vec<f64> {
    // the time between taps, how many there are and the last of them
    let mut parts: Vec<(f64, u32, &Move)> = Vec::new();
    for one in moves.iter().filter(|one| one.taps && (TOO_CLOSE..=350.0).contains(&one.gap)) {
        match parts.last_mut() {
            Some((gap, count, last)) if one.follows(last) && (one.gap - *gap).abs() <= (*gap * 0.08).max(8.0) => (*count, *last) = (*count + 1, one),
            _ => parts.push((one.gap, 1, one)),
        }
    }
    let change = |pair: &[(f64, u32, &Move)]| {
        let [(gap_a, a, last_a), (gap_b, b, last_b)] = *pair else { return None };
        let (short, long) = (gap_a.min(gap_b), gap_a.max(gap_b));
        let ratio = long / short;
        let together = last_b.at == last_a.at + b as usize;
        if !together || short > 200.0 || !(1.2..=3.5).contains(&ratio) || a.max(b) > 16 {
            return None;
        }
        let other_hand = if a % 2 == b % 2 { 0.0 } else { 0.3 };
        let not_double = if (ratio - 2.0).abs() > 0.18 { 0.3 } else { 0.0 };
        let hard = 0.2 + 0.35 * (f64::from(a.abs_diff(b)) / 4.0).min(1.0) + other_hand + not_double;
        Some(hard * (f64::from(a.min(b)) / 2.0).min(1.0) * (180.0 / short).min(1.0))
    };
    parts.windows(2).filter_map(change).collect()
}

/// How hard it is to read, whenever an object appears: how many there are, how they overlap, and how often the way
/// from one to the next crosses another.
fn reading(notes: &[Note], appear: f64, hidden: bool) -> Vec<f64> {
    let side = |a: Point, b: Point, c: Point| {
        let (ab, ac) = (from_to(a, b), from_to(a, c));
        ab.0 * ac.1 - ab.1 * ac.0
    };
    let mut shown: Vec<usize> = Vec::new();
    let mut loads = Vec::new();
    for (at, note) in notes.iter().enumerate().filter(|(_, note)| note.kind != Kind::Spinner) {
        // a long slider can be there for longer than what came after it
        shown.retain(|other| notes[*other].end >= note.time - appear);
        let overlap = shown.iter().map(|other| from_to(note.from, notes[*other].from)).filter(|way| way.0.hypot(way.1) < 1.0).count();
        shown.push(at);
        let ways: Vec<_> = shown.windows(2).filter(|pair| pair[1] == pair[0] + 1).map(|pair| (pair[0], notes[pair[0]].from, notes[pair[1]].from)).collect();
        let mut crossings = 0;
        for (nth, (_, a, b)) in ways.iter().enumerate() {
            let crosses = |(_, c, d): &&(usize, Point, Point)| side(*a, *b, *c) * side(*a, *b, *d) < 0.0 && side(*c, *d, *a) * side(*c, *d, *b) < 0.0;
            crossings += ways[nth + 1..].iter().filter(crosses).count();
        }
        let crossings = crossings as f64 / ways.len().max(1) as f64;
        loads.push((shown.len() as f64).sqrt() / 1.3 * (1.0 + 0.06 * overlap.min(4) as f64 + 0.35 * crossings.sqrt()));
    }
    // it's harder if there's less time for it, but not by much
    let hurry = (600.0 / appear).powf(0.25) * if hidden { 1.05 } else { 1.0 };
    loads.iter().map(|load| load * hurry).collect()
}

/// `count` of `moves` show a skill. Below that many it's only partly counted.
struct Shown {
    count: usize,
    share: f64,
}

impl Shown {
    fn in_all(count: usize, moves: usize) -> Self {
        Self { count, share: count as f64 / moves.max(1) as f64 }
    }
    /// Changes of rhythm are rare even where it's all about them.
    fn enough(&self, skill: Skill) -> bool {
        let (count, share) = if skill == Skill::FingerControl { (6, 0.01) } else { (12, 0.05) };
        self.count >= count && self.share >= share
    }
    fn weight(&self, skill: Skill) -> f64 {
        let (count, share) = if skill == Skill::FingerControl { (6.0, 0.05) } else { (12.0, 0.25) };
        if self.count == 0 { 0.0 } else { (self.count as f64 / count).sqrt().min(1.0) * (0.5 + 0.5 * (self.share / share).sqrt()).min(1.0) }
    }
}

/// None if it isn't a chart for osu!, or hardly one at all.
pub fn look(map: &Beatmap, mods: &[String], rate: f64, hard: &OsuDiff) -> Option<Chart> {
    let has = |acronym: &str| mods.iter().any(|one| one == acronym);
    let chart = Objects::of(map);
    if map.mode() != 0 || chart.objects.len() < 3 {
        return None;
    }
    let with_mods = |value: f32, harder: f64| (f64::from(value) * if has("HR") { harder } else if has("EZ") { 0.5 } else { 1.0 }).min(10.0);
    let (cs, ar, od) = (with_mods(chart.cs, 1.3), with_mods(chart.ar, 1.4), with_mods(chart.od, 1.4));
    let circle = 2.0 * (54.4 - 4.48 * cs);
    let appear = from_difficulty(ar, [1800.0, 1200.0, 450.0]) / rate;
    let window = (80.0 - 6.0 * od) / rate;

    let timing = Timing::of(map, map.later());
    let place = |x: f32, y: f32| (f64::from(x) / circle, f64::from(y) / circle);
    let notes: Vec<Note> = chart.objects.iter().map(|object| {
        let to = object.end_pos();
        Note { kind: object.kind, time: object.time / rate, end: object.end / rate, beat: timing.beat(object.time) / rate, from: place(object.pos.x, object.pos.y), to: place(to.x, to.y) }
    }).collect();
    let moves: Vec<Move> = (0..notes.len()).filter_map(|at| Move::between(&notes, at)).collect();

    // how fast sliders are, and how much they bend
    let sliders: Vec<f64> = chart.objects.iter().filter_map(|object| {
        let slider = object.slider.as_ref()?;
        let velocity = slider.path.length() * f64::from(slider.slides) / circle / ((object.end - object.time) / rate / 1000.0).max(0.02);
        // points that nearly are at the same place would look in any direction
        let mut points: Vec<Point> = Vec::new();
        for point in slider.path.points.iter().map(|point| (f64::from(point.x), f64::from(point.y))) {
            if points.last().map(|last| from_to(*last, point)).is_none_or(|way| way.0.hypot(way.1) >= 0.5) {
                points.push(point);
            }
        }
        let pieces: Vec<Point> = points.windows(2).map(|pair| from_to(pair[0], pair[1])).collect();
        let bend: f64 = pieces.windows(2).map(|pair| turn(pair[0], pair[1])).sum();
        Some((velocity / 4.0).sqrt() * (1.0 + 0.15 * (bend / PI).min(3.0)))
    }).collect();
    let reading = reading(&notes, appear, has("HD"));
    let rhythm = rhythm_changes(&moves);
    let fast: Vec<&[Move]> = runs(&moves, 3, Move::is_fast, |_, _| true).collect();
    let flow: Vec<&Move> = runs(&moves, 4, Move::flows, |a, b| (b.gap / a.gap).log2().abs() <= 0.3).flatten().collect();

    let hardest = |how: &dyn Fn(&Move) -> f64| top(moves.iter().map(how), 0.85, 20);
    let count = |good: &dyn Fn(&Move) -> bool| moves.iter().filter(|one| good(one)).count();
    let notes_per_second = top(fast.iter().map(|run| 1000.0 * run.len() as f64 / run.iter().map(|one| one.gap).sum::<f64>()), 0.85, 20);
    let change = top(rhythm.iter().copied(), 0.85, 20);
    let velocity = hardest(&|one| one.velocity);
    let aiming = hardest_part(&moves, |one| one.velocity);
    let tapping = hardest_part(&moves, Move::taps_per_second);
    let without_rest = runs(&moves, 1, Move::moves_on, |_, _| true).map(|run| run.iter().map(|one| one.gap).sum::<f64>() / 1000.0).fold(0.0, f64::max);

    let shown = |skill: Skill| {
        let count = match skill {
            Skill::WideAngle => count(&|one| one.wide() > 0.0),
            Skill::Precision => count(&|one| one.precise(cs) > 0.0),
            Skill::Accuracy | Skill::Reading => reading.len(),
            Skill::Snap => count(&|one| one.snap() > 0.0),
            Skill::FingerControl => rhythm.len(),
            Skill::AimStamina => count(&Move::moves_on),
            Skill::Speed => fast.iter().map(|run| run.len()).sum(),
            Skill::TapStamina => count(&|one| one.tires() > 0.0),
            Skill::Sliders => sliders.len(),
            Skill::Flow => flow.len(),
        };
        Shown::in_all(count, moves.len())
    };
    let speed_shown = notes_per_second * shown(Skill::Speed).weight(Skill::Speed);
    let rhythm_shown = change * shown(Skill::FingerControl).weight(Skill::FingerControl);
    let load = 0.4 * (speed_shown / 8.0).min(1.0) + 0.25 * rhythm_shown.min(1.0) + 0.25 * (tapping / 8.0).min(1.0) + 0.1 * (aiming / 10.0).min(1.0);
    let load = 0.5 + 0.75 * load;

    // what's divided by is what a hard chart has of it
    let asks = Skill::ALL.map(|skill| {
        let asked = match skill {
            _ if !shown(skill).enough(skill) => 0.0,
            Skill::WideAngle => 1.25 * (hardest(&Move::wide) / 4.0).sqrt(),
            Skill::Precision => hard.aim * (cs / 4.0).sqrt() * hardest(&|one| one.precise(cs)),
            Skill::Accuracy => 30.0 / (window / 2.0).max(4.0) * load,
            Skill::Snap => (hardest(&Move::snap) / 40.0).sqrt() * hardest(&|one| (one.snap() / 80.0).min(1.0)),
            Skill::FingerControl => hard.speed * (change * 1.5).min(1.6),
            Skill::AimStamina => hard.aim * (aiming / velocity).min(1.0) * (without_rest / 15.0).min(1.0),
            Skill::Speed => hard.speed * (notes_per_second / 10.0).powf(1.5).min(1.5),
            Skill::Reading => at(&reading, 0.9),
            Skill::TapStamina => hard.speed * most_tired(&moves) / 15.0,
            Skill::Sliders => top(sliders.iter().copied(), 0.85, 20),
            Skill::Flow => hard.aim * (top(flow.iter().map(|one| one.velocity), 0.85, 20) / 10.0).min(1.0).sqrt(),
        };
        if asked.is_finite() { asked } else { 0.0 }
    });
    Some(Chart { asks, stars: hard.stars, load, window, objects: reading.len(), sliders: sliders.len() as u32, ticks: hard.large_ticks })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A chart of circles, each at x, y and ms.
    fn circles(settings: &str, beat: f64, circles: impl IntoIterator<Item = (f64, f64, f64)>) -> String {
        let circles: String = circles.into_iter().map(|(x, y, time)| format!("{x:.2},{y:.2},{time:.3},1,0\n")).collect();
        format!("osu file format v128\n[General]\nMode:0\n[Difficulty]\n{settings}\n[TimingPoints]\n0,{beat},4,1,0,100,1,0\n[HitObjects]\n{circles}")
    }
    /// With the same aim and speed for all, so that differences come from here.
    fn seen(text: &str, mods: &str, rate: f64) -> Chart {
        let mods: Vec<String> = mods.split_whitespace().map(String::from).collect();
        look(&Beatmap::read(text), &mods, rate, &OsuDiff { aim: 3.0, speed: 3.0, stars: 5.0, ar: 9.0, great_hit_window: 20.0, large_ticks: 0 }).unwrap()
    }
    fn asks(chart: &Chart, skill: Skill) -> f64 {
        chart.asks[skill as usize]
    }
    const PLAIN: &str = "CircleSize:4\nOverallDifficulty:8\nApproachRate:9";

    /// Back and forth.
    fn taps(count: usize, gap: f64, beat: f64) -> String {
        circles(PLAIN, beat, (0..count).map(|n| (if n % 2 == 0 { 100.0 } else { 200.0 }, 192.0, n as f64 * gap)))
    }
    fn speed(count: usize, gap: f64, beat: f64, rate: f64) -> f64 {
        asks(&seen(&taps(count, gap, beat), "", rate), Skill::Speed)
    }

    #[test]
    fn speed_is_in_notes_a_second() {
        // the same at another tempo
        assert_eq!(speed(40, 83.0, 333.0, 1.0), speed(40, 83.0, 166.0, 1.0));
        assert!(speed(40, 60.0, 500.0, 1.0) > speed(40, 125.0, 500.0, 1.0) && speed(40, 125.0, 500.0, 1.0) > 0.0);
        // slower ones have to be quarters, and that slow at most
        assert_eq!([(150.0, 500.0), (150.0, 300.0), (180.0, 600.0), (181.0, 600.0)].map(|(gap, beat)| speed(40, gap, beat, 1.0) > 0.0), [true, false, true, false]);
        assert!(speed(40, 200.0, 600.0, 1.0) == 0.0 && speed(40, 200.0, 600.0, 1.5) > 0.0);
        // not in twos
        let pairs = circles(PLAIN, 500.0, (0..80).map(|n| (100.0, 100.0, f64::from(n / 3) * 1000.0 + f64::from(n % 3) * 80.0)));
        assert_eq!(asks(&seen(&pairs, "", 1.0), Skill::Speed), 0.0);
    }

    #[test]
    fn stamina_needs_a_while() {
        let pauses = |every: usize| circles(PLAIN, 300.0, (0..240).map(|n| (80.0 + 160.0 * (n % 2) as f64, 192.0, n as f64 * 120.0 + (n / every) as f64 * 2000.0)));
        let (burst, stream, parts, slow) = (seen(&taps(24, 60.0, 300.0), "", 1.0), seen(&pauses(1000), "", 1.0), seen(&pauses(24), "", 1.0), seen(&taps(240, 250.0, 300.0), "", 1.0));
        for skill in [Skill::TapStamina, Skill::AimStamina] {
            assert!(asks(&stream, skill) > 3.0 * asks(&burst, skill) && asks(&stream, skill) > asks(&parts, skill), "{skill:?}");
        }
        assert!(asks(&burst, Skill::Speed) > asks(&stream, Skill::Speed) && asks(&slow, Skill::TapStamina) == 0.0);
    }

    /// Taps that many ms apart, and slider ends in between if it's below 0.
    fn tired(gaps: impl IntoIterator<Item = f64>) -> f64 {
        let mut time = 0.0;
        let moves: Vec<Move> = gaps.into_iter().enumerate().map(|(at, gap)| {
            time += gap.abs();
            Move { at, time, gap: gap.abs(), taps: gap > 0.0, beat: 500.0, distance: 1.0, velocity: 1.0, onward: None, snap: 0.0 }
        }).collect();
        most_tired(&moves)
    }

    #[test]
    fn getting_tired() {
        let run = |count: usize, gap: f64| tired(std::iter::repeat_n(gap, count));
        // it's the time that counts and not how many taps
        assert!((run(100, 100.0) - run(200, 50.0)).abs() < 1e-9 && (run(100, 100.0) - 60.0 * (1.0 - (-10.0_f64 / 60.0).exp())).abs() < 1e-9);
        assert!(run(150, 100.0) < run(900, 100.0) && run(6000, 100.0) < 60.0);
        assert!(0.0 < run(100, 215.0) && run(100, 215.0) < run(100, 180.0) && run(100, 250.0) == 0.0);
        let twice = |pause: f64| tired(std::iter::repeat_n(100.0, 50).chain([-pause]).chain(std::iter::repeat_n(100.0, 50)));
        assert!(twice(500.0) > twice(25_000.0) && twice(25_000.0) >= run(50, 100.0));
    }

    #[test]
    fn jumps_are_wide_or_snaps() {
        // four in a row and then a pause
        let four = |x: fn(usize) -> f64| circles(PLAIN, 500.0, (0..48).map(move |n| (x(n % 4), 192.0, (n / 4) as f64 * 2000.0 + (n % 4) as f64 * 200.0)));
        let on = four(|step| 40.0 + step as f64 * 140.0);
        let back = four(|step| if step % 2 == 0 { 80.0 } else { 400.0 });
        let both = |text: &str, rate: f64| [Skill::WideAngle, Skill::Snap].map(|skill| asks(&seen(text, "", rate), skill));
        assert!(both(&on, 1.0)[0] > 0.0 && both(&on, 1.0)[1] == 0.0);
        assert!(both(&back, 1.0)[0] == 0.0 && both(&back, 1.0)[1] > 0.0 && both(&back, 1.2)[1] > both(&back, 1.0)[1]);
    }

    #[test]
    fn precision_is_small_and_close() {
        let precision = |cs: u32, apart: f64| asks(&seen(&circles(&format!("CircleSize:{cs}\nOverallDifficulty:8"), 500.0, (0..200).map(|n| (80.0 + apart * (n % 2) as f64, 192.0, n as f64 * 150.0))), "", 1.0), Skill::Precision);
        assert!(precision(8, 80.0) > precision(4, 80.0) && precision(8, 80.0) > precision(8, 320.0) && precision(8, 0.0) == 0.0);
    }

    #[test]
    fn flow_is_a_steady_curve() {
        let flow = |gap: f64, rate: f64| {
            let round = (0..30).map(|n| (256.0 + 150.0 * (f64::from(n) * 0.4).cos(), 192.0 + 150.0 * (f64::from(n) * 0.4).sin(), f64::from(n) * gap));
            asks(&seen(&circles(PLAIN, 500.0, round), "", rate), Skill::Flow)
        };
        assert!(flow(200.0, 1.0) > 0.0 && flow(100.0, 1.0) > flow(200.0, 1.0));
        assert_eq!([flow(350.0, 1.0), flow(351.0, 1.0), flow(400.0, 1.2), flow(400.0, 1.0)].map(|flow| flow > 0.0), [true, false, true, false]);
        assert_eq!(asks(&seen(&taps(30, 100.0, 500.0), "", 1.0), Skill::Flow), 0.0);
    }

    #[test]
    fn reading_is_what_is_there_at_once() {
        let reading = |ar: u32, order: [(f64, f64); 4], mods: &str, rate: f64| {
            let notes = (0..100).map(|n| (order[n % 4].0, order[n % 4].1, n as f64 * 160.0));
            asks(&seen(&circles(&format!("CircleSize:4\nOverallDifficulty:8\nApproachRate:{ar}"), 500.0, notes), mods, rate), Skill::Reading)
        };
        let (a, b, c, d) = ((50.0, 50.0), (50.0, 330.0), (460.0, 330.0), (460.0, 50.0));
        let (round, crossed) = ([a, b, c, d], [a, c, b, d]);
        let usual = reading(9, round, "", 1.0);
        assert!(usual > reading(10, round, "", 1.0) && reading(9, crossed, "", 1.0) > usual);
        assert!((reading(9, round, "HD", 1.0) / usual - 1.05).abs() < 1e-9);
        // as much to see, and less time for it
        assert!((reading(9, round, "DT", 1.2) / usual - 1.2_f64.powf(0.25)).abs() < 1e-9);

        // a slider stays until it's over
        let with_slider = |slides: u32| {
            let notes = taps(300, 100.0, 300.0).replacen("100.00,192.00,0.000,1,0", &format!("256,300,0,2,0,L|356:300,{slides},100"), 1);
            asks(&seen(&notes, "", 1.0), Skill::Reading)
        };
        assert!(with_slider(130) > with_slider(1));
    }

    #[test]
    fn rhythm_and_load() {
        // three fast and two slow ones, or always the same
        let mixed = |gaps: [f64; 5]| {
            let mut time = 0.0;
            circles(PLAIN, 400.0, (0..100).map(|n| { time += gaps[n % 5]; (100.0 + 30.0 * (n % 2) as f64, 192.0, time) }).collect::<Vec<_>>())
        };
        let (mixed, same) = (seen(&mixed([100.0, 100.0, 100.0, 150.0, 150.0]), "", 1.0), seen(&mixed([100.0; 5]), "", 1.0));
        assert!(asks(&mixed, Skill::FingerControl) > 0.0 && asks(&same, Skill::FingerControl) == 0.0);
        let easy = seen(&taps(200, 500.0, 500.0), "", 1.0);
        assert!(easy.load >= 0.5 && same.load > easy.load && same.load <= 1.25);
        // how strict the timing is has nothing to do with it
        let strict = seen(&taps(200, 100.0, 500.0), "HR", 1.0);
        let usual = seen(&taps(200, 100.0, 500.0), "", 1.0);
        assert!(strict.window < usual.window && (strict.load - usual.load).abs() < 0.02 && asks(&strict, Skill::Accuracy) > asks(&usual, Skill::Accuracy));
        assert_eq!(asks(&seen(&taps(11, 100.0, 500.0), "", 1.0), Skill::Accuracy), 0.0);
    }

    #[test]
    fn sliders_and_what_is_none() {
        let sliders = |path: &str| (0..20).map(|n| format!("100,100,{},2,0,{path},1,200\n", n * 1000)).collect::<String>();
        let chart = |path: &str| seen(&(circles(PLAIN, 500.0, []) + &sliders(path)), "", 1.0);
        let (straight, bent) = (chart("L|300:100"), chart("P|200:200|300:100"));
        assert!(0.0 < asks(&straight, Skill::Sliders) && asks(&straight, Skill::Sliders) < asks(&bent, Skill::Sliders));
        assert_eq!((straight.sliders, straight.objects), (20, 20));
        let none = |text: &str| look(&Beatmap::read(text), &[], 1.0, &OsuDiff { aim: 1.0, speed: 1.0, stars: 1.0, ar: 9.0, great_hit_window: 20.0, large_ticks: 0 }).is_none();
        assert!(none(&taps(2, 100.0, 500.0)) && none(&taps(20, 100.0, 500.0).replace("Mode:0", "Mode:3")) && !none(&taps(3, 100.0, 500.0)));
    }
}
