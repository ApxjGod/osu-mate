//! osu!catch's charts for the playfield, as lazer would show them (MIT, ppy Pty Ltd): fruits, droplets and
//! bananas with where chance puts them (it's the same chance for everyone), which ones need a
//! hyperdash, and where autoplay runs. Only charts made for osu!catch.

use crate::beatmap::{Beatmap, Said};
use crate::mods::Mods;
use crate::osu::{self, Objects, Slider};

/// How wide the field is.
const WIDTH: f32 = 512.0;
/// The catcher at scale 1, and how much of it catches.
const CATCHER: f32 = 106.75;
const CATCHES: f32 = 0.8;
/// How far it gets in a ms.
const DASHING: f64 = 1.0;
const WALKING: f64 = 0.5;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Kind {
    Fruit,
    Droplet,
    TinyDroplet,
    Banana,
}

#[derive(Clone, Debug)]
pub struct Object {
    pub kind: Kind,
    pub time: f64,
    pub x: f32,
    /// which of the chart's objects it's part of
    pub index: i32,
    /// only a hyperdash gets from here to the next one
    pub hyper: bool,
    /// the plate is emptied after it
    pub last_in_combo: bool,
    /// the how manieth of its shower
    pub banana: i32,
    /// tiny droplets have none
    pub sounds: Option<Said>,
}

impl Object {
    fn new(kind: Kind, time: f64, x: f32, sounds: Option<&Said>) -> Self {
        Self { kind, time, x, index: 0, hyper: false, last_in_combo: false, banana: 0, sounds: sounds.cloned() }
    }
}

/// Where autoplay's catcher is; between two of them it goes straight.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    pub time: f64,
    pub x: f32,
    pub dash: bool,
}

#[derive(Clone, Debug)]
pub struct Chart {
    /// how big things are; the catcher is twice that
    pub scale: f32,
    /// how long they fall
    pub preempt: f64,
    pub objects: Vec<Object>,
    pub frames: Vec<Frame>,
    pub colours: Vec<[u8; 3]>,
}

/// None if it's for another mode.
pub fn from(map: &Beatmap, mods: Mods) -> Option<Chart> {
    if map.mode() != 2 {
        return None;
    }
    let from = Objects::of(map);
    let scale = (1.0 - 0.7 * (mods.cs(from.cs) - 5.0) / 5.0) / 2.0;
    let mut chance = Chance::new(1337);
    let mut before = Before::default();
    let mut objects: Vec<Object> = Vec::with_capacity(from.objects.len());
    let mut after_shower = false;
    for (index, object) in from.objects.iter().enumerate() {
        let shower = object.kind == osu::Kind::Spinner;
        if !shower && (object.new_combo || after_shower) {
            if let Some(last) = objects.last_mut().filter(|last| last.index + 1 == index as i32) {
                last.last_in_combo = true;
            }
        }
        after_shower = shower;
        let begin = objects.len();
        match (&object.slider, shower) {
            (Some(slider), _) => {
                stream(object, slider, &mut objects);
                // stable took the last point it was written with for its end, and its beginning for when it's over
                before = Before { x: Some(object.pos.x + slider.last_written.x), time: object.time };
                chance.scatter(&mut objects[begin..]);
            }
            (None, true) => {
                bananas(object, &mut objects);
                chance.scatter(&mut objects[begin..]);
            }
            (None, false) => {
                let x = object.pos.x;
                let off = if mods.hard_rock { before.off(x, object.time, &mut chance) } else { 0.0 };
                objects.push(Object::new(Kind::Fruit, object.time, (x + off).clamp(0.0, WIDTH), object.sounds.first()));
            }
        }
        objects[begin..].iter_mut().for_each(|part| part.index = index as i32);
    }

    let half = CATCHER * (scale * 2.0).abs() * CATCHES;
    hyperdashes(&mut objects, half);
    if mods.mirror {
        objects.iter_mut().for_each(|object| object.x = WIDTH - object.x);
    }
    let frames = autoplay(&objects, half * 0.5);
    Some(Chart { scale, preempt: osu::preempt(f64::from(mods.ar_od(from.ar))), frames, objects, colours: osu::combo_colours(map) })
}

