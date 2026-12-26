//! What a chart sounds like when it's played without a miss, the way lazer does it (MIT, ppy Pty Ltd).
//!
//! An object says which sounds it has, from which bank, and how loud, or leaves that to the timing. They're
//! looked for in the chart's own files if it wants that, by names like "soft-hitclap2", and otherwise in
//! the skin. The skin is the window's business, so what's from there only has a name here:
//!
//! - `soft-hitclap`
//! - `taiko:<what>:soft-hitclap:<argon's bank>`, see `Drum`
//! - `catch:banana:<number>`, as each one sounds higher than the one before

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;

use crate::beatmap::{at, events, number, whole, Beatmap, Fields, Said, CLAP, FINISH, WHISTLE};
use crate::catch::{self, Kind as Fruit};
use crate::error::{Error, Result};
use crate::mods::Mods;
use crate::osu::{self, Kind, FREE_SPINS};
use crate::paths::Files;
use crate::set_files::SetFiles;
use crate::taiko::{self, LEFT_CENTRE, LEFT_RIM, RIGHT_CENTRE, RIGHT_RIM};

const NORMAL: i64 = 1;
/// In the order they're played.
const ADDITIONS: [(i64, &str); 3] = [(FINISH, "hitfinish"), (WHISTLE, "hitwhistle"), (CLAP, "hitclap")];
/// However quiet a chart wants it.
const QUIETEST: i64 = 5;

#[derive(Clone, Debug, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Sample {
    /// one of the set's files, by its key
    File(String),
    Skin(String),
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sounds {
    pub samples: Vec<Sample>,
    /// `time, which sample, volume` for each, one after the other
    pub events: Vec<i32>,
    /// Those that go on: `start, end, which sample, volume, speed at first, speed in the end, from when`
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub loops: Vec<f64>,
}

type Heard = (i32, Sample, i64);

struct Loop {
    start: f64,
    end: f64,
    sample: Sample,
    volume: i64,
    /// it gets faster from the start until this time
    speeds: [f64; 2],
    until: f64,
}

/// What the timing says for whatever an object leaves open.
#[derive(Clone, Copy)]
struct Rule {
    time: f64,
    bank: &'static str,
    index: i64,
    volume: i64,
}

/// 0 leaves it open, and what's unknown is normal.
fn bank(number: i64) -> Option<&'static str> {
    match number {
        0 => None,
        2 => Some("soft"),
        3 => Some("drum"),
        _ => Some("normal"),
    }
}

/// How an object sounds after all.
#[derive(Clone, Copy)]
struct Settled {
    bank: &'static str,
    additions: &'static str,
    index: i64,
    volume: i64,
}

struct Chart<'a> {
    rules: Vec<Rule>,
    files: &'a SetFiles,
    heard: Vec<Heard>,
    loops: Vec<Loop>,
}

pub fn for_map(conn: &Connection, files: &Files, id: &str) -> Result<Sounds> {
    const FIND: &str = "SELECT maps.hash, sets.sounds FROM maps JOIN sets ON sets.id = maps.set_id WHERE maps.id = ?";
    let found: Option<(Option<String>, String)> = conn.query_row(FIND, [id], |row| row.try_into()).optional()?;
    let (key, sounds) = found.ok_or_else(|| Error::known("chart-missing", "The library doesn't have this difficulty any more."))?;
    let osu = crate::charts::read(files, &key.unwrap_or_default())?;
    let set = SetFiles::stored(&sounds);
    let osb = set.storyboard().and_then(|key| files.read(key));
    Ok(resolve(&osu, osb.map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).as_deref(), &set))
}

