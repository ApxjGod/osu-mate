//! H.264 as far as it has to be understood to move it from one container to another: where its units begin, the
//! headers that players want to have beforehand, and in which order the frames are shown. They can be stored in
//! another one, as some are made of parts of a later frame.

use std::collections::HashMap;

use super::Bytes;

/// The kinds of units that matter here.
mod kind {
    pub const PICTURE: u8 = 1;
    /// one that needs none of the frames before it
    pub const FRESH_PICTURE: u8 = 5;
    pub const SEQUENCE: u8 = 7;
    pub const PARAMETERS: u8 = 8;
    /// these only say that a frame begins, or fill up space
    pub const DELIMITER: u8 = 9;
    pub const FILLER: u8 = 12;
}

fn kind_of(unit: &[u8]) -> u8 {
    unit.first().map_or(0, |first| first & 0x1f)
}

// ── where units begin ──────────────────────────────────────────────────────

/// Each one after 0 0 1.
pub fn after_marks(data: &[u8]) -> Vec<&[u8]> {
    let next = |data: &[u8]| data.windows(3).position(|three| three == [0, 0, 1]);
    let mut units = Vec::new();
    let mut rest = next(data).map(|at| &data[at + 3..]);
    while let Some(data) = rest {
        let end = next(data);
        let unit = &data[..end.unwrap_or(data.len())];
        // zeros at the end belong to the next mark
        let last = unit.iter().rposition(|byte| *byte != 0).map_or(0, |last| last + 1);
        units.push(&unit[..last]);
        rest = end.map(|at| &data[at + 3..]);
    }
    units.retain(|unit| !unit.is_empty());
    units
}

/// Each one after its length, a number with so many bytes. None if that doesn't work out.
pub fn after_lengths(data: &[u8], size: usize) -> Option<Vec<&[u8]>> {
    let mut data = Bytes(data);
    let mut units = Vec::new();
    while !data.0.is_empty() {
        let length = data.number(size)? as usize;
        units.push(data.take(length).filter(|unit| !unit.is_empty())?);
    }
    Some(units)
}

pub fn has_marks(data: &[u8]) -> bool {
    data.starts_with(&[0, 0, 1]) || data.starts_with(&[0, 0, 0, 1])
}

/// An "avcC" record: how many bytes the lengths have, and the headers.
pub fn record(record: &[u8]) -> Option<(usize, Vec<&[u8]>)> {
    let mut record = Bytes(record);
    let start = record.take(5).filter(|start| start[0] == 1)?;
    let mut headers = Vec::new();
    for bits in [0x1f, 0xff] {
        for _ in 0..record.number(1).unwrap_or(0) & bits {
            let Some(header) = record.number(2).and_then(|length| record.take(length as usize)) else { break };
            headers.push(header);
        }
    }
    headers.retain(|header| !header.is_empty());
    Some((usize::from(start[4] & 3) + 1, headers))
}

// ── what's in the headers ──────────────────────────────────────────────────

/// A unit's bits from the largest to the smallest.
struct Bits {
    bytes: Vec<u8>,
    at: usize,
}

impl Bits {
    /// Up to so many bytes of a unit without its first one. After two zeros there's a 3 that isn't part of it: without
    /// that it could look like the beginning of another unit.
    fn of(unit: &[u8], most: usize) -> Self {
        let mut zeros = 0;
        let real = |byte: &u8| {
            let extra = zeros >= 2 && *byte == 3;
            zeros = if *byte == 0 { zeros + 1 } else { 0 };
            !extra
        };
        Self { bytes: unit.iter().skip(1).copied().filter(real).take(most).collect(), at: 0 }
    }
    fn bit(&mut self) -> Option<bool> {
        let byte = self.bytes.get(self.at / 8)?;
        self.at += 1;
        Some(byte >> (7 - (self.at - 1) % 8) & 1 == 1)
    }
    fn number(&mut self, bits: u32) -> Option<u32> {
        (0..bits).try_fold(0, |number, _| Some(number << 1 | u32::from(self.bit()?)))
    }
    /// A number of any size: as many zeros as it has bits after the first one, and then the number and 1.
    fn any(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while !self.bit()? {
            zeros += 1;
        }
        (zeros < 32).then_some(())?;
        Some((1 << zeros) - 1 + self.number(zeros)?)
    }
    /// 0, 1, -1, 2, -2 and so on.
    fn signed(&mut self) -> Option<i32> {
        let number = self.any()?;
        let half = number.div_ceil(2) as i32;
        Some(if number % 2 == 1 { half } else { -half })
    }
    fn skip(&mut self, numbers: usize) -> Option<()> {
        (0..numbers).try_for_each(|_| self.any().map(|_| ()))
    }
}

