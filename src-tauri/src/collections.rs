//! The player's own collections. Both games know a map in a collection by the MD5 of its `.osu`
//! file, and so do these: an entry stays when its map is deleted, works again when the map comes
//! back, and can go to either game. The window speaks in library ids; they're translated here.
//!
//! There are two kinds. A picked one lists its maps. A smart one has a search instead, written and
//! run by the window; here it's only text to keep.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::Path;

use rusqlite::{named_params, params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};

const NAME_CHARS: usize = 100;
const SEARCH_BYTES: usize = 8 << 10;

/// One collection as the window shows it.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: String,
    pub name: String,
    /// ms since 1970
    pub created: i64,
    /// library ids of its maps, oldest entry first; none for a smart one
    pub maps: Vec<String>,
    /// entries whose map isn't in the library
    pub missing: usize,
    /// a smart one's search
    #[serde(skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    /// its counterpart in osu!lazer
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lazer_id: Option<String>,
}

fn gone() -> Error {
    Error::known("no-collection", "That collection doesn't exist any more.")
}

/// A name fit for one line of the sidebar.
fn tidy_name(raw: &str) -> Result<String> {
    let line = raw.replace(char::is_control, " ");
    match line.trim() {
        "" => Err(Error::known("bad-name", "A collection needs a name.")),
        name => Ok(name.chars().take(NAME_CHARS).collect()),
    }
}

/// A search is a JSON object of reasonable size.
fn check_search(raw: &str) -> Result<&str> {
    let object = serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(raw).is_ok();
    if object && raw.len() <= SEARCH_BYTES { Ok(raw) } else { Err(Error::known("bad-query", "That isn't a search osu!mate can keep.")) }
}

/// The search of collection `id`: None for a picked one.
fn search_of(db: &Connection, id: &str) -> Result<Option<String>> {
    db.query_row("SELECT query FROM collections WHERE id = ?1", [id], |row| row.get(0)).optional()?.ok_or_else(gone)
}

fn must_be_picked(db: &Connection, id: &str) -> Result<()> {
    match search_of(db, id)? {
        None => Ok(()),
        Some(_) => Err(Error::known("smart-collection", "A smart collection fills itself from its search.")),
    }
}

/// What a new collection starts with.
#[derive(Default)]
struct New<'a> {
    name: &'a str,
    search: Option<&'a str>,
    lazer_id: Option<&'a str>,
}

impl New<'_> {
    /// Adds it below the others; its id.
    fn save(self, db: &Connection) -> Result<String> {
        let name = tidy_name(self.name)?;
        let search = self.search.map(check_search).transpose()?;
        let sql = "INSERT INTO collections (id, name, created, query, lazer_id, position)
                   SELECT lower(hex(randomblob(16))), :name, :now, :search, :lazer, 1 + ifnull(max(position), -1) FROM collections
                   RETURNING id";
        let values = named_params! { ":name": name, ":now": crate::lazer::now_ms(), ":search": search, ":lazer": self.lazer_id };
        Ok(db.query_row(sql, values, |row| row.get(0))?)
    }
}

/// The MD5s behind library ids, in the same order, each once. Maps without one are left out.
fn hashes(db: &Connection, maps: &[String]) -> Result<Vec<String>> {
    let mut find = db.prepare_cached("SELECT md5 FROM maps WHERE id = ?1 AND ifnull(md5, '') <> ''")?;
    let (mut found, mut once) = (Vec::new(), HashSet::new());
    for id in maps {
        let md5: Option<String> = find.query_row([id], |row| row.get(0)).optional()?;
        found.extend(md5.filter(|h| once.insert(h.clone())));
    }
    Ok(found)
}

