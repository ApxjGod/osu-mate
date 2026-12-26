//! osu!'s charts for the playfield, as lazer would show them (MIT, ppy Pty Ltd): where circles and
//! sliders are, stacked, with their colours and numbers. autoplay.rs plays them. osu!catch is made of
//! the same objects and begins with `Objects`, too.

use crate::autoplay::{self, Frame};
use crate::beatmap::{from_difficulty, Beatmap, Fields, Said, Speed, Timing};
use crate::curve::{coordinate, flip, Path, Vec2, Written};
use crate::mods::Mods;

/// The field, and its middle, where spinners are.
const FIELD: Vec2 = Vec2::new(512.0, 384.0);
pub const MIDDLE: Vec2 = Vec2::new(256.0, 192.0);
/// Objects that are closer are on top of each other.
const CLOSE: f32 = 3.0;
/// More repeats than this and osu! doesn't take it.
const MOST_SLIDES: i64 = 9000;
/// After this many spins too many, the next ones give points.
pub const FREE_SPINS: u32 = 2;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Kind {
    Circle,
    Slider,
    Spinner,
}

#[derive(Clone, Debug)]
pub struct Slider {
    /// from the slider's position
    pub path: Path,
    /// how many times it's gone along, there or back, and how long once takes
    pub slides: u32,
    pub slide_ms: f64,
    /// when they are, and how far along the path
    pub ticks: Vec<(f64, f64)>,
    /// what's heard all along
    pub sounds: Said,
    /// the last point as it's written; osu!catch goes by it sometimes
    pub last_written: Vec2,
}

#[derive(Clone, Debug)]
pub struct Object {
    pub kind: Kind,
    pub time: f64,
    pub end: f64,
    pub pos: Vec2,
    /// how many others it's on top of
    pub stack: i32,
    pub new_combo: bool,
    /// how many colours are left out before it
    skip: i32,
    /// which colour, the first combo has 1
    pub colour: i32,
    /// the number on it
    pub number: i32,
    pub slider: Option<Slider>,
    /// how many spins a spinner needs, and how many more give points
    pub spins: u32,
    pub bonus_spins: u32,
    /// a slider has some at its head, whenever it turns, and at its end
    pub sounds: Vec<Said>,
}

impl Object {
    /// How far it's moved by its stack.
    pub fn off(&self, scale: f32) -> Vec2 {
        let off = if self.kind == Kind::Spinner { 0.0 } else { self.stack as f32 * scale * -6.4 };
        Vec2::new(off, off)
    }
    /// Where it is then.
    pub fn stacked(&self, scale: f32) -> Vec2 {
        self.pos + self.off(scale)
    }
    /// Where the ball is after a part of the time, from the object's position.
    pub fn ball(&self, part: f64) -> Vec2 {
        let Some(slider) = &self.slider else { return Vec2::ZERO };
        let slides = part * f64::from(slider.slides);
        let along = slides % 1.0;
        slider.path.at(if slides as i64 % 2 == 1 { 1.0 - along } else { along })
    }
    pub fn end_pos(&self) -> Vec2 {
        self.pos + self.ball(1.0)
    }

    fn mirror(&mut self, x: bool) {
        flip(&mut self.pos, x);
        self.pos = self.pos + if x { Vec2::new(FIELD.x, 0.0) } else { Vec2::new(0.0, FIELD.y) };
        if let Some(slider) = &mut self.slider {
            slider.path.flip(x);
            flip(&mut slider.last_written, x);
        }
    }
}

type Rgb = [u8; 3];

#[derive(Clone, Debug, Default)]
pub struct Chart {
    /// how big the circles are; at 1 they're 128 across
    pub scale: f32,
    /// how long before their time they appear, and how long that takes
    pub preempt: f64,
    pub fade_in: f64,
    pub objects: Vec<Object>,
    pub frames: Vec<Frame>,
    /// the chart's own; if there are none, the skin's count
    pub colours: Vec<Rgb>,
    pub slider_border: Option<Rgb>,
    pub slider_track: Option<Rgb>,
}

/// None if it's for another mode.
#[cfg(test)]
pub fn parse(text: &str, mods: Mods) -> Option<Chart> {
    from(&Beatmap::read(text), mods)
}

