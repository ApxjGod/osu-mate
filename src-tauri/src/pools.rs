//! Pools: the maps of a tournament, slot by slot. Each kind of slot has a short name, a number of slots and the
//! mods they're for: "NM" and "DT" for osu!, "RC" (no long notes) and "LN" for osu!mania, or any other. If there's
//! only one of a kind, the slot is just "TB", else they're "RC1", "RC2" and so on.
//!
//! A slot knows its difficulty by the file's MD5, so it stays when the library is read again. It doesn't have to
//! be in the library: then its file comes from a mirror and goes to a folder of the cache, and the slot
//! keeps what the file says (`Online`). Once the library has the same file, that's the one.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use md5::{Digest, Md5};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::chart::{self, Kind};
use crate::downloads::{chart_agent, download_chart, parse_link, Target};
use crate::entry;
use crate::error::{Error, Result};
use crate::lazer::now_ms;
use crate::mania::patterns;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Category {
    /// up to four capital letters
    pub code: String,
    /// how many slots
    pub count: u32,
    #[serde(default)]
    pub mods: Vec<String>,
}

impl Category {
    fn slots(&self) -> impl Iterator<Item = String> + '_ {
        (1..=self.count).map(|n| if self.count == 1 { self.code.clone() } else { format!("{}{n}", self.code) })
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pool {
    pub id: String,
    pub name: String,
    /// 0 is osu!, 1 osu!taiko, 2 osu!catch and 3 osu!mania
    pub mode: i64,
    /// for osu!mania, if it's only for one number of them
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keys: Option<i64>,
    pub categories: Vec<Category>,
    pub note: String,
    /// in ms since 1970
    pub created: i64,
    pub updated: i64,
    /// those with a map in them
    pub slots: Vec<Slot>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Slot {
    pub slot: String,
    pub note: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub md5: Option<String>,
    /// osu!'s number for it
    #[serde(skip_serializing_if = "Option::is_none")]
    pub online_id: Option<i64>,
    /// the library's id for it, if it's there, and else what's known about it
    #[serde(skip_serializing_if = "Option::is_none")]
    pub map: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub online: Option<Online>,
}

/// A difficulty by its file.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Online {
    pub beatmap_id: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub set_id: Option<i64>,
    pub artist: String,
    pub title: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub artist_unicode: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub title_unicode: String,
    pub creator: String,
    pub version: String,
    pub mode: i64,
    /// for osu!mania, as is `holds`, how many of the objects are long notes
    pub keys: i64,
    pub objects: u32,
    pub holds: u32,
    /// from the first object to the end of the last one, in ms
    pub length: f64,
    pub bpm: f64,
    /// stars without mods
    pub sr: f64,
    /// what an osu!mania chart is about
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
}

/// What's to be changed about a pool.
#[derive(Debug, Default, Deserialize)]
pub struct PoolPatch {
    pub name: Option<String>,
    pub note: Option<String>,
    pub categories: Option<Vec<Category>>,
}

// ── what's typed in ────────────────────────────────────────────────────────

fn tidy_name(typed: &str) -> Result<String> {
    let name = entry::line(typed, 100);
    if name.is_empty() { Err(Error::known("bad-name", "A pool needs a name.")) } else { Ok(name) }
}

fn tidy_note(typed: &str) -> String {
    entry::lines(typed, 2000)
}

/// As the database keeps them.
fn tidy_categories(typed: &[Category]) -> Result<Vec<Category>> {
    let mut tidy: Vec<Category> = Vec::new();
    for Category { code, count, mods } in typed {
        let code = code.trim().to_ascii_uppercase();
        let named = (1..=4).contains(&code.len()) && code.bytes().all(|letter| letter.is_ascii_uppercase());
        if !named || !(1..=16).contains(count) || tidy.iter().any(|other| other.code == code) {
            tidy.clear();
            break;
        }
        tidy.push(Category { code, count: *count, mods: tidy_mods(mods) });
    }
    if tidy.is_empty() || tidy.len() > 12 {
        return Err(Error::known("bad-slots", "Those kinds of slot don't work: one to four letters each, all different, up to 16 slots of each."));
    }
    Ok(tidy)
}

/// Those that make a map easier or harder, in osu!'s order. The first one of two that can't be together stays.
fn tidy_mods(typed: &[String]) -> Vec<String> {
    const MODS: [&str; 7] = ["EZ", "NF", "HT", "HR", "DT", "HD", "FL"];
    let place = |name: &str| typed.iter().position(|other| other.eq_ignore_ascii_case(name));
    let stays = |name: &&str| {
        let other = match *name {
            "EZ" => "HR",
            "HR" => "EZ",
            "HT" => "DT",
            "DT" => "HT",
            _ => "",
        };
        place(name).is_some_and(|own| place(other).is_none_or(|other| own < other))
    };
    MODS.into_iter().filter(stays).map(String::from).collect()
}

/// The number of the difficulty that a link goes to, or the number itself. A link to a set has none unless
/// there's one after the #.
pub fn beatmap_of(typed: &str) -> Option<i64> {
    let link = typed.trim().trim_matches(['<', '>', '"']);
    let number = |text: &str| text.trim().parse().ok().filter(|number: &i64| *number > 0);
    number(link).or_else(|| match parse_link(link)? {
        Target::Beatmap(id) => Some(id.into()),
        Target::Set(_) => number(link.split_once('#')?.1.rsplit('/').next()?),
    })
}

// ── pools ──────────────────────────────────────────────────────────────────

fn json(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("it's plain data")
}

pub fn list(db: &Connection) -> Result<Vec<Pool>> {
    // what's twice in the library is lazer's rather than stable's
    let mut slots = db.prepare(
        "SELECT pool_id, slot, note, md5, online_id, meta,
           (SELECT maps.id FROM maps JOIN sets ON sets.id = maps.set_id WHERE maps.md5 = pool_maps.md5 ORDER BY sets.source = 'stable' LIMIT 1)
         FROM pool_maps",
    )?;
    let mut filled: HashMap<String, Vec<Slot>> = HashMap::new();
    let mut rows = slots.query([])?;
    while let Some(row) = rows.next()? {
        let map: Option<String> = row.get(6)?;
        let about: Option<String> = row.get(5)?;
        let online = about.filter(|_| map.is_none()).and_then(|about| serde_json::from_str(&about).ok());
        let slot = Slot { slot: row.get(1)?, note: row.get(2)?, md5: row.get(3)?, online_id: row.get(4)?, map, online };
        filled.entry(row.get(0)?).or_default().push(slot);
    }

    let mut pools = db.prepare("SELECT * FROM pools ORDER BY position, created")?;
    let pools = pools.query_map([], |row| {
        let id: String = row.get("id")?;
        let categories: Vec<Category> = serde_json::from_str(&row.get::<_, String>("categories")?).unwrap_or_default();
        let order: Vec<String> = categories.iter().flat_map(Category::slots).collect();
        let mut slots = filled.remove(&id).unwrap_or_default();
        slots.sort_by_key(|slot| order.iter().position(|other| *other == slot.slot).unwrap_or(order.len()));
        Ok(Pool {
            id,
            name: row.get("name")?,
            mode: row.get("mode")?,
            keys: row.get("keys")?,
            categories,
            note: row.get("note")?,
            created: row.get("created")?,
            updated: row.get("updated")?,
            slots,
        })
    })?;
    Ok(pools.collect::<rusqlite::Result<_>>()?)
}

/// An empty one, after the others. Says its id.
pub fn create(db: &Connection, name: &str, mode: i64, keys: Option<i64>, categories: &[Category]) -> Result<String> {
    if !(0..4).contains(&mode) {
        return Err(Error::known("bad-mode", "A pool is for osu!, osu!taiko, osu!catch or osu!mania."));
    }
    let keys = keys.filter(|keys| mode == 3 && (1..=18).contains(keys));
    let id = entry::id();
    db.execute(
        "INSERT INTO pools (id, name, mode, keys, categories, created, updated, position)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, (SELECT COALESCE(MAX(position) + 1, 0) FROM pools))",
        params![id, tidy_name(name)?, mode, keys, json(&tidy_categories(categories)?), now_ms()],
    )?;
    Ok(id)
}

/// Slots that aren't there any more lose their maps.
pub fn update(db: &mut Connection, id: &str, patch: &PoolPatch) -> Result<()> {
    let name = patch.name.as_deref().map(tidy_name).transpose()?;
    let note = patch.note.as_deref().map(tidy_note);
    let categories = patch.categories.as_deref().map(tidy_categories).transpose()?;
    let all = db.transaction()?;
    let changed = all.execute(
        "UPDATE pools SET name = COALESCE(?2, name), note = COALESCE(?3, note), categories = COALESCE(?4, categories), updated = ?5 WHERE id = ?1",
        params![id, name, note, categories.as_ref().map(json), now_ms()],
    )?;
    if changed == 0 {
        return Err(gone());
    }
    if let Some(categories) = categories {
        let slots: Vec<String> = categories.iter().flat_map(Category::slots).collect();
        all.execute("DELETE FROM pool_maps WHERE pool_id = ?1 AND slot NOT IN (SELECT value FROM json_each(?2))", params![id, json(&slots)])?;
    }
    Ok(all.commit()?)
}

fn gone() -> Error {
    Error::known("no-pool", "That pool doesn't exist any more.")
}

pub fn delete(db: &Connection, id: &str) -> Result<()> {
    db.execute("DELETE FROM pools WHERE id = ?1", [id])?;
    Ok(())
}

fn changed_now(db: &Connection, pool: &str) -> Result<()> {
    db.execute("UPDATE pools SET updated = ?2 WHERE id = ?1", params![pool, now_ms()])?;
    Ok(())
}

// ── slots ──────────────────────────────────────────────────────────────────

/// What a pool with this slot is for: the mode and the keys.
pub fn check_slot(db: &Connection, pool: &str, slot: &str) -> Result<(i64, Option<i64>)> {
    let found = db.query_row("SELECT mode, keys, categories FROM pools WHERE id = ?1", [pool], |row| Ok(((row.get(0)?, row.get(1)?), row.get::<_, String>(2)?))).optional()?;
    let (is_for, categories) = found.ok_or_else(gone)?;
    let categories: Vec<Category> = serde_json::from_str(&categories).unwrap_or_default();
    if categories.iter().flat_map(Category::slots).any(|other| other == slot) { Ok(is_for) } else { Err(no_slot()) }
}

fn no_slot() -> Error {
    Error::known("no-slot", "That pool has no such slot.")
}
fn other_mode() -> Error {
    Error::known("wrong-ruleset", "This difficulty is for another ruleset than the pool.")
}

/// Puts one of the library's difficulties into a slot. If it's in another slot, that one is empty then.
pub fn set_slot(db: &mut Connection, pool: &str, slot: &str, map: &str) -> Result<()> {
    let (mode, _) = check_slot(db, pool, slot)?;
    let found = db.query_row("SELECT md5, online_id, ruleset_id FROM maps WHERE id = ?1", [map], |row| <(Option<String>, Option<i64>, Option<i64>)>::try_from(row)).optional()?;
    let (md5, online_id, its_mode) = found.ok_or_else(|| Error::known("chart-missing", "This difficulty isn't in the library anymore."))?;
    let md5 = md5.filter(|md5| !md5.is_empty()).ok_or_else(|| Error::known("no-md5", "This difficulty has no hash to keep it by."))?;
    if its_mode != Some(mode) {
        return Err(other_mode());
    }
    put(db, pool, slot, &md5, online_id.filter(|id| *id > 0), None)
}

/// The same with one that isn't in the library (see `describe`).
pub fn set_online(db: &mut Connection, pool: &str, slot: &str, md5: &str, online: &Online) -> Result<()> {
    let (mode, keys) = check_slot(db, pool, slot)?;
    if online.mode != mode {
        return Err(other_mode());
    }
    if mode == 3 && keys.is_some_and(|keys| keys != online.keys) {
        return Err(Error::known("wrong-keys", "This difficulty has another key count than the pool."));
    }
    put(db, pool, slot, md5, Some(online.beatmap_id), Some(online))
}

fn put(db: &mut Connection, pool: &str, slot: &str, md5: &str, online_id: Option<i64>, online: Option<&Online>) -> Result<()> {
    let all = db.transaction()?;
    all.execute("DELETE FROM pool_maps WHERE pool_id = ?1 AND (slot = ?2 OR md5 = ?3)", [pool, slot, md5])?;
    all.execute(
        "INSERT INTO pool_maps (pool_id, slot, md5, online_id, meta, note, added) VALUES (?1, ?2, ?3, ?4, ?5, '', ?6)",
        params![pool, slot, md5, online_id, online.map(json), now_ms()],
    )?;
    changed_now(&all, pool)?;
    Ok(all.commit()?)
}

pub fn clear_slot(db: &Connection, pool: &str, slot: &str) -> Result<()> {
    db.execute("DELETE FROM pool_maps WHERE pool_id = ?1 AND slot = ?2", [pool, slot])?;
    changed_now(db, pool)
}

/// What's in the one goes to the other, notes and all. It's fine if there's nothing.
pub fn swap_slots(db: &mut Connection, pool: &str, a: &str, b: &str) -> Result<()> {
    check_slot(db, pool, a)?;
    check_slot(db, pool, b)?;
    let all = db.transaction()?;
    // no two can have the same name at any time, so they have others in between
    all.execute("UPDATE pool_maps SET slot = '>' || CASE slot WHEN ?2 THEN ?3 ELSE ?2 END WHERE pool_id = ?1 AND slot IN (?2, ?3)", [pool, a, b])?;
    all.execute("UPDATE pool_maps SET slot = SUBSTR(slot, 2) WHERE pool_id = ?1 AND slot LIKE '>%'", [pool])?;
    changed_now(&all, pool)?;
    Ok(all.commit()?)
}

pub fn set_slot_note(db: &Connection, pool: &str, slot: &str, note: &str) -> Result<()> {
    match db.execute("UPDATE pool_maps SET note = ?3 WHERE pool_id = ?1 AND slot = ?2", params![pool, slot, tidy_note(note)])? {
        0 => Err(no_slot()),
        _ => changed_now(db, pool),
    }
}

// ── difficulties that aren't in the library ────────────────────────────────

pub(crate) fn md5_of(text: &str) -> String {
    format!("{:x}", Md5::digest(text))
}

/// The MD5 of the file that a pool has for one of osu!'s difficulties.
pub fn online_md5(db: &Connection, beatmap: i64) -> Result<Option<String>> {
    let md5 = db.query_row("SELECT md5 FROM pool_maps WHERE online_id = ?1 AND meta IS NOT NULL", [beatmap], |row| row.get(0));
    Ok(md5.optional()?.flatten())
}

/// The file of one of osu!'s difficulties and its MD5. It's in the folder already or comes from a mirror. If
/// the one in the folder has another MD5 than the one asked for, it's out of date.
pub fn online_chart(folder: &Path, beatmap: i64, md5: Option<&str>) -> Result<(String, String)> {
    let file = folder.join(format!("{beatmap}.osu"));
    let kept = fs::read_to_string(&file).ok().map(|text| (md5_of(&text), text));
    if let Some((its, text)) = kept.filter(|(its, _)| md5.is_none_or(|md5| md5.eq_ignore_ascii_case(its))) {
        return Ok((text, its));
    }
    let text = download_chart(&chart_agent(), beatmap, 0)?.ok_or_else(|| Error::known("not-on-mirrors", "No mirror has this difficulty. Is the link right?"))?;
    fs::create_dir_all(folder)?;
    fs::write(file, &text)?;
    let md5 = md5_of(&text);
    Ok((text, md5))
}

/// What a file says about its difficulty, and its MD5.
pub fn describe(beatmap: i64, text: &str) -> Result<(String, Online)> {
    let md5 = md5_of(text);
    let chart = chart::parse(text);
    let first = chart.objects.iter().map(|object| object.time).min().ok_or_else(|| Error::known("not-a-chart", "That doesn't look like a chart."))?;
    let end = chart.objects.iter().map(|object| object.end.max(object.time)).max().unwrap_or(first);
    let beats: Vec<(f64, f64)> = chart.timing.iter().filter(|line| line.red).map(|line| (line.beat, line.time)).collect();
    let stars = crate::pp::sheet_with(|| Ok(text.as_bytes().to_vec()), &md5, &[], 1.0, &[])?.stars;
    let about = crate::beatmap::metadata(text);
    let about = |name: &str| about.get(name).copied().unwrap_or_default().to_string();
    let online = Online {
        beatmap_id: beatmap,
        set_id: about("BeatmapSetID").parse().ok().filter(|id| *id > 0),
        artist: about("Artist"),
        title: about("Title"),
        artist_unicode: about("ArtistUnicode"),
        title_unicode: about("TitleUnicode"),
        creator: about("Creator"),
        version: about("Version"),
        mode: chart.mode.into(),
        keys: chart.keys.into(),
        objects: chart.objects.len() as u32,
        holds: chart.objects.iter().filter(|object| object.kind == Kind::Hold).count() as u32,
        length: (end - first).into(),
        bpm: crate::stable::main_bpm(&beats, end.into()),
        sr: (stars * 100.0).round() / 100.0,
        category: patterns::report(&chart).map(|report| report.label()),
    };
    Ok((md5, online))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A library with three osu!mania difficulties and one for osu!.
    fn library() -> Connection {
        let db = crate::db::open(&std::env::temp_dir().join(format!("osu-mate-pools-{}.db", entry::id()))).unwrap();
        db.execute_batch(
            "INSERT INTO sets (id) VALUES ('set');
             INSERT INTO maps (id, set_id, md5, online_id, ruleset_id)
             VALUES ('a', 'set', 'aa', 11, 3), ('b', 'set', 'bb', 12, 3), ('c', 'set', 'cc', -1, 3), ('std', 'set', 'dd', 14, 0);",
        )
        .unwrap();
        db
    }
    fn category(code: &str, count: u32, mods: &[&str]) -> Category {
        Category { code: code.into(), count, mods: mods.iter().map(|name| name.to_string()).collect() }
    }
    fn cup(db: &Connection) -> String {
        create(db, " Cup\n", 3, Some(4), &[category("rc", 3, &[]), category("DT", 2, &["dt", "ht", "NF", "PF"]), category("TB", 1, &[])]).unwrap()
    }
    /// Which map is in which slot.
    fn slots(db: &Connection) -> Vec<String> {
        list(db).unwrap()[0].slots.iter().map(|slot| format!("{} {}", slot.slot, slot.map.as_deref().unwrap_or("-"))).collect()
    }
    fn code<T: std::fmt::Debug>(result: Result<T>) -> &'static str {
        result.unwrap_err().code()
    }

