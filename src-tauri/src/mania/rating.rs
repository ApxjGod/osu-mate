//! Two star ratings for osu!mania: Sunny's rework (Star-Rating-Rebirth by sunnyxxy) and Daniel's, made from it for
//! 4K without long notes (<https://thebagelofman.github.io/Daniel/>). They're one model that differs in a
//! few places.
//!
//! The chart is looked at in many places, before, at and after each note. There it's reckoned how fast fingers have
//! to hit again (`jacks`), how much goes on between fingers next to each other (`cross`), how much there is
//! in all (`pressure`) and to let go of (`releases`), and how unevenly the fingers move. Together that's how hard
//! that place is. The chart is as hard as its hardest places, more or less.

use std::ops::Range;

use super::Note;

#[derive(Clone, Copy, Eq, PartialEq)]
pub enum Model {
    Sunny,
    /// as if long notes were short ones
    SunnyWithoutLong,
    Daniel,
}

struct Hit {
    column: usize,
    time: f64,
    end: Option<f64>,
}

/// None if it can't be rated.
pub fn stars(notes: &[Note], keys: usize, od: f64, rate: f64, model: Model) -> Option<f64> {
    let daniel = model == Model::Daniel;
    if !(1..=32).contains(&keys) || daniel && keys != 4 {
        return None;
    }
    // (times 1 over the rate isn't quite the same as through the rate)
    let each = if rate == 0.0 { 1.0 } else { 1.0 / rate };
    let time = |ms: i32| (f64::from(ms) * each).floor();
    let long = |note: &Note| note.end.filter(|end| model == Model::Sunny && *end >= 0).map(time);
    let mut hits: Vec<Hit> = notes.iter().map(|note| Hit { column: note.column.min(keys - 1), time: time(note.time), end: long(note) }).collect();
    hits.sort_by(|a, b| a.time.total_cmp(&b.time).then(a.column.cmp(&b.column)));
    if !daniel && !hits.is_empty() {
        // it's only where the time begins
        hits.remove(0);
    }
    let end = hits.iter().map(|hit| hit.end.unwrap_or(hit.time).max(hit.time)).fold(f64::MIN, f64::max) + 1.0;
    if hits.is_empty() || end <= 0.0 {
        return None;
    }
    // Daniel's is always for OD 9
    let room = 0.3 * ((64.5 - (if daniel { 9.0 } else { od } * 3.0).ceil()) / 500.0).sqrt();
    let room = room.min(0.6 * (room - 0.09) + 0.09);
    let model = Reckoning::new(hits, keys, end, room, daniel);
    let stars = match model.hardest() {
        Some(stars) => stars,
        None if daniel => 0.0,
        None => return None,
    };

    let long: f64 = model.hits.iter().filter_map(|hit| Some((hit.end? - hit.time).min(1000.0) / 200.0)).sum();
    let count = model.hits.len() as f64 + 0.5 * long;
    // short charts are easier
    let stars = stars * (count / (count + 60.0));
    let stars = if stars > 9.0 { 9.0 + (stars - 9.0) / 1.2 } else { stars } * 0.975;
    stars.is_finite().then_some(stars)
}

/// How many of these are before that, and how many aren't after it.
fn before(times: &[f64], time: f64) -> usize {
    times.partition_point(|other| *other < time)
}
fn up_to(times: &[f64], time: f64) -> usize {
    times.partition_point(|other| *other <= time)
}

/// Something that has a value from each of these times to the next, and what's under it.
struct Steps<'a> {
    times: &'a [f64],
    values: &'a [f64],
    sums: Vec<f64>,
}

