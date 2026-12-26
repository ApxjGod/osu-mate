//! Looks a downloaded `.osz` over before a game gets it. Download sites are run by players, so a
//! file could be the wrong set, broken, or made to do harm. Nothing is unpacked to disk for this:
//! the list of files says most of it, and each difficulty names the set it belongs to.

use std::fmt;
use std::fs::File;
use std::io::Read;
use std::path::Path;

use zip::ZipArchive;

const MIB: u64 = 1 << 20;

/// The largest download taken. Real sets with a video stay well below it.
pub const MAX_DOWNLOAD: u64 = 500 * MIB;

/// What a set may be at most once unpacked.
struct Limits {
    files: usize,
    bytes: u64,
    /// files up to this size may shrink as much as they like
    small: u64,
    /// larger ones may not grow more than this many times
    growth: u64,
}

const LIMITS: Limits = Limits { files: 5_000, bytes: 2_048 * MIB, small: 16 * MIB, growth: 200 };

/// The set number is among the first lines of a difficulty.
const TOP_OF_FILE: u64 = MIB / 4;

/// Why a file isn't taken.
#[derive(Debug, PartialEq)]
enum Fault {
    NotAnArchive,
    Unreadable(String),
    TooManyFiles(usize),
    TooBig(u64),
    Escapes(String),
    Bomb { name: String, times: u64 },
    NoCharts,
    OtherSet { found: u32, wanted: u32 },
}

impl fmt::Display for Fault {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Fault::NotAnArchive => f.write_str("not a beatmap archive"),
            Fault::Unreadable(why) => f.write_str(why),
            Fault::TooManyFiles(n) => write!(f, "{n} files in the archive"),
            Fault::TooBig(bytes) => write!(f, "{} MB unpacked", bytes / MIB),
            Fault::Escapes(name) => write!(f, "a file that leaves the set's folder ({name})"),
            Fault::Bomb { name, times } => write!(f, "a file that unpacks {times}x bigger ({name})"),
            Fault::NoCharts => f.write_str("no difficulties in the archive"),
            Fault::OtherSet { found, wanted } => write!(f, "set {found} instead of {wanted}"),
        }
    }
}

fn unreadable(e: impl fmt::Display) -> Fault {
    Fault::Unreadable(e.to_string())
}

/// Whether the file at `path` can go to a game as set `set`; if not, the reason in words.
pub fn check_set(path: &Path, set: u32) -> Result<(), String> {
    look_over(path, set).map_err(|fault| fault.to_string())
}

fn look_over(path: &Path, wanted: u32) -> Result<(), Fault> {
    let mut archive = ZipArchive::new(File::open(path).map_err(unreadable)?).map_err(|_| Fault::NotAnArchive)?;
    let charts = contents(&mut archive)?;
    if charts.is_empty() {
        return Err(Fault::NoCharts);
    }
    for index in charts {
        let mut top = Vec::new();
        archive.by_index(index).map_err(unreadable)?.take(TOP_OF_FILE).read_to_end(&mut top).map_err(unreadable)?;
        match named_set(&top) {
            Some(found) if found != wanted => return Err(Fault::OtherSet { found, wanted }),
            _ => {}
        }
    }
    Ok(())
}

/// Goes through the list of files; gives the difficulties' places in it.
fn contents(archive: &mut ZipArchive<File>) -> Result<Vec<usize>, Fault> {
    if archive.len() > LIMITS.files {
        return Err(Fault::TooManyFiles(archive.len()));
    }
    let (mut total, mut charts) = (0u64, Vec::new());
    for index in 0..archive.len() {
        let file = archive.by_index_raw(index).map_err(unreadable)?;
        let name = file.name().map_err(|_| unreadable("a file name that isn't readable"))?.replace('\\', "/");
        if escapes(&name) {
            return Err(Fault::Escapes(name));
        }
        let times = file.size() / file.compressed_size().max(1);
        if file.size() > LIMITS.small && times > LIMITS.growth {
            return Err(Fault::Bomb { name, times });
        }
        total = total.saturating_add(file.size());
        if Path::new(&name).extension().is_some_and(|ext| ext.eq_ignore_ascii_case("osu")) {
            charts.push(index);
        }
    }
    if total > LIMITS.bytes { Err(Fault::TooBig(total)) } else { Ok(charts) }
}

