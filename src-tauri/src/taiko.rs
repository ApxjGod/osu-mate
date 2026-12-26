//! osu!taiko's charts for the playfield, as lazer would show them (MIT, ppy Pty Ltd): notes, drum rolls and
//! swells, how fast they come, the bar lines, and what autoplay hits. Only charts made for
//! osu!taiko; what lazer makes of osu!'s isn't here.

use crate::beatmap::{at, from_difficulty, Beatmap, Fields, Said, Timing, CLAP, FINISH, WHISTLE};
use crate::mods::Mods;

/// Sliders are this much faster than in osu!, and swells need this many more hits than spinners
/// spins. (lazer has less exact numbers here than elsewhere.)
const FASTER: f64 = 1.4f32 as f64;
const MORE_HITS: f64 = 1.65f32 as f64;
/// Both hands within this are one strong hit.
pub const TOGETHER: f64 = 30.0;
/// The slowest autoplay hits a swell.
const SWELL_HITS_APART: f64 = 50.0;

/// The drum: two hands, each with the centre and the rim.
pub const LEFT_CENTRE: u8 = 1;
pub const RIGHT_CENTRE: u8 = 2;
pub const LEFT_RIM: u8 = 4;
pub const RIGHT_RIM: u8 = 8;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Kind {
    Centre,
    Rim,
    Roll,
    Swell,
}

#[derive(Clone, Debug)]
pub struct Object {
    pub kind: Kind,
    pub time: f64,
    pub end: f64,
    /// big, for both hands
    pub strong: bool,
    pub kiai: bool,
    /// a drum roll's ticks, and how far they're apart
    pub ticks: Vec<f64>,
    pub apart: f64,
    /// how many hits a swell needs
    pub hits: u32,
    pub sounds: Said,
}

/// What autoplay hits: which parts of the drum, for which object.
#[derive(Clone, Copy, Debug)]
pub struct Press {
    pub time: f64,
    pub drum: u8,
    pub object: usize,
}

#[derive(Clone, Debug, Default)]
pub struct Chart {
    pub objects: Vec<Object>,
    /// how fast things come from when on; everything keeps the speed of its own time
    pub scroll: Vec<(f64, f64)>,
    /// bar lines, and if they're big ones
    pub bars: Vec<(f64, bool)>,
    pub presses: Vec<Press>,
}

/// None if it's for another mode. Mods only change how fast it comes: how long rolls are and how
/// many hits swells need is settled before lazer looks at them.
pub fn from(map: &Beatmap, mods: Mods) -> Option<Chart> {
    if map.mode() != 1 {
        return None;
    }
    let timing = Timing::of(map, 0.0);
    let mut objects: Vec<Object> = map.objects.iter().filter_map(|line| object(line, map, &timing)).collect();
    objects.sort_by(|a, b| a.time.total_cmp(&b.time));
    let end = objects.iter().map(|object| object.end).reduce(f64::max);
    Some(Chart {
        scroll: scroll(&timing, map.slider_settings().0 * mods.taiko_velocity(), end.unwrap_or(f64::MAX)),
        bars: objects.first().zip(end).map_or(Vec::new(), |(first, end)| bars(&timing, first.time.min(0.0), end + 1.0)),
        presses: autoplay(&objects),
        objects,
    })
}