pub fn from(map: &Beatmap, mods: Mods) -> Option<Chart> {
    if map.mode() != 0 {
        return None;
    }
    let Objects { mut objects, cs, od, ar } = Objects::of(map);
    let (cs, od, ar) = (mods.cs(cs), f64::from(mods.ar_od(od)), f64::from(mods.ar_od(ar)));
    // lazer has it a little bigger, as stable's circles were in the end
    let scale = (1.0 - 0.7 * ((f64::from(cs) - 5.0) / 5.0) as f32) / 2.0 * 1.00041;
    let preempt = preempt(ar);

    for spinner in objects.iter_mut().filter(|object| object.kind == Kind::Spinner) {
        let seconds = (spinner.end - spinner.time) / 1000.0;
        // from spins in a minute
        let spins = |rpm| (from_difficulty(od, rpm) / 60.0 * seconds + 0.0001) as u32;
        spinner.spins = spins([90.0, 150.0, 225.0]);
        spinner.bonus_spins = spins([250.0, 380.0, 430.0]).saturating_sub(spinner.spins + FREE_SPINS);
    }
    if mods.hard_rock || mods.mirror {
        objects.iter_mut().for_each(|object| object.mirror(!mods.hard_rock));
    }
    count(&mut objects);
    let apart = f64::from(preempt as f32 * map.setting("StackLeniency").unwrap_or(0.7f32));
    if map.version < 6 {
        stack_as_before(&mut objects, apart);
    } else {
        stack(&mut objects, apart);
    }

    let colour_of = |name: &str| map.colours.iter().rfind(|(key, _)| *key == name).and_then(|(_, value)| colour(value));
    Some(Chart {
        frames: autoplay::play(&objects, scale, preempt),
        fade_in: 400.0 * (preempt / 450.0).min(1.0),
        colours: combo_colours(map),
        slider_border: colour_of("SliderBorder"),
        slider_track: colour_of("SliderTrackOverride"),
        scale,
        preempt,
        objects,
    })
}

/// How long before its time an object appears, in whole ms.
pub fn preempt(ar: f64) -> f64 {
    from_difficulty(ar, [1800.0, 1200.0, 450.0]).trunc()
}

fn colour(text: &str) -> Option<Rgb> {
    let mut parts = text.split(',').map(|part| Some(part.trim().parse::<i64>().ok()?.clamp(0, 255) as u8));
    Some([parts.next()??, parts.next()??, parts.next()??])
}

/// Combo1 to Combo8, in the order they're written.
pub fn combo_colours(map: &Beatmap) -> Vec<Rgb> {
    let numbered = |key: &str| key.strip_prefix("Combo").and_then(|number| number.parse().ok()).is_some_and(|number| (1..=8).contains(&number));
    map.colours.iter().filter(|(key, _)| numbered(key)).filter_map(|(_, value)| colour(value)).collect()
}

// ── from the file ──

/// A chart's objects before anything is done with them, by their time.
pub struct Objects {
    pub objects: Vec<Object>,
    pub cs: f32,
    pub od: f32,
    pub ar: f32,
}

struct Reader<'a> {
    map: &'a Beatmap<'a>,
    timing: Timing,
    /// charts from before version 5 were made for a song that began earlier
    later: f64,
}

impl Objects {
    pub fn of(map: &Beatmap) -> Self {
        let later = if map.version < 5 { 24.0 } else { 0.0 };
        let reader = Reader { map, timing: Timing::of(map, later), later };
        let mut objects: Vec<Object> = Vec::with_capacity(map.objects.len());
        for line in &map.objects {
            let begins = objects.last().is_none_or(|last| last.kind == Kind::Spinner);
            objects.extend(reader.object(line).map(|mut object| {
                object.new_combo |= begins && object.kind != Kind::Spinner;
                object
            }));
        }
        objects.sort_by(|a, b| a.time.total_cmp(&b.time));

        // there's a new combo after every break
        let mut breaks: Vec<f64> = map.breaks().map(|(_, end)| end + later).collect();
        breaks.sort_by(f64::total_cmp);
        let mut over = 0;
        for object in &mut objects {
            let now = breaks.partition_point(|end| *end < object.time);
            object.new_combo |= now > over;
            over = now;
        }

        let value = |key| map.setting::<f32>(key).map(|value| value.clamp(0.0, 10.0));
        let od = value("OverallDifficulty").unwrap_or(5.0);
        // old charts have no approach rate
        Self { objects, cs: value("CircleSize").unwrap_or(5.0), od, ar: value("ApproachRate").unwrap_or(od) }
    }
}