/// A slider: a fruit at its beginning, its end and wherever it turns, a droplet for every tick, and tiny
/// ones in between.
fn stream(object: &osu::Object, slider: &Slider, objects: &mut Vec<Object>) {
    let from = object.pos.x.clamp(0.0, WIDTH);
    let at = |part: f64| from + slider.path.at(part).x;
    let (slides, once) = (slider.slides as usize, slider.slide_ms);
    let begin = objects.len();
    let mut last: Option<(f64, f64)> = None;
    // (what isn't anything itself still has tiny droplets before it)
    let mut add = |kind: Option<Kind>, time: f64, part: f64, sounds: Option<&Said>| {
        if let Some((before, part_before)) = last.replace((time, part)) {
            let gap = f64::from(time as i32 - before as i32);
            let mut apart = gap;
            while apart > 100.0 {
                apart /= 2.0;
            }
            if gap > 80.0 {
                let between = std::iter::successors(Some(apart), |after| Some(after + apart)).take_while(|after| *after < gap);
                objects.extend(between.map(|after| Object::new(Kind::TinyDroplet, after + before, at(part_before + after / gap * (part - part_before)), None)));
            }
        }
        objects.extend(kind.map(|kind| Object::new(kind, time, at(part), sounds)));
    };

    add(Some(Kind::Fruit), object.time, 0.0, object.sounds.first());
    let ticks_once = slider.ticks.len() / slides;
    for slide in 0..slides {
        for (time, part) in &slider.ticks[slide * ticks_once..][..ticks_once] {
            add(Some(Kind::Droplet), *time, *part, Some(&slider.sounds));
        }
        if slide + 1 < slides {
            let turns = object.time + slide as f64 * once + once;
            add(Some(Kind::Fruit), turns, ((slide + 1) % 2) as f64, object.sounds.get(slide + 1));
        }
    }
    // stable's last tick was 36 ms before the end
    let last_slide = object.time + (slides - 1) as f64 * once;
    let early = (object.time + slides as f64 * once / 2.0).max(last_slide + once - 36.0);
    let along = if once > 0.0 { (early - last_slide) / once } else { 0.0 };
    add(None, early, if slides % 2 == 0 { 1.0 - along } else { along }, None);
    add(Some(Kind::Fruit), object.time + slides as f64 * once, (slides % 2) as f64, object.sounds.get(slides));
    objects[begin..].sort_by(|a, b| a.time.total_cmp(&b.time));
}

/// A spinner: a banana every 100 ms, or a little more often.
fn bananas(object: &osu::Object, objects: &mut Vec<Object>) {
    let mut apart = (object.end - object.time) as f32;
    while apart > 100.0 {
        apart /= 2.0;
    }
    if apart <= 0.0 {
        return;
    }
    let end = object.end.trunc() as f32;
    let times = std::iter::successors(Some(object.time.trunc() as f32), |time| Some(time + apart)).take_while(|time| *time <= end);
    objects.extend(times.zip(0..100_000).map(|(time, banana)| Object { banana, ..Object::new(Kind::Banana, time.into(), 0.0, object.sounds.first()) }));
}

// ── chance ──

/// stable's random numbers: Marsaglia's xorshift, with the beginning it has in his paper.
struct Chance {
    state: [u32; 4],
    /// yes or no takes one bit after the other, and there are this many left
    bits: u32,
    left: u32,
}

impl Chance {
    fn new(seed: u32) -> Self {
        Self { state: [seed, 842_502_087, 3_579_807_591, 273_326_509], bits: 0, left: 0 }
    }
    fn next(&mut self) -> u32 {
        let [x, y, z, w] = self.state;
        let mixed = x ^ x << 11;
        let new = w ^ w >> 19 ^ mixed ^ mixed >> 8;
        self.state = [y, z, w, new];
        new
    }
    /// From 0 to 1.
    fn part(&mut self) -> f64 {
        f64::from(self.next() & 0x7FFF_FFFF) / f64::from(1u32 << 31)
    }
    fn yes(&mut self) -> bool {
        if self.left == 0 {
            (self.bits, self.left) = (self.next(), 32);
        }
        let yes = self.bits & 1 == 1;
        self.bits >>= 1;
        self.left -= 1;
        yes
    }

