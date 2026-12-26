//! The text of `.osu` and `.osb` files, for everything that reads something in them: line by line, or
//! taken apart into what a chart is made of. What's broken in a file is left out, the rest still counts.

use std::collections::HashMap;
use std::str::FromStr;

/// The number in "osu file format v14". Files without one are read as if they were new.
pub fn version(text: &str) -> i32 {
    let first = text.trim_start_matches('\u{feff}').lines().next().unwrap_or_default();
    first.trim().strip_prefix("osu file format v").and_then(|number| number.trim().parse().ok()).unwrap_or(14)
}

/// Every line that says something, with the section it's in ("" before the first). The spaces it
/// begins with stay: a storyboard's commands have a meaning by them.
pub fn lines(text: &str) -> impl Iterator<Item = (&str, &str)> {
    let mut section = "";
    text.trim_start_matches('\u{feff}').lines().filter_map(move |line| {
        let line = line.trim_end();
        let bare = line.trim_start();
        if bare.is_empty() || bare.starts_with("//") {
            return None;
        }
        if let Some(name) = bare.strip_prefix('[').and_then(|rest| rest.strip_suffix(']')) {
            section = name;
            return None;
        }
        Some((section, line))
    })
}

/// The lines about pictures, videos and sounds. All of an `.osb` is about them, with or without a
/// heading, except its variables.
pub fn events(text: &str, storyboard: bool) -> impl Iterator<Item = &str> {
    lines(text).filter(move |(section, _)| *section == "Events" || (storyboard && *section != "Variables")).map(|(_, line)| line)
}

/// "Key: value"
pub fn pair(line: &str) -> Option<(&str, &str)> {
    line.split_once(':').map(|(key, value)| (key.trim(), value.trim()))
}

/// What the song and the difficulty are called, and who made them.
pub fn metadata(text: &str) -> HashMap<&str, &str> {
    lines(text).filter(|(section, _)| *section == "Metadata").filter_map(|(_, line)| pair(line)).collect()
}

/// A number that can be reckoned with.
pub fn number(field: Option<&str>) -> Option<f64> {
    field?.trim().parse().ok().filter(|n: &f64| n.is_finite())
}

/// A whole number, 0 if it isn't any. Some editors wrote decimals where osu! doesn't.
pub fn whole(field: &str) -> i64 {
    field.trim().parse().unwrap_or_else(|_| number(Some(field)).unwrap_or(0.0) as i64)
}

/// What an approach rate or the like means, from what it means at 0, 5 and 10.
pub fn from_difficulty(difficulty: f64, [zero, five, ten]: [f64; 3]) -> f64 {
    let step = if difficulty > 5.0 { ten - five } else { five - zero };
    five + step * (difficulty - 5.0) / 5.0
}

/// The parts of a line between its commas.
pub struct Fields<'a>(Vec<&'a str>);

impl<'a> Fields<'a> {
    pub fn of(line: &'a str) -> Self {
        Self(line.split(',').map(str::trim).collect())
    }
    pub fn get(&self, at: usize) -> Option<&'a str> {
        self.0.get(at).copied()
    }
    pub fn number(&self, at: usize) -> Option<f64> {
        number(self.get(at))
    }
    pub fn whole(&self, at: usize) -> i64 {
        self.get(at).map_or(0, whole)
    }
}

/// A line of the timing: a red one gives the beat, a green one goes with it.
#[derive(Clone, Copy, Debug)]
pub struct Control {
    pub time: f64,
    /// ms to a beat. Green lines have the slider speed instead, as -100 / speed, and "not a number" if
    /// sliders are to have no ticks.
    pub beat: f64,
    pub meter: u32,
    pub red: bool,
    pub kiai: bool,
    /// the first bar of a red line isn't drawn
    pub no_first_bar: bool,
    /// which hitsounds: normal 1, soft 2, drum 3. None if the line doesn't say.
    pub bank: Option<i64>,
    pub index: i64,
    pub volume: Option<i64>,
}

impl Control {
    fn read(line: &str) -> Option<Self> {
        let fields = Fields::of(line);
        let effects = fields.whole(7);
        Some(Self {
            time: fields.number(0)?,
            beat: fields.get(1)?.parse().ok().filter(|beat: &f64| !beat.is_infinite())?,
            meter: match fields.whole(2) {
                1.. => fields.whole(2) as u32,
                _ => 4,
            },
            red: fields.get(6).is_none_or(|red| red.starts_with('1')),
            kiai: effects & 1 != 0,
            no_first_bar: effects & 8 != 0,
            bank: fields.get(3).map(whole),
            index: fields.whole(4),
            volume: fields.get(5).map(whole),
        })
    }
}

/// A chart's file, taken apart. What the lines of its objects mean is up to each mode.
pub struct Beatmap<'a> {
    pub version: i32,
    /// "Key: value" of [General] and [Difficulty]
    settings: HashMap<&'a str, &'a str>,
    /// the same of [Colours], in their order
    pub colours: Vec<(&'a str, &'a str)>,
    pub events: Vec<&'a str>,
    pub controls: Vec<Control>,
    pub objects: Vec<&'a str>,
}