impl<'a> Steps<'a> {
    fn new(times: &'a [f64], values: &'a [f64]) -> Self {
        let mut sum = 0.0;
        let areas = times.windows(2).zip(values).map(|(two, value)| {
            sum += value * (two[1] - two[0]);
            sum
        });
        Self { times, values, sums: std::iter::once(0.0).chain(areas).collect() }
    }
    fn until(&self, time: f64) -> f64 {
        match up_to(self.times, time) {
            0 => 0.0,
            n if n == self.times.len() => self.sums[n - 1],
            n => self.sums[n - 1] + self.values[n - 1] * (time - self.times[n - 1]),
        }
    }
    fn between(&self, from: f64, to: f64) -> f64 {
        self.until(to) - self.until(from)
    }
    /// What's within that many ms of each of the times, and how long that is.
    fn around(&self, ms: f64) -> impl Iterator<Item = (f64, f64)> + '_ {
        let (first, last) = (self.times[0], self.times[self.times.len() - 1]);
        self.times.iter().map(move |time| {
            let (from, to) = ((time - ms).max(first), (time + ms).min(last));
            (self.between(from, to), to - from)
        })
    }
}

/// What's within half a second, by the second.
fn smooth(times: &[f64], values: &[f64]) -> Vec<f64> {
    Steps::new(times, values).around(500.0).map(|(sum, _)| 0.001 * sum).collect()
}

/// The values at other times, on straight lines from one to the next.
fn on_lines(at: &[f64], times: &[f64], values: &[f64]) -> Vec<f64> {
    let value = |time: &f64| match before(times, *time) {
        0 => values[0],
        n if n == times.len() => values[n - 1],
        n => values[n - 1] + (time - times[n - 1]) / (times[n] - times[n - 1]) * (values[n] - values[n - 1]),
    };
    at.iter().map(value).collect()
}

struct Reckoning {
    hits: Vec<Hit>,
    keys: usize,
    /// just after the last one
    end: f64,
    /// how much time there is to hit, in seconds
    room: f64,
    daniel: bool,
    /// where it's looked at, near each hit and further away from it
    near: Vec<f64>,
    far: Vec<f64>,
    /// the columns that are played around each of the near ones, a bit each
    active: Vec<u32>,
    /// the seconds from one hit in a column to the next
    gaps: Vec<Vec<f64>>,
}

/// How much two columns next to each other matter, for each number of keys. The first and the last are the outer
/// ones alone.
const CROSS: [&[f64]; 11] = [
    &[],
    &[0.075, 0.075],
    &[0.125, 0.05, 0.125],
    &[0.125, 0.125, 0.125, 0.125],
    &[0.175, 0.25, 0.05, 0.25, 0.175],
    &[0.175, 0.25, 0.175, 0.175, 0.25, 0.175],
    &[0.225, 0.35, 0.25, 0.05, 0.25, 0.35, 0.225],
    &[0.225, 0.35, 0.25, 0.225, 0.225, 0.25, 0.35, 0.225],
    &[0.275, 0.45, 0.35, 0.25, 0.05, 0.25, 0.35, 0.45, 0.275],
    &[0.275, 0.45, 0.35, 0.25, 0.275, 0.275, 0.25, 0.35, 0.45, 0.275],
    &[0.325, 0.55, 0.45, 0.35, 0.25, 0.05, 0.25, 0.35, 0.45, 0.55, 0.325],
];

impl Reckoning {
    fn new(hits: Vec<Hit>, keys: usize, end: f64, room: f64, daniel: bool) -> Self {
        let mut marks: Vec<f64> = hits.iter().flat_map(|hit| [Some(hit.time), hit.end]).flatten().collect();
        marks.sort_unstable_by(f64::total_cmp);
        marks.dedup();
        let places = |around: &[f64]| {
            let places = marks.iter().flat_map(|mark| around.iter().map(move |ms| mark + ms));
            let mut places: Vec<f64> = places.filter(|place| (0.0..=end).contains(place)).chain([0.0, end]).collect();
            places.sort_unstable_by(f64::total_cmp);
            places.dedup();
            places
        };
        let (near, far) = (places(&[0.0, 1.0, 501.0, -499.0]), places(&[0.0, 1000.0, -1000.0]));

        let mut active = vec![0; near.len()];
        for hit in &hits {
            let to = hit.end.unwrap_or(hit.time) + 150.0;
            let to = if daniel || hit.end.is_some() { to.min(end - 1.0) } else { to };
            let from = before(&near, (hit.time - 150.0).max(0.0));
            active[from..before(&near, to).max(from)].iter_mut().for_each(|columns| *columns |= 1 << hit.column);
        }
        let mut model = Self { hits, keys, end, room, daniel, near, far, active, gaps: Vec::new() };
        const NEVER: f64 = 1e9;
        model.gaps = (0..keys).map(|column| model.for_pairs(&model.column(column), NEVER, |gap, _| gap)).collect();
        model
    }