/// The entries of a picked collection, oldest first.
fn entries(db: &Connection, id: &str) -> Result<Vec<String>> {
    let mut read = db.prepare_cached("SELECT md5 FROM collection_items WHERE collection_id = ?1 ORDER BY added, rowid")?;
    let rows = read.query_map([id], |row| row.get(0))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// Puts entries in; how many are new to it.
pub(crate) fn insert_md5s(db: &Connection, id: &str, md5s: &[String]) -> Result<usize> {
    let now = crate::lazer::now_ms();
    let mut put = db.prepare_cached("INSERT INTO collection_items (collection_id, md5, added) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING")?;
    md5s.iter().try_fold(0, |new, md5| Ok(new + put.execute(params![id, md5, now])?))
}

/// A new empty collection, for callers with a transaction of their own.
pub(crate) fn create_in(db: &Connection, name: &str) -> Result<String> {
    New { name, ..Default::default() }.save(db)
}

/// Every collection in the player's order.
pub fn list(db: &Connection) -> Result<Vec<Collection>> {
    // the same map can be in both games; lazer's is the one shown
    let mut look = db.prepare(
        "SELECT i.collection_id, (SELECT m.id FROM maps m JOIN sets s ON s.id = m.set_id WHERE m.md5 = i.md5 ORDER BY s.source = 'stable' LIMIT 1)
         FROM collection_items i ORDER BY i.added, i.rowid",
    )?;
    let mut inside: HashMap<String, (Vec<String>, usize)> = HashMap::new();
    let mut rows = look.query([])?;
    while let Some(row) = rows.next()? {
        let (maps, missing) = inside.entry(row.get(0)?).or_default();
        match row.get(1)? {
            Some(map) => maps.push(map),
            None => *missing += 1,
        }
    }
    let mut all = db.prepare("SELECT id, name, created, query, lazer_id FROM collections ORDER BY position, created")?;
    let found = all.query_map([], |row| {
        let (id, query): (String, Option<String>) = (row.get(0)?, row.get(3)?);
        let (maps, missing) = inside.remove(&id).filter(|_| query.is_none()).unwrap_or_default();
        Ok(Collection { id, name: row.get(1)?, created: row.get(2)?, maps, missing, query, lazer_id: row.get(4)? })
    })?;
    Ok(found.collect::<std::result::Result<_, _>>()?)
}

/// Runs `work` as one step: all of it is kept or none.
fn at_once<T>(db: &mut Connection, work: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    let step = db.transaction()?;
    let done = work(&step)?;
    step.commit()?;
    Ok(done)
}

pub fn create(db: &mut Connection, name: &str, maps: &[String]) -> Result<String> {
    at_once(db, |db| {
        let id = create_in(db, name)?;
        insert_md5s(db, &id, &hashes(db, maps)?)?;
        Ok(id)
    })
}

pub fn create_smart(db: &Connection, name: &str, search: &str) -> Result<String> {
    New { name, search: Some(search), lazer_id: None }.save(db)
}

pub fn set_query(db: &Connection, id: &str, search: &str) -> Result<()> {
    let changed = db.execute("UPDATE collections SET query = ?1 WHERE id = ?2 AND query IS NOT NULL", [check_search(search)?, id])?;
    if changed == 1 { Ok(()) } else { Err(Error::known("no-collection", "That smart collection doesn't exist any more.")) }
}

/// An own copy of a collection from one of the games.
pub fn copy_lazer(db: &mut Connection, from: &str, name: &str) -> Result<String> {
    at_once(db, |db| {
        // ids of stable's start with "st-": there's nothing in lazer to go back to
        let lazer_id = Some(from).filter(|id| !id.starts_with("st-"));
        let id = New { name, lazer_id, search: None }.save(db)?;
        db.execute(
            "INSERT OR IGNORE INTO collection_items (collection_id, md5, added)
             SELECT ?1, md5, ?3 FROM lazer_collection_items WHERE collection_id = ?2 ORDER BY position",
            params![id, from, crate::lazer::now_ms()],
        )?;
        Ok(id)
    })
}

/// A second one like `id`, right below it.
pub fn duplicate(db: &mut Connection, id: &str, name: &str) -> Result<String> {
    at_once(db, |db| {
        let search = search_of(db, id)?;
        let copy = New { name, search: search.as_deref(), lazer_id: None }.save(db)?;
        insert_md5s(db, &copy, &entries(db, id)?)?;
        let mut order = ids(db)?;
        order.retain(|x| *x != copy);
        let below = order.iter().position(|x| x == id).map_or(order.len(), |at| at + 1);
        order.insert(below, copy.clone());
        place(db, &order)?;
        Ok(copy)
    })
}

/// A new one with everything the given ones have. They stay. Smart ones come with what they show
/// at the moment ([`Pick::maps`]).
pub fn combine(db: &mut Connection, picks: &[Pick], name: &str) -> Result<String> {
    at_once(db, |db| {
        let parts = outgoing(db, picks)?;
        let id = create_in(db, name)?;
        for part in &parts {
            insert_md5s(db, &id, &part.md5s)?;
        }
        Ok(id)
    })
}

fn ids(db: &Connection) -> Result<Vec<String>> {
    let mut read = db.prepare("SELECT id FROM collections ORDER BY position, created")?;
    let rows = read.query_map([], |row| row.get(0))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

fn place(db: &Connection, order: &[String]) -> Result<()> {
    let mut put = db.prepare("UPDATE collections SET position = ?1 WHERE id = ?2")?;
    for (at, id) in order.iter().enumerate() {
        put.execute(params![at as i64, id])?;
    }
    Ok(())
}

/// Puts the collections in this order. Ones not named (made in the meantime) come after them.
pub fn arrange(db: &mut Connection, order: &[String]) -> Result<()> {
    at_once(db, |db| {
        let rest = ids(db)?.into_iter().filter(|id| !order.contains(id));
        place(db, &order.iter().cloned().chain(rest).collect::<Vec<_>>())
    })
}

pub fn rename(db: &Connection, id: &str, name: &str) -> Result<()> {
    match db.execute("UPDATE collections SET name = ?1 WHERE id = ?2", [&tidy_name(name)?, id])? {
        0 => Err(gone()),
        _ => Ok(()),
    }
}

/// A deleted collection with everything needed to undo that.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deleted {
    id: String,
    name: String,
    created: i64,
    position: i64,
    query: Option<String>,
    lazer_id: Option<String>,
    md5s: Vec<String>,
}

pub fn delete(db: &mut Connection, id: &str) -> Result<Deleted> {
    at_once(db, |db| {
        let md5s = entries(db, id)?;
        // its entries go along with it
        let sql = "DELETE FROM collections WHERE id = ?1 RETURNING name, created, position, query, lazer_id";
        let read = |row: &rusqlite::Row| {
            Ok(Deleted { id: id.into(), name: row.get(0)?, created: row.get(1)?, position: row.get(2)?, query: row.get(3)?, lazer_id: row.get(4)?, md5s })
        };
        db.query_row(sql, [id], read).optional()?.ok_or_else(gone)
    })
}

/// Undoes [`delete`]: the same collection in the same place.
pub fn bring_back(db: &mut Connection, was: &Deleted) -> Result<()> {
    at_once(db, |db| {
        let query = was.query.as_deref().map(check_search).transpose()?;
        db.execute(
            "INSERT OR IGNORE INTO collections (id, name, created, position, query, lazer_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![was.id, tidy_name(&was.name)?, was.created, was.position, query, was.lazer_id],
        )?;
        insert_md5s(db, &was.id, &was.md5s).map(drop)
    })
}

/// Puts library maps in; how many weren't there.
pub fn add(db: &mut Connection, id: &str, maps: &[String]) -> Result<usize> {
    at_once(db, |db| {
        must_be_picked(db, id)?;
        insert_md5s(db, id, &hashes(db, maps)?)
    })
}

/// Takes library maps out; how many were there.
pub fn remove(db: &mut Connection, id: &str, maps: &[String]) -> Result<usize> {
    at_once(db, |db| {
        must_be_picked(db, id)?;
        let mut take = db.prepare("DELETE FROM collection_items WHERE collection_id = ?1 AND md5 = ?2")?;
        hashes(db, maps)?.iter().try_fold(0, |out, md5| Ok(out + take.execute([id, md5])?))
    })
}

// To the games

/// A collection the window chose. It sends a smart one's current maps along.
#[derive(Debug, Deserialize)]
pub struct Pick {
    pub id: String,
    pub maps: Option<Vec<String>>,
}

/// A collection ready for a game.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outgoing {
    /// its id here
    pub key: String,
    pub lazer_id: Option<String>,
    pub name: String,
    pub md5s: Vec<String>,
}

