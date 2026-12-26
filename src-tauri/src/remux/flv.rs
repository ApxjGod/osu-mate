//! FLV: one tag after the other, each with a time in ms. H.264 has its headers in a tag of their own.

use super::h264::{after_lengths, record, Stream, Track};
use super::Bytes;

pub fn is(start: &[u8]) -> bool {
    start.starts_with(b"FLV") && start.len() >= 9
}

struct Tag<'a> {
    /// 9 for video. Encrypted ones have a bit more.
    kind: u32,
    time: i64,
    content: &'a [u8],
}

fn tags(video: &[u8]) -> impl Iterator<Item = Tag<'_>> {
    let mut data = Bytes(video);
    let begins = data.take(5).and_then(|_| data.number(4)).unwrap_or(0) as usize;
    // each one is followed by its size, and so is the header
    let mut data = Bytes(video.get(begins + 4..).unwrap_or_default());
    std::iter::from_fn(move || {
        let (kind, size) = (data.number(1)?, data.number(3)?);
        let time = data.number(3)? | data.number(1)? << 24;
        data.take(3)?;
        let content = data.up_to(size as usize);
        data.up_to(4);
        Some(Tag { kind, time: time.into(), content })
    })
}

pub fn read(video: &[u8]) -> Option<Track> {
    const H264: u32 = 7;
    let mut stream = Stream::default();
    let mut length_size = 4;
    let mut any = false;
    for Tag { time, content, .. } in tags(video).filter(|tag| tag.kind == 9 && tag.content.len() >= 5) {
        let mut content = Bytes(content);
        let (start, what, later) = (content.number(1)?, content.number(1)?, content.number(3)?);
        let (frame, codec) = (start >> 4, start & 0xf);
        match (codec, frame) {
            // from 8 on it's another format, with a name for the codec
            (_, 8..) => return None,
            // that's a command
            (H264, 5) => continue,
            (H264, _) => any = true,
            _ if any => continue,
            _ => return None,
        }
        match what {
            0 => if let Some((size, headers)) = record(content.0) {
                length_size = size;
                stream.headers(&headers);
            },
            1 => {
                // how much later than decoded it's shown, or earlier
                let later = i64::from((later << 8) as i32 >> 8);
                let decoded = stream.frames.last().map_or(time, |last| time.max(last.decoded + 1));
                let units = after_lengths(content.0, length_size).unwrap_or_default();
                stream.frame(&units, decoded, Some(decoded + later), frame == 1);
            }
            _ => {}
        }
    }
    let last = if let [.., before, last] = &stream.frames[..] { last.decoded - before.decoded } else { 40 };
    stream.finish(1000, last)
}

#[cfg(test)]
pub mod tests {
    use super::super::h264::tests::{a_sequence, parameters, picture};
    use super::*;

    fn a_tag(kind: u8, time: u32, content: &[u8]) -> Vec<u8> {
        let size = content.len() as u32;
        let [longest, time @ ..] = time.to_be_bytes();
        [&[kind], &size.to_be_bytes()[1..], &time, &[longest, 0, 0, 0], content, &(size + 11).to_be_bytes()].concat()
    }
    fn sized(unit: &[u8], bytes: usize) -> Vec<u8> {
        [&(unit.len() as u32).to_be_bytes()[4 - bytes..], unit].concat()
    }
    /// 25 frames a second. The second one is shown last.
    pub fn an_flv() -> Vec<u8> {
        let headers = [&[1, 100, 0, 40, 0xff, 0xe1][..], &sized(&a_sequence(80, 45, 0), 2), &[1], &sized(&parameters(), 2)].concat();
        let frame = |start: u8, later: i32, unit: &[u8]| [&[start, 1], &later.to_be_bytes()[1..], &sized(unit, 4)].concat();
        [
            b"FLV\x01\x01\0\0\0\x09\0\0\0\0".to_vec(),
            a_tag(8, 0, &[0; 9]),
            a_tag(9, 0, &[&[0x17, 0, 0, 0, 0], &headers[..]].concat()),
            a_tag(9, 0, &frame(0x17, 40, &picture(0x65, 0))),
            a_tag(9, 40, &frame(0x27, 80, &picture(0x41, 4))),
            a_tag(9, 80, &frame(0x27, 0, &picture(0x01, 2))),
            a_tag(9, 80, &frame(0x27, -1, &picture(0x41, 6))),
        ]
        .concat()
    }

    #[test]
    fn frames_of_an_flv() {
        let track = read(&an_flv()).unwrap();
        assert_eq!((track.second, track.last, track.width, track.sequences.len(), track.parameters.len()), (1000, 1, 1280, 1, 1));
        assert_eq!(track.frames.iter().map(|frame| (frame.decoded, frame.shown, frame.key)).collect::<Vec<_>>(), [(0, 40, true), (40, 120, false), (80, 80, false), (81, 80, false)]);
        let with = |start: u8| read(&[&b"FLV\x01\x01\0\0\0\x09\0\0\0\0"[..], &a_tag(9, 0, &[start, 1, 0, 0, 0, 0])].concat()).is_none();
        // another codec, a new kind of FLV, and one that's broken
        assert!(with(0x12) && with(0x97) && with(0x17));
    }
}
