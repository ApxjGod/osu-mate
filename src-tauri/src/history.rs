//! The player's plays from everywhere: what the games on this computer have, what osu!mate saw while they were
//! playing, and what osu! knows. Many of them are in several places and are still one play.

use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::error::Result;
use crate::library::ruleset_mode;
use crate::osu_auth::Account;
use crate::osu_scores::{self, hits_of, mods_of, rank_of};
use crate::paths::Files;
use crate::vibro::Verdict;
use crate::{db, synced_scores, worth};

// ── the player ─────────────────────────────────────────────────────────────

/// Whose scores are the player's own. lazer also keeps those of others, from replays they've watched.
#[derive(Clone, Debug, PartialEq)]
pub enum Player {
    /// their number at osu!
    Id(i64),
    /// lazer without a login only has a name
    Name(String),
    Anyone,
}

impl Player {
    /// Who's logged in here or was, or else who has the most scores in lazer.
    pub fn detect(db: &Connection) -> Result<Self> {
        if let Some(id) = osu_scores::user(db)? {
            return Ok(Self::Id(id));
        }
        // 1 and less is nobody in particular
        const ID: &str = "nullif(max(user_id, 1), 1)";
        let most: rusqlite::Result<(Option<i64>, Option<String>)> = db.query_row(&format!("SELECT {ID}, user FROM scores GROUP BY ifnull({ID}, user) ORDER BY count(*) DESC LIMIT 1"), [], |row| row.try_into());
        Ok(match most.optional()? {
            Some((Some(id), _)) => Self::Id(id),
            Some((None, Some(name))) if !name.is_empty() => Self::Name(name),
            _ => Self::Anyone,
        })
    }

    /// Which rows of `scores` are theirs, with `param` as ?1. osu!stable's have no number, so there it's the name
    /// that lazer has for it.
    pub fn sql(&self) -> &'static str {
        match self {
            Self::Id(_) => "(user_id = ?1 OR user_id IS NULL AND id LIKE 'st-%' AND user IN (SELECT user FROM scores WHERE user_id = ?1))",
            Self::Name(_) => "user = ?1",
            Self::Anyone => "?1 IS NULL",
        }
    }

    pub fn param(&self) -> rusqlite::types::Value {
        match self {
            Self::Id(id) => (*id).into(),
            Self::Name(name) => name.clone().into(),
            Self::Anyone => rusqlite::types::Value::Null,
        }
    }

    /// What they're called in the games.
    fn name(&self, db: &Connection) -> Result<Option<String>> {
        let Self::Id(id) = self else { return Ok(if let Self::Name(name) = self { Some(name.clone()) } else { None }) };
        Ok(db.query_row("SELECT user FROM scores WHERE user_id = ?1 ORDER BY date DESC LIMIT 1", [id], |row| row.get(0)).optional()?.flatten())
    }
}

// ── what a play is ─────────────────────────────────────────────────────────

fn not(yes: &bool) -> bool {
    !yes
}

/// What isn't known or is as usual is left out: there are many thousands of them.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Play {
    /// the difficulty in the library, or where it is in `History::beatmaps`
    #[serde(skip_serializing_if = "Option::is_none")]
    pub map: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub beatmap: Option<usize>,
    /// its number at osu!, if osu! has the play
    #[serde(skip_serializing_if = "Option::is_none")]
    pub beatmap_id: Option<i64>,
    /// -1 for a ruleset that isn't osu!'s, and only then there's its name
    pub mode: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ruleset: Option<String>,
    /// ms since 1970
    pub date: i64,
    /// see osu_scores::rank_of
    pub rank: i64,
    #[serde(skip_serializing_if = "not")]
    pub failed: bool,
    pub acc: f64,
    pub score: i64,
    pub combo: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pp: Option<f64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub mods: Vec<String>,
    /// how fast, if the mods change that
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rate: Option<f64>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub hits: Map<String, Value>,
    /// "lazer" (or stable), "osu" or "both"
    pub source: &'static str,
    #[serde(skip_serializing_if = "not")]
    pub stable: bool,
    /// osu!'s number for the play, and where it is in their best ones
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top: Option<i64>,

    // ── only for osu!mania, see worth.rs ──
    /// the stars as fast as it was, if the library doesn't have them
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sr: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wife: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ssr: Option<[f32; 8]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vibro: Option<&'static str>,

    #[serde(skip)]
    md5: Option<String>,
    /// where it is in `Library::maps`
    #[serde(skip)]
    at: Option<usize>,
}