    #[test]
    fn what_a_pool_can_be() {
        let db = library();
        cup(&db);
        let pool = &list(&db).unwrap()[0];
        assert_eq!((&*pool.name, pool.keys, &pool.categories[1]), ("Cup", Some(4), &category("DT", 2, &["NF", "DT"])));
        assert_eq!(pool.categories.iter().flat_map(Category::slots).collect::<Vec<_>>(), ["RC1", "RC2", "RC3", "DT1", "DT2", "TB"]);

        let one = [category("NM", 1, &[])];
        assert_eq!([code(create(&db, " ", 0, None, &one)), code(create(&db, "x", 4, None, &one))], ["bad-name", "bad-mode"]);
        for bad in [vec![], vec![category("R1", 1, &[])], vec![category("ABCDE", 1, &[])], vec![category("A", 17, &[])], vec![category("A", 0, &[])], vec![category("A", 1, &[]), category("a", 1, &[])]] {
            assert_eq!(code(create(&db, "x", 0, None, &bad)), "bad-slots");
        }
        // osu! has no keys
        create(&db, "x", 0, Some(4), &one).unwrap();
        let all = list(&db).unwrap();
        assert!(all.len() == 2 && all[1].name == "x" && all[1].keys.is_none());
    }

    #[test]
    fn maps_in_slots() {
        let mut db = library();
        let cup = cup(&db);
        for (slot, map) in [("RC2", "a"), ("TB", "b"), ("RC1", "c"), ("DT1", "a")] {
            set_slot(&mut db, &cup, slot, map).unwrap();
        }
        assert_eq!(slots(&db), ["RC1 c", "DT1 a", "TB b"]);
        assert_eq!(list(&db).unwrap()[0].slots.iter().map(|slot| slot.online_id).collect::<Vec<_>>(), [None, Some(11), Some(12)]);
        assert_eq!([code(set_slot(&mut db, &cup, "RC9", "a")), code(set_slot(&mut db, &cup, "RC3", "std")), code(set_slot(&mut db, &cup, "RC3", "?")), code(set_slot(&mut db, "?", "RC3", "a"))], ["no-slot", "wrong-ruleset", "chart-missing", "no-pool"]);

        set_slot_note(&db, &cup, "TB", " long\nwarmup \n").unwrap();
        assert_eq!(code(set_slot_note(&db, &cup, "RC3", "nothing here")), "no-slot");
        for (a, b) in [("RC1", "TB"), ("DT1", "RC3"), ("RC2", "DT2"), ("TB", "TB")] {
            swap_slots(&mut db, &cup, a, b).unwrap();
        }
        assert_eq!((slots(&db), &*list(&db).unwrap()[0].slots[0].note), (vec!["RC1 b".into(), "RC3 a".into(), "TB c".into()], "long\nwarmup"));

        update(&mut db, &cup, &PoolPatch { categories: Some(vec![category("RC", 2, &[]), category("TB", 1, &[])]), note: Some("n".into()), ..PoolPatch::default() }).unwrap();
        assert_eq!(slots(&db), ["RC1 b", "TB c"]);
        let pool = &list(&db).unwrap()[0];
        assert_eq!((&*pool.name, &*pool.note), ("Cup", "n"));
        assert_eq!(code(update(&mut db, "?", &PoolPatch::default())), "no-pool");
        clear_slot(&db, &cup, "RC1").unwrap();
        // it stays even if the library loses it
        db.execute("DELETE FROM maps WHERE id = 'c'", []).unwrap();
        assert_eq!((slots(&db), list(&db).unwrap()[0].slots[0].md5.as_deref()), (vec!["TB -".into()], Some("cc")));

        delete(&db, &cup).unwrap();
        assert!(list(&db).unwrap().is_empty() && db.query_row("SELECT COUNT(*) FROM pool_maps", [], |row| row.get::<_, i64>(0)).unwrap() == 0);
    }

