//! Every set someone has played, to get back the ones they don't have any more.

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;
use serde::Serialize;

use crate::error::Result;
use crate::osu_auth::Endpoints;
use crate::osu_scores::{all_of, BEST, RULESETS};

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayedSet {
    pub id: u32,
    pub title: String,
    pub artist: String,
    pub creator: String,
    /// "ranked", "loved" and so on, empty if it's not known
    pub status: String,
    /// how many of its difficulties they've played, and how often all in all
    pub maps: u32,
    pub plays: i64,
    /// one of their best scores is on it
    pub top: bool,
}

#[derive(Default)]
pub struct Played {
    sets: HashMap<u32, PlayedSet>,
    /// difficulties that are counted
    maps: HashSet<i64>,
}

impl Played {
    /// Something they've played. Which set it was isn't always known, and then it's no use.
    fn add(&mut self, set: Option<i64>, map: Option<i64>, plays: i64, top: bool, about: impl FnOnce() -> PlayedSet) {
        let Some(id) = set.and_then(|id| u32::try_from(id).ok()).filter(|id| *id > 0) else { return };
        let set = self.sets.entry(id).or_insert_with(|| PlayedSet { id, ..about() });
        set.top |= top;
        if map.is_none_or(|map| self.maps.insert(map)) {
            set.maps += 1;
            set.plays += plays;
        }
    }

    /// Asks osu! about all of it, a hundred at a time. `progress` gets how much there is so far, and what's
    /// given back is how much that was in the end.
    pub fn ask_osu(&mut self, osu: &Endpoints, token: &str, user_id: u64, mut progress: impl FnMut(usize)) -> Result<usize> {
        // somewhere there has to be an end
        const MOST: usize = 100_000;
        let mut lists = vec![(format!("users/{user_id}/beatmapsets/most_played"), MOST)];
        // these are there even if they were made before osu! counted
        lists.extend(RULESETS.map(|mode| (format!("users/{user_id}/scores/best?mode={mode}"), BEST)));
        let mut before = 0;
        for (at, (path, most)) in lists.into_iter().enumerate() {
            before += all_of(osu, token, &path, most, |here, one| {
                let (map, set) = (&one["beatmap"], &one["beatmapset"]);
                let id = set["id"].as_i64().or_else(|| map["beatmapset_id"].as_i64());
                self.add(id, one["beatmap_id"].as_i64().or_else(|| map["id"].as_i64()), one["count"].as_i64().unwrap_or_default(), at > 0, || {
                    let text = |name: &str| set[name].as_str().unwrap_or_default().to_string();
                    PlayedSet { title: text("title"), artist: text("artist"), creator: text("creator"), status: text("status"), ..PlayedSet::default() }
                });
                if (here + 1) % 100 == 0 {
                    progress(before + here + 1);
                }
            })?;
            progress(before);
        }
        Ok(before)
    }

    /// Adds what earlier syncs brought. osu! forgets latest plays, but osu!mate doesn't.
    pub fn add_synced(&mut self, db: &Connection, user_id: i64) -> Result<()> {
        let mut all = db.prepare(
            "SELECT map.set_id, map.id, max(best_pos) IS NOT NULL, title, artist, creator FROM osu_scores
             JOIN osu_beatmaps map ON map.id = beatmap_id WHERE user_id = ?1 GROUP BY map.id",
        )?;
        let mut all = all.query([user_id])?;
        while let Some(row) = all.next()? {
            let about = PlayedSet { title: row.get(3)?, artist: row.get(4)?, creator: row.get(5)?, ..PlayedSet::default() };
            self.add(row.get(0)?, Some(row.get(1)?), 0, row.get(2)?, || about);
        }
        Ok(())
    }

    /// The most played ones first.
    pub fn sets(self) -> Vec<PlayedSet> {
        let mut sets: Vec<_> = self.sets.into_values().collect();
        sets.sort_by_key(|set| (-set.plays, !set.top, set.id));
        sets
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use serde_json::Value;

    use serde_json::json;

    use super::*;
    use crate::test_http::mock;

    #[test]
    fn every_page_and_what_was_there_before() {
        let busy = AtomicBool::new(true);
        let osu = mock(Box::new(move |_, address, _, _| {
            let (path, query) = address.split_once('?').unwrap();
            let one = |map: i64, set: i64, count: i64| json!({ "beatmap_id": map, "count": count, "beatmapset": { "id": set, "title": format!("T{set}"), "status": "ranked" } });
            let page: Value = match (path, query.split("offset=").last().unwrap()) {
                // two difficulties of each of fifty sets
                ("/api/v2/users/2/beatmapsets/most_played", "0") => (0..100).map(|n| one(n, 1 + n / 2, 1)).collect(),
                ("/api/v2/users/2/beatmapsets/most_played", "100") if busy.swap(false, Ordering::Relaxed) => return (429, String::new()),
                ("/api/v2/users/2/beatmapsets/most_played", "100") => json!([one(500, 1, 10), one(501, 99, 3)]),
                ("/api/v2/users/2/scores/best", "0") if query.contains("mode=mania") => json!([
                    { "beatmap": { "id": 900, "beatmapset_id": 300 }, "beatmapset": { "title": "Top", "status": "loved" } },
                    { "beatmap": { "id": 0, "beatmapset_id": 1 } },
                    { "beatmap": { "id": 901 } },
                ]),
                _ => json!([]),
            };
            (200, page.to_string())
        }));
        let osu = Endpoints { site: String::new(), osu };
        let mut played = Played::default();
        let mut seen = Vec::new();
        assert_eq!(played.ask_osu(&osu, "t", 2, |count| seen.push(count)).unwrap(), 105);
        assert_eq!(seen, [100, 102, 102, 102, 102, 105]);

        let db = crate::db::open(":memory:".as_ref()).unwrap();
        db.execute_batch(
            "INSERT INTO osu_beatmaps (id, set_id, title) VALUES (501, 99, 'Other'), (700, 400, 'Old'), (800, 500, 'Theirs'), (900, NULL, '');
             INSERT INTO osu_scores (id, user_id, beatmap_id, mode, date, best_pos) VALUES (1, 2, 501, 3, 0, NULL), (2, 2, 700, 3, 0, NULL), (3, 2, 700, 3, 0, 5),
                (4, 3, 800, 3, 0, NULL), (5, 2, 900, 3, 0, NULL);",
        )
        .unwrap();
        played.add_synced(&db, 2).unwrap();
        let sets = played.sets();
        let set = |id: u32| sets.iter().find(|set| set.id == id).map(|set| (set.title.as_str(), set.status.as_str(), set.maps, set.plays, set.top));
        assert_eq!((sets.len(), sets[0].id, sets[1].id), (53, 1, 99));
        assert_eq!([set(1), set(99)], [Some(("T1", "ranked", 3, 12, true)), Some(("T99", "ranked", 1, 3, false))]);
        assert_eq!([set(300), set(400), set(500)], [Some(("Top", "loved", 1, 0, true)), Some(("Old", "", 1, 0, true)), None]);
    }
}