impl Play {
    /// Whether another one is the same as this, as far as one can tell. The computer's clock and osu!'s aren't the
    /// same, and lazer has other dates for what it got from stable.
    fn is(&self, date: i64, accuracy: f64) -> bool {
        self.date.abs_diff(date) <= 2 * 60 * 1000 && (self.acc - accuracy).abs() < 0.0005
    }
}

// ── the difficulties ───────────────────────────────────────────────────────

struct InLibrary {
    id: String,
    md5: Option<String>,
    /// of an osu!mania one its file and OD
    chart: Option<(String, Option<f64>)>,
}

/// What's on this computer.
#[derive(Default)]
struct Library {
    maps: Vec<InLibrary>,
    by_md5: HashMap<String, usize>,
    by_number: HashMap<i64, usize>,
}

impl Library {
    fn read(db: &Connection) -> Result<Self> {
        let mut library = Self::default();
        // of one that's in both games it's lazer's
        let mut all = db.prepare(
            "SELECT maps.id, md5, iif(ruleset_id = 3, maps.hash, NULL), od, maps.online_id FROM maps JOIN sets ON sets.id = set_id
             ORDER BY source = 'stable', set_id, maps.id",
        )?;
        let mut all = all.query([])?;
        while let Some(row) = all.next()? {
            let at = library.maps.len();
            let md5: Option<String> = row.get(1)?;
            if let Some(md5) = &md5 {
                library.by_md5.entry(md5.clone()).or_insert(at);
            }
            if let Some(number) = row.get::<_, Option<i64>>(4)?.filter(|number| *number > 0) {
                library.by_number.entry(number).or_insert(at);
            }
            let od = row.get(3)?;
            library.maps.push(InLibrary { id: row.get(0)?, md5, chart: row.get::<_, Option<String>>(2)?.map(|file| (file, od)) });
        }
        Ok(library)
    }

    /// One of osu!'s. If it has changed there since, it's still the same difficulty.
    fn find(&self, number: i64, md5: Option<&str>) -> Option<usize> {
        md5.and_then(|md5| self.by_md5.get(md5)).or_else(|| self.by_number.get(&number)).copied()
    }

    fn chart(&self, play: &Play) -> Option<&(String, Option<f64>)> {
        self.maps[play.at?].chart.as_ref().filter(|_| play.mode == 3)
    }
}

/// One that's only on osu!.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Elsewhere {
    id: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    set_id: Option<i64>,
    mode: i64,
    version: String,
    sr: f64,
    /// ms
    length: f64,
    title: String,
    artist: String,
    /// left out if they're the same
    #[serde(skip_serializing_if = "String::is_empty")]
    title_unicode: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    artist_unicode: String,
    creator: String,
    #[serde(skip)]
    md5: Option<String>,
}

#[derive(Default)]
struct Online {
    all: HashMap<i64, Elsewhere>,
    /// those that plays are on, in the order they came up
    used: Vec<Elsewhere>,
    place: HashMap<i64, usize>,
}

impl Online {
    fn read(db: &Connection) -> Result<Self> {
        let mut all = db.prepare(
            "SELECT id, set_id, md5, ifnull(mode, 0) mode, version, ifnull(sr, 0.0) sr, ifnull(length, 0.0) length, title, artist, creator,
                 iif(title_unicode = title, '', title_unicode) title_unicode, iif(artist_unicode = artist, '', artist_unicode) artist_unicode FROM osu_beatmaps",
        )?;
        let all = all.query_map([], |row| {
            let map = Elsewhere {
                id: row.get("id")?,
                set_id: row.get("set_id")?,
                md5: row.get("md5")?,
                mode: row.get("mode")?,
                version: row.get("version")?,
                sr: row.get("sr")?,
                length: row.get("length")?,
                title: row.get("title")?,
                artist: row.get("artist")?,
                title_unicode: row.get("title_unicode")?,
                artist_unicode: row.get("artist_unicode")?,
                creator: row.get("creator")?,
            };
            Ok((map.id, map))
        })?;
        Ok(Self { all: all.collect::<rusqlite::Result<_>>()?, ..Self::default() })
    }