    fn column(&self, column: usize) -> Vec<f64> {
        self.hits.iter().filter(|hit| hit.column == column).map(|hit| hit.time).collect()
    }
    /// The places from one time up to another.
    fn places(&self, from: f64, to: f64) -> Range<usize> {
        let from = before(&self.near, from);
        from..before(&self.near, to).max(from)
    }
    /// A value for everything between one of these times and the next, by the seconds between them and the places
    /// that are there. Elsewhere it's `other`.
    fn for_pairs(&self, times: &[f64], other: f64, value: impl Fn(f64, &Range<usize>) -> f64) -> Vec<f64> {
        let mut values = vec![other; self.near.len()];
        for two in times.windows(2) {
            let places = self.places(two[0], two[1]);
            if !places.is_empty() {
                let value = value(0.001 * (two[1] - two[0]), &places);
                values[places].fill(value);
            }
        }
        values
    }

    /// How hard the hardest places are.
    fn hardest(&self) -> Option<f64> {
        let mut all: Vec<f64> = self.near.iter().chain(&self.far).copied().collect();
        all.sort_unstable_by(f64::total_cmp);
        all.dedup();
        let lines = |values: Vec<f64>| on_lines(&all, &self.near, &values);
        let [jacks, cross, pressure, releases] = [self.jacks(), self.cross(), self.pressure(), self.releases()].map(lines);
        let even = on_lines(&all, &self.far, &self.even());

        let heads = self.hits.iter().map(|hit| hit.time).collect::<Vec<_>>();
        let mut ends_too = self.hits.iter().flat_map(|hit| [Some(hit.time), hit.end]).flatten().collect::<Vec<_>>();
        ends_too.sort_unstable_by(f64::total_cmp);
        // how many come within half a second
        let within = |times: &[f64], place: usize| (before(times, self.near[place] + 500.0) - before(times, self.near[place] - 500.0)) as f64;

        let place = |n: usize| {
            // the values of the last place before this one, or at it for Daniel
            let at = if self.daniel { up_to(&self.near, all[n]) } else { before(&self.near, all[n]) }.saturating_sub(1);
            let fingers = f64::from(self.active[at].count_ones().max(1));
            let one = 0.4 * (even[n].powf(3.0 / fingers) * jacks[n].min(8.0 + 0.85 * jacks[n])).powf(1.5);
            let many = 0.6 * (even[n].powf(2.0 / 3.0) * (0.8 * pressure[n] + releases[n] * 35.0 / (within(&heads, at) + 8.0))).powf(1.5);
            let strain = (one + many).powf(2.0 / 3.0);
            let twist = even[n].powf(3.0 / fingers) * cross[n] / (cross[n] + strain + 1.0);
            let hard = 2.7 * strain.sqrt() * twist.powf(1.5) + strain * 0.27;
            // it's for the time halfway to the places next to it
            let (last, next) = (all[n.saturating_sub(1)], all[(n + 1).min(all.len() - 1)]);
            (hard, within(&ends_too, at) * ((next - last) / 2.0))
        };
        sum_up((0..all.len()).map(place).collect())
    }

    /// One finger again and again.
    fn jacks(&self) -> Vec<f64> {
        let room = 0.11 * self.room.powf(0.25);
        let hard = |gap: f64, _: &Range<usize>| {
            // too fast to be played as it is
            let shaken = 1.0 - 7e-5 * (0.15 + (gap - 0.08).abs()).powi(-4);
            1.0 / gap * (1.0 / (gap + room)) * shaken
        };
        let columns: Vec<Vec<f64>> = (0..self.keys).map(|column| smooth(&self.near, &self.for_pairs(&self.column(column), 0.0, hard))).collect();
        let all = |place: usize| {
            let (mut sum, mut weights) = (0.0, 0.0);
            for (column, gaps) in columns.iter().zip(&self.gaps) {
                let weight = 1.0 / gaps[place];
                sum += column[place].max(0.0).powi(5) * weight;
                weights += weight;
            }
            (sum / weights.max(1e-9)).powf(0.2)
        };
        (0..self.near.len()).map(all).collect()
    }