impl Reader<'_> {
    /// `x,y,time,type,sound,…`. The type's bits: 1 circle, 2 slider, 4 new combo, 8 spinner, and in 16 to 64
    /// how many colours are left out.
    fn object(&self, line: &str) -> Option<Object> {
        let fields = Fields::of(line);
        let xy = |at| coordinate(fields.get(at), self.map.version).map(|value| value.clamp(0.0, 512.0));
        let pos = Vec2::new(xy(0)?, xy(1)?);
        let time = fields.number(2)? + self.later;
        fields.get(3)?;
        let bits = fields.whole(3);
        let new_combo = bits & 4 != 0;
        let skip = if new_combo { (bits >> 4 & 7) as i32 } else { 0 };
        let mut said = Said { time, ruled_at: time + 5.0, which: fields.whole(4), ..Said::default() };
        let circle = Object { kind: Kind::Circle, time, end: time, pos, stack: 0, new_combo, skip, colour: 0, number: 0, slider: None, spins: 0, bonus_spins: 0, sounds: Vec::new() };
        if bits & 1 != 0 {
            said.sample(fields.get(5).unwrap_or_default());
            Some(Object { sounds: vec![said], ..circle })
        } else if bits & 2 != 0 {
            said.banks(fields.get(10).unwrap_or_default());
            let (slider, sounds) = self.slider(&fields, pos, said)?;
            let end = sounds.last()?.time;
            Some(Object { kind: Kind::Slider, end, slider: Some(slider), sounds, ..circle })
        } else if bits & 8 != 0 {
            let end = fields.number(5).map_or(time, |end| (end + self.later).max(time));
            said.sample(fields.get(6).unwrap_or_default());
            (said.time, said.ruled_at) = (end, end + 5.0);
            Some(Object { kind: Kind::Spinner, end, pos: MIDDLE, skip: 0, sounds: vec![said], ..circle })
        } else {
            None
        }
    }

    /// `…,path,slides,length,sounds,banks,banks of all`: the slider and what's heard at its ends.
    fn slider(&self, fields: &Fields, pos: Vec2, said: Said) -> Option<(Slider, Vec<Said>)> {
        let time = said.time;
        let slides = Some(fields.whole(6)).filter(|slides| *slides <= MOST_SLIDES)?.max(1) as u32;
        let length = fields.number(7).filter(|length| *length > 0.0 && *length <= 131_072.0);
        let written = Written::read(fields.get(5)?, pos, self.map.version)?;
        let path = written.path(length);

        let list = |at: usize| fields.get(at).filter(|text| !text.is_empty()).map(|text| text.split('|').collect::<Vec<_>>()).unwrap_or_default();
        let (which, banks) = (list(8), list(9));
        let mut sounds: Vec<Said> = (0..=slides as usize)
            .map(|n| {
                let mut said = said.clone();
                said.sample(banks.get(n).copied().unwrap_or_default());
                said.which = which.get(n).map_or(said.which, |which| which.trim().parse().unwrap_or(0));
                said
            })
            .collect();
        // there and back in no time isn't possible (some charts did it to be mean)
        let nowhere = path.length() <= 1e-7;
        if nowhere {
            sounds.drain(1..slides as usize);
        }
        let slides = if nowhere { 1 } else { slides };

        let beat = self.timing.beat(time);
        let speed = self.timing.speed(time);
        let faster = f64::from((100.0 / speed.sliders) as f32).clamp(10.0, 1000.0) / 100.0;
        let velocity = 100.0 * self.map.slider_settings().0 / (beat * faster);
        let end = time + f64::from(slides) * path.length() / velocity;
        let slide_ms = (end - time) / f64::from(slides);
        let ticks = self.ticks(time, slides, slide_ms, path.length(), velocity, beat, speed);
        for (n, said) in sounds.iter_mut().enumerate() {
            said.time = if n == slides as usize { end } else { time + n as f64 * slide_ms };
            said.ruled_at = time + n as f64 * (end - time) / f64::from(slides) + 5.0;
        }
        let all_along = Said { ruled_at: time + 6.0, ..said };
        Some((Slider { path, slides, slide_ms, ticks, sounds: all_along, last_written: written.last() }, sounds))
    }

    #[allow(clippy::too_many_arguments)]
    fn ticks(&self, time: f64, slides: u32, slide_ms: f64, length: f64, velocity: f64, beat: f64, speed: Speed) -> Vec<(f64, f64)> {
        let length = length.min(100_000.0);
        // before version 8 they were as far apart on fast sliders as on slow ones
        let spread = if self.map.version < 8 { 1.0 / speed.sliders } else { 1.0 };
        let apart = (velocity * beat / self.map.slider_settings().1 * spread).clamp(0.0, length);
        if !speed.ticks || apart == 0.0 {
            return Vec::new();
        }
        // none in the last 10 ms
        let until = length - velocity * 10.0;
        let far = std::iter::successors(Some(apart), |far| Some(far + apart));
        let parts: Vec<f64> = far.take_while(|far| *far < until).take(10_000).map(|far| far / length).collect();
        let on = |slide: u32, part: f64| {
            let gone = if slide % 2 == 1 { 1.0 - part } else { part };
            (time + f64::from(slide) * slide_ms + gone * slide_ms, part)
        };
        (0..slides)
            .flat_map(|slide| {
                let mut ticks: Vec<_> = parts.iter().map(|part| on(slide, *part)).collect();
                if slide % 2 == 1 {
                    ticks.reverse();
                }
                ticks
            })
            .collect()
    }
}