    #[test]
    fn links_to_difficulties() {
        for link in [" 2547774 ", "https://osu.ppy.sh/beatmapsets/1210406#mania/2547774", "https://osu.ppy.sh/b/2547774", "<https://osu.ppy.sh/beatmaps/2547774?mode=mania>", "osu://b/2547774"] {
            assert_eq!(beatmap_of(link), Some(2_547_774), "{link}");
        }
        for link in ["https://osu.ppy.sh/beatmapsets/1210406", "https://example.com/b/1", "https://example.com/beatmapsets/1#osu/2", "0", ""] {
            assert_eq!(beatmap_of(link), None, "{link}");
        }
    }

    /// 200 notes in 4 columns at 240 BPM. Every fourth one is long.
    fn file(keys: u32) -> String {
        let notes = (0..200).map(|n| format!("{},192,{},{}\n", 64 + n % 4 * 128, 1000 + n * 125, if n % 4 == 0 { format!("128,0,{}:0:0:0:0:", 1100 + n * 125) } else { "1,0,0:0:0:0:".into() }));
        let about = "Title:Song\nTitleUnicode:曲\nArtist:Someone\nCreator:Mapper\nVersion:Hard\nBeatmapSetID:77";
        format!("osu file format v14\n[General]\nMode: 3\n[Metadata]\n{about}\n[Difficulty]\nCircleSize:{keys}\nOverallDifficulty:8\n[TimingPoints]\n0,250,4,1,0,100,1,0\n[HitObjects]\n{}", notes.collect::<String>())
    }