/// `x,y,time,type,sound,…`. Where it is doesn't matter: a whistle or a clap makes it a rim hit, a
/// finish a strong one. Sliders are drum rolls and spinners swells.
fn object(line: &str, map: &Beatmap, timing: &Timing) -> Option<Object> {
    let fields = Fields::of(line);
    let time = fields.number(2)?;
    fields.get(3)?;
    let (bits, which) = (fields.whole(3), fields.whole(4));
    let mut said = Said { time, ruled_at: time + 5.0, which, ..Said::default() };
    let mut object = Object {
        kind: if which & (WHISTLE | CLAP) == 0 { Kind::Centre } else { Kind::Rim },
        time,
        end: time,
        strong: which & FINISH != 0,
        kiai: timing.speed(time + 1.0).kiai,
        ticks: Vec::new(),
        apart: 0.0,
        hits: 0,
        sounds: Said::default(),
    };
    let sample = if bits & 2 != 0 {
        object.kind = Kind::Roll;
        object.end = time + roll_ms(&fields, map, timing, time);
        // four to a beat, or three
        let (_, tick_rate) = map.slider_settings();
        object.apart = timing.beat(time) / if tick_rate == 3.0 { 3.0 } else { 4.0 };
        let until = object.end + object.apart / 2.0;
        let apart = object.apart;
        object.ticks = std::iter::successors(Some(time), |tick| Some(tick + apart)).take_while(|tick| *tick < until).take(20_000).collect();
        said.ruled_at = time + 6.0;
        10
    } else if bits & 8 != 0 {
        object.kind = Kind::Swell;
        object.end = fields.number(5).unwrap_or(time).max(time);
        let od = map.setting("OverallDifficulty").unwrap_or(5.0);
        let a_second = from_difficulty(od, [3.0, 5.0, 7.5]) * MORE_HITS;
        object.hits = ((object.end - time) / 1000.0 * a_second).max(1.0) as u32;
        said.ruled_at = object.end + 5.0;
        6
    } else {
        5
    };
    said.sample(fields.get(sample).unwrap_or_default());
    object.sounds = said;
    Some(object)
}

/// How long a drum roll is. The steps are stable's, in this order, or it would be another ms at times.
fn roll_ms(fields: &Fields, map: &Beatmap, timing: &Timing, time: f64) -> f64 {
    let (speed, tick_rate) = map.slider_settings();
    let slides = fields.whole(6).max(1) as f64;
    let length = fields.number(7).unwrap_or(0.0).max(0.0) * FASTER * slides;
    let slower = f64::from((100.0 / timing.speed(time).sliders) as f32).clamp(10.0, 10_000.0) / 100.0;
    let beat = timing.beat(time) * slower;
    let a_beat = 100.0 * (speed * FASTER) / tick_rate * tick_rate;
    (length / a_beat * beat).trunc()
}

/// Whenever the beat or the speed changes, until the last object is over.
fn scroll(timing: &Timing, speed: f64, end: f64) -> Vec<(f64, f64)> {
    let mut times: Vec<f64> = timing.beats.iter().map(|beat| beat.time).chain(timing.speeds.iter().map(|speed| speed.time)).filter(|time| *time <= end).collect();
    times.sort_by(f64::total_cmp);
    times.dedup();
    if times.is_empty() {
        return vec![(0.0, speed)];
    }
    let fast = |time: f64| {
        let beat = at(&timing.beats, time, |beat| beat.time).map_or(1000.0, |beat| beat.length);
        speed * timing.speed(time).scroll * 1000.0 / beat
    };
    times.into_iter().map(|time| (time, fast(time))).collect()
}

fn bars(timing: &Timing, start: f64, end: f64) -> Vec<(f64, bool)> {
    const MOST: usize = 100_000;
    // near enough to be the same time
    const NEAR: f64 = 1e-7;
    let mut bars = Vec::new();
    for (n, beat) in timing.beats.iter().enumerate() {
        let bar = beat.length * f64::from(beat.meter);
        let until = timing.beats.get(n + 1).map_or(end + bar, |next| next.time);
        let mut time = beat.time;
        if time <= start {
            time += ((start - time) / bar).ceil() * bar;
        }
        if beat.no_first_bar {
            time += bar;
        }
        for count in 0.. {
            if time - NEAR >= until || bars.len() >= MOST {
                break;
            }
            if (time - time.round()).abs() <= NEAR {
                time = time.round();
            }
            bars.push((time, count % beat.meter == 0));
            time += bar;
        }
    }
    bars
}