/// A chart's sounds, with those of its storyboard.
pub fn resolve(text: &str, osb: Option<&str>, files: &SetFiles) -> Sounds {
    let map = Beatmap::read(text);
    let mut chart = Chart { rules: rules(&map), files, heard: Vec::new(), loops: Vec::new() };
    match map.mode() {
        0 => osu::from(&map, Mods::NONE).iter().flat_map(|osu| &osu.objects).for_each(|object| chart.osu(object)),
        1 => taiko::from(&map, Mods::NONE).iter().for_each(|taiko| chart.drum(taiko)),
        2 => catch::from(&map, Mods::NONE).iter().flat_map(|catch| &catch.objects).for_each(|object| chart.catch(object)),
        _ => map.objects.iter().filter_map(|line| note(line)).for_each(|said| chart.play(&said, false)),
    }
    let boards = map.events.iter().copied().chain(osb.into_iter().flat_map(|osb| events(osb, true)));
    let samples: Vec<Heard> = boards.filter_map(|line| storyboard(line, files)).collect();
    chart.heard.extend(samples);
    chart.done()
}

fn rules(map: &Beatmap) -> Vec<Rule> {
    let names = ["normal", "soft", "drum"];
    let usual = map.setting::<String>("SampleSet").and_then(|name| names.into_iter().find(|known| known.eq_ignore_ascii_case(&name)));
    let volume = map.setting("SampleVolume").unwrap_or(100);
    // the oldest charts are that much later, see osu.rs
    let later = if map.version < 5 && map.mode() % 2 == 0 { 24.0 } else { 0.0 };
    let rule = |line: &crate::beatmap::Control| Rule {
        time: line.time + later,
        bank: line.bank.map_or(usual, bank).unwrap_or("normal"),
        index: line.index,
        volume: line.volume.unwrap_or(volume),
    };
    map.controls.iter().map(rule).collect()
}

/// osu!mania's `x,y,time,type,sound,sample`, or `end:sample` for long notes: those sound when they begin,
/// as the timing says when they end.
fn note(line: &str) -> Option<Said> {
    let fields = Fields::of(line);
    let time = fields.number(2)?;
    let (mut end, mut sample) = (None, fields.get(5).unwrap_or_default());
    fields.get(3)?;
    if fields.whole(3) & 128 != 0 {
        let (first, rest) = sample.split_once(':').unwrap_or((sample, ""));
        (end, sample) = (number(Some(first)), rest);
    }
    let mut said = Said { time, ruled_at: end.unwrap_or(time).max(time) + 5.0, which: fields.whole(4), ..Said::default() };
    said.sample(sample);
    Some(said)
}