    fn md5(&self, id: i64) -> Option<&str> {
        self.all.get(&id)?.md5.as_deref()
    }

    fn place(&mut self, id: i64) -> Option<usize> {
        if let Some(place) = self.place.get(&id) {
            return Some(*place);
        }
        self.used.push(self.all.get(&id)?.clone());
        self.place.insert(id, self.used.len() - 1);
        Some(self.used.len() - 1)
    }
}

// ── putting it together ────────────────────────────────────────────────────

struct Everything {
    player: Player,
    library: Library,
    online: Online,
    /// the newest first
    plays: Vec<Play>,
    by_number: HashMap<i64, usize>,
    by_md5: HashMap<String, Vec<usize>>,
}

impl Everything {
    fn read(db: &Connection) -> Result<Self> {
        let mut all = Self {
            player: Player::detect(db)?,
            library: Library::read(db)?,
            online: Online::read(db)?,
            plays: Vec::new(),
            by_number: HashMap::new(),
            by_md5: HashMap::new(),
        };
        all.add_games(db)?;
        all.seen_live(db)?;
        if let Player::Id(id) = all.player {
            all.add_osu(db, id)?;
        }
        // from here on the places aren't right any more
        (all.by_number, all.by_md5) = Default::default();
        all.plays.sort_by_key(|play| std::cmp::Reverse(play.date));
        Ok(all)
    }

    /// Adds one that's on this computer.
    fn add(&mut self, play: Play) {
        let at = play.md5.as_ref().and_then(|md5| self.library.by_md5.get(md5)).copied();
        if let Some(md5) = &play.md5 {
            self.by_md5.entry(md5.clone()).or_default().push(self.plays.len());
        }
        let map = at.map(|at| self.library.maps[at].id.clone());
        self.plays.push(Play { at, map, source: "lazer", failed: play.rank < 0, ..play });
    }

    /// lazer's scores and stable's. lazer can import those, and then they're there twice.
    fn add_games(&mut self, db: &Connection) -> Result<()> {
        let mut all = db.prepare(&format!(
            "SELECT online_id, map_md5 md5, ruleset, date, rank, accuracy, total_score score, max_combo combo, pp, mods, statistics, id LIKE 'st-%' stable
             FROM scores WHERE {} AND NOT (id LIKE 'st-%' AND EXISTS (
                 SELECT 1 FROM scores copy WHERE copy.map_md5 = scores.map_md5 AND copy.id NOT LIKE 'st-%' AND copy.date BETWEEN scores.date - 2000 AND scores.date + 2000))
             UNION ALL
             SELECT online_id, md5, ruleset, date, rank, accuracy, score, combo, pp, mods, statistics, stable FROM cloud_scores c WHERE {}
             ORDER BY date DESC",
            self.player.sql(),
            synced_scores::NOT_LOCAL,
        ))?;
        let mut all = all.query([self.player.param()])?;
        while let Some(row) = all.next()? {
            let ruleset: Option<String> = row.get("ruleset")?;
            let mode = ruleset_mode(None, ruleset.as_deref());
            let (mods, rate) = mods_of(&row.get::<_, Option<String>>("mods")?.unwrap_or_default());
            if let Some(number) = row.get::<_, Option<i64>>("online_id")?.filter(|number| *number > 0) {
                self.by_number.insert(number, self.plays.len());
            }
            self.add(Play {
                mode,
                ruleset: ruleset.filter(|_| mode < 0),
                date: row.get::<_, Option<_>>("date")?.unwrap_or_default(),
                rank: row.get::<_, Option<_>>("rank")?.unwrap_or(-1),
                acc: row.get::<_, Option<_>>("accuracy")?.unwrap_or_default(),
                score: row.get::<_, Option<_>>("score")?.unwrap_or_default(),
                combo: row.get::<_, Option<_>>("combo")?.unwrap_or_default(),
                pp: row.get("pp")?,
                mods,
                rate,
                hits: hits_of(&row.get::<_, Option<String>>("statistics")?.unwrap_or_default()),
                stable: row.get("stable")?,
                md5: row.get("md5")?,
                ..Play::default()
            });
        }
        Ok(())
    }

