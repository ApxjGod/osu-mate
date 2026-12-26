//! What a file really is, whatever its name says, by how it begins.

use std::fs::File;
use std::io::Read;
use std::path::Path;

/// How far lazer's audio library looks for the beginning of the music.
const FAR: u64 = 16_000;
const NEAR: u64 = 4096;

const AUDIO: [&str; 6] = ["mp3", "ogg", "flac", "wav", "m4a", "aac"];
const IMAGE: [&str; 6] = ["png", "jpg", "bmp", "gif", "webp", "tiff"];

pub fn is_audio(kind: &str) -> bool {
    AUDIO.contains(&kind)
}

pub fn is_image(kind: &str) -> bool {
    IMAGE.contains(&kind)
}

/// Where each kind has its mark; those with two need both.
const MARKS: [(&str, &[(usize, &[u8])]); 13] = [
    ("mp3", &[(0, b"ID3")]),
    ("ogg", &[(0, b"OggS")]),
    ("flac", &[(0, b"fLaC")]),
    ("wav", &[(0, b"RIFF"), (8, b"WAVE")]),
    ("webp", &[(0, b"RIFF"), (8, b"WEBP")]),
    ("m4a", &[(4, b"ftyp")]),
    ("png", &[(0, b"\x89PNG")]),
    ("jpg", &[(0, b"\xFF\xD8\xFF")]),
    ("gif", &[(0, b"GIF8")]),
    ("tiff", &[(0, b"II*\0")]),
    ("tiff", &[(0, b"MM\0*")]),
    ("aac", &[(0, b"\xFF\xF1")]),
    ("aac", &[(0, b"\xFF\xF9")]),
];

/// A name for it, "empty", or nothing if it's none of those above.
pub fn of(start: &[u8]) -> &'static str {
    let marked = |marks: &[(usize, &[u8])]| marks.iter().all(|(at, mark)| start.get(*at..).is_some_and(|there| there.starts_with(mark)));
    if start.is_empty() {
        return "empty";
    }
    let known = MARKS.iter().find(|(_, marks)| marked(marks)).map(|(kind, _)| *kind);
    // MP3s may just begin, or have junk before that. "BM" is too short to be sure before looking for it
    known.or_else(|| has_mp3_frames(start).then_some("mp3")).or_else(|| start.starts_with(b"BM").then_some("bmp")).unwrap_or("")
}

/// The same for a file; none if it can't be read.
pub fn of_file(path: &Path) -> Option<&'static str> {
    let mut file = File::open(path).ok()?;
    let mut start = Vec::new();
    (&mut file).take(NEAR).read_to_end(&mut start).ok()?;
    let kind = of(&start);
    if !kind.is_empty() || (start.len() as u64) < NEAR {
        return Some(kind);
    }
    file.take(FAR - NEAR).read_to_end(&mut start).ok()?;
    Some(of(&start))
}

/// An MP3 is a row of frames, each of which says how long it is. One alone may be chance, but not one
/// that starts right where another ends.
fn has_mp3_frames(bytes: &[u8]) -> bool {
    let frame_at = |at: usize| frame_length(u32::from_be_bytes(*bytes.get(at..)?.first_chunk()?));
    (0..bytes.len()).any(|at| frame_at(at).is_some_and(|length| frame_at(at + length).is_some()))
}

/// How many bytes the MPEG audio frame with this header has.
fn frame_length(header: u32) -> Option<usize> {
    let bits = |from: u32, count: u32| (header >> from & ((1 << count) - 1)) as usize;
    if bits(21, 11) != 0x7FF {
        return None;
    }
    // kbit/s: for MPEG 1's layers I, II, III, then for the later ones' I, and II and III
    const RATES: [[usize; 14]; 5] = [
        [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
        [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
        [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
        [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
        [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    ];
    // MPEG 2 halves the samples per second, 2.5 quarters them
    let (first, slower) = match bits(19, 2) {
        3 => (true, 1),
        2 => (false, 2),
        0 => (false, 4),
        _ => return None,
    };
    let layer = 4 - bits(17, 2);
    let rates = match (first, layer) {
        (_, 4) => return None,
        (true, layer) => RATES[layer - 1],
        (false, 1) => RATES[3],
        (false, _) => RATES[4],
    };
    let bits_a_second = rates.get(bits(12, 4).checked_sub(1)?)? * 1000;
    let samples_a_second = [44_100, 48_000, 32_000].get(bits(10, 2))? / slower;
    let padding = bits(9, 1);
    Some(match layer {
        1 => (12 * bits_a_second / samples_a_second + padding) * 4,
        3 if !first => 72 * bits_a_second / samples_a_second + padding,
        _ => 144 * bits_a_second / samples_a_second + padding,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn by_their_marks() {
        let cases: [(&[u8], &str); 12] = [
            (b"", "empty"),
            (b"ID3\x04\0", "mp3"),
            (b"OggS\0\x02", "ogg"),
            (b"RIFF\0\0\0\0WAVEfmt ", "wav"),
            (b"RIFF\0\0\0\0AVI ", ""),
            (b"\0\0\0\x20ftypM4A ", "m4a"),
            (b"\x89PNG\r\n\x1a\n", "png"),
            (b"\xFF\xD8\xFF\xE0", "jpg"),
            (b"\xFF\xF1\x50\x80", "aac"),
            (b"BM\x36", "bmp"),
            (b"<html>", ""),
            // a file of another game, named .mp3
            (b"\0\0\0\x31\0\x5c\xec\x84\0\0\0\x09\0\0\x10\0\0\0\0\0\x34\x2e\x36", ""),
        ];
        for (start, kind) in cases {
            assert_eq!(of(start), kind, "{start:?}");
        }
    }

    #[test]
    fn mp3s_without_a_mark() {
        // MPEG 1, layer III, 128 kbit/s, 44100 Hz: 417 bytes
        assert_eq!(frame_length(0xFFFB_9000), Some(417));
        assert_eq!(frame_length(0xFFFB_9200), Some(418));
        assert_eq!(frame_length(0xFFF3_9000), Some(261), "MPEG 2, 80 kbit/s at 22050 Hz");
        for none in [0xFFFB_0000, 0xFFFB_F000, 0xFFFB_9C00, 0xFFF9_9000, 0xFFEB_9000, 0x00FB_9000] {
            assert_eq!(frame_length(none), None, "{none:x}");
        }
        let mut file = vec![7; 300];
        for _ in 0..2 {
            file.extend(0xFFFB_9000u32.to_be_bytes());
            file.extend([0; 413]);
        }
        assert_eq!(of(&file), "mp3");
        assert_eq!(of(&file[..717]), "", "only one");
    }
}
