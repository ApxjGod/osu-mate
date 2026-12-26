//! What osu!stable writes into its three databases: `osu!.db` (every difficulty), `collection.db` and
//! `scores.db` (the plays on this computer; stable keeps only passed ones).
//!
//! They're plain values one after another, little-endian and without names, so everything has to be
//! read in order to get to what's behind it. Which values there are depends on the version of
//! stable that wrote them, a date like 20250107 at the start.

use serde_json::{json, Value};

use crate::error::{Error, Result};

/// Stars came with this version, and difficulty settings with decimals.
const WITH_STARS: i32 = 2014_06_09;
/// Scores have longer ids since.
const LONG_IDS: i32 = 2014_07_21;
/// Difficulties don't say how long they are any more.
const WITHOUT_SIZES: i32 = 2019_11_06;

// ── values ─────────────────────────────────────────────────────────────────

/// What's left of a file. `None` from reading: the file isn't what it should be.
struct Data<'a>(&'a [u8]);

trait Plain: Sized {
    fn read(data: &mut Data) -> Option<Self>;
}

macro_rules! numbers {
    ($($number:ty),+) => {$(
        impl Plain for $number {
            fn read(data: &mut Data) -> Option<Self> {
                let (bytes, rest) = data.0.split_first_chunk()?;
                data.0 = rest;
                Some(Self::from_le_bytes(*bytes))
            }
        }
    )+};
}

numbers!(u8, u16, i32, i64, f32, f64);

impl Plain for bool {
    fn read(data: &mut Data) -> Option<Self> {
        data.get::<u8>().map(|byte| byte != 0)
    }
}

impl Plain for String {
    /// Nothing (0), or 11 and the length in groups of seven bits, lowest first, then the text.
    fn read(data: &mut Data) -> Option<Self> {
        match data.get::<u8>()? {
            0 => return Some(String::new()),
            11 => {}
            _ => return None,
        }
        let mut length = 0;
        for group in 0..5 {
            let byte = data.get::<u8>()?;
            length |= usize::from(byte & 127) << (7 * group);
            if byte < 128 {
                return Some(String::from_utf8_lossy(data.bytes(length)?).into_owned());
            }
        }
        None
    }
}

impl<'a> Data<'a> {
    fn get<T: Plain>(&mut self) -> Option<T> {
        T::read(self)
    }

    fn bytes(&mut self, count: usize) -> Option<&'a [u8]> {
        let (bytes, rest) = self.0.split_at_checked(count)?;
        self.0 = rest;
        Some(bytes)
    }

    /// Passes over values nobody needs, by their size.
    fn skip(&mut self, count: usize) -> Option<()> {
        self.bytes(count).map(drop)
    }

    /// A list with its length in front, each entry at least `smallest` bytes: a damaged length must not
    /// ask for more memory than there can be entries.
    fn list<T>(&mut self, smallest: usize, mut entry: impl FnMut(&mut Self) -> Option<T>) -> Option<Vec<T>> {
        let length = usize::try_from(self.get::<i32>()?).ok()?;
        if length.checked_mul(smallest)? > self.0.len() {
            return None;
        }
        let mut list = Vec::with_capacity(length);
        for _ in 0..length {
            list.push(entry(self)?);
        }
        Some(list)
    }

    /// Unix milliseconds. stable counts ticks of 100 ns from the year 1; never is an early one.
    fn time(&mut self) -> Option<Option<i64>> {
        const TICKS_TO_1970: i64 = 621_355_968_000_000_000;
        let ticks = self.get::<i64>()?;
        Some((ticks > TICKS_TO_1970).then(|| (ticks - TICKS_TO_1970) / 10_000))
    }
}

fn whole<T>(name: &str, read: Option<T>) -> Result<T> {
    read.ok_or_else(|| Error::known("stable-format", format!("osu!stable's {name} couldn't be read (an unknown version, or damaged).")))
}

// ── osu!.db ────────────────────────────────────────────────────────────────