    /// Bananas can be anywhere, and tiny droplets are up to 20 off.
    fn scatter(&mut self, objects: &mut [Object]) {
        for object in objects {
            let off = match object.kind {
                Kind::Banana => {
                    let off = (self.part() * f64::from(WIDTH)) as f32;
                    // these three were how it looks
                    (0..3).for_each(|_| _ = self.next());
                    off
                }
                Kind::TinyDroplet => ((-20.0 + self.part() * 40.0).trunc() as f32).clamp(-object.x, WIDTH - object.x),
                Kind::Droplet => {
                    self.next();
                    0.0
                }
                Kind::Fruit => 0.0,
            };
            object.x = (object.x + off).clamp(0.0, WIDTH);
        }
    }
}

/// The fruit before, for Hard Rock.
#[derive(Default)]
struct Before {
    x: Option<f32>,
    time: f64,
}

impl Before {
    /// How far Hard Rock moves a fruit: on in its direction if it's near the one before, and to any side
    /// if it's right above that.
    fn off(&mut self, x: f32, time: f64, chance: &mut Chance) -> f32 {
        // for stable, 0 was no place
        let last = self.x.filter(|last| *last != 0.0);
        let gap = (time - self.time) as i32;
        let step = last.filter(|_| gap <= 1000).map(|last| x - last);
        let off = match step {
            None => 0.0,
            Some(0.0) => {
                let right = chance.yes();
                let far = ((chance.part() * (f64::from(gap) / 4.0).max(0.0)).trunc() as f32).min(20.0);
                let there = if right { x + far <= WIDTH } else { x - far < 0.0 };
                // (and the one before stays the one before)
                return if there { x + far } else { x - far } - x;
            }
            Some(step) if step.abs() < (gap / 3) as f32 && (if step > 0.0 { x + step < WIDTH } else { x + step > 0.0 }) => step,
            Some(_) => 0.0,
        };
        *self = Before { x: Some(x + off), time };
        x + off - x
    }
}

// ── the catcher ──

/// Finds out from where dashing isn't enough to get to the next one.
fn hyperdashes(objects: &mut [Object], width: f32) {
    // from the middle of the catcher to its very edge
    let half = f64::from(width / 2.0) / f64::from(CATCHES);
    // a quarter of a frame is left over
    let spare = f64::from(1000.0f32 / 60.0 / 4.0);
    let (mut right_before, mut left_over) = (None, half);
    let mut to_catch = objects.iter_mut().filter(|object| matches!(object.kind, Kind::Fruit | Kind::Droplet));
    let Some(mut now) = to_catch.next() else { return };
    for next in to_catch {
        let right = next.x > now.x;
        let time = f64::from(next.time as i32 - now.time as i32) - spare;
        let way = f64::from((next.x - now.x).abs()) - if right_before == Some(right) { left_over } else { half };
        let over = (time * DASHING - way) as f32;
        now.hyper = over < 0.0;
        left_over = if now.hyper { half } else { f64::from(over).clamp(0.0, half) };
        right_before = Some(right);
        now = next;
    }
}