    /// Plays that osu!mate saw (live.rs). The games' own are only read now and then, and until then they'd be missing.
    fn seen_live(&mut self, db: &Connection) -> Result<()> {
        let name = self.player.name(db)?;
        let mut all = db.prepare("SELECT player, md5, mode, date, rank, accuracy, score, combo, mods, rate, statistics FROM live_plays ORDER BY date DESC")?;
        let mut all = all.query([])?;
        let before = self.plays.len();
        while let Some(row) = all.next()? {
            let (who, md5): (String, String) = (row.get("player")?, row.get("md5")?);
            let (date, acc) = (row.get("date")?, row.get("accuracy")?);
            let there = || self.by_md5.get(&md5).is_some_and(|plays| plays.iter().any(|at| *at < before && self.plays[*at].is(date, acc)));
            if name.as_ref().is_some_and(|name| !name.eq_ignore_ascii_case(&who)) || there() {
                continue;
            }
            self.add(Play {
                mode: row.get("mode")?,
                date,
                rank: rank_of(&row.get::<_, Option<String>>("rank")?.unwrap_or_default()),
                acc,
                score: row.get("score")?,
                combo: row.get("combo")?,
                mods: serde_json::from_str(&row.get::<_, String>("mods")?).unwrap_or_default(),
                rate: row.get("rate")?,
                hits: hits_of(&row.get::<_, String>("statistics")?),
                md5: Some(md5),
                ..Play::default()
            });
        }
        Ok(())
    }

    /// What osu! has. Plays that are here, too, get what only osu! knows about them.
    fn add_osu(&mut self, db: &Connection, user_id: i64) -> Result<()> {
        let mut all = db.prepare("SELECT * FROM osu_scores WHERE user_id = ?1 ORDER BY date DESC")?;
        let mut all = all.query([user_id])?;
        while let Some(row) = all.next()? {
            let (id, beatmap_id, mode): (i64, i64, i64) = (row.get("id")?, row.get("beatmap_id")?, row.get("mode")?);
            let (date, acc) = (row.get("date")?, row.get("accuracy")?);
            let (pp, top): (Option<f64>, _) = (row.get("pp")?, row.get("best_pos")?);
            let at = self.library.find(beatmap_id, self.online.md5(beatmap_id));
            let have = at.map(|at| &self.library.maps[at]);
            // those from stable don't have a number in lazer
            let alike = || {
                let on_map = self.by_md5.get(have?.md5.as_ref()?)?;
                on_map.iter().copied().find(|at| {
                    let play = &self.plays[*at];
                    play.source == "lazer" && play.mode == mode && play.is(date, acc)
                })
            };
            if let Some(here) = self.by_number.get(&id).copied().or_else(alike) {
                let play = &mut self.plays[here];
                *play = Play { source: "both", id: Some(id), beatmap_id: Some(beatmap_id), top, pp: pp.or(play.pp), ..std::mem::take(play) };
                continue;
            }
            let rank = row.get("rank")?;
            let (mods, rate) = mods_of(&row.get::<_, String>("mods")?);
            self.plays.push(Play {
                map: have.map(|map| map.id.clone()),
                md5: have.map_or_else(|| self.online.md5(beatmap_id).map(String::from), |map| map.md5.clone()),
                beatmap: if at.is_none() { self.online.place(beatmap_id) } else { None },
                at,
                beatmap_id: Some(beatmap_id),
                mode,
                date,
                rank,
                failed: rank < 0 || !row.get::<_, bool>("passed")?,
                acc,
                score: row.get("total_score")?,
                combo: row.get("max_combo")?,
                pp,
                mods,
                rate,
                hits: hits_of(&row.get::<_, String>("statistics")?),
                source: "osu",
                id: Some(id),
                top,
                ..Play::default()
            });
        }
        Ok(())
    }

