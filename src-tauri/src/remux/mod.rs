//! Old maps have .avi and .flv videos, which no web view plays. If it's H.264 in there, only the container is
//! wrong: the frames are put into an .mp4 as they are, which takes no time and loses nothing. Anything else would
//! have to be decoded; those maps go on with their picture.
//!
//! The .mp4s are kept in the cache. The window asks for them like for the library's files, by a key of their own.

use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::pools::md5_of;

mod avi;
mod flv;
mod h264;
mod mp4;

const PREFIX: &str = "mp4-";
/// Has to change when the .mp4s come out differently, so that all are made anew.
const VERSION: u32 = 1;

fn folder(cache: &Path) -> PathBuf {
    cache.join("videos")
}

/// The file for a key, if it's one of these.
pub fn served(cache: &Path, key: &str) -> Option<PathBuf> {
    let id = key.strip_prefix(PREFIX).filter(|id| id.len() == 32 && id.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))?;
    Some(folder(cache).join(id).with_extension("mp4")).filter(|file| file.is_file())
}

/// By how a file begins, if it's a video that has to go into an .mp4.
pub fn wants(start: &[u8]) -> bool {
    avi::is(start) || flv::is(start)
}

/// The key for a video of the library as an .mp4, which is made the first time. None if that can't be done.
pub fn mp4_for(cache: &Path, key: &str, video: &Path) -> Option<String> {
    const LARGEST: u64 = 1 << 30;

    let id = md5_of(&format!("{VERSION}:{key}"));
    let folder = folder(cache);
    let [made, never, unfinished] = ["mp4", "none", "part"].map(|kind| folder.join(&id).with_extension(kind));
    let key = format!("{PREFIX}{id}");
    if made.is_file() {
        // the ones that weren't needed for the longest time go first
        File::options().write(true).open(made).and_then(|file| file.set_modified(SystemTime::now())).ok();
        return Some(key);
    }
    if never.is_file() || fs::metadata(video).ok()?.len() > LARGEST {
        return None;
    }
    let mp4 = convert(&fs::read(video).ok()?);
    fs::create_dir_all(&folder).ok()?;
    let Some(mp4) = mp4 else {
        fs::write(never, "").ok();
        return None;
    };
    fs::write(&unfinished, mp4).and_then(|()| fs::rename(unfinished, &made)).ok()?;
    make_room(&folder, &made);
    Some(key)
}

fn make_room(folder: &Path, newest: &Path) {
    const MOST: u64 = 3 << 30;

    let mut videos: Vec<_> = fs::read_dir(folder).into_iter().flatten().flatten().filter_map(|file| {
        let about = file.metadata().ok()?;
        Some((about.modified().ok()?, about.len(), file.path()))
    }).collect();
    videos.sort();
    let mut all: u64 = videos.iter().map(|(_, size, _)| size).sum();
    for (_, size, file) in videos.iter().filter(|(.., file)| file != newest) {
        if all <= MOST {
            break;
        }
        if fs::remove_file(file).is_ok() {
            all -= size;
        }
    }
}

fn convert(video: &[u8]) -> Option<Vec<u8>> {
    let track = if avi::is(video) { avi::read(video) } else { flv::read(video) };
    track.map(|track| mp4::write(&track))
}

/// What's left of some bytes.
struct Bytes<'a>(&'a [u8]);

impl<'a> Bytes<'a> {
    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let (taken, rest) = self.0.split_at_checked(count)?;
        self.0 = rest;
        Some(taken)
    }
    /// As much as there is.
    fn up_to(&mut self, count: usize) -> &'a [u8] {
        self.take(count.min(self.0.len())).unwrap_or_default()
    }
    /// A number of up to 4 bytes, the largest part first.
    fn number(&mut self, bytes: usize) -> Option<u32> {
        Some(self.take(bytes)?.iter().fold(0, |number, byte| number << 8 | u32::from(*byte)))
    }
    /// The smallest part first.
    fn turned(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn made_once() {
        let cache = std::env::temp_dir().join(format!("osu-mate-remux-{}", crate::entry::id()));
        fs::create_dir_all(&cache).unwrap();
        let video = |name: &str, bytes: &[u8]| {
            fs::write(cache.join(name), bytes).unwrap();
            cache.join(name)
        };
        let good = video("good.avi", &avi::tests::an_avi(b"H264"));
        let key = mp4_for(&cache, "abc", &good).unwrap();
        let made = served(&cache, &key).unwrap();
        assert!(fs::read(&made).unwrap()[4..].starts_with(b"ftyp"));
        // now it's there, whatever becomes of the video
        fs::write(&good, "").unwrap();
        assert_eq!(mp4_for(&cache, "abc", &good), Some(key.clone()));
        assert_eq!(mp4_for(&cache, "else", &good), None);
        fs::write(&good, avi::tests::an_avi(b"H264")).unwrap();
        assert_eq!(mp4_for(&cache, "else", &good), None);
        assert_eq!([format!("mp4-{}", "0".repeat(32)), "mp4-../../good".into(), key.replace("mp4-", "")].map(|key| served(&cache, &key)), [None, None, None]);
        make_room(&folder(&cache), &made);
        assert!(made.is_file());
        fs::remove_dir_all(cache).unwrap();
    }

    #[test]
    fn only_h264() {
        assert!(wants(&avi::tests::an_avi(b"XVID")) && wants(b"FLV\x01\x01\0\0\0\x09") && !wants(b"RIFF1234WAVE") && !wants(b""));
        assert!([&avi::tests::an_avi(b"XVID")[..], b"FLV\x01\x01\0\0\0\x09", b"RIFF\0\0\0\0AVI ", b"no video"].into_iter().all(|video| convert(video).is_none()));
    }
}