pub fn outgoing(db: &Connection, picks: &[Pick]) -> Result<Vec<Outgoing>> {
    let ready = |pick: &Pick| {
        let about = db.query_row("SELECT name, lazer_id FROM collections WHERE id = ?1", [&pick.id], |row| Ok((row.get(0)?, row.get(1)?)));
        let (name, lazer_id) = about.optional()?.ok_or_else(gone)?;
        let md5s = match search_of(db, &pick.id)? {
            Some(_) => hashes(db, pick.maps.as_deref().unwrap_or(&[]))?,
            None => entries(db, &pick.id)?,
        };
        Ok(Outgoing { key: pick.id.clone(), lazer_id, name, md5s })
    };
    picks.iter().map(ready).collect()
}

pub fn set_lazer_id(db: &Connection, id: &str, lazer_id: &str) -> Result<()> {
    db.execute("UPDATE collections SET lazer_id = ?1 WHERE id = ?2", [lazer_id, id])?;
    Ok(())
}

/// The format version written into the file: a date, as in stable's own files.
const FORMAT: i32 = 20_240_820;

/// The binary form stable's `collection.db` has: numbers in 4 bytes, texts after a mark and their
/// length in 7-bit groups.
#[derive(Default)]
struct StableBytes(Vec<u8>);