impl Chart<'_> {
    fn rule(&self, time: f64) -> Rule {
        let first = self.rules.first().copied();
        at(&self.rules, time, |rule| rule.time).or(first).unwrap_or(Rule { time, bank: "normal", index: 0, volume: 100 })
    }
    fn settle(&self, said: &Said) -> Settled {
        let rule = self.rule(said.ruled_at);
        let own = bank(said.bank).unwrap_or(rule.bank);
        let pick = |own: i64, rules: i64| if own > 0 { own } else { rules };
        Settled {
            bank: own,
            additions: bank(said.addition_bank).unwrap_or(own),
            index: pick(said.index, rule.index),
            volume: pick(said.volume, rule.volume),
        }
    }

    /// One of the chart's own files: index 0 is for none, 1 for those without a number, and with a
    /// higher one it's either that number or the name alone.
    fn own(&self, before: &str, bank: &str, name: &str, index: i64) -> Option<Sample> {
        let files = self.files;
        let found = match index {
            ..1 => None,
            1 => files.sound(&format!("{before}{bank}-{name}")).or_else(|| files.sound(&format!("{before}{name}"))).or_else(|| files.sound(name)),
            _ => files.sound(&format!("{before}{bank}-{name}{index}")).or_else(|| files.sound(name)),
        };
        found.map(|key| Sample::File(key.to_string()))
    }
    fn find(&self, bank: &str, name: &str, index: i64) -> Sample {
        self.own("", bank, name, index).unwrap_or_else(|| Sample::Skin(format!("{bank}-{name}")))
    }
    fn hear(&mut self, time: f64, sample: Sample, volume: i64) {
        self.heard.push((time as i32, sample, volume.max(QUIETEST)));
    }

    /// The normal sound, or its own file, and the additions. An object that only has additions gets the
    /// normal sound with them, except in osu!mania (`layered`).
    fn play(&mut self, said: &Said, layered: bool) {
        let settled = self.settle(said);
        if let Some(name) = &said.file {
            // nothing is heard if it isn't there
            if let Some(key) = self.files.named_sound(name) {
                self.hear(said.time, Sample::File(key.to_string()), settled.volume);
            }
        } else if layered || said.which == 0 || said.which & NORMAL != 0 {
            self.hear(said.time, self.find(settled.bank, "hitnormal", settled.index), settled.volume);
        }
        for (_, name) in ADDITIONS.into_iter().filter(|(bit, _)| said.which & bit != 0) {
            self.hear(said.time, self.find(settled.additions, name, settled.index), settled.volume);
        }
    }

    fn osu(&mut self, object: &osu::Object) {
        object.sounds.iter().for_each(|said| self.play(said, true));
        if let Some(slider) = &object.slider {
            let Settled { bank, additions, index, volume } = self.settle(&slider.sounds);
            for (time, _) in &slider.ticks {
                self.hear(*time, self.find(bank, "slidertick", index), volume);
            }
            let whistles = slider.sounds.which & WHISTLE != 0;
            let slides = [(true, bank, "sliderslide"), (whistles, additions, "sliderwhistle")];
            for (_, bank, name) in slides.into_iter().filter(|(on, ..)| *on && object.end > object.time) {
                let sample = self.find(bank, name, index);
                self.loops.push(Loop { start: object.time, end: object.end, sample, volume: volume.max(QUIETEST), speeds: [1.0; 2], until: object.time });
            }
        }
        if object.kind == Kind::Spinner && object.spins > 0 && object.end > object.time {
            self.spin(object);
        }
    }

    /// A spinner sounds higher the more of it is done, and there's a sound for every spin that gives points.
    fn spin(&mut self, spinner: &osu::Object) {
        /// what autoplay takes for a spin
        const SPIN: f64 = std::f64::consts::TAU / 0.05;
        // in the sound's own speed, 44100
        let [slowest, more, fastest] = [20_000.0 / 44_100.0, 40_000.0 / 44_100.0, 100_000.0 / 44_100.0];
        let said = &spinner.sounds[0];
        let Settled { bank, additions, index, volume } = self.settle(said);
        let needed = f64::from(spinner.spins);
        let until = (spinner.time + (fastest - slowest) / more * needed * SPIN).min(spinner.end);
        let in_the_end = (slowest + (until - spinner.time) / SPIN / needed * more).min(fastest);
        let sample = self.find(bank, "spinnerspin", index);
        self.loops.push(Loop { start: spinner.time, end: spinner.end, sample, volume: volume.max(QUIETEST), speeds: [slowest, in_the_end], until });

        let bank = if said.which & (WHISTLE | FINISH | CLAP) == 0 { bank } else { additions };
        let bonus = self.find(bank, "spinnerbonus", index);
        let most = match (self.own("", bank, "spinnerbonus-max", index), &bonus) {
            (Some(own), _) => own,
            (None, Sample::File(_)) => bonus.clone(),
            _ => Sample::Skin(format!("{bank}-spinnerbonus-max")),
        };
        for n in 1.. {
            let time = spinner.time + f64::from(spinner.spins + FREE_SPINS + n) * SPIN;
            if time > spinner.end {
                break;
            }
            self.hear(time, if n <= spinner.bonus_spins { bonus.clone() } else { most.clone() }, volume);
        }
    }

    fn catch(&mut self, object: &catch::Object) {
        let Some(said) = &object.sounds else { return };
        let Settled { bank, additions, index, volume } = self.settle(said);
        match object.kind {
            Fruit::Fruit => self.play(said, true),
            // the slider's sounds, but all of them ticks
            Fruit::Droplet => {
                let more = ADDITIONS.iter().filter(|(bit, _)| said.which & bit != 0).map(|_| additions);
                for bank in [bank].into_iter().chain(more) {
                    self.hear(object.time, self.find(bank, "slidertick", index), volume);
                }
            }
            Fruit::Banana => self.hear(object.time, Sample::Skin(format!("catch:banana:{}", object.banana)), volume),
            Fruit::TinyDroplet => {}
        }
    }

    // ── the drum ──

    /// osu!taiko's notes make no sound. The drum does, whenever it's hit, with what the note has.
    fn drum(&mut self, chart: &taiko::Chart) {
        let flourishes = flourishes(chart);
        // what was hit last, when, and where its sounds begin
        let mut last: Option<(u8, f64, usize)> = None;
        for press in &chart.presses {
            for part in [LEFT_CENTRE, RIGHT_CENTRE, LEFT_RIM, RIGHT_RIM].into_iter().filter(|part| press.drum & part != 0) {
                let rim = part & (LEFT_RIM | RIGHT_RIM) != 0;
                let other_hand = if rim { LEFT_RIM + RIGHT_RIM - part } else { LEFT_CENTRE + RIGHT_CENTRE - part };
                let before = last.filter(|(part, time, _)| *part == other_hand && (0.0..=taiko::TOGETHER).contains(&(press.time - time)));
                if let Some((.., sounds)) = before {
                    // both hands are one hit, and the first one isn't heard any more
                    self.heard.truncate(sounds);
                }
                last = Some((part, press.time, self.heard.len()));

                let said = &chart.objects[press.object].sounds;
                let strong = before.is_some();
                let hit = if rim { "hitclap" } else { "hitnormal" };
                let own = self.beat(press.time, said, hit, if strong { Drum::Strong } else { Drum::Hit });
                if strong {
                    self.beat(press.time, said, if rim { "hitwhistle" } else { "hitfinish" }, if own { Drum::WithOwn } else { Drum::With });
                    if rim && !own && flourishes.contains(&press.object) {
                        self.beat(press.time, said, "hitflourish", Drum::Flourish);
                    }
                }
            }
        }
    }

    /// One sound of the drum. True if it's the chart's own.
    fn beat(&mut self, time: f64, said: &Said, name: &str, what: Drum) -> bool {
        let settled = self.settle(said);
        let (bank, index) = if name != "hitnormal" && said.which & (WHISTLE | FINISH | CLAP) != 0 {
            (settled.additions, settled.index)
        } else if said.file.is_some() {
            // its own file is for the other modes; here it only means that the chart has some
            ("normal", 1)
        } else {
            (settled.bank, settled.index)
        };
        let own = if what == Drum::Flourish { None } else { self.own("taiko-", bank, name, index) };
        let is_own = own.is_some();
        let sample = own.unwrap_or_else(|| Sample::Skin(format!("taiko:{}:{bank}-{name}:{}", what.name(), what.argon(settled.volume))));
        self.hear(time, sample, settled.volume);
        is_own
    }

    fn done(mut self) -> Sounds {
        self.heard.sort_by_key(|(time, ..)| *time);
        self.loops.sort_by(|a, b| a.start.total_cmp(&b.start));
        let mut sounds = Sounds::default();
        let mut known: HashMap<Sample, usize> = HashMap::new();
        let mut number = |sample: Sample| {
            *known.entry(sample).or_insert_with_key(|sample| {
                sounds.samples.push(sample.clone());
                sounds.samples.len() - 1
            })
        };
        for (time, sample, volume) in self.heard {
            sounds.events.extend([time, number(sample) as i32, volume.clamp(0, 100) as i32]);
        }
        for Loop { start, end, sample, volume, speeds: [first, last], until } in self.loops {
            sounds.loops.extend([start, end, number(sample) as f64, volume.clamp(0, 100) as f64, first, last, until]);
        }
        sounds
    }
}