    #[test]
    fn maps_from_elsewhere() {
        let mut db = library();
        let cup = cup(&db);
        let folder = std::env::temp_dir().join(format!("osu-mate-pool-charts-{}", entry::id()));
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("555.osu"), file(4)).unwrap();
        let (text, md5) = online_chart(&folder, 555, None).unwrap();
        fs::remove_dir_all(folder).unwrap();

        let (its, online) = describe(555, &text).unwrap();
        assert!(its == md5 && online.sr > 0.5 && online.category.is_some());
        assert_eq!([&online.title, &online.title_unicode, &online.artist, &online.artist_unicode, &online.version], ["Song", "曲", "Someone", "", "Hard"]);
        assert_eq!((online.set_id, online.mode, online.keys, online.objects, online.holds, online.length, online.bpm.round()), (Some(77), 3, 4, 200, 50, 24_875.0, 240.0));
        assert_eq!(code(describe(1, "<html>")), "not-a-chart");

        set_online(&mut db, &cup, "RC1", &md5, &online).unwrap();
        assert_eq!(code(set_online(&mut db, &cup, "RC2", "x", &describe(556, &file(7)).unwrap().1)), "wrong-keys");
        assert_eq!(code(set_online(&mut db, &cup, "RC2", "x", &Online { mode: 0, ..online.clone() })), "wrong-ruleset");
        let slot = |db: &Connection| list(db).unwrap().remove(0).slots.remove(0);
        assert_eq!((slot(&db).online_id, slot(&db).map, slot(&db).online), (Some(555), None, Some(online)));
        assert_eq!((online_md5(&db, 555).unwrap(), online_md5(&db, 556).unwrap()), (Some(md5.clone()), None));

        // and then the library has it
        db.execute("INSERT INTO maps (id, set_id, md5, online_id, ruleset_id) VALUES ('new', 'set', ?1, 555, 3)", [&md5]).unwrap();
        assert_eq!((slot(&db).map.as_deref(), slot(&db).online), (Some("new"), None));
    }
}
