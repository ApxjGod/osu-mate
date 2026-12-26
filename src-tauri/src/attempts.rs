//! Every try at a map, and how it ended. src/lib/attempts.ts makes them from what tosu shows while it's played.
//! osu! itself only remembers what was passed.

use rusqlite::types::FromSql;
use rusqlite::{params, Connection, Row};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::db::Rows;
use crate::error::{Error, Result};

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    /// it gets one when it's kept
    #[serde(default)]
    pub id: i64,
    pub md5: String,
    /// 0 is osu!, 1 osu!taiko, 2 osu!catch and 3 osu!mania
    pub mode: u8,
    /// "lazer" or "stable"
    pub client: String,
    /// in ms since 1970
    pub started: i64,
    pub ended: i64,
    /// "pass", "fail", "quit" or "retry"
    pub outcome: String,
    /// how far it got, in ms of the song, like all the other places
    pub reached: i64,
    /// where there was no health left. Without failing it goes on.
    pub failed_at: Option<i64>,
    pub first_object: Option<i64>,
    pub last_object: Option<i64>,
    #[serde(default)]
    pub misses_at: Vec<i64>,
    pub misses: i64,
    /// from 0 to 1
    pub accuracy: f64,
    pub score: i64,
    pub max_combo: i64,
    /// one after the other: "HDDT"
    pub mods: String,
    pub rate: f64,
    pub pp: Option<f64>,
    pub rank: Option<String>,
    /// osu!'s number for a score that was sent
    pub score_id: Option<i64>,
    #[serde(default)]
    pub heart: Option<Heart>,
}

/// What a heart rate monitor said during a try (see heart.rs), in beats a minute.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Heart {
    /// where in the song, and how fast
    pub samples: Vec<[i64; 2]>,
    pub avg: f64,
    pub max: i64,
    pub min: i64,
    /// on average where the map is the fastest
    pub fast: Option<f64>,
    /// where in the song, and how many ms since the last beat. Not every monitor tells that.
    #[serde(default)]
    pub rr: Vec<[i64; 2]>,
    /// how much those differ from beat to beat (RMSSD), in ms
    #[serde(default)]
    pub hrv: Option<f64>,
}

/// What's needed of tries to see when someone played.
#[derive(Clone, Debug, Serialize)]
pub struct TryTime {
    pub md5: String,
    pub mode: u8,
    pub started: i64,
    pub ended: i64,
    pub outcome: String,
    pub rate: f64,
    /// the library's id for the difficulty, if it's there
    pub map: Option<String>,
}

/// What's needed of tries to compare heart rates.
#[derive(Clone, Debug, Serialize)]
pub struct HeartTry {
    pub id: i64,
    pub md5: String,
    pub mode: u8,
    pub started: i64,
    pub outcome: String,
    pub mods: String,
    pub avg: f64,
    pub max: i64,
    pub min: i64,
    pub fast: Option<f64>,
    pub hrv: Option<f64>,
}

/// Whether it can be a try at all, as it comes from another program.
fn makes_sense(attempt: &Attempt) -> bool {
    let in_song = |time: &i64| (0..=86_400_000).contains(time);
    let known = attempt.md5.len() == 32 && attempt.md5.bytes().all(|digit| digit.is_ascii_hexdigit()) && attempt.mode < 4 && matches!(&*attempt.outcome, "pass" | "fail" | "quit" | "retry");
    let short = attempt.client.len() <= 16 && attempt.mods.len() <= 64 && attempt.misses_at.len() <= 5000;
    let numbers = attempt.started <= attempt.ended && (0.0..=1.0).contains(&attempt.accuracy) && attempt.rate > 0.0 && attempt.rate <= 4.0 && attempt.misses_at.iter().all(in_song);
    known && short && numbers && attempt.heart.as_ref().is_none_or(heart_makes_sense)
}

fn heart_makes_sense(heart: &Heart) -> bool {
    let all = |list: &[[i64; 2]], most: usize, values: std::ops::RangeInclusive<i64>| {
        // it can begin before the song does
        list.len() <= most && list.iter().all(|[time, value]| (-60_000..=86_400_000).contains(time) && values.contains(value))
    };
    let rates = [Some(heart.avg), Some(heart.min as f64), Some(heart.max as f64), heart.fast];
    all(&heart.samples, 20_000, 0..=300) && all(&heart.rr, 60_000, 1..=5000) && rates.iter().flatten().all(|rate| (0.0..=300.0).contains(rate)) && heart.hrv.is_none_or(|ms| (0.0..=1000.0).contains(&ms))
}