/// A difficulty.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Difficulty {
    pub artist: String,
    pub artist_unicode: String,
    pub title: String,
    pub title_unicode: String,
    pub creator: String,
    pub version: String,
    /// the song's file name
    pub audio: String,
    pub md5: String,
    /// the .osu file's name
    pub file: String,
    /// in the Songs folder
    pub folder: String,
    /// osu!'s number for it, as in lazer; -3 for one osu! doesn't have
    pub status: i64,
    pub circles: u16,
    pub sliders: u16,
    pub spinners: u16,
    /// unix ms, as `last_played`
    pub modified: Option<i64>,
    pub ar: f32,
    pub cs: f32,
    pub hp: f32,
    pub od: f32,
    /// in its own ruleset, without mods
    pub stars: Option<f64>,
    /// ms
    pub length: i32,
    /// where the preview starts, in ms; negative without one
    pub preview: i32,
    pub bpm: f64,
    /// osu!'s numbers, 0 or less without one
    pub map_id: i32,
    pub set_id: i32,
    /// 0 to 3
    pub mode: u8,
    pub source: String,
    pub tags: String,
    pub last_played: Option<i64>,
}

pub fn difficulties(file: &[u8]) -> Result<Vec<Difficulty>> {
    let mut data = Data(file);
    let read = (|| {
        let version = data.get::<i32>()?;
        // how many folders, whether the account is locked and until when; the player's name
        data.skip(4 + 1 + 8)?;
        data.get::<String>()?;
        data.list(40, |data| {
            if version >= WITHOUT_SIZES {
                return difficulty(data, version);
            }
            // its size makes it possible to go on after something unknown at its end
            let size = usize::try_from(data.get::<i32>()?).ok()?;
            difficulty(&mut Data(data.bytes(size)?), version)
        })
    })();
    whole("osu!.db", read)
}

fn difficulty(data: &mut Data, version: i32) -> Option<Difficulty> {
    let mut map = Difficulty {
        artist: data.get()?,
        artist_unicode: data.get()?,
        title: data.get()?,
        title_unicode: data.get()?,
        creator: data.get()?,
        version: data.get()?,
        audio: data.get()?,
        md5: data.get()?,
        file: data.get()?,
        status: match data.get::<u8>()? {
            2 => 0, // pending, or in the graveyard: stable doesn't tell them apart
            4 => 1,
            5 => 2,
            6 => 3,
            7 => 4,
            _ => -3,
        },
        circles: data.get()?,
        sliders: data.get()?,
        spinners: data.get()?,
        modified: data.time()?,
        ..Difficulty::default()
    };
    for setting in [&mut map.ar, &mut map.cs, &mut map.hp, &mut map.od] {
        *setting = if version < WITH_STARS { data.get::<u8>()?.into() } else { data.get()? };
    }
    data.skip(8)?; // slider velocity
    let mut stars = [None; 4];
    if version >= WITH_STARS {
        for stars in &mut stars {
            // for combinations of mods; each value has its type in front, stars are doubles or floats
            for (mods, value) in data.list(10, |data| {
                let mods = (data.get::<u8>()? == 8).then(|| data.get::<i32>())??;
                let value = match data.get::<u8>()? {
                    12 => data.get::<f32>()?.into(),
                    13 => data.get::<f64>()?,
                    _ => return None,
                };
                Some((mods, value))
            })? {
                *stars = if mods == 0 { Some(value) } else { *stars };
            }
        }
    }
    data.skip(4)?; // length without breaks
    map.length = data.get()?;
    map.preview = data.get()?;
    // timing points: ms per beat, when, and whether it's one of its own (not a change of slider speed)
    let points = data.list(17, |data| Some((data.get::<f64>()?, data.get::<f64>()?, data.get::<bool>()?)))?;
    let points: Vec<_> = points.into_iter().filter(|(_, _, own)| *own).map(|(beat, at, _)| (beat, at)).collect();
    map.bpm = main_bpm(&points, map.length.into());
    map.map_id = data.get()?;
    map.set_id = data.get()?;
    // forum thread, best grades, offset, stack leniency
    data.skip(4 + 4 + 2 + 4)?;
    map.mode = data.get()?;
    map.source = data.get()?;
    map.tags = data.get()?;
    data.skip(2)?; // online offset
    data.get::<String>()?; // font of the title
    let unplayed = data.get::<bool>()?;
    map.last_played = data.time()?.filter(|_| !unplayed);
    data.skip(1)?; // an .osz2
    map.folder = data.get()?;
    // last checked, what's switched off for it (one more value before stars), last edit, scroll speed
    data.skip(8 + 5 + if version < WITH_STARS { 2 } else { 0 } + 4 + 1)?;
    // later there is no fifth ruleset either
    map.stars = stars.get(usize::from(map.mode)).copied().flatten();
    Some(map)
}