#[derive(Clone, Debug, PartialEq)]
struct Sequence {
    width: u32,
    height: u32,
    /// frames can be made of two halves
    halves: bool,
    /// each colour is a picture of its own
    planes: bool,
    /// how many bits a frame's number has, and its place in the order, if that's written there
    number_bits: u32,
    place_bits: Option<u32>,
}

fn sequence(unit: &[u8]) -> Option<(u32, Sequence)> {
    /// The profiles that say more about colours.
    const HIGH: [u32; 13] = [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135];

    let mut bits = Bits::of(unit, 2048);
    let profile = bits.number(8)?;
    bits.number(16)?;
    let id = bits.any().filter(|id| *id < 32)?;
    // 0 is only grey, then 4:2:0, 4:2:2 and 4:4:4
    let (mut colours, mut planes) = (1, false);
    if HIGH.contains(&profile) {
        colours = bits.any().filter(|colours| *colours < 4)?;
        planes = colours == 3 && bits.bit()?;
        bits.skip(2)?;
        bits.bit()?;
        if bits.bit()? {
            for list in 0..if colours == 3 { 12 } else { 8 } {
                if bits.bit()? {
                    skip_scales(&mut bits, if list < 6 { 16 } else { 64 })?;
                }
            }
        }
    }
    let few = |bits: &u32| *bits <= 16;
    let number_bits = Some(bits.any()?.saturating_add(4)).filter(few)?;
    let mut place_bits = None;
    match bits.any()? {
        0 => place_bits = Some(Some(bits.any()?.saturating_add(4)).filter(few)?),
        1 => {
            bits.bit()?;
            bits.skip(2)?;
            let more = bits.any().filter(|more| *more < 256)?;
            bits.skip(more as usize)?;
        }
        2 => {}
        _ => return None,
    }
    bits.any()?;
    bits.bit()?;
    let [wide, high] = [bits.any()?, bits.any()?].map(|blocks| blocks.saturating_add(1).saturating_mul(16));
    let halves = !bits.bit()?;
    if halves {
        bits.bit()?;
    }
    bits.bit()?;
    // left, right, top and bottom
    let mut cut = [0; 4];
    if bits.bit()? {
        for side in &mut cut {
            *side = bits.any()?;
        }
    }
    // cut in steps of a colour's pixel
    let (across, down) = match colours {
        _ if planes => (1, 1),
        1 => (2, 2),
        2 => (2, 1),
        _ => (1, 1),
    };
    let lines = if halves { 2 } else { 1 };
    let less = |all: u32, a: u32, b: u32, step: u32| all.saturating_sub(a.saturating_add(b).saturating_mul(step));
    let (width, height) = (less(wide, cut[0], cut[1], across), less(high.saturating_mul(lines), cut[2], cut[3], down * lines));
    Some((id, Sequence { width, height, halves, planes, number_bits, place_bits }))
}

fn skip_scales(bits: &mut Bits, count: usize) -> Option<()> {
    let mut last = 8;
    for _ in 0..count {
        match (last + bits.signed()?).rem_euclid(256) {
            // the others are like the last one
            0 => break,
            next => last = next,
        }
    }
    Some(())
}

// ── a video ────────────────────────────────────────────────────────────────