// ── numbers and stacks ──

/// Gives them their colours and numbers. Spinners go on with the combo, and what's after one begins another.
fn count(objects: &mut [Object]) {
    let (mut colour, mut number, mut begins) = (0, 0, true);
    for object in objects {
        let spinner = object.kind == Kind::Spinner;
        object.new_combo |= begins && !spinner;
        number += 1;
        if object.new_combo && !spinner {
            colour += object.skip + 1;
            number = 1;
        }
        (object.colour, object.number) = (colour, number);
        begins = spinner;
    }
}

fn close(a: Vec2, b: Vec2) -> bool {
    (a - b).length() < CLOSE
}

/// Objects at one place that come within `apart` of each other are moved, the earlier the further up.
fn stack(objects: &mut [Object], apart: f64) {
    for last in (1..objects.len()).rev() {
        if objects[last].stack != 0 || objects[last].kind == Kind::Spinner {
            continue;
        }
        let circle = objects[last].kind == Kind::Circle;
        // the one the next is put on
        let mut top = last;
        for n in (0..last).rev() {
            let (Object { stack, pos, time, .. }, under) = (&objects[top], &objects[n]);
            let (stack, pos, time) = (*stack, *pos, *time);
            if under.kind == Kind::Spinner {
                continue;
            }
            let gap = if circle { (time as i64 - under.end as i64) as f64 } else { time - under.time };
            if gap > apart {
                break;
            }
            let end = under.end_pos();
            if circle && under.kind == Kind::Slider && close(end, pos) {
                // circles at the end of a slider go down instead, and the slider stays where it is
                let down = stack - under.stack + 1;
                for circle in &mut objects[n + 1..=last] {
                    if close(end, circle.pos) {
                        circle.stack -= down;
                    }
                }
                break;
            }
            if close(if circle { under.pos } else { end }, pos) {
                objects[n].stack = stack + 1;
                top = n;
            }
        }
    }
}