/// The tempo that goes on for longest altogether, of (ms per beat, start) pairs until `end`.
pub fn main_bpm(points: &[(f64, f64)], end: f64) -> f64 {
    let ends = points.iter().skip(1).map(|(_, start)| *start).chain([end]);
    let mut tempos: Vec<(f64, f64)> = Vec::new();
    for (&(beat, start), end) in points.iter().zip(ends).filter(|((beat, _), _)| beat.is_finite() && *beat > 0.0) {
        // the same tempo again often differs in the last digits
        let beat = (beat * 1000.0).round() / 1000.0;
        let lasts = (end - start).max(0.0);
        match tempos.iter_mut().find(|(known, _)| *known == beat) {
            Some((_, total)) => *total += lasts,
            None => tempos.push((beat, lasts)),
        }
    }
    // of equally long ones the first
    let longest = tempos.into_iter().rev().max_by(|(_, a), (_, b)| a.total_cmp(b));
    longest.map_or(0.0, |(beat, _)| 60_000.0 / beat)
}

// ── collection.db ──────────────────────────────────────────────────────────

/// Names, and the MD5s of the difficulties in each.
pub fn collections(file: &[u8]) -> Result<Vec<(String, Vec<String>)>> {
    let mut data = Data(file);
    whole("collection.db", data.skip(4).and_then(|_| data.list(5, |data| Some((data.get()?, data.list(1, Data::get)?)))))
}

// ── scores.db ──────────────────────────────────────────────────────────────

mod bits {
    pub const HIDDEN: i32 = 1 << 3;
    pub const SUDDEN_DEATH: i32 = 1 << 5;
    pub const DOUBLE_TIME: i32 = 1 << 6;
    pub const NIGHTCORE: i32 = 1 << 9;
    pub const FLASHLIGHT: i32 = 1 << 10;
    pub const PERFECT: i32 = 1 << 14;
    pub const FADE_IN: i32 = 1 << 20;
    pub const TARGETS: i32 = 1 << 23;
}

/// lazer's names of stable's mods, by their bit.
const MODS: [&str; 31] = [
    "NF", "EZ", "TD", "HD", "HR", "SD", "DT", "RX", "HT", "NC", "FL", "AT", "SO", "AP", "PF", "4K", "5K", "6K", "7K", "8K", "FI", "RD", "CN", "TP", "9K", "DS", "1K", "3K", "2K",
    "SV2", "MR",
];

/// A passed play.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Play {
    pub mode: u8,
    pub md5: String,
    pub player: String,
    pub replay_md5: String,
    /// 300s, 100s, 50s, gekis, katus and misses
    pub hits: [u16; 6],
    pub score: i32,
    pub combo: u16,
    pub mods: i32,
    /// unix ms
    pub date: Option<i64>,
    pub online_id: i64,
}

pub fn plays(file: &[u8]) -> Result<Vec<Play>> {
    let mut data = Data(file);
    let read = data.skip(4).and_then(|_| {
        data.list(2, |data| {
            data.get::<String>()?; // the difficulty's MD5, which each play has too
            data.list(40, play)
        })
    });
    Ok(whole("scores.db", read)?.into_iter().flatten().collect())
}