    /// From one finger to the next one.
    fn cross(&self) -> Vec<f64> {
        let Some(weights) = CROSS.get(self.keys) else { return vec![0.0; self.near.len()] };
        let mut slow = Vec::new();
        let mut fast = Vec::new();
        for (n, weight) in weights.iter().enumerate() {
            // the two columns, if they're there
            let bits = [n.checked_sub(1), Some(n)].map(|column| column.filter(|column| *column < self.keys).map_or(0, |column| 1u32 << column));
            let times: Vec<f64> = self.hits.iter().filter(|hit| (bits[0] | bits[1]) & 1 << hit.column != 0).map(|hit| hit.time).collect();
            slow.push(self.for_pairs(&times, 0.0, |gap, places| {
                let around = self.active[places.start] | self.active.get(places.end).unwrap_or(&0);
                let both = bits.iter().all(|bit| around & bit != 0);
                0.16 * self.room.max(gap).powi(-2) * if both { 1.0 } else { 1.0 - weight }
            }));
            fast.push(self.for_pairs(&times, 0.0, |gap, _| (0.4 * gap.max(0.06).max(0.75 * self.room).powi(-2) - 80.0).max(0.0)));
        }
        let all = |place: usize| {
            let slow: f64 = slow.iter().zip(*weights).map(|(pair, weight)| pair[place] * weight).sum();
            let fast: f64 = fast.windows(2).zip(weights.windows(2)).map(|(two, weights)| (two[0][place] * weights[0] * two[1][place] * weights[1]).sqrt()).sum();
            slow + fast
        };
        smooth(&self.near, &(0..self.near.len()).map(all).collect::<Vec<_>>())
    }

    /// How much is to be hit, whichever fingers do it.
    fn pressure(&self) -> Vec<f64> {
        let room = self.room;
        let anchors = self.anchors();
        let held = Held::new(&self.hits, self.end);
        let held = Steps::new(&held.times, &held.many);
        let mut values = vec![0.0; self.near.len()];
        for two in self.hits.windows(2) {
            let (from, to) = (two[0].time, two[1].time);
            if from == to {
                // a chord
                let chord = 1000.0 * (0.02 * (4.0 / room - 24.0)).powf(0.25);
                values[before(&self.near, from)..up_to(&self.near, from)].iter_mut().for_each(|value| *value += chord);
                continue;
            }
            let gap = 0.001 * (to - from);
            let stream = if self.daniel { daniels_streams(gap) } else { sunnys_streams(gap) };
            let holding = 1.0 + 0.006 * held.between(from, to);
            let off = if gap < 2.0 * room / 3.0 { gap - room / 2.0 } else { room / 6.0 };
            let hard = (0.08 / room * (1.0 - 24.0 / room * off.powi(2))).powf(0.25) / gap * stream.max(holding);
            let most = hard.max(hard * 2.0 - 10.0);
            for place in self.places(from, to) {
                values[place] += (hard * anchors[place]).min(most);
            }
        }
        smooth(&self.near, &values)
    }

    /// If one finger does more than the others, it's harder.
    fn anchors(&self) -> Vec<f64> {
        // how much each column is used around each place
        let mut used = vec![vec![0.0; self.near.len()]; self.keys];
        const REACH: f64 = 400.0;
        for hit in &self.hits {
            let from = hit.time.max(0.0);
            let to = hit.end.map_or(hit.time, |end| end.min(self.end - 1.0));
            let used = &mut used[hit.column];
            for place in self.places(from - REACH, from) {
                used[place] += 3.75 - 3.75 / (REACH * REACH) * (self.near[place] - from).powi(2);
            }
            for place in self.places(from, to) {
                used[place] += 3.75 + (to - from).min(1500.0) / 150.0;
            }
            for place in self.places(to, to + REACH) {
                used[place] += 3.75 - 3.75 / (REACH * REACH) * (self.near[place] - to).powi(2);
            }
        }
        let anchor = |place: usize| {
            let mut most: Vec<f64> = used.iter().map(|column| column[place]).filter(|used| *used != 0.0).collect();
            most.sort_unstable_by(|a, b| b.total_cmp(a));
            let (mut uneven, mut all) = (0.0, 0.0);
            for two in most.windows(2) {
                uneven += two[0] * (1.0 - 4.0 * (0.5 - two[1] / two[0]).powi(2));
                all += two[0];
            }
            let share = if all > 0.0 { uneven / all } else { 0.0 };
            1.0 + (share - 0.18).min(5.0 * (share - 0.22f64).powi(3))
        };
        (0..self.near.len()).map(anchor).collect()
    }