/// A name that would land outside the set's folder: from the root, on a drive, or upwards.
fn escapes(name: &str) -> bool {
    name.starts_with('/') || name.contains([':', '\0']) || name.split('/').any(|step| step == "..")
}

/// The set a difficulty says it's from. Unsubmitted maps say -1 and very old ones nothing.
fn named_set(top: &[u8]) -> Option<u32> {
    const FIELD: &str = "BeatmapSetID:";
    let text = String::from_utf8_lossy(top);
    let value = text.lines().find_map(|line| line.trim().strip_prefix(FIELD))?;
    value.trim().parse().ok().filter(|&id: &u32| id != 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::write::{SimpleFileOptions, ZipWriter};

    /// The verdict on an archive with these files, asked for as set 42.
    fn verdict(name: &str, files: &[(&str, Vec<u8>)]) -> Result<(), Fault> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, body) in files {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(body).unwrap();
        }
        judge(name, zip.finish().unwrap().into_inner())
    }

    fn judge(name: &str, bytes: Vec<u8>) -> Result<(), Fault> {
        let path = std::env::temp_dir().join(format!("osu-mate-osz-{name}-{}", std::process::id()));
        std::fs::write(&path, bytes).unwrap();
        let verdict = look_over(&path, 42);
        std::fs::remove_file(path).ok();
        verdict
    }

    fn chart(set: &str) -> Vec<u8> {
        format!("osu file format v14\r\n[Metadata]\r\nTitle:Test\r\n{set}\r\n").into_bytes()
    }

    #[test]
    fn takes_the_right_set_and_ones_that_dont_say() {
        assert_eq!(verdict("right", &[("a.osu", chart("BeatmapSetID:42")), ("song.mp3", vec![1; 9])]), Ok(()));
        assert_eq!(verdict("unsubmitted", &[("a.OSU", chart("BeatmapSetID:-1"))]), Ok(()));
        assert_eq!(verdict("ancient", &[("a.osu", chart(""))]), Ok(()));
    }

    #[test]
    fn one_foreign_difficulty_is_enough_to_refuse() {
        let files = [("a.osu", chart("BeatmapSetID:42")), ("b.osu", chart("BeatmapSetID: 7"))];
        assert_eq!(verdict("foreign", &files), Err(Fault::OtherSet { found: 7, wanted: 42 }));
    }

    #[test]
    fn nothing_may_land_outside_the_folder() {
        for name in ["../a.osu", "sb/../../a.osu", "/etc/a.osu", "C:/a.osu", "..\\a.osu"] {
            assert!(escapes(&name.replace('\\', "/")), "{name}");
        }
        assert!(!escapes("sb/dots..in..names.png"));
        assert!(matches!(verdict("escape", &[("x/../../a.osu", chart(""))]), Err(Fault::Escapes(_))));
    }

    #[test]
    fn refuses_what_isnt_a_set_or_grows_too_much() {
        assert_eq!(judge("text", b"<html>not found</html>".to_vec()), Err(Fault::NotAnArchive));
        assert_eq!(verdict("song-only", &[("song.mp3", vec![0; 4])]), Err(Fault::NoCharts));
        let zeros = vec![0; LIMITS.small as usize + 1];
        assert!(matches!(verdict("bomb", &[("a.osu", chart("")), ("bg.png", zeros)]), Err(Fault::Bomb { times, .. }) if times > LIMITS.growth));
    }

    #[test]
    fn says_why_in_words() {
        assert_eq!(Fault::OtherSet { found: 7, wanted: 42 }.to_string(), "set 7 instead of 42");
        assert_eq!(Fault::TooBig(3 * MIB).to_string(), "3 MB unpacked");
        assert_eq!(check_set(Path::new("does-not-exist.osz"), 1).map_err(|why| why.is_empty()), Err(false));
    }
}
