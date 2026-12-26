//! Sets that are in the library more than once, whole or in part.

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;
use serde::Serialize;

use crate::error::Result;

/// A set as the window shows it. Copies in stable of what lazer has aren't in the snapshot, so it
/// doesn't know these.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub id: String,
    pub source: String,
    pub online_id: Option<i64>,
    pub title: String,
    pub artist: String,
    pub creator: String,
    pub bg: Option<String>,
    pub added: Option<i64>,
    pub maps: usize,
    pub folder: Option<String>,
}

/// A set, and what tells it's the same as another.
pub struct Known {
    pub info: Info,
    md5s: HashSet<String>,
    song: Option<String>,
}

/// Every set of both games.
pub fn all(db: &Connection) -> Result<Vec<Known>> {
    let mut md5s: HashMap<String, HashSet<String>> = HashMap::new();
    let mut maps = db.prepare("SELECT set_id, md5 FROM maps WHERE md5 != ''")?;
    for map in maps.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))? {
        let (set, md5): (String, String) = map?;
        md5s.entry(set).or_default().insert(md5);
    }
    let mut sets = db.prepare("SELECT id, source, online_id, title, artist, creator, bg, date_added, folder, audio FROM sets ORDER BY rowid")?;
    let sets = sets.query_map([], |row| {
        let id: String = row.get("id")?;
        let md5s = md5s.remove(&id).unwrap_or_default();
        let info = Info {
            source: row.get("source")?,
            online_id: row.get::<_, Option<i64>>("online_id")?.filter(|id| *id > 0),
            title: row.get("title")?,
            artist: row.get("artist")?,
            creator: row.get("creator")?,
            bg: row.get("bg")?,
            added: row.get("date_added")?,
            maps: md5s.len(),
            folder: row.get("folder")?,
            id,
        };
        Ok(Known { info, md5s, song: row.get("audio")? })
    })?;
    Ok(sets.collect::<rusqlite::Result<_>>()?)
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    /// "stable-copy": lazer has all difficulties of the ones in stable. "same-set": they're one set on
    /// osu!. "shared": some difficulties are in several, as with packs. "reupload": the same title by
    /// the same mapper to the same song
    pub kind: &'static str,
    /// newest first
    pub sets: Vec<String>,
    /// how many difficulties are in more than one
    pub shared: usize,
}

/// Sets with one of these in common belong together.
#[derive(PartialEq, Eq, Hash)]
enum Mark<'a> {
    Difficulty(&'a str),
    OnOsu(i64),
    Work { creator: String, title: String, song: &'a str },
}

impl Known {
    fn is_lazers(&self) -> bool {
        self.info.source == "lazer"
    }

    fn marks(&self) -> Vec<Mark<'_>> {
        let plain = |text: &str| text.trim().to_lowercase();
        let mut marks: Vec<Mark> = self.md5s.iter().map(|md5| Mark::Difficulty(md5)).collect();
        marks.extend(self.info.online_id.map(Mark::OnOsu));
        // Only lazer names files by what's in them. The title is needed since a mapper's packs have the
        // songs of their other sets.
        if let (true, Some(song), creator @ [_, ..]) = (self.is_lazers(), &self.song, plain(&self.info.creator).as_bytes()) {
            marks.push(Mark::Work { creator: String::from_utf8_lossy(creator).into(), title: plain(&self.info.title), song });
        }
        marks
    }
}

pub fn groups(sets: &[Known]) -> Vec<Group> {
    let marks: Vec<Vec<Mark>> = sets.iter().map(Known::marks).collect();
    let mut with: HashMap<&Mark, Vec<usize>> = HashMap::new();
    for (at, marks) in marks.iter().enumerate() {
        for mark in marks {
            with.entry(mark).or_default().push(at);
        }
    }
    // from each set to all it has a mark in common with, on to what those have, and so on
    let mut seen = vec![false; sets.len()];
    let mut groups = Vec::new();
    for first in 0..sets.len() {
        let mut group = Vec::new();
        let mut next = vec![first];
        while let Some(at) = next.pop() {
            if !std::mem::replace(&mut seen[at], true) {
                group.push(at);
                next.extend(marks[at].iter().flat_map(|mark| &with[mark]).filter(|at| !seen[**at]));
            }
        }
        if group.len() > 1 {
            group.sort_unstable();
            groups.push(describe(group.into_iter().map(|at| &sets[at]).collect()));
        }
    }
    groups
}

