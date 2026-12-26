//! Writes an .mp4: boxes in boxes, which describe the video before all of its frames come in one piece.

use super::h264::Track;

#[derive(Default)]
struct Boxes(Vec<u8>);

impl Boxes {
    /// A box with its size, whatever goes into it.
    fn put(&mut self, name: &[u8; 4], fill: impl FnOnce(&mut Self)) {
        let start = self.0.len();
        self.bytes(&[0; 4]).bytes(name);
        fill(self);
        let size = (self.0.len() - start) as u32;
        self.0[start..start + 4].copy_from_slice(&size.to_be_bytes());
    }
    /// One that has a version and flags.
    fn full(&mut self, name: &[u8; 4], version: u8, flags: u8, fill: impl FnOnce(&mut Self)) {
        self.put(name, |own| {
            own.bytes(&[version, 0, 0, flags]);
            fill(own);
        });
    }
    /// One with a list.
    fn table<const N: usize>(&mut self, name: &[u8; 4], rows: &[[u32; N]]) {
        self.full(name, 0, 0, |own| {
            own.numbers(&[rows.len() as u32]).numbers(rows.as_flattened());
        });
    }
    fn bytes(&mut self, bytes: &[u8]) -> &mut Self {
        self.0.extend(bytes);
        self
    }
    fn zeros(&mut self, count: usize) -> &mut Self {
        self.0.resize(self.0.len() + count, 0);
        self
    }
    fn small(&mut self, number: u32) -> &mut Self {
        self.bytes(&u16::try_from(number).unwrap_or(u16::MAX).to_be_bytes())
    }
    fn numbers(&mut self, numbers: &[u32]) -> &mut Self {
        numbers.iter().for_each(|number| { self.bytes(&number.to_be_bytes()); });
        self
    }
    fn long(&mut self, number: u64) -> &mut Self {
        self.bytes(&number.to_be_bytes())
    }
}

/// How often the same value comes one after the other.
fn counted(values: impl Iterator<Item = i64>) -> Vec<[u32; 2]> {
    let mut runs: Vec<[u32; 2]> = Vec::new();
    for value in values.map(|value| value as u32) {
        match runs.last_mut() {
            Some([count, last]) if *last == value => *count += 1,
            _ => runs.push([1, value]),
        }
    }
    runs
}

/// A picture that's neither turned nor stretched.
const STRAIGHT: [u32; 9] = [1 << 16, 0, 0, 0, 1 << 16, 0, 0, 0, 1 << 30];

pub fn write(track: &Track) -> Vec<u8> {
    let frames = &track.frames;
    let start = frames[0].decoded;
    let length = (frames[frames.len() - 1].decoded + track.last - start).max(1) as u64;
    // none can be shown before it's decoded, so all are shown this much later, and the video begins there
    let late = frames.iter().map(|frame| frame.decoded - frame.shown).fold(0, i64::max);
    let first = frames.iter().map(|frame| frame.shown - start + late).min().unwrap_or(0).max(0) as u64;
    let ends = frames[1..].iter().map(|next| next.decoded).chain([frames[frames.len() - 1].decoded + track.last]);
    let lengths = counted(frames.iter().zip(ends).map(|(frame, end)| (end - frame.decoded).max(1)));
    let delays = counted(frames.iter().map(|frame| frame.shown - frame.decoded + late));
    let keys: Vec<[u32; 1]> = (1..).zip(frames).filter(|(_, frame)| frame.key).map(|(nth, _)| [nth]).collect();

    let mut data_at = 0;
    let mut file = Boxes(Vec::with_capacity(track.data.len() + 20 * frames.len() + 1000));
    file.put(b"ftyp", |own| { own.bytes(b"isom\0\0\x02\0isomiso2avc1mp41"); });
    file.put(b"moov", |movie| {
        movie.full(b"mvhd", 1, 0, |own| {
            own.zeros(16).numbers(&[track.second]).long(length);
            // normal speed and full volume
            own.numbers(&[1 << 16]).bytes(&[1, 0]).zeros(10).numbers(&STRAIGHT).zeros(24).numbers(&[2]);
        });
        movie.put(b"trak", |own| {
            own.full(b"tkhd", 1, 3, |own| {
                own.zeros(16).numbers(&[1, 0]).long(length).zeros(16).numbers(&STRAIGHT);
                own.numbers(&[track.width << 16, track.height << 16]);
            });
            own.put(b"edts", |own| own.full(b"elst", 1, 0, |own| { own.numbers(&[1]).long(length).long(first).bytes(&[0, 1, 0, 0]); }));
            own.put(b"mdia", |own| {
                // in no language
                own.full(b"mdhd", 1, 0, |own| { own.zeros(16).numbers(&[track.second]).long(length).bytes(&[0x55, 0xc4, 0, 0]); });
                own.full(b"hdlr", 0, 0, |own| { own.zeros(4).bytes(b"vide").zeros(12).bytes(b"VideoHandler\0"); });
                own.put(b"minf", |own| {
                    own.full(b"vmhd", 0, 1, |own| { own.zeros(8); });
                    // the frames are in this file
                    own.put(b"dinf", |own| own.full(b"dref", 0, 0, |own| own.numbers(&[1]).full(b"url ", 0, 1, |_| {})));
                    own.put(b"stbl", |own| {
                        own.full(b"stsd", 0, 0, |own| own.numbers(&[1]).put(b"avc1", |own| codec(own, track)));
                        own.table(b"stts", &lengths);
                        if delays != [[frames.len() as u32, 0]] {
                            own.table(b"ctts", &delays);
                        }
                        if keys.len() < frames.len() {
                            own.table(b"stss", &keys);
                        }
                        // all in one piece
                        own.table(b"stsc", &[[1, frames.len() as u32, 1]]);
                        own.full(b"stsz", 0, 0, |own| {
                            own.numbers(&[0, frames.len() as u32]);
                            frames.iter().for_each(|frame| { own.numbers(&[frame.size]); });
                        });
                        own.full(b"co64", 0, 0, |own| {
                            own.numbers(&[1]);
                            data_at = own.0.len();
                            own.long(0);
                        });
                    });
                });
            });
        });
    });
    let data = (file.0.len() + 8) as u64;
    file.0[data_at..data_at + 8].copy_from_slice(&data.to_be_bytes());
    file.put(b"mdat", |own| { own.bytes(&track.data); });
    file.0
}