    /// It's easier if fingers next to each other are as fast as each other. That's 1 at most, for the places
    /// further away.
    fn even(&self) -> Vec<f64> {
        let easier = |time: &f64| {
            let place = before(&self.near, *time).min(self.near.len() - 1);
            let active: Vec<f64> = (0..self.keys).filter(|column| self.active[place] & 1 << column != 0).map(|column| self.gaps[column][place]).collect();
            let two = |two: &[f64]| {
                let slower = two[0].max(two[1]);
                let differ = (two[0] - two[1]).abs() + 0.4 * (slower - 0.11).max(0.0);
                match differ {
                    ..0.02 => (0.75 + 0.5 * slower).min(1.0),
                    ..0.07 => (0.65 + 5.0 * differ + 0.5 * slower).min(1.0),
                    _ => 1.0,
                }
            };
            active.windows(2).map(two).product()
        };
        let places: Vec<f64> = self.far.iter().map(easier).collect();
        Steps::new(&self.far, &places).around(250.0).map(|(sum, long)| if long > 0.0 { sum / long } else { 0.0 }).collect()
    }

    /// Letting go of long notes. It's harder if they're long, and if the finger has nothing to do soon after.
    fn releases(&self) -> Vec<f64> {
        let mut long: Vec<(&Hit, f64)> = self.hits.iter().filter_map(|hit| Some((hit, hit.end?))).collect();
        long.sort_by(|a, b| a.1.total_cmp(&b.1));
        let columns: Vec<Vec<f64>> = (0..self.keys).map(|column| self.column(column)).collect();
        let hard = |(hit, end): &(&Hit, f64)| {
            let column = &columns[hit.column];
            let next = column.get(before(column, hit.time) + 1).copied().unwrap_or(1e9);
            let [held, free] = [end - hit.time, next - end].map(|ms| (-5.0 * (0.001 * (ms - 80.0).abs() / self.room - 0.75)).exp());
            2.0 / (2.0 + held + free)
        };
        let hard: Vec<f64> = long.iter().map(hard).collect();
        let mut values = vec![0.0; self.near.len()];
        for (two, hard) in long.windows(2).zip(hard.windows(2)) {
            let gap = 0.001 * (two[1].1 - two[0].1);
            values[self.places(two[0].1, two[1].1)].fill(0.08 / gap.sqrt() / self.room * (1.0 + 0.8 * (hard[0] + hard[1])));
        }
        smooth(&self.near, &values)
    }
}

/// Streams are harder than the rest of it says, by the seconds between two notes.
fn sunnys_streams(gap: f64) -> f64 {
    let speed = 7.5 / gap;
    if speed > 160.0 && speed < 360.0 { 1.0 + 1.7e-7 * (speed - 160.0) * (speed - 360.0).powi(2) } else { 1.0 }
}
fn daniels_streams(gap: f64) -> f64 {
    let speed = (7.5 / gap).min(420.0);
    let fast = if (200.0..=350.0).contains(&speed) { 0.3 * (1.0 - (-0.02 * (speed - 200.0)).exp()) } else { 0.0 };
    1.0 + 0.1 / (1.0 + (-0.06 * (speed - 175.0)).exp()) + fast
}

/// How many long notes are held when. One counts from 60 ms after its beginning, and a bit more for the
/// next 60.
struct Held {
    times: Vec<f64>,
    many: Vec<f64>,
}

