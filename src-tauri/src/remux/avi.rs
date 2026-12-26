//! AVI: chunks with a name and a length, some of which are lists of others. The frames have no times, only a rate.

use super::h264::{after_lengths, after_marks, has_marks, record, Stream, Track};
use super::Bytes;

pub fn is(start: &[u8]) -> bool {
    start.starts_with(b"RIFF") && start.get(8..12) == Some(b"AVI ")
}

fn chunks(data: &[u8]) -> impl Iterator<Item = (&[u8], &[u8])> {
    let mut data = Bytes(data);
    std::iter::from_fn(move || {
        let (name, size) = (data.take(4)?, data.turned()? as usize);
        // the last one may be cut off
        let content = data.up_to(size);
        data.up_to(size % 2);
        Some((name, content))
    })
}

/// Lists with this name.
fn lists<'a>(data: &'a [u8], name: &'a [u8; 4]) -> impl Iterator<Item = &'a [u8]> {
    chunks(data).filter(|(kind, _)| *kind == b"LIST").filter_map(move |(_, content)| content.strip_prefix(name))
}

fn chunk<'a>(data: &'a [u8], name: &[u8; 4]) -> Option<&'a [u8]> {
    chunks(data).find(|(kind, _)| *kind == name).map(|(_, content)| content)
}

/// Two streams can be interleaved by lists of their own.
fn frames<'a>(movie: &'a [u8], ours: &impl Fn(&[u8]) -> bool, found: &mut Vec<&'a [u8]>) {
    for (name, content) in chunks(movie) {
        match content.strip_prefix(b"rec ") {
            Some(both) if name == b"LIST" => frames(both, ours, found),
            _ if ours(name) => found.push(content),
            _ => {}
        }
    }
}

fn number(data: &[u8], at: usize) -> Option<u32> {
    Bytes(data.get(at..)?).turned()
}

fn is_h264(name: Option<&[u8]>) -> bool {
    let known: [&[u8]; 6] = [b"h264", b"x264", b"avc1", b"davc", b"vssh", b"v264"];
    name.is_some_and(|name| known.contains(&&name.to_ascii_lowercase()[..]))
}

pub fn read(video: &[u8]) -> Option<Track> {
    // a large file has several of these
    let parts: Vec<&[u8]> = chunks(video).take_while(|(name, _)| *name == b"RIFF").filter_map(|(_, part)| part.get(4..)).collect();
    let mut streams = parts.iter().flat_map(|part| lists(part, b"hdrl")).flat_map(|headers| lists(headers, b"strl"));
    let (nth, stream) = streams.by_ref().enumerate().find(|(_, stream)| chunk(stream, b"strh").is_some_and(|about| about.starts_with(b"vids")))?;
    let (about, format) = (chunk(stream, b"strh")?, chunk(stream, b"strf")?);
    if !is_h264(about.get(4..8)) && !is_h264(format.get(16..20)) {
        return None;
    }
    let names = ["dc", "db"].map(|kind| format!("{nth:02}{kind}"));
    let ours = |name: &[u8]| names.iter().any(|ours| ours.as_bytes() == name);
    let mut found = Vec::new();
    parts.iter().flat_map(|part| lists(part, b"movi")).for_each(|movie| frames(movie, &ours, &mut found));
    // the index says which ones a player can begin with. If it's about others it's no help
    let index = parts.iter().filter_map(|part| chunk(part, b"idx1")).next_back().unwrap_or_default();
    let keys: Vec<bool> = index.chunks_exact(16).filter(|entry| ours(&entry[..4])).map(|entry| entry[4] & 0x10 != 0).collect();
    let is_key = |nth: usize| keys.len() == found.len() && keys[nth];

    let mut stream = Stream::default();
    let extra = format.get(40..).unwrap_or_default();
    let described = record(extra).filter(|_| extra.len() > 6);
    match &described {
        Some((_, headers)) => stream.headers(headers),
        None if has_marks(extra) => stream.headers(&after_marks(extra)),
        None => {}
    }
    // a length can look just like a mark, so with a record it's lengths if that works out
    let units = |frame| {
        let size = described.as_ref().map_or(4, |(size, _)| *size);
        let lengths = after_lengths(frame, size);
        let sure = described.is_some() && lengths.as_ref().is_some_and(|units| units.iter().all(|unit| unit[0] < 0x80));
        if has_marks(frame) && !sure { after_marks(frame) } else { lengths.unwrap_or_default() }
    };
    let (mut length, mut second) = number(about, 20).zip(number(about, 24)).filter(|(length, second)| *length > 0 && *second > 0).unwrap_or((1, 25));
    let both = (1..=length.min(second)).rev().find(|both| length % both == 0 && second % both == 0)?;
    (length, second) = (length / both, second / both);
    // an empty one is the last one again
    for (nth, frame) in found.iter().enumerate().filter(|(_, frame)| !frame.is_empty()) {
        stream.frame(&units(frame), nth as i64 * i64::from(length), None, is_key(nth));
    }
    stream.sort();
    stream.finish(second, length.into())
}

