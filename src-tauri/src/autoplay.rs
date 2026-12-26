//! How osu!'s autoplay moves and clicks (lazer's `OsuAutoGenerator`; MIT, ppy Pty Ltd): sixty times a
//! second, easing from one object to the next, following sliders, going round spinners, and with both
//! buttons in turn when it's fast.

use std::f32::consts::TAU;

use crate::curve::Vec2;
use crate::osu::{Kind, Object, MIDDLE};

pub const LEFT: u8 = 1;
pub const RIGHT: u8 = 2;

const TICK: f64 = 1000.0 / 60.0;
/// How long after an object has appeared it's seen, and how long a button stays down after one.
const REACTION: f64 = 100.0;
const LET_GO: f64 = 50.0;
/// Objects closer than this are clicked with both buttons in turn.
const FAST: f64 = 266.0;
/// how far from the middle spinners are spun
const REACH: f32 = 50.0;

#[derive(Clone, Copy, Debug)]
pub struct Frame {
    pub time: f64,
    pub pos: Vec2,
    /// `LEFT` and `RIGHT`
    pub buttons: u8,
}

#[derive(Clone, Copy)]
struct Moment {
    time: f64,
    pos: Vec2,
    /// Which of the `held` it is. While it's moving that's the same for many moments, so that a change
    /// of one is a change of all, as in lazer.
    held: usize,
    let_go: bool,
}

struct Player {
    moments: Vec<Moment>,
    held: Vec<u8>,
    scale: f32,
    preempt: f64,
    /// how many were fast in a row
    fast: usize,
}

pub fn play(objects: &[Object], scale: f32, preempt: f64) -> Vec<Frame> {
    let Some(first) = objects.first() else { return Vec::new() };
    let begin = Moment { time: first.time - 1500.0, pos: Vec2::new(256.0, 500.0), held: 0, let_go: false };
    let mut player = Player { moments: vec![begin], held: vec![0], scale, preempt, fast: 0 };
    // a spinner that needs no spins is over by itself
    for object in objects.iter().filter(|object| object.kind != Kind::Spinner || object.spins > 0) {
        let now = player.last().pos;
        let (to, direction) = if object.kind == Kind::Spinner { onto_circle(now) } else { (object.stacked(scale), -1.0) };
        let speeding_up = object.kind == Kind::Spinner && (MIDDLE - now).length() > REACH;
        player.go(object.time, to, speeding_up);
        player.click(object, to, direction);
    }
    player.moments.iter().map(|moment| Frame { time: moment.time, pos: moment.pos, buttons: player.held[moment.held] }).collect()
}

/// Where the circle of a spinner is reached from here, and which way round it goes on.
fn onto_circle(now: Vec2) -> (Vec2, f32) {
    let to_middle = MIDDLE - now;
    let far = to_middle.length();
    if far > REACH {
        let (sin, cos) = (REACH / far).asin().sin_cos();
        // lazer turns y with the x that has been turned already
        let x = to_middle.x * cos - to_middle.y * sin;
        let along = Vec2::new(x, x * sin + to_middle.y * cos).unit();
        (now + along * (far * far - REACH * REACH).sqrt(), -1.0)
    } else if far > 0.0 {
        (MIDDLE - to_middle * (REACH / far), 1.0)
    } else {
        (MIDDLE - Vec2::new(0.0, REACH), 1.0)
    }
}

/// On the way from `a` to `b`: slower and slower, or faster and faster.
fn between(a: Vec2, b: Vec2, time: f64, start: f64, end: f64, speeding_up: bool) -> Vec2 {
    let (gone, all) = ((time - start) as f32, (end - start) as f32);
    if gone == 0.0 || all == 0.0 {
        return a;
    }
    let part = f64::from(gone / all);
    a + (b - a) * (if speeding_up { part * part } else { part * (2.0 - part) }) as f32
}

/// The ticks from `start` until before `end`.
fn ticks(start: f64, end: f64) -> impl Iterator<Item = f64> {
    std::iter::successors(Some(start + TICK), |time| Some(time + TICK)).take_while(move |time| *time < end)
}

impl Player {
    fn last(&self) -> Moment {
        self.moments[self.moments.len() - 1]
    }
    /// Where something at this time belongs: after what's there already.
    fn place(&self, time: f64) -> usize {
        self.moments.partition_point(|moment| moment.time <= time)
    }
    fn add(&mut self, moment: Moment) {
        self.moments.insert(self.place(moment.time), moment);
    }
    fn hold(&mut self, buttons: u8) -> usize {
        self.held.push(buttons);
        self.held.len() - 1
    }
    fn holding(&mut self, time: f64, pos: Vec2, buttons: u8) {
        let held = self.hold(buttons);
        self.add(Moment { time, pos, held, let_go: false });
    }