/// Says its id.
pub fn store(db: &Connection, attempt: &Attempt) -> Result<i64> {
    if !makes_sense(attempt) {
        return Err(Error::known("bad-attempt", "That try doesn't look right."));
    }
    #[rustfmt::skip]
    const COLUMNS: [&str; 27] = [
        "md5", "mode", "client", "started", "ended", "outcome", "reached", "failed_at", "first_object", "last_object", "misses_at", "misses", "accuracy", "score",
        "max_combo", "mods", "rate", "pp", "rank", "score_id", "heart", "heart_rr", "hr_avg", "hr_max", "hr_min", "hr_fast", "hr_hrv",
    ];
    let Attempt { mode, client, started, ended, outcome, reached, failed_at, first_object, last_object, misses, accuracy, score, max_combo, mods, rate, pp, rank, score_id, .. } = attempt;
    let heart = attempt.heart.as_ref();
    let samples = heart.map(|heart| serde_json::to_string(&heart.samples)).transpose()?;
    let rr = heart.filter(|heart| !heart.rr.is_empty()).map(|heart| serde_json::to_string(&heart.rr)).transpose()?;
    Rows::into(db, "ABORT", "attempts", &COLUMNS)?.put(params![
        attempt.md5.to_ascii_lowercase(),
        mode,
        client,
        started,
        ended,
        outcome,
        reached,
        failed_at,
        first_object,
        last_object,
        serde_json::to_string(&attempt.misses_at)?,
        misses,
        accuracy,
        score,
        max_combo,
        mods,
        rate,
        pp,
        rank,
        score_id,
        samples,
        rr,
        heart.map(|heart| heart.avg),
        heart.map(|heart| heart.max),
        heart.map(|heart| heart.min),
        heart.and_then(|heart| heart.fast),
        heart.and_then(|heart| heart.hrv),
    ])?;
    Ok(db.last_insert_rowid())
}

fn read(row: &Row) -> rusqlite::Result<Attempt> {
    fn list<T: DeserializeOwned>(row: &Row, column: &str) -> rusqlite::Result<Vec<T>> {
        let list: Option<String> = row.get(column)?;
        Ok(list.and_then(|list| serde_json::from_str(&list).ok()).unwrap_or_default())
    }
    let heart = match row.get("hr_avg")? {
        None => None,
        Some(avg) => Some(Heart { samples: list(row, "heart")?, avg, max: or_0(row, "hr_max")?, min: or_0(row, "hr_min")?, fast: row.get("hr_fast")?, rr: list(row, "heart_rr")?, hrv: row.get("hr_hrv")? }),
    };
    Ok(Attempt {
        id: row.get("id")?,
        md5: row.get("md5")?,
        mode: row.get("mode")?,
        client: row.get("client")?,
        started: row.get("started")?,
        ended: row.get("ended")?,
        outcome: row.get("outcome")?,
        reached: row.get("reached")?,
        failed_at: row.get("failed_at")?,
        first_object: row.get("first_object")?,
        last_object: row.get("last_object")?,
        misses_at: list(row, "misses_at")?,
        misses: row.get("misses")?,
        accuracy: row.get("accuracy")?,
        score: row.get("score")?,
        max_combo: row.get("max_combo")?,
        mods: row.get("mods")?,
        rate: row.get("rate")?,
        pp: row.get("pp")?,
        rank: row.get("rank")?,
        score_id: row.get("score_id")?,
        heart,
    })
}

fn or_0<T: Default + FromSql>(row: &Row, column: &str) -> rusqlite::Result<T> {
    Ok(row.get::<_, Option<T>>(column)?.unwrap_or_default())
}

fn all<T>(db: &Connection, question: &str, with: impl rusqlite::Params, read: impl FnMut(&Row) -> rusqlite::Result<T>) -> Result<Vec<T>> {
    let mut question = db.prepare(question)?;
    let all = question.query_map(with, read)?.collect::<rusqlite::Result<_>>()?;
    Ok(all)
}

/// The latest ones at a difficulty, the last one first.
pub fn for_map(db: &Connection, md5: &str, most: u32) -> Result<Vec<Attempt>> {
    all(db, "SELECT * FROM attempts WHERE md5 = ?1 ORDER BY started DESC LIMIT ?2", params![md5.to_ascii_lowercase(), most], read)
}

/// Those that began since then, the last one first.
pub fn since(db: &Connection, time: i64) -> Result<Vec<Attempt>> {
    all(db, "SELECT * FROM attempts WHERE started >= ?1 ORDER BY started DESC", [time], read)
}

/// Those that began from one time up to another, in order.
pub fn between(db: &Connection, from: i64, to: i64) -> Result<Vec<TryTime>> {
    let question = "SELECT *, (SELECT maps.id FROM maps JOIN sets ON sets.id = maps.set_id WHERE maps.md5 = attempts.md5 ORDER BY sets.source = 'stable' LIMIT 1) AS map
         FROM attempts WHERE started >= ?1 AND started < ?2 ORDER BY started LIMIT 100000";
    all(db, question, [from, to], |row| {
        Ok(TryTime { md5: row.get("md5")?, mode: row.get("mode")?, started: row.get("started")?, ended: row.get("ended")?, outcome: row.get("outcome")?, rate: row.get("rate")?, map: row.get("map")? })
    })
}

