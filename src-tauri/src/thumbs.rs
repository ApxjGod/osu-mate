//! Small pictures of the maps' backgrounds, made once and kept. The backgrounds themselves are up to 4K,
//! and a list of them would be all the webview ever does.

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::thread::available_parallelism;

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, ImageReader, Limits};

use crate::error::{Error, Result};

/// The sizes there are. Others get the next one up.
const WIDTHS: [u32; 4] = [160, 360, 640, 1280];
const QUALITY: u8 = 84;
/// what a background may be at most: pixels to a side, and memory while it's read
const LARGEST: u32 = 12_000;
const MEMORY: u64 = 128 << 20;
/// about as many as fit on a screen
const PATIENT: usize = 48;

/// Who may work now. After a quick scroll hundreds of pictures are wanted, most of which are out of
/// sight again: the last to ask goes first, and those who have waited longest are sent away.
struct Desk {
    working: usize,
    waiting: Vec<Sender<()>>,
}
static DESK: Mutex<Desk> = Mutex::new(Desk { working: 0, waiting: Vec::new() });

/// A place to work at, for as long as it's held.
struct Place;

impl Place {
    fn desk() -> MutexGuard<'static, Desk> {
        DESK.lock().unwrap_or_else(PoisonError::into_inner)
    }
    /// Half of the processor at most, the webview has things to do as well.
    fn all() -> usize {
        available_parallelism().map_or(2, |cores| (cores.get() / 2).clamp(1, 4))
    }
    /// None: too many others came after.
    fn take() -> Option<Place> {
        let mut desk = Self::desk();
        if desk.working < Self::all() {
            desk.working += 1;
            return Some(Place);
        }
        let (call, called) = channel();
        desk.waiting.push(call);
        if desk.waiting.len() > PATIENT {
            desk.waiting.remove(0);
        }
        drop(desk);
        called.recv().ok().map(|()| Place)
    }
}
impl Drop for Place {
    fn drop(&mut self) {
        let mut desk = Self::desk();
        // the place goes straight to the next one
        while let Some(next) = desk.waiting.pop() {
            if next.send(()).is_ok() {
                return;
            }
        }
        desk.working -= 1;
    }
}

fn at_least(width: u32) -> u32 {
    let [.., largest] = WIDTHS;
    WIDTHS.into_iter().find(|&there_is| there_is >= width).unwrap_or(largest)
}

/// The picture `key` in `source`, at least `width` wide if it has that many pixels.
pub fn get_or_create(folder: &Path, source: &Path, key: &str, width: u32) -> Result<PathBuf> {
    let width = at_least(width);
    let thumb = folder.join(width.to_string()).join(key.get(..2).unwrap_or(key)).join(format!("{key}.jpg"));
    if thumb.is_file() {
        return Ok(thumb);
    }
    let _place = Place::take().ok_or_else(|| Error::known("busy", "Dropped for newer thumbnails"))?;
    // someone else may have made it meanwhile
    if !thumb.is_file() {
        let small = shrink(read(source)?, width);
        write(&small, &thumb)?;
    }
    Ok(thumb)
}

fn unreadable(error: image::ImageError) -> Error {
    Error::known("image", error.to_string())
}

fn read(source: &Path) -> Result<DynamicImage> {
    let mut reader = ImageReader::open(source)?.with_guessed_format()?;
    let mut limits = Limits::default();
    limits.max_alloc = Some(MEMORY);
    (limits.max_image_width, limits.max_image_height) = (Some(LARGEST), Some(LARGEST));
    reader.limits(limits);
    reader.decode().map_err(unreadable)
}

fn shrink(image: DynamicImage, width: u32) -> DynamicImage {
    if image.width() <= width {
        return image;
    }
    let height = f64::from(image.height()) * f64::from(width) / f64::from(image.width());
    image.resize_exact(width, height.round().max(1.0) as u32, FilterType::Triangle)
}

/// It gets its name once it's whole: others look for it.
fn write(image: &DynamicImage, to: &Path) -> Result<()> {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    let part = to.with_extension(format!("{}-{}.part", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed)));
    if let Some(folder) = to.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let mut file = BufWriter::new(File::create(&part)?);
    JpegEncoder::new_with_quality(&mut file, QUALITY).encode_image(&image.to_rgb8()).map_err(unreadable)?;
    file.flush()?;
    drop(file);
    std::fs::rename(part, to)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn there_are_only_a_few_sizes() {
        assert_eq!([1, 160, 161, 5000].map(at_least), [160, 160, 360, 1280]);
    }

    #[test]
    fn a_picture_is_made_small_once() {
        let folder = std::env::temp_dir().join(format!("osu-mate-thumbs-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let (large, small) = (folder.join("large.png"), folder.join("small.png"));
        image::RgbaImage::new(800, 450).save(&large).unwrap();
        image::RgbaImage::new(90, 50).save(&small).unwrap();
        let size = |path: &Path| image::image_dimensions(path).unwrap();
        // many at once, more than may work
        let made: Vec<_> = std::thread::scope(|scope| {
            let all: Vec<_> = (0..12).map(|_| scope.spawn(|| get_or_create(&folder, &large, "abcdef", 200).unwrap())).collect();
            all.into_iter().map(|one| one.join().unwrap()).collect()
        });
        assert!(made.iter().all(|path| *path == folder.join("360").join("ab").join("abcdef.jpg")));
        assert_eq!(size(&made[0]), (360, 203));
        assert_eq!(size(&get_or_create(&folder, &small, "small", 300).unwrap()), (90, 50), "never made larger");
        assert_eq!(std::fs::read_dir(folder.join("360").join("ab")).unwrap().count(), 1, "nothing half done is left");
        std::fs::write(&small, b"no picture").unwrap();
        assert_eq!(get_or_create(&folder, &small, "other", 300).unwrap_err().code(), "image");
        std::fs::remove_dir_all(folder).ok();
    }
}