impl StableBytes {
    fn number(&mut self, n: i32) {
        self.0.extend(n.to_le_bytes());
    }

    fn text(&mut self, text: &str) {
        self.0.push(0x0b);
        let mut left = text.len();
        while left > 0x7f {
            self.0.push(0x80 | (left % 0x80) as u8);
            left /= 0x80;
        }
        self.0.push(left as u8);
        self.0.extend(text.bytes());
    }
}

pub fn collection_db(collections: &[Outgoing]) -> Vec<u8> {
    let mut file = StableBytes::default();
    file.number(FORMAT);
    file.number(collections.len() as i32);
    for c in collections {
        file.text(&c.name);
        file.number(c.md5s.len() as i32);
        c.md5s.iter().for_each(|md5| file.text(md5));
    }
    file.0
}

/// Writes a `collection.db`. It's finished under another name first, so a full disk doesn't cost
/// the player the file that was there.
pub fn save_collection_db(path: &Path, collections: &[Outgoing]) -> Result<()> {
    let draft = path.with_extension("db.osu-mate-tmp");
    let write = || {
        let mut file = fs::File::create(&draft)?;
        file.write_all(&collection_db(collections))?;
        file.sync_all()?;
        fs::rename(&draft, path)
    };
    let written = write();
    if written.is_err() {
        fs::remove_file(&draft).ok();
    }
    Ok(written?)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two maps in lazer (m1, m2), one of them in stable as well, and one without an MD5.
    fn library() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE sets (id TEXT, source TEXT);
             CREATE TABLE maps (id TEXT, set_id TEXT, md5 TEXT);
             CREATE TABLE lazer_collection_items (collection_id TEXT, md5 TEXT, position INTEGER);
             CREATE TABLE collections (id TEXT PRIMARY KEY, name TEXT, created INTEGER, position INTEGER, query TEXT, lazer_id TEXT);
             CREATE TABLE collection_items (collection_id TEXT REFERENCES collections(id) ON DELETE CASCADE, md5 TEXT, added INTEGER, PRIMARY KEY (collection_id, md5));
             INSERT INTO sets VALUES ('new', 'lazer'), ('old', 'stable');
             INSERT INTO maps VALUES ('a-old', 'old', 'one'), ('m1', 'new', 'one'), ('m2', 'new', 'two'), ('m3', 'new', NULL);
             INSERT INTO lazer_collection_items VALUES ('L', 'lost', 1), ('L', 'two', 0), ('st-x', 'one', 0);",
        )
        .unwrap();
        db
    }

    fn own(texts: &[&str]) -> Vec<String> {
        texts.iter().map(ToString::to_string).collect()
    }

    fn names(db: &Connection) -> Vec<String> {
        list(db).unwrap().into_iter().map(|c| c.name).collect()
    }

    #[test]
    fn maps_go_in_and_out_once() {
        let mut db = library();
        let id = create(&mut db, "  Two\nlines ", &own(&["m2", "m2", "m3", "nothing"])).unwrap();
        assert_eq!(names(&db), ["Two lines"]);
        assert_eq!(add(&mut db, &id, &own(&["m1", "m2"])).unwrap(), 1);
        assert_eq!(list(&db).unwrap()[0].maps, ["m2", "m1"], "in the order they came, lazer's before stable's");
        assert_eq!(remove(&mut db, &id, &own(&["m2", "m3"])).unwrap(), 1);
        assert_eq!(list(&db).unwrap()[0].maps, ["m1"]);
    }

    #[test]
    fn names_are_checked() {
        let db = library();
        assert_eq!(create_in(&db, " \t ").unwrap_err().code(), "bad-name");
        let id = create_in(&db, &"ü".repeat(300)).unwrap();
        assert_eq!(names(&db)[0].chars().count(), NAME_CHARS);
        rename(&db, &id, "Short").unwrap();
        assert_eq!(names(&db), ["Short"]);
        assert_eq!(rename(&db, "other", "x").unwrap_err().code(), "no-collection");
    }

    #[test]
    fn a_smart_one_only_changes_by_its_search() {
        let mut db = library();
        let smart = create_smart(&db, "Hard", r#"{"srMin":6}"#).unwrap();
        for change in [add, remove] {
            assert_eq!(change(&mut db, &smart, &own(&["m1"])).unwrap_err().code(), "smart-collection");
        }
        set_query(&db, &smart, r#"{"srMin":7}"#).unwrap();
        assert_eq!(list(&db).unwrap()[0].query.as_deref(), Some(r#"{"srMin":7}"#));
        for bad in ["", "7", "[]", "{", &format!(r#"{{"text":"{}"}}"#, "x".repeat(SEARCH_BYTES))] {
            assert_eq!(set_query(&db, &smart, bad).unwrap_err().code(), "bad-query");
        }
        let picked = create_in(&db, "Picked").unwrap();
        assert_eq!(set_query(&db, &picked, "{}").unwrap_err().code(), "no-collection");
    }

    #[test]
    fn copies_of_a_games_collection_keep_absent_maps() {
        let mut db = library();
        copy_lazer(&mut db, "L", "From lazer").unwrap();
        copy_lazer(&mut db, "st-x", "From stable").unwrap();
        let all = list(&db).unwrap();
        assert_eq!((all[0].maps.clone(), all[0].missing, all[0].lazer_id.as_deref()), (own(&["m2"]), 1, Some("L")));
        assert_eq!((all[1].maps.clone(), all[1].missing, all[1].lazer_id.as_deref()), (own(&["m1"]), 0, None));
        db.execute("INSERT INTO maps VALUES ('m9', 'new', 'lost')", []).unwrap();
        assert_eq!(list(&db).unwrap()[0].maps, ["m2", "m9"], "it's back in its place");
    }

    #[test]
    fn deleting_can_be_undone() {
        let mut db = library();
        let first = copy_lazer(&mut db, "L", "First").unwrap();
        create_smart(&db, "Second", "{}").unwrap();
        let before = list(&db).unwrap();
        let was = delete(&mut db, &first).unwrap();
        assert_eq!(names(&db), ["Second"]);
        assert_eq!(db.query_row("SELECT count(*) FROM collection_items", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        // the way it travels: through the window and back
        let was: Deleted = serde_json::from_value(serde_json::to_value(was).unwrap()).unwrap();
        bring_back(&mut db, &was).unwrap();
        bring_back(&mut db, &was).unwrap();
        assert_eq!(list(&db).unwrap(), before);
        assert_eq!(delete(&mut db, "other").unwrap_err().code(), "no-collection");
    }

    #[test]
    fn duplicates_sit_below_and_live_their_own_life() {
        let mut db = library();
        let a = copy_lazer(&mut db, "L", "A").unwrap();
        create_smart(&db, "B", r#"{"mode":3}"#).unwrap();
        let copy = duplicate(&mut db, &a, "A again").unwrap();
        assert_eq!(names(&db), ["A", "A again", "B"]);
        let all = list(&db).unwrap();
        assert_eq!((&all[1].maps, all[1].missing, &all[1].lazer_id), (&all[0].maps, 1, &None));
        remove(&mut db, &copy, &own(&["m2"])).unwrap();
        assert_eq!(list(&db).unwrap()[0].maps, ["m2"]);
        let smart = all[2].id.clone();
        duplicate(&mut db, &smart, "B again").unwrap();
        assert_eq!(list(&db).unwrap()[3].query.as_deref(), Some(r#"{"mode":3}"#));
    }

    #[test]
    fn combines_without_repeating_a_map() {
        let mut db = library();
        let a = copy_lazer(&mut db, "L", "A").unwrap();
        let b = create_smart(&db, "B", "{}").unwrap();
        let picks = [Pick { id: a, maps: None }, Pick { id: b, maps: Some(own(&["m2", "m1"])) }];
        combine(&mut db, &picks, "Both").unwrap();
        let both = &list(&db).unwrap()[2];
        assert_eq!((both.maps.clone(), both.missing, &both.query), (own(&["m2", "m1"]), 1, &None));
        assert!(combine(&mut db, &[Pick { id: "other".into(), maps: None }], "None").is_err());
        assert_eq!(names(&db).len(), 3, "a failed one leaves nothing behind");
    }

    #[test]
    fn keeps_the_players_order() {
        let mut db = library();
        let ids = ["A", "B", "C"].map(|name| create_in(&db, name).unwrap());
        arrange(&mut db, &[ids[2].clone(), "unknown".into(), ids[0].clone()]).unwrap();
        assert_eq!(names(&db), ["C", "A", "B"]);
        create_in(&db, "D").unwrap();
        assert_eq!(names(&db), ["C", "A", "B", "D"]);
    }

    #[test]
    fn games_get_names_and_hashes() {
        let mut db = library();
        let a = copy_lazer(&mut db, "L", "A").unwrap();
        let send = |db: &Connection| outgoing(db, &[Pick { id: a.clone(), maps: None }]).unwrap().remove(0);
        assert_eq!(send(&db), Outgoing { key: a.clone(), lazer_id: Some("L".into()), name: "A".into(), md5s: own(&["two", "lost"]) });
        set_lazer_id(&db, &a, "L2").unwrap();
        assert_eq!(send(&db).lazer_id.as_deref(), Some("L2"));
    }

    #[test]
    fn stables_file_has_the_right_bytes() {
        let name = "x".repeat(200);
        let one = Outgoing { key: String::new(), lazer_id: None, name: name.clone(), md5s: own(&["ab"]) };
        let mut want = [FORMAT.to_le_bytes(), 1i32.to_le_bytes()].concat();
        want.extend([0x0b, 0xc8, 0x01]); // 200 = 0x48 + 1 * 128
        want.extend(name.bytes());
        want.extend([1, 0, 0, 0, 0x0b, 2, b'a', b'b']);
        assert_eq!(collection_db(std::slice::from_ref(&one)), want);

        let dir = std::env::temp_dir().join(format!("osu-mate-collection-db-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("collection.db");
        fs::write(&file, "before").unwrap();
        save_collection_db(&file, &[one]).unwrap();
        assert_eq!(fs::read(&file).unwrap(), want);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).ok();
    }
}