pub struct Frame {
    /// when it's decoded and shown
    pub decoded: i64,
    pub shown: i64,
    pub size: u32,
    pub key: bool,
}

/// Everything that goes into the .mp4.
pub struct Track {
    /// how many of the times' units are a second, and how many the last frame takes
    pub second: u32,
    pub last: i64,
    pub width: u32,
    pub height: u32,
    pub sequences: Vec<Vec<u8>>,
    pub parameters: Vec<Vec<u8>>,
    /// not empty
    pub frames: Vec<Frame>,
    /// all of them, their units after their lengths
    pub data: Vec<u8>,
}

/// Where a frame comes when they're shown. Every fresh picture begins a new group.
type Place = (usize, i64);

/// Takes the frames in the order they're stored in.
#[derive(Default)]
pub struct Stream {
    sequences: Vec<Vec<u8>>,
    parameters: Vec<Vec<u8>>,
    /// what's in them, by their number
    known: HashMap<u32, Sequence>,
    sequence_of: HashMap<u32, u32>,
    pub frames: Vec<Frame>,
    data: Vec<u8>,
    /// headers that have to go along with the next frame
    waiting: Vec<u8>,
    /// if the container doesn't say when they're shown
    places: Vec<Place>,
    group: usize,
    /// the last place that others count from, and how much was left out of it
    counted: (i64, i64),
}

fn add(data: &mut Vec<u8>, unit: &[u8]) {
    data.extend((unit.len() as u32).to_be_bytes());
    data.extend(unit);
}

impl Stream {
    /// Headers from outside the frames.
    pub fn headers(&mut self, headers: &[&[u8]]) {
        for header in headers {
            if !self.keep(header) {
                add(&mut self.waiting, header);
            }
        }
    }

    /// The headers go to the beginning of the .mp4. False if one can't, as there's another with its number: it
    /// stays where it is.
    fn keep(&mut self, header: &[u8]) -> bool {
        let sequences = kind_of(header) == kind::SEQUENCE;
        let kept = if sequences { &mut self.sequences } else { &mut self.parameters };
        if kept.iter().any(|other| other == header) {
            return true;
        }
        let new = if sequences {
            sequence(header).map(|(id, sequence)| self.known.insert(id, sequence).is_none())
        } else {
            let mut bits = Bits::of(header, 64);
            bits.any().zip(bits.any()).filter(|(id, sequence)| *id < 256 && *sequence < 32).map(|(id, sequence)| self.sequence_of.insert(id, sequence).is_none())
        };
        let fits = new == Some(true) && kept.len() < if sequences { 31 } else { 255 };
        if fits {
            kept.push(header.to_vec());
        }
        fits
    }

    /// Where a picture belongs in its group, if it says so.
    fn place(&mut self, picture: &[u8]) -> Option<i64> {
        let mut bits = Bits::of(picture, 64);
        bits.skip(2)?;
        let sequence = self.known.get(self.sequence_of.get(&bits.any()?)?)?;
        let place_bits = sequence.place_bits?;
        if sequence.planes {
            bits.number(2)?;
        }
        bits.number(sequence.number_bits)?;
        if sequence.halves && bits.bit()? {
            bits.bit()?;
        }
        let fresh = kind_of(picture) == kind::FRESH_PICTURE;
        if fresh {
            bits.any()?;
            self.counted = (0, 0);
        }
        // only the last bits of it are written, so it's the one that's closest to the last
        let part = i64::from(bits.number(place_bits)?);
        let whole = 1 << place_bits;
        let (last, left_out) = self.counted;
        let left_out = match part - last {
            less if less <= -whole / 2 => left_out + whole,
            more if more > whole / 2 => left_out - whole,
            _ => left_out,
        };
        let others_need_it = picture[0] & 0x60 != 0;
        if others_need_it {
            self.counted = (part, left_out);
        }
        Some(left_out + part)
    }