/// Those with a heart rate, the last one first.
pub fn heart_tries(db: &Connection) -> Result<Vec<HeartTry>> {
    all(db, "SELECT * FROM attempts WHERE hr_avg IS NOT NULL ORDER BY started DESC LIMIT 50000", [], |row| {
        Ok(HeartTry {
            id: row.get("id")?,
            md5: row.get("md5")?,
            mode: row.get("mode")?,
            started: row.get("started")?,
            outcome: row.get("outcome")?,
            mods: row.get("mods")?,
            avg: row.get("hr_avg")?,
            max: or_0(row, "hr_max")?,
            min: or_0(row, "hr_min")?,
            fast: row.get("hr_fast")?,
            hrv: row.get("hr_hrv")?,
        })
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const MD5: &str = "0123456789abcdef0123456789abcdef";

    fn database() -> Connection {
        crate::db::open(&std::env::temp_dir().join(format!("osu-mate-attempts-{}.db", crate::entry::id()))).unwrap()
    }
    /// As the window sends it.
    fn attempt(outcome: &str, started: i64) -> Attempt {
        serde_json::from_value(json!({
            "md5": MD5.to_uppercase(), "mode": 3, "client": "lazer", "started": started, "ended": started + 30_000, "outcome": outcome, "reached": 33_656, "failedAt": 33_656,
            "firstObject": 4802, "lastObject": 120_000, "missesAt": [30_100, 31_900], "misses": 2, "accuracy": 0.8709, "score": 120_000, "maxCombo": 242, "mods": "DT", "rate": 1.5, "pp": 15.4,
        }))
        .unwrap()
    }
    fn heart() -> Heart {
        Heart { samples: vec![[-1000, 88], [1000, 131]], avg: 103.0, max: 131, min: 88, fast: Some(131.0), rr: vec![[0, 660], [650, 650]], hrv: Some(10.0) }
    }

    #[test]
    fn kept_and_found() {
        let db = database();
        let with_heart = Attempt { heart: Some(heart()), ..attempt("pass", 9000) };
        let kept: Vec<Attempt> = [attempt("fail", 1000), attempt("retry", 5000), with_heart].into_iter().map(|attempt| Attempt { id: store(&db, &attempt).unwrap(), md5: MD5.into(), ..attempt }).collect();
        assert_eq!(for_map(&db, &MD5.to_uppercase(), 2).unwrap(), [kept[2].clone(), kept[1].clone()]);
        assert_eq!((for_map(&db, "another", 9).unwrap(), since(&db, 5000).unwrap()), (vec![], vec![kept[2].clone(), kept[1].clone()]));

        db.execute_batch(&format!("INSERT INTO sets (id) VALUES ('set'); INSERT INTO maps (id, set_id, md5) VALUES ('map', 'set', '{MD5}')")).unwrap();
        let times = between(&db, 1000, 9000).unwrap();
        assert_eq!(times.iter().map(|time| (&*time.outcome, time.ended, time.map.as_deref())).collect::<Vec<_>>(), [("fail", 31_000, Some("map")), ("retry", 35_000, Some("map"))]);
        let hearts = heart_tries(&db).unwrap();
        assert_eq!(hearts.iter().map(|heart| (heart.id, heart.max, heart.fast, heart.hrv)).collect::<Vec<_>>(), [(kept[2].id, 131, Some(131.0), Some(10.0))]);
    }

    #[test]
    fn nonsense_is_not_kept() {
        let db = database();
        let is_kept = |change: &dyn Fn(&mut Attempt)| {
            let mut attempt = Attempt { heart: Some(heart()), ..attempt("fail", 1000) };
            change(&mut attempt);
            store(&db, &attempt).is_ok()
        };
        fn of(attempt: &mut Attempt) -> &mut Heart {
            attempt.heart.as_mut().unwrap()
        }
        assert!(is_kept(&|_| {}) && is_kept(&|it| of(it).fast = None));
        assert!(!is_kept(&|it| it.outcome = "won".into()) && !is_kept(&|it| it.md5 = "nope".into()) && !is_kept(&|it| it.accuracy = 87.0) && !is_kept(&|it| it.ended = 0));
        assert!(!is_kept(&|it| it.rate = 0.0) && !is_kept(&|it| it.misses_at.push(-1)) && !is_kept(&|it| of(it).max = 900) && !is_kept(&|it| of(it).rr.push([2000, 0])));
        assert_eq!(heart_tries(&db).unwrap().len(), 2);
    }
}