    /// The part that needs the charts. Without `files` it's what's known from before.
    fn work_out(&mut self, db: &Connection, files: Option<&Files>) -> Result<()> {
        let Self { library, plays, .. } = self;
        let fast: Vec<_> = plays.iter().map(|play| Some((library.chart(play)?.0.clone(), worth::odd_rate(play.rate)?))).collect();
        let stars = match files {
            Some(files) => worth::all_stars(db, files, fast.iter().flatten().cloned())?,
            None => worth::known_stars(db)?,
        };
        for (play, fast) in plays.iter_mut().zip(fast) {
            play.sr = fast.and_then(|fast| stars.get(&fast)).copied();
        }

        let Some(files) = files else { return Ok(()) };
        let played = |play: &Play| {
            let (file, od) = library.chart(play).filter(|_| !play.failed)?;
            let wife = worth::wife_of(&play.hits, (*od)?, &play.mods, play.stable)?;
            let rate = (play.rate.unwrap_or(1.0) * 100.0).round() as u32;
            (rate > 0).then(|| (file.clone(), rate, (wife * 10_000.0).round() as u32))
        };
        let played: Vec<_> = plays.iter().map(played).collect();
        let worths = worth::all(db, files, played.iter().flatten().cloned())?;
        for (play, played) in plays.iter_mut().zip(played) {
            let Some(played) = played else { continue };
            let worth = worths.get(&played).copied().unwrap_or_default();
            play.wife = Some(f64::from(played.2) / 10_000.0);
            (play.ssr, play.vibro) = (worth.ssr, Verdict::label(worth.vibro));
        }
        Ok(())
    }
}

// ── what's done with it ────────────────────────────────────────────────────

/// How good someone is at a difficulty.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapBest {
    /// of the play with the highest score
    pub rank: i64,
    pub acc: f64,
    pub score: i64,
    /// of all, failed ones as well
    pub plays: i64,
    pub last: Option<i64>,
}