/// To everything there is, one after the other: as late as walking allows, or dashing for as long as it
/// has to. `half` is how far from the middle of the catcher it still catches.
fn autoplay(objects: &[Object], half: f32) -> Vec<Frame> {
    let mut frames = Vec::new();
    let mut now = WIDTH / 2.0;
    let mut since = 0.0;
    for object in objects {
        let (time, to) = (object.time, object.x);
        let gap = time - since;
        if gap < 0.0 {
            continue;
        }
        since = time;
        let mut go = |time, x, dash| frames.push(Frame { time, x, dash });
        if now - half < to && now + half > to {
            go(time, now, false);
            continue;
        }
        let way = f64::from((now - to).abs());
        let walk = way / WALKING;
        if way / gap > DASHING {
            // there at once, by a hyperdash
        } else if object.hyper {
            go(time - gap, now, false);
        } else if way / gap > WALKING {
            let dash = (walk - gap) / 2.0;
            go(time - gap + 1.0, now, true);
            go(time - gap + dash, now + (to - now) * (dash / gap) as f32, false);
        } else {
            go(time - walk, now, false);
        }
        go(time, to, false);
        now = to;
    }
    frames.sort_by(|a, b| a.time.total_cmp(&b.time));
    frames
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(objects: &str, mods: Mods) -> Chart {
        let text = format!("[General]\nMode: 2\n[Difficulty]\nCircleSize:4\nApproachRate:8\n[TimingPoints]\n0,500\n[HitObjects]\n{objects}");
        from(&Beatmap::read(&text), mods).unwrap()
    }

    #[test]
    fn chance_is_the_same_for_everyone() {
        let (mut a, mut b) = (Chance::new(7), Chance::new(7));
        let bits = a.next();
        assert!((0..32).all(|bit| b.yes() == (bits >> bit & 1 == 1)));
        assert_eq!(b.yes(), a.next() & 1 == 1);
        assert!((0..1000).all(|_| (0.0..1.0).contains(&a.part())));
    }

    #[test]
    fn fruits_streams_and_showers() {
        let chart = of("256,192,1000,5,0\n100,192,2000,2,0,L|300:192,1,200\n256,192,4000,12,0,5000\n400,192,6000,1,0\n", Mods::NONE);
        let stream: Vec<&Object> = chart.objects.iter().filter(|object| object.index == 1).collect();
        let (first, last) = (stream[0], stream[stream.len() - 1]);
        assert_eq!((first.kind, first.x, last.kind), (Kind::Fruit, 100.0, Kind::Fruit));
        // 0.28 pixels a ms
        assert!((last.x - 300.0).abs() < 0.01 && (last.time - 2000.0 - 200.0 / 0.28).abs() < 0.01);
        assert!([Kind::Droplet, Kind::TinyDroplet].iter().all(|kind| stream.iter().any(|part| part.kind == *kind)));
        assert!(stream.windows(2).all(|two| two[0].time <= two[1].time));
        let bananas: Vec<&Object> = chart.objects.iter().filter(|object| object.kind == Kind::Banana).collect();
        assert_eq!((bananas.len(), bananas[16].banana, bananas[16].last_in_combo, last.last_in_combo), (17, 16, true, false));
        let end = chart.frames.last().unwrap();
        assert!(end.time == 6000.0 && (end.x - 400.0).abs() < 60.0);
        assert!(from(&Beatmap::read("[General]\nMode: 0\n"), Mods::NONE).is_none());
    }

    #[test]
    fn hard_rock_moves_fruits() {
        let fruits = "100,192,1000,5,0\n120,192,1100,1,0\n140,192,1200,1,0\n140,192,1300,1,0\n300,192,3000,1,0\n";
        let places = |mods| of(fruits, mods).objects.iter().map(|object| object.x).collect::<Vec<_>>();
        assert_eq!(places(Mods::NONE), [100.0, 120.0, 140.0, 140.0, 300.0]);
        let hard = places(Mods { hard_rock: true, ..Mods::NONE });
        assert_eq!((hard[0], hard[1], hard[4]), (100.0, 140.0, 300.0));
        assert!(hard[2..4].iter().all(|x| (x - 140.0).abs() <= 20.0 && x.fract() == 0.0), "{hard:?}");
        assert_eq!(of(fruits, Mods { hard_rock: true, ..Mods::NONE }).preempt, 450.0);
    }

    #[test]
    fn far_ones_need_a_hyperdash_either_way() {
        let fruits = "0,192,1000,5,0\n512,192,1100,1,0\n512,192,3000,1,0\n";
        for (mods, from) in [(Mods::NONE, 0.0), (Mods { mirror: true, ..Mods::NONE }, 512.0)] {
            let chart = of(fruits, mods);
            assert_eq!(chart.objects.iter().map(|object| object.hyper).collect::<Vec<_>>(), [true, false, false]);
            for frame in [(1000.0, from), (1100.0, 512.0 - from)] {
                assert!(chart.frames.iter().any(|at| (at.time, at.x) == frame), "{frame:?}");
            }
        }
    }
}