fn describe(mut sets: Vec<&Known>) -> Group {
    fn repeated<T: std::hash::Hash + Eq>(all: impl Iterator<Item = T>) -> usize {
        let mut times: HashMap<T, usize> = HashMap::new();
        all.for_each(|one| *times.entry(one).or_default() += 1);
        times.values().filter(|times| **times > 1).count()
    }
    let shared = repeated(sets.iter().flat_map(|set| &set.md5s));
    let in_lazer: HashSet<&String> = sets.iter().filter(|set| set.is_lazers()).flat_map(|set| &set.md5s).collect();
    let mut in_stable = sets.iter().filter(|set| !set.is_lazers()).peekable();
    let copies = in_stable.peek().is_some() && in_stable.all(|set| !set.md5s.is_empty() && set.md5s.iter().all(|md5| in_lazer.contains(md5)));
    let kind = if copies {
        "stable-copy"
    } else if repeated(sets.iter().filter_map(|set| set.info.online_id)) > 0 {
        "same-set"
    } else if shared > 0 {
        "shared"
    } else {
        "reupload"
    };
    sets.sort_by_key(|set| std::cmp::Reverse(set.info.added));
    Group { kind, sets: sets.into_iter().map(|set| set.info.id.clone()).collect(), shared }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(id: &str, online: i64, by: &str, title: &str, song: &str, added: i64, md5s: &[&str]) -> Known {
        let source = if id.starts_with("s-") { "stable" } else { "lazer" }.to_string();
        let info = Info { id: id.into(), source, online_id: Some(online), title: title.into(), creator: by.into(), added: Some(added), ..Info::default() };
        Known { info, md5s: md5s.iter().map(|md5| md5.to_string()).collect(), song: Some(song.into()) }
    }

    #[test]
    fn why_sets_belong_together() {
        let sets = [
            set("both", 1, "a", "t", "x1", 1, &["1", "2"]),
            set("s-both", 1, "a", "t", "k", 0, &["1"]),
            set("old", 2, "b", "t", "x2", 1, &["3"]),
            set("new", 2, "b", "t", "x3", 2, &["4"]),
            set("pack", 3, "c", "Pack", "x4", 2, &["5", "6"]),
            set("single", 4, "d", "t", "x5", 1, &["6"]),
            set("first", 5, "Mapper", "Song", "x6", 1, &["7"]),
            set("again", 6, "mapper ", "song", "x6", 2, &["8"]),
            // the same song in the mapper's pack, or by someone else
            set("other", 7, "mapper", "Pack", "x6", 3, &["9"]),
            set("someone", 8, "e", "Song", "x6", 3, &["10"]),
            set("nobody", 9, "", "Song", "x6", 3, &["11"]),
            set("nobody2", 10, "", "Song", "x6", 3, &["12"]),
        ];
        let group = |kind, sets: &[&str], shared| Group { kind, sets: sets.iter().map(|id| id.to_string()).collect(), shared };
        assert_eq!(
            groups(&sets),
            [group("stable-copy", &["both", "s-both"], 1), group("same-set", &["new", "old"], 0), group("shared", &["pack", "single"], 1), group("reupload", &["again", "first"], 0)]
        );
    }

    #[test]
    fn stable_has_more_than_lazer() {
        let sets = [set("both", 1, "a", "t", "x", 1, &["1"]), set("s-both", 1, "a", "t", "k", 0, &["1", "2"])];
        assert_eq!(groups(&sets)[0].kind, "same-set");
    }

    #[test]
    fn through_another_one() {
        let sets = [set("a", 1, "", "", "", 1, &["1"]), set("b", 2, "", "", "", 2, &["2"]), set("c", 3, "", "", "", 3, &["1", "2"])];
        assert_eq!(groups(&sets), [Group { kind: "shared", sets: ["c", "b", "a"].map(String::from).into(), shared: 2 }]);
    }
}