/// One hand after the other, both for strong hits, every tick of a roll, and round the drum for swells.
fn autoplay(objects: &[Object]) -> Vec<Press> {
    let mut presses = Vec::new();
    let mut left = true;
    for (n, object) in objects.iter().enumerate() {
        let mut press = |time, drum| presses.push(Press { time, drum, object: n });
        let hand = |left| if left { LEFT_CENTRE } else { RIGHT_CENTRE };
        match object.kind {
            Kind::Swell => {
                let apart = SWELL_HITS_APART.min((object.end - object.time) / f64::from(object.hits));
                let round = [LEFT_CENTRE, LEFT_RIM, RIGHT_CENTRE, RIGHT_RIM].into_iter().cycle();
                let mut time = object.time;
                for drum in round.take(object.hits as usize).take_while(|_| apart > 0.0) {
                    if time >= object.end {
                        break;
                    }
                    press(time, drum);
                    time += apart;
                }
            }
            Kind::Roll => {
                for time in &object.ticks {
                    press(*time, hand(left));
                    left = !left;
                }
            }
            Kind::Centre | Kind::Rim => {
                let hands = if object.strong { LEFT_CENTRE | RIGHT_CENTRE } else { hand(left) };
                // the rim's bits are two further
                press(object.time, if object.kind == Kind::Rim { hands << 2 } else { hands });
            }
        }
        left = !left;
    }
    presses
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(rest: &str, mods: Mods) -> Chart {
        let text = format!("[General]\nMode: 1\n[Difficulty]\nOverallDifficulty:5\n[TimingPoints]\n{rest}");
        from(&Beatmap::read(&text), mods).unwrap()
    }

    #[test]
    fn notes_rolls_and_swells() {
        let chart = of(
            "0,500,4,1,0,100,1,0\n2000,-50,4,1,0,100,0,1\n[HitObjects]\n256,192,1000,1,0\n256,192,1500,1,2\n256,192,1750,1,12\n256,192,2500,2,0,L|300:192,1,140\n256,192,4000,12,0,6000\n",
            Mods::NONE,
        );
        let objects: Vec<_> = chart.objects.iter().map(|o| (o.time, o.end, o.kind, o.strong, o.kiai)).collect();
        assert_eq!(
            objects,
            [
                (1000.0, 1000.0, Kind::Centre, false, false),
                (1500.0, 1500.0, Kind::Rim, false, false),
                (1750.0, 1750.0, Kind::Rim, true, false),
                (2500.0, 2750.0, Kind::Roll, false, true),
                (4000.0, 6000.0, Kind::Swell, false, true),
            ]
        );
        assert_eq!((chart.objects[3].ticks.clone(), chart.objects[4].hits), (vec![2500.0, 2625.0, 2750.0], 16));
        assert!(from(&Beatmap::read("[General]\nMode: 3\n"), Mods::NONE).is_none());
    }

    #[test]
    fn how_fast_it_comes() {
        let speeds = |mods| of("0,500\n1000,-50,4,1,0,100,0,0\n1000,250,4,1,0,100,1,0\n[HitObjects]\n256,192,500,1,0\n256,192,2000,1,0\n", mods).scroll;
        // the green line at 1000 counts, not the red one after it
        assert_eq!(speeds(Mods::NONE), [(0.0, 2.8), (1000.0, 11.2)]);
        assert!((speeds(Mods { hard_rock: true, ..Mods::NONE })[0].1 - 2.8 * 1.4 * 4.0 / 3.0).abs() < 1e-9);
        assert!((speeds(Mods { easy: true, ..Mods::NONE })[0].1 - 2.8 * 0.8).abs() < 1e-9);
        assert_eq!(of("", Mods::NONE).scroll, [(0.0, 1.4)]);
    }

    #[test]
    fn bars_and_hands() {
        let chart = of("0,500\n[HitObjects]\n256,192,0,1,0\n256,192,500,1,0\n256,192,1000,1,4\n256,192,1500,1,8\n256,192,2000,12,0,2100\n", Mods::NONE);
        assert_eq!(chart.bars, [(0.0, true), (2000.0, false), (4000.0, false)]);
        let presses: Vec<_> = chart.presses.iter().map(|press| (press.time, press.drum)).collect();
        assert_eq!(presses, [(0.0, LEFT_CENTRE), (500.0, RIGHT_CENTRE), (1000.0, LEFT_CENTRE | RIGHT_CENTRE), (1500.0, RIGHT_RIM), (2000.0, LEFT_CENTRE)]);
        // from before the song, and without the first one
        let chart = of("-3000,500,2,1,0,100,1,8\n[HitObjects]\n256,192,100,1,0\n", Mods::NONE);
        assert_eq!(chart.bars, [(1000.0, true)]);
    }
}