    /// One frame. `shown` is for containers that know it, and so is `key`: that one can begin with it.
    pub fn frame(&mut self, units: &[&[u8]], decoded: i64, shown: Option<i64>, key: bool) {
        let mut data = Vec::new();
        let mut picture = None;
        let mut fresh = false;
        for unit in units {
            match kind_of(unit) {
                kind::DELIMITER | kind::FILLER => continue,
                kind::SEQUENCE | kind::PARAMETERS if self.keep(unit) => continue,
                kind @ (kind::PICTURE | kind::FRESH_PICTURE) => {
                    fresh |= kind == kind::FRESH_PICTURE;
                    picture.get_or_insert(*unit);
                }
                _ => {}
            }
            add(&mut data, unit);
        }
        let Some(picture) = picture else { return };
        let place = self.place(picture);
        let key = key || fresh;
        if self.frames.is_empty() && !key {
            return;
        }
        self.group += usize::from(kind_of(picture) == kind::FRESH_PICTURE);
        self.places.push((self.group, place.unwrap_or(self.frames.len() as i64)));
        let size = (self.waiting.len() + data.len()) as u32;
        self.data.append(&mut self.waiting);
        self.data.append(&mut data);
        self.frames.push(Frame { decoded, shown: shown.unwrap_or(decoded), size, key });
    }

    /// The frames are as long as they were, but shown in another order.
    pub fn sort(&mut self) {
        let mut order: Vec<usize> = (0..self.frames.len()).collect();
        order.sort_by_key(|at| self.places[*at]);
        let times: Vec<i64> = self.frames.iter().map(|frame| frame.decoded).collect();
        for (at, time) in order.into_iter().zip(times) {
            self.frames[at].shown = time;
        }
    }

