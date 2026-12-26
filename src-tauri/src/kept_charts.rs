//! Charts of maps that aren't in the library, one file each. They come from the mirrors and are kept for a while,
//! as the same ones are needed again and again: whoever plays a lot plays what others play.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::downloads::{chart_agent, download_chart};
use crate::error::Result;
use crate::pools::md5_of;

pub struct KeptCharts {
    folder: PathBuf,
    agent: ureq::Agent,
}

impl KeptCharts {
    /// Files that have been there for two months go.
    pub fn at(folder: &Path) -> Self {
        const LONG: Duration = Duration::from_secs(60 * 24 * 60 * 60);
        let age = |file: &fs::DirEntry| file.metadata().ok()?.modified().ok()?.elapsed().ok();
        for file in fs::read_dir(folder).into_iter().flatten().flatten().filter(|file| age(file) > Some(LONG)) {
            fs::remove_file(file.path()).ok();
        }
        Self { folder: folder.into(), agent: chart_agent() }
    }

    #[cfg(test)]
    pub fn folder(&self) -> &Path {
        &self.folder
    }

    /// The chart of one of osu!'s difficulties, and only the one with this MD5 if it's known. `nth` spreads the
    /// charts over the mirrors.
    pub fn get(&self, beatmap: i64, md5: Option<&str>, nth: usize) -> Option<String> {
        self.get_or(beatmap, md5, || download_chart(&self.agent, beatmap, nth)).unwrap_or_else(|error| {
            eprintln!("[charts] {error}");
            None
        })
    }

    fn get_or(&self, beatmap: i64, md5: Option<&str>, download: impl FnOnce() -> Result<Option<String>>) -> Result<Option<String>> {
        let right = |text: &String| text.contains("[HitObjects]") && md5.is_none_or(|md5| md5.eq_ignore_ascii_case(&md5_of(text)));
        // it goes into a file's name
        let name = md5.filter(|md5| md5.len() == 32 && md5.bytes().all(|byte| byte.is_ascii_hexdigit())).unwrap_or("x");
        let file = self.folder.join(format!("{beatmap}-{name}.osu"));
        let others = if md5.is_some() { vec![self.folder.join(format!("{beatmap}-x.osu"))] } else { self.any(beatmap) };
        if let Some(text) = std::iter::once(file.clone()).chain(others).filter_map(|file| fs::read_to_string(file).ok()).find(right) {
            return Ok(Some(text));
        }
        let text = download()?.filter(right);
        if let Some(text) = &text {
            // without room for it there it's downloaded again the next time
            fs::create_dir_all(&self.folder).and_then(|()| fs::write(file, text)).ok();
        }
        Ok(text)
    }

    /// Whichever ones there are of a difficulty, the newest first.
    fn any(&self, beatmap: i64) -> Vec<PathBuf> {
        let its = format!("{beatmap}-");
        let mut files: Vec<_> = fs::read_dir(&self.folder).into_iter().flatten().flatten().filter(|file| file.file_name().to_string_lossy().starts_with(&its)).collect();
        files.sort_by_cached_key(|file| std::cmp::Reverse(file.metadata().and_then(|about| about.modified()).ok()));
        files.iter().map(fs::DirEntry::path).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downloaded_once() {
        let folder = std::env::temp_dir().join(format!("osu-mate-kept-{}", crate::entry::id()));
        let kept = KeptCharts::at(&folder);
        let [old, new] = [0, 100].map(|time| format!("osu file format v14\n[HitObjects]\n256,192,{time},1,0\n"));
        let [old_md5, new_md5] = [&old, &new].map(|text| md5_of(text));
        let load = |beatmap: i64, md5: Option<&str>, from: Option<&str>| kept.get_or(beatmap, md5, || Ok(Some(from.expect("it's there").to_string()))).unwrap();

        assert_eq!(load(42, Some(&old_md5), Some(&old)).as_ref(), Some(&old));
        assert_eq!([load(42, Some(&old_md5.to_uppercase()), Some(&old)), load(42, Some(&old_md5), None), load(42, None, None)], [(); 3].map(|()| Some(old.clone())));
        // there's a new version
        assert_eq!([load(42, Some(&new_md5), Some(&new)), load(42, Some(&old_md5), None)], [Some(new.clone()), Some(old.clone())]);
        // what a mirror has can be out of date, or no chart at all
        assert_eq!([load(43, Some(&new_md5), Some(&old)), load(43, None, Some("<html>")), load(43, None, Some(&old))], [None, None, Some(old.clone())]);
        assert_eq!([load(43, Some(&old_md5), None), load(43, Some(&new_md5), Some(&new)), load(4, None, Some(&new))], [Some(old), Some(new.clone()), Some(new)]);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    #[ignore = "asks the mirrors"]
    fn mirrors_have_them() {
        let get = |beatmap: i64, first: usize| download_chart(&chart_agent(), beatmap, first).unwrap();
        assert!((0..3).all(|first| get(2547774, first).unwrap().contains("[HitObjects]")) && get(999_999_999, 0).is_none());
    }
}