/// What a sound of the drum is for.
#[derive(Clone, Copy, PartialEq)]
enum Drum {
    Hit,
    Strong,
    /// the second sound of a strong hit; with one of the chart's own before it, argon isn't special about it
    With,
    WithOwn,
    /// argon's, for some of the strong rim hits
    Flourish,
}

impl Drum {
    fn name(self) -> char {
        match self {
            Drum::Hit | Drum::Strong => 'b',
            Drum::With => 's',
            Drum::WithOwn => 'S',
            Drum::Flourish => 'f',
        }
    }
    /// argon has a bank for strong hits, and for the others it goes by how loud they are.
    fn argon(self, volume: i64) -> &'static str {
        match (self, volume) {
            (Drum::Strong | Drum::Flourish, _) => "strong",
            (_, 90..) => "drum",
            (_, 60..) => "normal",
            _ => "soft",
        }
    }
}

/// Which strong rim hits get argon's flourish: they're 2 seconds apart, counted from the last one that's in
/// sight when they're hit.
fn flourishes(chart: &taiko::Chart) -> HashSet<usize> {
    /// how long something is in sight on a 16:9 screen, at a speed of 1
    const IN_SIGHT: f64 = (16.0 / 9.0 * 480.0 - 160.0) / 100.0 * 1000.0 / 1.4;
    let strong = |object: &taiko::Object| object.kind == taiko::Kind::Rim && object.strong;
    let hits: Vec<(usize, f64)> = chart.objects.iter().enumerate().filter(|(_, object)| strong(object)).map(|(n, object)| (n, object.time)).collect();
    let mut chosen = HashSet::new();
    for (n, (object, time)) in hits.iter().enumerate() {
        let speed = at(&chart.scroll, *time, |(time, _)| *time).or(chart.scroll.first().copied()).map_or(1.4, |(_, speed)| speed);
        let in_sight = hits[n..].iter().take_while(|(_, later)| *later <= time + IN_SIGHT / speed);
        let mut last = f64::INFINITY;
        for (_, later) in in_sight.collect::<Vec<_>>().into_iter().rev() {
            if last - later >= 2000.0 {
                last = *later;
            }
        }
        // (two at one time are as good as one)
        if last == *time {
            chosen.insert(*object);
        }
    }
    chosen
}