impl<'a> Beatmap<'a> {
    pub fn read(text: &'a str) -> Self {
        let mut map = Self { version: version(text), settings: HashMap::new(), colours: Vec::new(), events: Vec::new(), controls: Vec::new(), objects: Vec::new() };
        for (section, line) in lines(text) {
            match section {
                "General" | "Difficulty" => map.settings.extend(pair(line)),
                "Colours" => map.colours.extend(pair(line)),
                "Events" => map.events.push(line),
                "TimingPoints" => map.controls.extend(Control::read(line)),
                "HitObjects" => map.objects.push(line),
                _ => {}
            }
        }
        // of those at one time, the later line counts
        map.controls.sort_by(|a, b| a.time.total_cmp(&b.time));
        map
    }

    pub fn setting<T: FromStr>(&self, key: &str) -> Option<T> {
        self.settings.get(key)?.parse().ok()
    }
    /// Charts from before version 5 were made for a song that began earlier, by this many ms.
    pub fn later(&self) -> f64 {
        if self.version < 5 { 24.0 } else { 0.0 }
    }
    /// 0 osu!, 1 osu!taiko, 2 osu!catch, 3 osu!mania
    pub fn mode(&self) -> u8 {
        self.setting("Mode").unwrap_or(0).min(3)
    }
    /// How fast sliders are, in hundreds of pixels to a beat, and how many ticks they have to one.
    pub fn slider_settings(&self) -> (f64, f64) {
        let speed: f64 = self.setting("SliderMultiplier").unwrap_or(1.4);
        let ticks: f64 = self.setting("SliderTickRate").unwrap_or(1.0);
        (speed.clamp(0.4, 3.6), ticks.clamp(0.5, 8.0))
    }
    /// From when to when there's nothing to play.
    pub fn breaks(&self) -> impl Iterator<Item = (f64, f64)> + '_ {
        let fields = self.events.iter().map(|line| Fields::of(line));
        fields.filter(|event| matches!(event.get(0), Some("2" | "Break"))).filter_map(|event| Some((event.number(1)?, event.number(2)?)))
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Beat {
    pub time: f64,
    pub length: f64,
    pub meter: u32,
    pub no_first_bar: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct Speed {
    pub time: f64,
    /// how much faster sliders are
    pub sliders: f64,
    /// how much faster everything comes, where it does
    pub scroll: f64,
    pub kiai: bool,
    /// sliders have ticks
    pub ticks: bool,
}

/// The timing as lazer has it. Of the lines at one time the first red one is the beat, and the last
/// green one the speed, or if there's none the red one.
pub struct Timing {
    pub beats: Vec<Beat>,
    pub speeds: Vec<Speed>,
}

/// The last of them that's not after `time`.
pub fn at<T: Copy>(points: &[T], time: f64, when: impl Fn(&T) -> f64) -> Option<T> {
    points[..points.partition_point(|point| when(point) <= time)].last().copied()
}

impl Timing {
    /// `later` is added to every time.
    pub fn of(map: &Beatmap, later: f64) -> Self {
        let mut timing = Self { beats: Vec::new(), speeds: Vec::new() };
        for together in map.controls.chunk_by(|a, b| a.time == b.time) {
            let time = together[0].time + later;
            let red = together.iter().find(|line| line.red && !line.beat.is_nan());
            if let Some(red) = red {
                timing.beats.push(Beat { time, length: red.beat.clamp(6.0, 60_000.0), meter: red.meter, no_first_bar: red.no_first_bar });
            }
            if let Some(line) = together.iter().rfind(|line| !line.red).or(red) {
                let speed = if line.beat < 0.0 { 100.0 / -line.beat } else { 1.0 };
                timing.speeds.push(Speed { time, sliders: speed.clamp(0.1, 10.0), scroll: speed.clamp(0.01, 10.0), kiai: line.kiai, ticks: !line.beat.is_nan() });
            }
        }
        timing
    }

    /// ms to a beat. What comes before the first beat goes by that one.
    pub fn beat(&self, time: f64) -> f64 {
        at(&self.beats, time, |beat| beat.time).or(self.beats.first().copied()).map_or(1000.0, |beat| beat.length)
    }
    pub fn speed(&self, time: f64) -> Speed {
        at(&self.speeds, time, |speed| speed.time).unwrap_or(Speed { time, sliders: 1.0, scroll: 1.0, kiai: false, ticks: true })
    }
}

/// What a chart says an object sounds like. What that is in the end is found out in hitsounds.rs.
#[derive(Clone, Debug, Default)]
pub struct Said {
    /// when it's heard
    pub time: f64,
    /// what the object leaves open is up to the timing at this time
    pub ruled_at: f64,
    /// 1 the normal sound, and in addition 2 whistle, 4 finish, 8 clap
    pub which: i64,
    /// 0 is up to the timing
    pub bank: i64,
    /// the bank of the additions, 0 for the same
    pub addition_bank: i64,
    pub index: i64,
    pub volume: i64,
    /// a sound of its own instead of the normal one
    pub file: Option<String>,
}

pub const WHISTLE: i64 = 2;
pub const FINISH: i64 = 4;
pub const CLAP: i64 = 8;

impl Said {
    /// "bank:bank of the additions"
    pub fn banks(&mut self, text: &str) {
        let mut banks = text.split(':').map(whole);
        self.bank = banks.next().unwrap_or(0);
        self.addition_bank = banks.next().unwrap_or(0);
    }
    /// "bank:bank of the additions:index:volume:file", as far as it goes
    pub fn sample(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        self.banks(text);
        let mut rest = text.split(':').skip(2);
        self.index = rest.next().map_or(self.index, whole);
        self.volume = rest.next().map_or(self.volume, |volume| whole(volume).max(0));
        self.file = rest.next().map(str::trim).filter(|name| !name.is_empty()).map(str::to_string);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_know_their_section() {
        let text = "\u{feff}osu file format v9\r\n\r\n[General]\r\nMode: 3 \r\n// a note\r\n[Events]\r\n  F,0,1\r\n";
        assert_eq!(version(text), 9);
        assert_eq!(lines(text).collect::<Vec<_>>(), [("", "osu file format v9"), ("General", "Mode: 3"), ("Events", "  F,0,1")]);
        assert_eq!(version("[General]"), 14);
    }

    #[test]
    fn a_storyboard_is_all_events() {
        let osb = "Sprite,a\n[Variables]\n$a=1\n[Events]\nSprite,b\n";
        assert_eq!(events(osb, true).collect::<Vec<_>>(), ["Sprite,a", "Sprite,b"]);
        assert_eq!(events(osb, false).collect::<Vec<_>>(), ["Sprite,b"]);
    }

    #[test]
    fn numbers_as_people_write_them() {
        assert_eq!([whole(" 12 "), whole("12.7"), whole("-3"), whole("x"), whole("")], [12, 12, -3, 0, 0]);
        assert_eq!([number(Some("1.5")), number(Some("inf")), number(None)], [Some(1.5), None, None]);
        assert_eq!(pair("Title : a: b "), Some(("Title", "a: b")));
    }

    #[test]
    fn a_map_taken_apart() {
        let map = Beatmap::read("osu file format v5\n[General]\nMode: 2\n[Difficulty]\nSliderMultiplier:9\n[Colours]\nCombo2 : 1,2,3\n[Events]\n2,100,900\nBreak, 5000 ,6000\n0,0,\"bg.jpg\"\n[HitObjects]\n1,2,3,1,0\n");
        assert_eq!((map.version, map.mode(), map.slider_settings()), (5, 2, (3.6, 1.0)));
        assert_eq!(map.breaks().collect::<Vec<_>>(), [(100.0, 900.0), (5000.0, 6000.0)]);
        assert_eq!((map.colours, map.objects), (vec![("Combo2", "1,2,3")], vec!["1,2,3,1,0"]));
    }

    #[test]
    fn the_green_line_counts_wherever_it_is() {
        let map = Beatmap::read("[TimingPoints]\n1000,-50,4,2,0,40,0,1\n1000,250,3,1,0,100,1,8\n0,500\n2000,NaN,4,1,0,100,0,0\n2500,NaN,4,1,0,100,1,0\nbroken,1\n");
        let timing = Timing::of(&map, 24.0);
        assert_eq!(timing.beats.iter().map(|beat| (beat.time, beat.length, beat.meter, beat.no_first_bar)).collect::<Vec<_>>(), [(24.0, 500.0, 4, false), (1024.0, 250.0, 3, true)]);
        assert_eq!((timing.beat(-5.0), timing.beat(1023.0), timing.beat(1024.0)), (500.0, 500.0, 250.0));
        let speeds: Vec<_> = [0.0, 100.0, 1500.0, 2100.0].map(|time| timing.speed(time)).iter().map(|speed| (speed.sliders, speed.kiai, speed.ticks)).collect();
        assert_eq!(speeds, [(1.0, false, true), (1.0, false, true), (2.0, true, true), (1.0, false, false)]);
        assert_eq!((map.controls[1].bank, map.controls[0].volume, map.controls[0].red), (Some(2), None, true));
    }

    #[test]
    fn difficulties_between_the_three() {
        let ar = [1800.0, 1200.0, 450.0];
        assert_eq!([0.0, 2.5, 5.0, 9.0, 11.0].map(|value| from_difficulty(value, ar)), [1800.0, 1500.0, 1200.0, 600.0, 300.0]);
    }

    #[test]
    fn what_an_object_says_it_sounds_like() {
        let mut said = Said::default();
        said.sample("2:3:4:-5:kick.wav");
        assert_eq!((said.bank, said.addition_bank, said.index, said.volume, said.file.as_deref()), (2, 3, 4, 0, Some("kick.wav")));
        said.sample("1:0");
        assert_eq!((said.bank, said.addition_bank, said.index, said.file), (1, 0, 4, None));
    }
}