    /// None if there's no video in it.
    pub fn finish(self, second: u32, last: i64) -> Option<Track> {
        let (_, Sequence { width, height, .. }) = sequence(self.sequences.first()?)?;
        let whole = !self.frames.is_empty() && !self.parameters.is_empty();
        whole.then_some(Track { second, last, width, height, sequences: self.sequences, parameters: self.parameters, frames: self.frames, data: self.data })
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// Bits as text, to write headers with.
    fn bits(number: u32, count: usize) -> String {
        format!("{number:0count$b}")
    }
    fn any(number: u32) -> String {
        let bits = format!("{:b}", number + 1);
        "0".repeat(bits.len() - 1) + &bits
    }
    fn unit(first: u8, bits: &[String]) -> Vec<u8> {
        let mut bits = bits.concat() + "1";
        bits += &"0".repeat(bits.len().next_multiple_of(8) - bits.len());
        let mut unit = vec![first];
        for byte in bits.as_bytes().chunks(8).map(|byte| u8::from_str_radix(std::str::from_utf8(byte).unwrap(), 2).unwrap()) {
            if unit[1..].ends_with(&[0, 0]) && byte <= 3 {
                unit.push(3);
            }
            unit.push(byte);
        }
        unit
    }
    /// So many blocks of 16 pixels, and lines cut off at the bottom.
    pub fn a_sequence(wide: u32, high: u32, cut: u32) -> Vec<u8> {
        let start = [bits(100, 8), bits(40, 16), any(0), any(1), any(0), any(0), bits(0, 2)];
        // 4 bits for numbers and 6 for places
        let counting = [any(0), any(0), any(2), any(4), bits(0, 1)];
        let size = [any(wide - 1), any(high - 1), bits(0b111, 3), any(0), any(0), any(0), any(cut / 2), bits(0, 1)];
        unit(0x67, &[&start[..], &counting, &size].concat())
    }
    pub fn parameters() -> Vec<u8> {
        unit(0x68, &[any(0), any(0), bits(1, 1)])
    }
    /// The first byte is 0x65 for a fresh one, 0x41 for one that others need and 0x01 for one that they don't.
    pub fn picture(first: u8, place: u32) -> Vec<u8> {
        let fresh = if first == 0x65 { any(0) } else { String::new() };
        unit(first, &[any(0), any(5), any(0), bits(1, 4), fresh, bits(place, 6), bits(0xa5c3, 16)])
    }

    #[test]
    fn numbers() {
        // 1, 010, 011, 00100 and 00101
        let read = || Bits::of(&[0, 0b1010_0110, 0b0100_0010, 0b1000_0000], 9);
        let (mut plain, mut signed) = (read(), read());
        assert_eq!([(); 5].map(|()| plain.any().unwrap()), [0, 1, 2, 3, 4]);
        assert_eq!([(); 5].map(|()| signed.signed().unwrap()), [0, 1, -1, 2, -2]);
        assert_eq!((plain.any(), Bits::of(&[7, 0, 0, 3, 1, 3], 9).bytes), (None, vec![0, 0, 1, 3]));
    }

    #[test]
    fn sizes() {
        let size = |unit: &[u8]| sequence(unit).map(|(_, found)| (found.width, found.height, found.number_bits, found.place_bits));
        assert_eq!(size(&a_sequence(80, 45, 0)), Some((1280, 720, 4, Some(6))));
        assert_eq!(size(&a_sequence(120, 68, 8)), Some((1920, 1080, 4, Some(6))));
        assert_eq!([size(&[0x67]), size(&a_sequence(80, 45, 0)[..6])], [None, None]);
    }

    #[test]
    fn units() {
        assert_eq!(after_marks(&[0, 0, 0, 1, 0x67, 1, 2, 0, 0, 1, 0x68, 3, 0, 0, 0, 1, 0x65, 4]), [&[0x67, 1, 2][..], &[0x68, 3], &[0x65, 4]]);
        assert_eq!(after_lengths(&[0, 2, 9, 9, 0, 1, 7], 2), Some(vec![&[9, 9][..], &[7]]));
        assert_eq!([after_lengths(&[0, 9, 1], 2), after_lengths(&[0], 2), after_lengths(&[0, 0], 2)], [None, None, None]);
        assert_eq!(record(&[1, 0, 0, 0, 0xff, 0xe1, 0, 2, 0x67, 5, 1, 0, 1, 0x68, 9]), Some((4, vec![&[0x67, 5][..], &[0x68]])));
        assert_eq!((record(&[1, 0, 0, 0, 0xfd, 0xe1, 0, 9, 0x67]), record(&[0; 9])), (Some((2, vec![])), None));
    }

    #[test]
    fn shown_in_order() {
        let mut stream = Stream::default();
        let mut time = 0;
        let mut frame = |stream: &mut Stream, first: u8, place: u32| {
            stream.frame(&[&picture(first, place % 64)], time, None, false);
            time += 1;
        };
        stream.headers(&[&a_sequence(80, 45, 0), &parameters()]);
        // it can't begin with this one
        frame(&mut stream, 0x41, 0);
        // the places go past what 6 bits can say
        for (first, place) in [(0x65, 0), (0x41, 30), (0x01, 10), (0x01, 20), (0x41, 60), (0x01, 40), (0x41, 80), (0x01, 70), (0x65, 0), (0x41, 2)] {
            frame(&mut stream, first, place);
        }
        stream.sort();
        assert_eq!(stream.frames.iter().map(|frame| frame.shown).collect::<Vec<_>>(), [1, 4, 2, 3, 6, 5, 8, 7, 9, 10]);
        assert_eq!(stream.frames.iter().map(|frame| frame.key).filter(|key| *key).count(), 2);

        // another sequence with the same number stays among the frames
        stream.headers(&[&a_sequence(80, 45, 0), &a_sequence(40, 20, 0)]);
        let before = stream.data.len();
        frame(&mut stream, 0x65, 0);
        assert_eq!(stream.data.len() - before, 4 + a_sequence(40, 20, 0).len() + 4 + picture(0x65, 0).len());
        let track = stream.finish(25, 1).unwrap();
        assert_eq!((track.width, track.height, track.sequences.len(), track.frames.iter().map(|frame| frame.size as usize).sum::<usize>()), (1280, 720, 1, track.data.len()));
        assert!(Stream::default().finish(25, 1).is_none());
    }
}