fn play(data: &mut Data) -> Option<Play> {
    let mode = data.get()?;
    let version = data.get::<i32>()?;
    let mut play = Play { mode, md5: data.get()?, player: data.get()?, replay_md5: data.get()?, ..Play::default() };
    for count in &mut play.hits {
        *count = data.get()?;
    }
    play.score = data.get()?;
    play.combo = data.get()?;
    data.skip(1)?; // full combo
    play.mods = data.get()?;
    data.get::<String>()?; // health over time
    play.date = data.time()?;
    data.skip(4)?; // the replay's size, which isn't here
    play.online_id = if version < LONG_IDS { data.get::<i32>()?.into() } else { data.get()? };
    if play.mods & bits::TARGETS != 0 {
        data.skip(8)?; // how well the targets were hit
    }
    Some(play)
}

impl Play {
    /// How each kind of hit counts in the ruleset: lazer's name for it, how many, and its worth (of 300).
    fn judgements(&self) -> Vec<(&'static str, u16, u32)> {
        let [n300, n100, n50, geki, katu, miss] = self.hits;
        match self.mode {
            1 => vec![("great", n300, 300), ("ok", n100, 150), ("miss", miss, 0)],
            // fruits, drops and droplets, the droplets missed
            2 => vec![("great", n300, 300), ("large_tick_hit", n100, 300), ("small_tick_hit", n50, 300), ("small_tick_miss", katu, 0), ("miss", miss, 0)],
            3 => vec![("perfect", geki, 300), ("great", n300, 300), ("good", katu, 200), ("ok", n100, 100), ("meh", n50, 50), ("miss", miss, 0)],
            _ => vec![("great", n300, 300), ("ok", n100, 100), ("meh", n50, 50), ("miss", miss, 0)],
        }
    }

    /// 0 to 1, as stable shows it.
    pub fn accuracy(&self) -> f64 {
        let hits = self.judgements();
        let all: u32 = hits.iter().map(|(_, count, _)| u32::from(*count)).sum();
        let got: u32 = hits.iter().map(|(_, count, worth)| u32::from(*count) * worth).sum();
        if all == 0 { 1.0 } else { f64::from(got) / f64::from(all * 300) }
    }

    /// The grade stable gives, as lazer's number: D is 0, up to A with 3, then S and SS, each
    /// followed by its silver one.
    pub fn grade(&self) -> i64 {
        const S: i64 = 4;
        const SS: i64 = 6;
        // the best of (grade, reached), from the top
        let best = |grades: [(i64, bool); 5]| grades.into_iter().find(|(_, reached)| *reached).map_or(0, |(grade, _)| grade);
        let by_accuracy = |s: f64, a: f64, b: f64, c: f64| {
            let accuracy = self.accuracy();
            best([(SS, accuracy >= 1.0), (S, accuracy > s), (3, accuracy > a), (2, accuracy > b), (1, accuracy > c)])
        };
        let grade = match self.mode {
            2 => by_accuracy(0.98, 0.94, 0.90, 0.85),
            3 => by_accuracy(0.95, 0.90, 0.80, 0.70),
            // here it's how many were 300s that counts
            _ => {
                let [n300, n100, n50, .., miss] = self.hits.map(f64::from);
                let all = (n300 + n100 + n50 + miss).max(1.0);
                let (great, clean) = (if self.hits == [0; 6] { 1.0 } else { n300 / all }, miss == 0.0);
                best([
                    (SS, great >= 1.0),
                    (S, great > 0.9 && clean && n50 / all <= 0.01),
                    (3, great > 0.9 || great > 0.8 && clean),
                    (2, great > 0.8 || great > 0.7 && clean),
                    (1, great > 0.6),
                ])
            }
        };
        let dark = bits::HIDDEN | bits::FLASHLIGHT | if self.mode == 3 { bits::FADE_IN } else { 0 };
        grade + i64::from(grade >= S && self.mods & dark != 0)
    }

    /// The hits as lazer writes them; those there were none of are left out.
    pub fn statistics(&self) -> Value {
        self.judgements().into_iter().filter(|(_, count, _)| *count > 0).map(|(name, count, _)| (name.to_owned(), Value::from(count))).collect()
    }