/// That for every difficulty they've passed, by its md5.
pub fn best_per_map(db: &Connection) -> Result<HashMap<String, MapBest>> {
    let mut best: HashMap<String, (Option<Play>, i64, i64)> = HashMap::new();
    for mut play in Everything::read(db)?.plays {
        let Some(md5) = play.md5.take() else { continue };
        let (top, plays, last) = best.entry(md5).or_default();
        *plays += 1;
        *last = play.date.max(*last);
        if !play.failed && top.as_ref().is_none_or(|top| play.score > top.score) {
            *top = Some(play);
        }
    }
    let one = |(md5, (top, plays, last)): (String, (Option<Play>, i64, i64))| {
        let Play { rank, acc, score, .. } = top?;
        Some((md5, MapBest { rank, acc, score, plays, last: Some(last) }))
    };
    Ok(best.into_iter().filter_map(one).collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct History {
    #[serde(skip_serializing_if = "Option::is_none")]
    player: Option<Who>,
    #[serde(skip_serializing_if = "Option::is_none")]
    synced_at: Option<i64>,
    /// what osu! says about them in each mode
    stats: Value,
    plays: Vec<Play>,
    /// osu! counts all plays, also those it doesn't keep
    most_played: Vec<PlayCount>,
    beatmaps: Vec<Elsewhere>,
}

#[derive(Serialize)]
struct Who {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
}

/// Its difficulty is as in `Play`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlayCount {
    #[serde(skip_serializing_if = "Option::is_none")]
    map: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    beatmap: Option<usize>,
    beatmap_id: i64,
    count: i64,
}

/// All of it for the window, as JSON. `account` is who's logged in.
pub fn json(db: &Connection, account: Option<&Account>, files: Option<&Files>) -> Result<Vec<u8>> {
    let mut all = Everything::read(db)?;
    all.work_out(db, files.filter(|files| !files.is_empty()))?;
    let Everything { player, library, mut online, plays, .. } = all;

    let mut stats = None;
    let mut most_played = Vec::new();
    if let Player::Id(_) = player {
        stats = db::get_meta(db, "osu.stats")?.and_then(|stats| serde_json::from_str(&stats).ok());
        let mut counts = db.prepare("SELECT beatmap_id, count FROM osu_playcounts ORDER BY position")?;
        let mut counts = counts.query([])?;
        while let Some(row) = counts.next()? {
            let (beatmap_id, count) = row.try_into()?;
            let map = library.find(beatmap_id, online.md5(beatmap_id)).map(|at| library.maps[at].id.clone());
            let beatmap = if map.is_none() { online.place(beatmap_id) } else { None };
            most_played.push(PlayCount { map, beatmap, beatmap_id, count });
        }
    }
    let id = if let Player::Id(id) = player { Some(id) } else { None };
    let name = match account.filter(|account| Some(account.id as i64) == id) {
        Some(account) => Some(account.username.clone()),
        None => player.name(db)?,
    };
    Ok(serde_json::to_vec(&History {
        player: (player != Player::Anyone).then_some(Who { id, name }),
        synced_at: osu_scores::last_sync(db)?,
        stats: stats.unwrap_or_else(|| Map::new().into()),
        plays,
        most_played,
        beatmaps: online.used,
    })?)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// A library with two difficulties, and scores of its player and of others.
    fn library() -> Connection {
        let db = db::open(":memory:".as_ref()).unwrap();
        db.execute_batch(
            r#"INSERT INTO sets (id) VALUES ('s');
             INSERT INTO maps (id, set_id, online_id, ruleset_id, md5) VALUES ('m5', 's', 50, 3, 'five'), ('m6', 's', 60, 3, 'six now');
             INSERT INTO scores (id, map_md5, ruleset, date, rank, accuracy, total_score, mods, online_id, user, user_id) VALUES
                ('a', 'five', 'mania', 1716986096000, 4, 0.97, 900000, '', 7, 'Me', 2),
                ('b', 'five', 'mania', 1716990000000, 4, 0.98, 950000, '[{"acronym":"HT"}]', -1, 'Me', 2),
                ('c', 'six now', 'mania', 1600000000000, 3, 0.91, 700000, '[{"acronym":"CL"}]', 0, 'Old name', 2),
                ('d', 'five', 'mania', 1716000000000, 7, 1.0, 999999, '', 99, 'Other', 3),
                ('e', 'gone', 'Touhosu', 1500000000000, 0, 0.5, 1000, '', -1, 'Me', 2);"#,
        )
        .unwrap();
        db
    }
    fn plays(db: &Connection) -> Vec<Play> {
        Everything::read(db).unwrap().plays
    }

    #[test]
    fn only_games() {
        let db = library();
        assert_eq!(Player::detect(&db).unwrap(), Player::Id(2));
        let plays = plays(&db);
        let seen: Vec<_> = plays.iter().map(|play| (play.map.as_deref(), play.mode, play.ruleset.as_deref(), play.rate, play.source)).collect();
        assert_eq!(seen, [
            (Some("m5"), 3, None, Some(0.75), "lazer"),
            (Some("m5"), 3, None, None, "lazer"),
            (Some("m6"), 3, None, None, "lazer"),
            (None, -1, Some("Touhosu"), None, "lazer"),
        ]);

        db.execute_batch("DELETE FROM scores WHERE id <> 'd'; UPDATE scores SET user_id = 1").unwrap();
        assert_eq!((Player::detect(&db).unwrap(), super::tests::plays(&db).len()), (Player::Name("Other".into()), 1));
        db.execute_batch("DELETE FROM scores").unwrap();
        assert_eq!((Player::detect(&db).unwrap(), super::tests::plays(&db).len()), (Player::Anyone, 0));
    }

    #[test]
    fn with_osu() {
        let db = library();
        db.execute_batch(
            r#"INSERT INTO meta VALUES ('osu.user', '2'), ('osu.lastSync', '5'), ('osu.stats', '{"mania":{"pp":1234.5}}');
             INSERT INTO osu_beatmaps (id, md5, title, title_unicode, artist, artist_unicode) VALUES
                (50, 'five', 'A', 'A', 'B', 'B'), (60, 'six then', 'A', 'A', 'B', 'B'), (70, 'seven', 'A', 'A', 'B', 'Ü'), (80, NULL, 'A', 'A', 'B', 'B');
             INSERT INTO osu_playcounts VALUES (70, 40, 1), (50, 12, 2), (80, 3, 3);
             INSERT INTO osu_scores (id, user_id, beatmap_id, mode, date, accuracy, rank, passed, total_score, pp, best_pos) VALUES
                (7, 2, 50, 3, 1716986096000, 0.97, 4, 1, 1, 107, 1), -- lazer has its number
                (8, 2, 60, 3, 1600000030000, 0.91, 3, 1, 1, 108, 2), -- it has this one, too, from stable
                (9, 2, 50, 3, 1700000000000, 0.95, 3, 1, 1, 109, NULL), -- from another computer
                (10, 2, 70, 3, 1800000000000, 0.99, 3, 1, 1, 110, 3), -- on something that isn't here
                (11, 2, 70, 3, 1800000100000, 0.5, 3, 0, 1, NULL, NULL),
                (12, 4, 70, 3, 1800000200000, 0.5, 3, 1, 1, NULL, NULL);"#,
        )
        .unwrap();
        let all = plays(&db);
        let of = |id: i64| all.iter().find(|play| play.id == Some(id)).map(|play| (play.source, play.map.as_deref(), play.beatmap, play.pp, play.top, play.failed));
        assert_eq!([of(7), of(8)], [Some(("both", Some("m5"), None, Some(107.0), Some(1), false)), Some(("both", Some("m6"), None, Some(108.0), Some(2), false))]);
        assert_eq!([of(9), of(10)], [Some(("osu", Some("m5"), None, Some(109.0), None, false)), Some(("osu", None, Some(0), Some(110.0), Some(3), false))]);
        assert_eq!([of(11), of(12)], [Some(("osu", None, Some(0), None, None, true)), None]);
        assert!(all.len() == 7 && all.is_sorted_by_key(|play| -play.date));

        let best = best_per_map(&db).unwrap();
        assert_eq!(best["five"], MapBest { rank: 4, acc: 0.98, score: 950_000, plays: 3, last: Some(1_716_990_000_000) });
        assert_eq!((best["six now"].plays, best["seven"].plays, best["seven"].acc, best["seven"].last), (1, 2, 0.99, Some(1_800_000_100_000)));

        let json: Value = serde_json::from_slice(&json(&db, None, None).unwrap()).unwrap();
        assert_eq!([&json["player"], &json["syncedAt"], &json["stats"]["mania"]["pp"]], [&json!({ "id": 2, "name": "Me" }), &json!(5), &json!(1234.5)]);
        assert_eq!(json["mostPlayed"], json!([{ "beatmap": 0, "beatmapId": 70, "count": 40 }, { "map": "m5", "beatmapId": 50, "count": 12 }, { "beatmap": 1, "beatmapId": 80, "count": 3 }]));
        let maps = json["beatmaps"].as_array().unwrap();
        assert_eq!((maps.len(), &maps[0]["id"], maps[0].get("titleUnicode"), &maps[0]["artistUnicode"]), (2, &json!(70), None, &json!("Ü")));
        assert!(json["plays"][0].get("ssr").is_none() && json["plays"][0]["failed"] == true);
    }

    #[test]
    fn stable_and_live() {
        let db = library();
        db.execute_batch(
            r#"DELETE FROM scores;
             INSERT INTO scores (id, map_md5, ruleset, accuracy, date, user, user_id) VALUES
                ('l', 'five', 'mania', 0.9, 1000000, 'Me', 42),
                ('st-1', 'five', 'mania', 0.9, 1000500, 'Me', NULL), -- lazer imported this one
                ('st-2', 'five', 'mania', 0.8, 5000000, 'Me', NULL),
                ('st-3', 'five', 'mania', 0.7, 6000000, 'Sibling', NULL);
             INSERT INTO meta VALUES ('osu.user', '42');
             INSERT INTO live_plays (id, md5, mode, player, date, accuracy, rank, mods, rate, statistics) VALUES
                ('r1', 'five', 3, 'Me', 1000300, 0.9, 'A', '[]', NULL, '{}'), -- it's there already
                ('r2', 'five', 3, 'me', 9000000, 0.95, 'S', '["DT"]', 1.2, '{"perfect": 5}'),
                ('r3', 'five', 3, 'Me', 9500000, 0.5, 'F', '[]', NULL, '{}'),
                ('r4', 'five', 3, 'Other', 9600000, 0.99, 'X', '[]', NULL, '{}');"#,
        )
        .unwrap();
        let plays = plays(&db);
        let seen: Vec<_> = plays.iter().map(|play| (play.date, play.rank, play.stable, play.rate)).collect();
        assert_eq!(seen, [(9_500_000, -1, false, None), (9_000_000, 4, false, Some(1.2)), (5_000_000, -1, true, None), (1_000_000, -1, false, None)]);
        assert_eq!((plays[1].mods.join(" "), &plays[1].hits["perfect"], plays[1].map.as_deref()), ("DT".into(), &json!(5), Some("m5")));
    }
}
