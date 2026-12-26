//! Hands downloaded sets to osu!stable, when the player has turned that on. stable takes in every
//! `.osz` it finds in its Songs folder when it starts, so that's where they go. This is the only
//! thing osu!mate ever writes there, and it only adds: what's there already stays as it is.

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{Error, Result};

fn place(songs: &Path, set: u32) -> PathBuf {
    songs.join(set.to_string()).with_extension("osz")
}

/// Whether set `set` lies in the Songs folder until stable starts.
pub fn waiting(songs: &Path, set: u32) -> bool {
    place(songs, set).exists()
}

/// Moves a download into the Songs folder. Until it's complete it has an ending stable ignores.
pub fn put(osz: &Path, songs: &Path, set: u32) -> Result<()> {
    let refuse = |code, why: &str| Err(Error::known(code, why));
    if !songs.is_dir() {
        return refuse("stable-not-found", "osu!stable's Songs folder wasn't found.");
    }
    if waiting(songs, set) {
        return refuse("stable-waiting", "It's in the Songs folder of osu!stable already");
    }
    let unfinished = place(songs, set).with_extension("osz.osu-mate-part");
    if let Err(e) = fs::copy(osz, &unfinished).and_then(|_| fs::rename(&unfinished, place(songs, set))) {
        fs::remove_file(&unfinished).ok();
        return Err(e.into());
    }
    fs::remove_file(osz).ok();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_new_sets_and_leaves_the_rest_alone() {
        let root = std::env::temp_dir().join(format!("osu-mate-to-stable-{}", std::process::id()));
        fs::remove_dir_all(&root).ok();
        let (songs, download) = (root.join("Songs"), root.join("download"));
        fs::create_dir_all(&root).unwrap();
        fs::write(&download, "first").unwrap();
        assert_eq!(put(&download, &songs, 8).unwrap_err().code(), "stable-not-found");
        assert!(download.exists(), "a refused download stays");

        fs::create_dir(&songs).unwrap();
        put(&download, &songs, 8).unwrap();
        assert!(waiting(&songs, 8) && !waiting(&songs, 80) && !download.exists());

        fs::write(&download, "second").unwrap();
        assert_eq!(put(&download, &songs, 8).unwrap_err().code(), "stable-waiting");
        let there: Vec<_> = fs::read_dir(&songs).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(there, ["8.osz"], "nothing half finished is left");
        assert_eq!(fs::read_to_string(songs.join("8.osz")).unwrap(), "first");
        fs::remove_dir_all(root).ok();
    }
}