    /// The mods as lazer writes them. Whatever comes from stable gets Classic there.
    pub fn mods(&self) -> Value {
        // Nightcore and Perfect also have the bit of the mod they're a kind of
        let mut mods = self.mods;
        for (kind, of) in [(bits::NIGHTCORE, bits::DOUBLE_TIME), (bits::PERFECT, bits::SUDDEN_DEATH)] {
            if mods & kind != 0 {
                mods &= !of;
            }
        }
        let chosen = MODS.iter().enumerate().filter(|(bit, _)| mods & (1 << bit) != 0).map(|(_, name)| *name);
        chosen.chain(["CL"]).map(|name| json!({ "acronym": name })).collect()
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// Writes values the way stable does.
    #[derive(Default)]
    pub struct Writer(pub Vec<u8>);

    impl Writer {
        fn raw(mut self, bytes: &[u8]) -> Self {
            self.0.extend(bytes);
            self
        }

        fn int(self, value: i32) -> Self {
            self.raw(&value.to_le_bytes())
        }

        fn text(mut self, text: &str) -> Self {
            if text.is_empty() {
                return self.raw(&[0]);
            }
            self.0.push(11);
            let mut left = text.len();
            while left > 127 {
                self.0.push(left as u8 | 128);
                left >>= 7;
            }
            self.0.push(left as u8);
            self.raw(text.as_bytes())
        }
    }

    const MOMENT: i64 = 638_400_000_000_000_000;

    fn moment(ticks: i64) -> Option<i64> {
        Some((ticks - 621_355_968_000_000_000) / 10_000)
    }

    /// osu!.db with ranked "Artist - Title" difficulties, of (md5, folder, ruleset).
    pub fn osu_db(version: i32, maps: &[(&str, &str, u8)]) -> Vec<u8> {
        let mut file = Writer::default().int(version).int(1).raw(&[1]).raw(&[0; 8]).text("Player").int(maps.len() as i32);
        for (md5, folder, mode) in maps {
            let mut map = Writer::default();
            for text in ["Artist", "", "Title", "タイトル", "Mapper", "Hard", "audio.mp3", md5, "Artist - Title (Mapper) [Hard].osu"] {
                map = map.text(text);
            }
            map = map.raw(&[4, 100, 0, 20, 0, 1, 0]).raw(&MOMENT.to_le_bytes());
            for setting in [9u8, 4, 7, 8] {
                map = if version < WITH_STARS { map.raw(&[setting]) } else { map.raw(&f32::from(setting).to_le_bytes()) };
            }
            map = map.raw(&1.4f64.to_le_bytes());
            for ruleset in (0..4u8).filter(|_| version >= WITH_STARS) {
                map = map.int(2);
                for (mods, stars) in [(64, 9.9), (0, 4.25 + f64::from(ruleset))] {
                    map = map.raw(&[8]).int(mods);
                    map = if version > 2025_01_01 { map.raw(&[12]).raw(&(stars as f32).to_le_bytes()) } else { map.raw(&[13]).raw(&stars.to_le_bytes()) };
                }
            }
            map = map.int(90).int(95_000).int(30_000).int(3);
            // 200 BPM almost all the way, a slider speed in between
            for (beat, at, own) in [(300.0f64, 0.0f64, 1), (-50.0, 1000.0, 0), (600.0, 90_000.0, 1)] {
                map = map.raw(&beat.to_le_bytes()).raw(&at.to_le_bytes()).raw(&[own]);
            }
            map = map.int(1234).int(567).int(0).raw(&[9; 4]).raw(&[0; 6]).raw(&[*mode]).text("Source").text("tag1 tag2").raw(&[0; 2]).text("");
            map = map.raw(&[0]).raw(&(MOMENT + 10_000_000).to_le_bytes()).raw(&[0]).text(folder);
            map = map.raw(&[0; 13]).raw(if version < WITH_STARS { &[0; 2] } else { &[] }).raw(&[0; 5]);
            if version < WITHOUT_SIZES {
                // with something this doesn't know at the end
                file = file.int(map.0.len() as i32 + 3);
                map = map.raw(&[1, 2, 3]);
            }
            file = file.raw(&map.0);
        }
        file.int(0).0
    }

    pub fn scores_db(plays: &[Play]) -> Vec<u8> {
        let mut file = Writer::default().int(2025_01_07).int(1).text("a").int(plays.len() as i32);
        for play in plays {
            file = file.raw(&[play.mode]).int(2025_01_07).text(&play.md5).text(&play.player).text(&play.replay_md5);
            for count in play.hits {
                file = file.raw(&count.to_le_bytes());
            }
            file = file.int(play.score).raw(&play.combo.to_le_bytes()).raw(&[0]).int(play.mods).text("");
            let ticks = play.date.unwrap_or(0) * 10_000 + 621_355_968_000_000_000;
            file = file.raw(&ticks.to_le_bytes()).int(-1).raw(&play.online_id.to_le_bytes());
            file = file.raw(if play.mods & bits::TARGETS != 0 { &[0; 8] } else { &[] });
        }
        file.0
    }

    pub fn play(mode: u8, hits: [u16; 6], mods: i32) -> Play {
        Play { mode, hits, mods, md5: "m".repeat(200), player: "Player".into(), replay_md5: format!("r{mode}{mods}"), score: 123_456, combo: 300, date: Some(1_700_000_000_000), online_id: 0 }
    }

    #[test]
    fn difficulties_of_every_version() {
        for version in [2014_01_01, 2019_11_05, 2024_01_01, 2026_01_01] {
            let maps = difficulties(&osu_db(version, &[("a", "1 Artist - Title", 3), ("b", "1 Artist - Title", 0)])).unwrap();
            let expected = Difficulty {
                artist: "Artist".into(),
                title: "Title".into(),
                title_unicode: "タイトル".into(),
                creator: "Mapper".into(),
                version: "Hard".into(),
                audio: "audio.mp3".into(),
                md5: "a".into(),
                file: "Artist - Title (Mapper) [Hard].osu".into(),
                folder: "1 Artist - Title".into(),
                status: 1,
                circles: 100,
                sliders: 20,
                spinners: 1,
                modified: moment(MOMENT),
                ar: 9.0,
                cs: 4.0,
                hp: 7.0,
                od: 8.0,
                stars: (version >= WITH_STARS).then_some(7.25),
                length: 95_000,
                preview: 30_000,
                bpm: 200.0,
                map_id: 1234,
                set_id: 567,
                mode: 3,
                source: "Source".into(),
                tags: "tag1 tag2".into(),
                last_played: moment(MOMENT + 10_000_000),
                ..Difficulty::default()
            };
            assert_eq!(maps[0], expected, "{version}");
            assert_eq!((maps.len(), maps[1].stars), (2, (version >= WITH_STARS).then_some(4.25)), "{version}");
        }
    }

    #[test]
    fn damaged_files_are_refused() {
        let file = osu_db(2026_01_01, &[("a", "f", 0)]);
        for length in [0, 3, 60, file.len() - 5] {
            assert_eq!(difficulties(&file[..length]).unwrap_err().code(), "stable-format", "{length}");
        }
        assert!(plays(&scores_db(&[play(0, [1; 6], 0)])[..60]).is_err());
        // more collections than there's room for, and a text that never ends
        assert!(collections(&[1, 0, 0, 0, 255, 255, 255, 127]).is_err());
        assert!(collections(&[1, 0, 0, 0, 1, 0, 0, 0, 11, 255, 255, 255, 255, 255, 255]).is_err());
    }

    #[test]
    fn the_longest_tempo() {
        assert_eq!(main_bpm(&[(500.0, 0.0), (250.0, 1000.0)], 10_000.0), 240.0);
        assert_eq!(main_bpm(&[(500.0, 0.0), (250.0, 9000.0)], 10_000.0), 120.0);
        // in two parts, and as long as another one
        assert_eq!(main_bpm(&[(500.0, 0.0), (250.0, 4000.0), (500.0001, 7000.0)], 9000.0), 120.0);
        assert_eq!(main_bpm(&[(500.0, 0.0), (250.0, 5000.0)], 10_000.0), 120.0);
        assert_eq!(main_bpm(&[(f64::NAN, 0.0), (-100.0, 5.0)], 10_000.0), 0.0);
    }

    #[test]
    fn collections_osu_mate_wrote() {
        let mine = [crate::collections::Outgoing { key: "k".into(), lazer_id: None, name: "Jacks".into(), md5s: vec!["a".repeat(32), "b".into()] }];
        assert_eq!(collections(&crate::collections::collection_db(&mine)).unwrap(), [("Jacks".to_owned(), vec!["a".repeat(32), "b".to_owned()])]);
    }

    #[test]
    fn plays_come_back_as_written() {
        let written = [play(0, [300, 10, 0, 50, 5, 0], 8 | 64), play(3, [500, 20, 3, 900, 40, 2], bits::TARGETS), Play { online_id: 4_000_000_000, ..play(1, [1, 0, 0, 0, 0, 0], 0) }];
        assert_eq!(plays(&scores_db(&written)).unwrap(), written);
    }

    #[test]
    fn grades_accuracy_and_hits() {
        for (mode, hits, mods, accuracy, grade) in [
            (0, [300, 10, 0, 50, 5, 0], bits::HIDDEN, 91_000.0 / 93_000.0, 5),
            (0, [10, 0, 0, 0, 0, 0], 0, 1.0, 6),
            (0, [10, 0, 0, 0, 0, 0], bits::FLASHLIGHT, 1.0, 7),
            (0, [95, 5, 0, 0, 0, 1], 0, 29_000.0 / 30_300.0, 3),
            (0, [97, 0, 3, 0, 0, 0], 0, 29_250.0 / 30_000.0, 3),
            (0, [75, 25, 0, 0, 0, 0], 0, 25_000.0 / 30_000.0, 2),
            (0, [75, 24, 0, 0, 0, 1], 0, 24_900.0 / 30_000.0, 1),
            (0, [50, 50, 0, 0, 0, 0], 0, 2.0 / 3.0, 0),
            (0, [0; 6], 0, 1.0, 6),
            // a 100 is worth half in osu!taiko
            (1, [90, 10, 0, 0, 0, 0], 0, 0.95, 3),
            // whatever is caught is worth the same
            (2, [100, 20, 75, 0, 5, 0], 0, 0.975, 3),
            (3, [100, 0, 0, 900, 0, 0], bits::FADE_IN, 1.0, 7),
            (3, [500, 20, 3, 900, 40, 2], 0, 430_150.0 / 439_500.0, 4),
        ] {
            let play = play(mode, hits, mods);
            assert!((play.accuracy() - accuracy).abs() < 1e-9, "{hits:?}: {}", play.accuracy());
            assert_eq!(play.grade(), grade, "{hits:?}");
        }
        assert_eq!(play(3, [500, 20, 0, 900, 40, 2], 0).statistics(), json!({ "perfect": 900, "great": 500, "good": 40, "ok": 20, "miss": 2 }));
        assert_eq!(play(2, [100, 20, 75, 0, 5, 0], 0).statistics(), json!({ "great": 100, "large_tick_hit": 20, "small_tick_hit": 75, "small_tick_miss": 5 }));
    }

    #[test]
    fn mods_by_lazers_names() {
        let names = |mods: i32| play(0, [1; 6], mods).mods().as_array().unwrap().iter().map(|one| one["acronym"].as_str().unwrap().to_owned()).collect::<Vec<_>>().join(" ");
        assert_eq!(names(0), "CL");
        assert_eq!(names(8 | 64), "HD DT CL");
        assert_eq!(names(64 | 512 | 32 | 16384), "NC PF CL");
        assert_eq!(names(1 << 30 | 1 << 15 | 1 << 24), "4K 9K MR CL");
    }
}