impl Held {
    fn new(hits: &[Hit], end: f64) -> Self {
        let long = hits.iter().filter_map(|hit| Some((hit.time, hit.end?)));
        let mut changes: Vec<(f64, f64)> = long.flat_map(|(from, to)| [((from + 60.0).min(to), 1.3), ((from + 120.0).min(to), -0.3), (to, -1.0)]).chain([(0.0, 0.0), (end, 0.0)]).collect();
        changes.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut now = 0.0;
        let (mut times, mut many) = (Vec::new(), Vec::new());
        for at_once in changes.chunk_by(|a, b| a.0 == b.0) {
            now += at_once.iter().map(|(_, change)| change).sum::<f64>();
            times.push(at_once[0].0);
            // more than five is less than it sounds
            many.push(f64::min(now, 2.5 + 0.5 * now));
        }
        Self { times, many }
    }
}

/// One number from how hard each place is and how much it counts: from about the hardest twentieth and
/// sixth of it, and from all.
fn sum_up(mut places: Vec<(f64, f64)>) -> Option<f64> {
    places.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut all = 0.0;
    let sums: Vec<f64> = places
        .iter()
        .map(|(_, weight)| {
            all += weight;
            all
        })
        .collect();
    if !all.is_finite() || all <= 0.0 {
        return None;
    }
    let at = |share: f64| places[sums.partition_point(|sum| sum / all < share).min(places.len() - 1)].0;
    let four = |shares: [f64; 4]| shares.map(at).iter().sum::<f64>() / 4.0;
    let average = (places.iter().map(|(hard, weight)| hard.powi(5) * weight).sum::<f64>() / all.max(1e-9)).powf(0.2);
    Some(0.22 * four([0.945, 0.935, 0.925, 0.915]) + 0.188 * four([0.845, 0.835, 0.825, 0.815]) + 0.55 * average)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_under_steps() {
        let steps = Steps::new(&[0.0, 10.0, 30.0], &[2.0, 1.0, 9.0]);
        assert_eq!([-5.0, 0.0, 5.0, 10.0, 20.0, 99.0].map(|time| steps.until(time)), [0.0, 0.0, 10.0, 20.0, 30.0, 40.0]);
        assert_eq!(steps.around(10.0).collect::<Vec<_>>(), [(20.0, 10.0), (30.0, 20.0), (10.0, 10.0)]);
        assert_eq!(on_lines(&[-1.0, 5.0, 10.0, 25.0, 40.0], &[0.0, 10.0, 30.0], &[2.0, 1.0, 9.0]), [2.0, 1.5, 1.0, 7.0, 9.0]);
    }

    #[test]
    fn holding_has_a_beginning() {
        let hits = [Hit { column: 0, time: 100.0, end: Some(300.0) }, Hit { column: 1, time: 200.0, end: None }];
        let held = Held::new(&hits, 400.0);
        assert_eq!(held.times, [0.0, 160.0, 220.0, 300.0, 400.0]);
        assert!(held.many.iter().zip([0.0, 1.3, 1.0, 0.0, 0.0]).all(|(a, b)| (a - b).abs() < 1e-9));
    }

    #[test]
    fn harder_is_more() {
        let chart = |gap: i32, long: i32| (0..400).map(|n| Note { column: (n * 5 % 4) as usize, time: 1000 + n * gap, end: (long > 0).then_some(1000 + n * gap + long) }).collect::<Vec<_>>();
        for model in [Model::Sunny, Model::Daniel] {
            let of = |notes: &[Note], rate| stars(notes, 4, 8.0, rate, model).unwrap();
            assert!(of(&chart(80, 0), 1.0) > of(&chart(120, 0), 1.0));
            assert!((of(&chart(120, 0), 1.5) - of(&chart(80, 0), 1.0)).abs() < 0.05);
        }
        let long = chart(120, 100);
        let [with, without] = [Model::Sunny, Model::SunnyWithoutLong].map(|model| stars(&long, 4, 8.0, 1.0, model).unwrap());
        assert!(with > without && without == stars(&chart(120, 0), 4, 8.0, 1.0, Model::Sunny).unwrap());
        assert!(stars(&long, 7, 8.0, 1.0, Model::Daniel).is_none() && stars(&long[..1], 4, 8.0, 1.0, Model::Sunny).is_none());
    }
}