    /// To where the next object is, once it has been seen.
    fn go(&mut self, time: f64, to: Vec2, speeding_up: bool) {
        let mut from = self.last();
        let seen = time - (self.preempt - REACTION).max(0.0);
        if seen > from.time {
            from = Moment { time: seen, let_go: false, ..from };
            self.add(from);
        } else if from.let_go && time >= from.time {
            // it's on its way before the button is up
            if let [.., before, last] = &mut self.moments[..] {
                last.pos = between(last.pos, to, last.time, before.time, time, speeding_up);
                from.pos = last.pos;
            }
        }
        let gap = time - from.time;
        for tick in ticks(from.time, time) {
            self.add(Moment { time: tick.trunc(), pos: between(from.pos, to, tick, from.time, time, speeding_up), held: from.held, let_go: false });
        }
        self.fast = if (0.0..FAST).contains(&gap) { self.fast + 1 } else { 0 };
    }

    fn click(&mut self, object: &Object, at: Vec2, direction: f32) {
        let mut button = [LEFT, RIGHT][self.fast % 2];
        let pressed = self.hold(button);
        let spinner = object.kind == Kind::Spinner;
        let stacked = object.stacked(self.scale);
        let end_pos = object.end_pos() + object.off(self.scale);
        let up = object.end + LET_GO + if spinner { 1.0 } else { 0.0 };

        if let Some(before) = self.place(object.time).checked_sub(1) {
            let other = self.moments[before].held;
            if self.held[other] != 0 {
                // something is still held: the other button for this one
                if self.held[other] & button != 0 {
                    button = LEFT + RIGHT - button;
                    self.held[pressed] = button;
                }
                // and the cursor goes with the newer of them
                let until = self.place(up);
                if before + 1 < self.moments.len() {
                    self.moments.drain(before + 1..until.max(before + 1));
                }
                for n in before + 1..self.moments.len() {
                    let held = self.moments[n].held;
                    if n + 1 < self.moments.len() || self.held[held] == self.held[other] {
                        self.held[held] = button;
                    }
                }
            }
        }
        self.add(Moment { time: object.time, pos: at, held: pressed, let_go: false });
        let end_pos = match object.kind {
            Kind::Circle => end_pos,
            Kind::Slider => {
                let length = object.end - object.time;
                for gone in ticks(0.0, length) {
                    self.holding(object.time + gone, stacked + object.ball(gone / length), button);
                }
                self.holding(object.end, end_pos, button);
                end_pos
            }
            Kind::Spinner => self.spin(object, at, direction, button),
        };
        // not while something else goes on
        if self.last().time <= up {
            let held = self.hold(0);
            self.add(Moment { time: up, pos: end_pos, held, let_go: true });
        }
    }

    /// Round and round; says where that ends.
    fn spin(&mut self, spinner: &Object, from: Vec2, direction: f32, button: u8) -> Vec2 {
        // stable's 477 spins a minute, from there to degrees and back as lazer does it
        let per_ms = (0.05 / TAU * 60_000.0 * 360.0).to_radians() / 60_000.0;
        let off = from - MIDDLE;
        let mut angle = if off.length() == 0.0 { 0.0 } else { off.y.atan2(off.x) };
        let mut before = spinner.time;
        let mut turn = |time: f64| {
            angle += ((time - before) * f64::from(direction)) as f32 * per_ms;
            before = time;
            let (sin, cos) = f64::from(angle).sin_cos();
            MIDDLE + Vec2::new((cos * f64::from(REACH)) as f32, (sin * f64::from(REACH)) as f32)
        };
        for tick in ticks(spinner.time, spinner.end) {
            self.holding(tick.trunc(), turn(tick), button);
        }
        let end = turn(spinner.end);
        self.holding(spinner.end, end, button);
        end
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mods::Mods;

    #[test]
    fn it_clicks_follows_and_spins() {
        let head = "[Difficulty]\nApproachRate:9\n[TimingPoints]\n0,500\n[HitObjects]\n";
        let objects = "100,100,1000,1,0\n200,100,1100,1,0\n300,100,1200,1,0\n100,300,3000,2,0,L|300:300,1,140\n256,192,6000,12,0,8000\n";
        let frames = crate::osu::parse(&format!("{head}{objects}"), Mods::NONE).unwrap().frames;
        assert!(frames.windows(2).all(|two| two[0].time <= two[1].time));
        let at = |time: f64| frames[frames.partition_point(|frame| frame.time <= time) - 1];
        assert_eq!([1000.0, 1100.0, 1200.0, 1260.0].map(|time| at(time).buttons), [LEFT, RIGHT, LEFT, 0]);
        assert_eq!((at(1000.0).pos, at(1200.0).pos), (Vec2::new(100.0, 100.0), Vec2::new(300.0, 100.0)));
        let halfway = at(3250.0);
        assert!(halfway.buttons == LEFT && (halfway.pos - Vec2::new(168.0, 300.0)).length() < 4.0, "{halfway:?}");
        let spinning = at(7000.0);
        assert!(spinning.buttons != 0 && ((spinning.pos - MIDDLE).length() - REACH).abs() < 0.01);
        assert!(play(&[], 1.0, 600.0).is_empty());
    }
}