/// `Sample,time,layer,"file",volume`. Those for failing (1) aren't heard, as nobody fails here.
fn storyboard(line: &str, files: &SetFiles) -> Option<Heard> {
    // what's indented belongs to a picture
    if line.starts_with([' ', '_']) {
        return None;
    }
    let fields = Fields::of(line);
    if !matches!(fields.get(0)?, "Sample" | "5") || matches!(fields.get(2), Some("1" | "Fail")) {
        return None;
    }
    let key = files.named_sound(fields.get(3)?)?;
    Some((fields.number(1)? as i32, Sample::File(key.to_string()), fields.get(4).map_or(100, whole)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What's heard in a chart of a mode, one to a line: `time sample volume`. Files are "own".
    fn sounds(mode: u8, rest: &str, files: &[&str]) -> (Sounds, Vec<String>) {
        let files = SetFiles::new(files.iter().map(|name| (name.to_string(), format!("own {name}"))));
        let text = format!("osu file format v14\n[General]\nMode: {mode}\nSampleSet: Soft\n[Difficulty]\nCircleSize:4\nOverallDifficulty:5\n[TimingPoints]\n{rest}");
        let sounds = resolve(&text, Some("[Events]\nSample,120,2,\"pass.wav\"\n"), &files);
        let lines = sounds.events.chunks(3).map(|event| format!("{} {} {}", event[0], name(&sounds, event[1] as usize), event[2])).collect();
        (sounds, lines)
    }
    fn name(sounds: &Sounds, at: usize) -> &str {
        match &sounds.samples[at] {
            Sample::File(name) | Sample::Skin(name) => name,
        }
    }
    #[track_caller]
    fn check(mode: u8, rest: &str, files: &[&str], wanted: &[&str]) {
        assert_eq!(sounds(mode, rest, files).1, wanted);
    }

    #[test]
    fn banks_and_additions() {
        check(
            3,
            "0,500,4,2,0,70,1,0\n995,-100,4,3,0,40,0,0\n[HitObjects]\n64,192,100,1,0,0:0:0:0:\n64,192,200,1,10,0:0:0:0:\n64,192,300,1,9,1:0:0:0:\n64,192,400,1,8,2:3:0:90:\n64,192,990,1,0\n",
            &[],
            &[
                "100 soft-hitnormal 70",
                // not the normal one, as it doesn't ask for it
                "200 soft-hitwhistle 70",
                "200 soft-hitclap 70",
                "300 normal-hitnormal 70",
                "300 normal-hitclap 70",
                "400 drum-hitclap 90",
                // the line 5 ms later is the one
                "990 drum-hitnormal 40",
            ],
        );
        check(3, "0,500\n[HitObjects]\n64,192,100,1,0\n", &[], &["100 soft-hitnormal 100"]);
        check(3, "[HitObjects]\n64,192,100,1,0\n", &[], &["100 normal-hitnormal 100"]);
        // a long note goes by its end
        check(
            3,
            "0,500,4,1,0,100,1,0\n1000,-100,4,2,0,3,0,0\n[HitObjects]\n64,192,100,128,3,1200:0:0:0:0:\n64,192,1300,128,0,1500:3:0:0:55:hold.wav\n",
            &["hold.wav"],
            &["100 soft-hitnormal 5", "100 soft-hitwhistle 5", "1300 own hold.wav 55"],
        );
    }

    #[test]
    fn the_charts_own_files() {
        check(
            3,
            "0,500,4,1,2,100,1,0\n[HitObjects]\n64,192,100,1,0\n64,192,200,1,9,0:0:3:0:\n64,192,300,1,9,0:0:1:0:\n64,192,400,1,2,0:0:0:0:Kick.WAV\n64,192,500,1,0,0:0:0:0:gone.wav\n64,192,600,1,0,0:0:0:0:snare.wav\n",
            &["normal-hitnormal2.wav", "normal-hitclap.ogg", "kick.wav", "snare.ogg", "pass.wav"],
            &[
                "100 own normal-hitnormal2.wav 100",
                "120 own pass.wav 100",
                "200 normal-hitnormal 100",
                "200 normal-hitclap 100",
                "300 normal-hitnormal 100",
                "300 own normal-hitclap.ogg 100",
                "400 own kick.wav 100",
                "400 normal-hitwhistle 100",
                "600 own snare.ogg 100",
            ],
        );
    }

    #[test]
    fn the_drum() {
        check(
            1,
            "0,500,4,2,0,70,1,0\n1900,-100,4,1,0,95,0,0\n[HitObjects]\n256,192,100,1,0\n256,192,200,1,8\n256,192,300,1,4,0:3:0:0:\n256,192,400,1,12\n256,192,2000,1,0\n",
            &[],
            &[
                "100 taiko:b:soft-hitnormal:normal 70",
                "200 taiko:b:soft-hitclap:normal 70",
                "300 taiko:b:soft-hitnormal:strong 70",
                "300 taiko:s:drum-hitfinish:normal 70",
                "400 taiko:b:soft-hitclap:strong 70",
                "400 taiko:s:soft-hitwhistle:normal 70",
                "400 taiko:f:soft-hitflourish:strong 70",
                "2000 taiko:b:normal-hitnormal:drum 95",
            ],
        );
        check(
            1,
            "0,500,4,1,1,100,1,0\n[HitObjects]\n256,192,100,1,0\n256,192,200,1,2,0:0:2:0:\n256,192,300,1,0,0:0:0:0:kick.wav\n",
            &["taiko-normal-hitnormal.wav", "normal-hitclap2.wav", "hitwhistle.ogg", "kick.wav"],
            &["100 own taiko-normal-hitnormal.wav 100", "200 taiko:b:normal-hitclap:drum 100", "300 own taiko-normal-hitnormal.wav 100"],
        );
    }

    #[test]
    fn circles_sliders_and_spinners() {
        let chart = "0,500,4,2,0,60,1,0\n1990,-100,4,1,0,80,0,0\n[HitObjects]\n100,100,100,1,8\n100,100,1000,2,2,L|380:100,2,280,2|0|8,0:0|0:3|1:0\n256,192,5000,12,4,7000\n";
        let (sounds, lines) = sounds(0, chart, &[]);
        let slider = ["1000 soft-hitnormal 60", "1000 soft-hitwhistle 60", "1500 soft-slidertick 60", "2000 normal-hitnormal 80", "2500 soft-slidertick 60", "3000 normal-hitnormal 80", "3000 normal-hitclap 80"];
        assert_eq!(lines[..2], ["100 soft-hitnormal 60", "100 soft-hitclap 60"]);
        assert_eq!(lines[2..9], slider);
        // it needs 5 spins, 2 are for nothing, and 5 more give points
        assert_eq!(lines[9..].iter().filter(|line| line.ends_with("spinnerbonus 80")).count(), 5);
        assert_eq!((lines[9].as_str(), lines[14].as_str()), ("6005 normal-spinnerbonus 80", "6633 normal-spinnerbonus-max 80"));
        assert_eq!(lines[lines.len() - 2..], ["7000 normal-hitnormal 80", "7000 normal-hitfinish 80"]);
        let loops: Vec<_> = sounds.loops.chunks(7).map(|one| (one[0], one[1], name(&sounds, one[2] as usize), one[3])).collect();
        assert_eq!(loops, [(1000.0, 3000.0, "soft-sliderslide", 60.0), (1000.0, 3000.0, "soft-sliderwhistle", 60.0), (5000.0, 7000.0, "normal-spinnerspin", 80.0)]);
        let spin = &sounds.loops[14..];
        assert!((spin[4] * 44.1 - 20.0).abs() < 1e-9 && (spin[5] * 44.1 - 100.0).abs() < 1e-9 && (spin[6] - 6256.637).abs() < 1e-3, "{spin:?}");
    }

    #[test]
    fn fruits_and_bananas() {
        let (_, lines) = sounds(2, "0,500,4,2,0,60,1,0\n[HitObjects]\n100,192,100,1,2\n100,192,1000,2,2,L|380:192,1,280,8|0\n256,192,3000,12,0,3200\n", &[]);
        assert_eq!(
            lines,
            [
                "100 soft-hitnormal 60",
                "100 soft-hitwhistle 60",
                "1000 soft-hitnormal 60",
                "1000 soft-hitclap 60",
                "1500 soft-slidertick 60",
                "1500 soft-slidertick 60",
                "2000 soft-hitnormal 60",
                "3000 catch:banana:0 60",
                "3100 catch:banana:1 60",
                "3200 catch:banana:2 60",
            ]
        );
    }

    #[test]
    fn storyboards_have_sounds() {
        check(
            3,
            "0,500\n[Events]\nSample,50,0,\"sb\\bgm.ogg\",60\n5,80,1,\"pass.wav\"\nSample,90,3,\"gone.wav\",100\nSprite,Foreground,Centre,\"x.png\",320,240\n Sample,1,0,\"pass.wav\"\n",
            &["SB/bgm.ogg", "pass.wav"],
            &["50 own SB/bgm.ogg 60", "120 own pass.wav 100"],
        );
    }
}