fn codec(own: &mut Boxes, track: &Track) {
    own.zeros(6).small(1).zeros(16).small(track.width).small(track.height);
    // 72 pixels to an inch, one frame at a time, 24 bits
    own.numbers(&[72 << 16, 72 << 16, 0]).small(1).zeros(32).bytes(&[0, 24, 0xff, 0xff]);
    own.put(b"avcC", |own| {
        own.bytes(&[1]).bytes(&track.sequences[0][1..4]).bytes(&[0xff]);
        for (headers, unused) in [(&track.sequences, 0xe0), (&track.parameters, 0)] {
            own.bytes(&[unused | headers.len() as u8]);
            headers.iter().for_each(|header| { own.small(header.len() as u32).bytes(header); });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::super::h264::tests::{a_sequence, parameters, picture};
    use super::super::{avi, flv, Bytes};
    use super::*;

    /// What's in a box, by the names of those it's in.
    fn find<'a>(data: &'a [u8], path: &str) -> Option<&'a [u8]> {
        let (name, inner) = path.split_once('/').map_or((path, None), |(name, inner)| (name, Some(inner)));
        let mut data = Bytes(data);
        while let Some(size) = data.number(4) {
            let (kind, content) = (data.take(4)?, data.take(size as usize - 8)?);
            if kind == name.as_bytes() {
                let before = [("stsd", 8), ("avc1", 78)].iter().find(|(kind, _)| *kind == name).map_or(0, |(_, size)| *size);
                return inner.map_or(Some(content), |inner| find(&content[before..], inner));
            }
        }
        None
    }
    fn table(mp4: &[u8], name: &str) -> Vec<u32> {
        let content = find(mp4, &format!("moov/trak/mdia/minf/stbl/{name}")).unwrap_or_default();
        content.chunks(4).skip(1).map(|number| Bytes(number).number(4).unwrap()).collect()
    }
    fn begins_at(mp4: &[u8]) -> u32 {
        Bytes(&find(mp4, "moov/trak/edts/elst").unwrap()[20..]).number(4).unwrap()
    }

    #[test]
    fn an_avi_as_mp4() {
        let mp4 = write(&avi::read(&avi::tests::an_avi(b"H264")).unwrap());
        // decoded at 0, 1, 2, 3 and 5, shown at 0, 3, 1, 2 and 5
        assert_eq!(table(&mp4, "stts"), [3, 3, 1, 1, 2, 1, 1]);
        assert_eq!((table(&mp4, "ctts"), begins_at(&mp4)), (vec![4, 1, 1, 1, 3, 2, 0, 1, 1], 1));
        assert_eq!((table(&mp4, "stss"), table(&mp4, "stsc"), table(&mp4, "stsz")[1]), (vec![1, 1], vec![1, 1, 5, 1], 5));
        let data = &mp4[table(&mp4, "co64")[2] as usize..];
        assert_eq!((data, &data[4..5]), (find(&mp4, "mdat").unwrap(), &[0x65][..]));
        let codec = find(&mp4, "moov/trak/mdia/minf/stbl/stsd/avc1").unwrap();
        assert_eq!(codec[24..28], [5, 0, 2, 208]);
        let record = super::super::h264::record(find(&codec[78..], "avcC").unwrap()).unwrap();
        assert_eq!(record, (4, vec![&a_sequence(80, 45, 0)[..], &parameters()]));
    }

    #[test]
    fn an_flv_as_mp4() {
        let mp4 = write(&flv::read(&flv::tests::an_flv()).unwrap());
        assert_eq!((table(&mp4, "stts"), table(&mp4, "ctts"), begins_at(&mp4)), (vec![2, 2, 40, 2, 1], vec![4, 1, 41, 1, 81, 1, 1, 1, 0], 41));
        assert_eq!(table(&mp4, "stsz")[2], 4 + picture(0x65, 0).len() as u32);
    }
}