/// How it was done before version 6 of the format, from the first object on.
fn stack_as_before(objects: &mut [Object], apart: f64) {
    for n in 0..objects.len() {
        let (before, after) = objects.split_at_mut(n + 1);
        let first = &mut before[n];
        if first.stack != 0 && first.kind != Kind::Slider {
            continue;
        }
        // where the path ends, however often it's gone along
        let end = first.slider.as_ref().map_or(first.pos, |slider| first.pos + slider.path.at(1.0));
        let mut since = first.end;
        let mut down = 0;
        for next in after {
            if next.time - apart > since {
                break;
            }
            if close(next.pos, first.pos) {
                first.stack += 1;
            } else if close(next.pos, end) {
                down += 1;
                next.stack -= down;
            } else {
                continue;
            }
            since = next.time;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEAD: &str = "osu file format v14\n[Difficulty]\nCircleSize:4\nOverallDifficulty:8\nApproachRate:9\n[TimingPoints]\n0,500\n[HitObjects]\n";

    fn with(objects: &str, mods: Mods) -> Chart {
        parse(&format!("{HEAD}{objects}"), mods).unwrap()
    }
    fn of(objects: &str) -> Chart {
        with(objects, Mods::NONE)
    }
    #[track_caller]
    fn near(point: Vec2, x: f32, y: f32) {
        assert!((point - Vec2::new(x, y)).length() < 0.01, "{point:?} isn't at {x}, {y}");
    }

    #[test]
    fn a_slider_there_and_back() {
        let chart = of("100,100,1000,2,2,L|300:100,2,280,0|8,0:0|2:3\n");
        let object = &chart.objects[0];
        let slider = object.slider.as_ref().unwrap();
        near(object.end_pos(), 100.0, 100.0);
        near(object.pos + object.ball(0.5), 380.0, 100.0);
        // 140 pixels to a beat
        assert_eq!((slider.slide_ms, object.end), (1000.0, 3000.0));
        assert_eq!(slider.ticks, [(1500.0, 0.5), (2500.0, 0.5)]);
        let heard: Vec<_> = object.sounds.iter().map(|said| (said.time, said.which, said.bank, said.addition_bank)).collect();
        assert_eq!(heard, [(1000.0, 0, 0, 0), (2000.0, 8, 2, 3), (3000.0, 2, 0, 0)]);
    }

    #[test]
    fn sliders_that_go_nowhere() {
        let object = &of("100,100,1000,2,0,L|100:100,5,0,1|2|3|4|5|6\n").objects[0];
        assert_eq!((object.end, object.slider.as_ref().unwrap().slides), (1000.0, 1));
        assert_eq!(object.sounds.iter().map(|said| said.which).collect::<Vec<_>>(), [1, 6]);
        assert!(of("100,100,1000,2,0,L|200:100,9001,100\n").objects.is_empty());
    }

    #[test]
    fn what_mods_make_of_it() {
        let objects = "100,100,1000,2,0,L|300:100,1,200\n400,50,3000,1,0\n";
        let hard = with(objects, Mods { hard_rock: true, ..Mods::NONE });
        assert_eq!(hard.preempt, 450.0);
        assert!((hard.scale - (1.0 - 0.7 * 0.04) / 2.0 * 1.00041).abs() < 1e-4);
        near(hard.objects[0].pos, 100.0, 284.0);
        near(hard.objects[0].end_pos(), 300.0, 284.0);
        near(hard.objects[1].pos, 400.0, 334.0);
        near(hard.frames.iter().find(|frame| frame.time == 3000.0).unwrap().pos, 400.0, 334.0);
        let mirror = with(objects, Mods { mirror: true, ..Mods::NONE });
        assert_eq!((mirror.preempt, mirror.fade_in), (600.0, 400.0));
        near(mirror.objects[0].pos, 412.0, 100.0);
        near(mirror.objects[0].end_pos(), 212.0, 100.0);
        assert_eq!(with(objects, Mods { easy: true, ..Mods::NONE }).preempt, 1260.0);
        // without an approach rate, the OD is it
        assert_eq!(parse("[Difficulty]\nOverallDifficulty:10\n", Mods::NONE).unwrap().preempt, 450.0);
    }

    #[test]
    fn colours_and_numbers() {
        let chart = of("10,10,0,1,0\n20,20,100,1,0\n30,30,200,5,0\n40,40,300,37,0\n256,192,400,12,0,800\n50,50,1000,1,0\n60,60,1100,1,0\n");
        let numbers: Vec<_> = chart.objects.iter().map(|o| (o.colour, o.number, o.new_combo)).collect();
        assert_eq!(numbers, [(1, 1, true), (1, 2, false), (2, 1, true), (5, 1, true), (5, 2, true), (6, 1, true), (6, 2, false)]);
        let text = "[Events]\n2,100,900\n[Colours]\nCombo2 : 10,20,300\nCombo1 : 1,2,3\nCombo9:1,1,1\nSliderBorder : 0,0,0\n[HitObjects]\n0,0,0,1,0\n0,0,950,1,0\n";
        let chart = parse(text, Mods::NONE).unwrap();
        assert_eq!((chart.colours, chart.slider_border, chart.slider_track), (vec![[10, 20, 255], [1, 2, 3]], Some([0; 3]), None));
        assert!(chart.objects[1].new_combo, "after a break");
        assert!(parse("[General]\nMode: 3\n", Mods::NONE).is_none());
    }

    #[test]
    fn stacks() {
        let circles = "100,100,0,1,0\n100,100,100,1,0\n100,100,200,1,0\n300,300,5000,1,0\n";
        let stacks = |chart: Chart| chart.objects.iter().map(|object| object.stack).collect::<Vec<_>>();
        let chart = of(circles);
        near(chart.objects[0].stacked(1.0), 87.2, 87.2);
        assert_eq!(stacks(chart), [2, 1, 0, 0]);
        assert_eq!(stacks(parse(&format!("osu file format v5\n[HitObjects]\n{circles}"), Mods::NONE).unwrap()), [2, 1, 0, 0]);
        // at the end of a slider they go down
        assert_eq!(stacks(of("100,100,0,2,0,L|240:100,1,140\n240,100,600,1,0\n240,100,700,1,0\n")), [0, -1, -2]);
    }

    #[test]
    fn spins() {
        let spinner = &of("256,192,6000,12,0,8000\n").objects[0];
        // at OD 8 195 a minute, and 410 with all that give points
        assert_eq!((spinner.spins, spinner.bonus_spins), (6, 5));
    }
}