#[cfg(test)]
pub mod tests {
    use super::super::h264::tests::{a_sequence, parameters, picture};
    use super::*;

    fn a_chunk(name: &[u8; 4], content: &[Vec<u8>]) -> Vec<u8> {
        let mut content = content.concat();
        let size = (content.len() as u32).to_le_bytes();
        content.resize(content.len().next_multiple_of(2), 0);
        [&name[..], &size, &content].concat()
    }
    fn a_list(name: &[u8; 4], content: &[Vec<u8>]) -> Vec<u8> {
        a_chunk(b"LIST", &[&[name.to_vec()], content].concat())
    }

    /// 25 frames a second: a fresh one, one that's shown as the fourth, the two before it, the same again, and another.
    pub fn an_avi(codec: &[u8; 4]) -> Vec<u8> {
        let marked = |units: &[Vec<u8>]| units.iter().flat_map(|unit| [&[0, 0, 0, 1], &unit[..]].concat()).collect::<Vec<u8>>();
        let about = [&b"vids"[..], codec, &[0; 12], &2_u32.to_le_bytes(), &50_u32.to_le_bytes(), &[0; 28]].concat();
        let format = [&[0; 16][..], codec, &[0; 20]].concat();
        let sound = a_list(b"strl", &[a_chunk(b"strh", &[b"auds".to_vec()])]);
        let headers = a_list(b"hdrl", &[sound, a_list(b"strl", &[a_chunk(b"strh", &[about]), a_chunk(b"strf", &[format])])]);
        let first = marked(&[vec![0x09, 0xf0], a_sequence(80, 45, 0), parameters(), picture(0x65, 0)]);
        let others = [picture(0x41, 6), picture(0x01, 2), picture(0x01, 4)].map(|one| marked(&[one]));
        let [a, b, c] = others.map(|frame| a_chunk(b"01dc", &[frame]));
        let last = a_chunk(b"01dc", &[marked(&[picture(0x41, 8)])]);
        let movie = a_list(b"movi", &[a_chunk(b"00wb", &[vec![1, 2, 3]]), a_chunk(b"01dc", &[first]), a_list(b"rec ", &[a, b]), c, a_chunk(b"01dc", &[]), last]);
        a_chunk(b"RIFF", &[b"AVI ".to_vec(), headers, movie])
    }

    #[test]
    fn frames_of_an_avi() {
        let track = read(&an_avi(b"H264")).unwrap();
        assert_eq!((track.second, track.last, track.width, track.height), (25, 1, 1280, 720));
        assert_eq!(track.frames.iter().map(|frame| (frame.decoded, frame.shown, frame.key)).collect::<Vec<_>>(), [(0, 0, true), (1, 3, false), (2, 1, false), (3, 2, false), (5, 5, false)]);
        // the headers are taken out
        assert_eq!((track.sequences, track.parameters), (vec![a_sequence(80, 45, 0)], vec![parameters()]));
        assert_eq!(track.data[..track.frames[0].size as usize], [&(picture(0x65, 0).len() as u32).to_be_bytes()[..], &picture(0x65, 0)].concat());
        // the end is missing
        let whole = an_avi(b"avc1");
        assert_eq!(read(&whole[..whole.len() - 5]).unwrap().frames.len(), 5);
        assert!(read(&whole[..200]).is_none() && read(&an_avi(b"XVID")).is_none());
    }
}
