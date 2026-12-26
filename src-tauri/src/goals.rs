//! The goals someone set. What they mean and how far they are is the window's business
//! (src/lib/goals.ts); here they only have an id, a date, and a size that's reasonable.

use rusqlite::Connection;
use serde_json::Value;

use crate::error::{Error, Result};

const LONGEST: usize = 16 * 1024;
const LONGEST_ID: usize = 64;

/// The oldest first. One that can't be read any more doesn't take the others with it.
pub fn list(conn: &Connection) -> Result<Vec<Value>> {
    let mut all = conn.prepare("SELECT data FROM goals ORDER BY created, id")?;
    let texts = all.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(texts.iter().filter_map(|text| serde_json::from_str(text).ok()).collect())
}

/// Keeps a goal, in place of the one with the same id.
pub fn put(conn: &Connection, goal: &Value) -> Result<()> {
    let (id, created) = (goal["id"].as_str().unwrap_or_default(), goal["created"].as_i64());
    let Some(created) = created.filter(|_| (1..=LONGEST_ID).contains(&id.len())) else {
        return Err(Error::known("bad-goal", "A goal needs an id and the time it was set."));
    };
    let text = goal.to_string();
    if text.len() > LONGEST {
        return Err(Error::known("bad-goal", "That goal is too big."));
    }
    conn.execute("INSERT INTO goals (id, created, data) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data", (id, created, text))?;
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM goals WHERE id = ?", [id]).map(drop).map_err(Error::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn empty() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE goals (id TEXT PRIMARY KEY, created INTEGER NOT NULL, data TEXT NOT NULL)").unwrap();
        conn
    }

    #[test]
    fn goals_are_kept_changed_and_dropped() {
        let conn = empty();
        for (id, created) in [("later", 20), ("first", 10)] {
            put(&conn, &json!({ "id": id, "created": created, "kind": "skill" })).unwrap();
        }
        put(&conn, &json!({ "id": "first", "created": 10, "done": true })).unwrap();
        conn.execute("INSERT INTO goals VALUES ('broken', 1, '{')", []).unwrap();
        let goals = list(&conn).unwrap();
        assert_eq!(goals.iter().map(|goal| &goal["id"]).collect::<Vec<_>>(), ["first", "later"]);
        assert_eq!(goals[0]["done"], true);
        delete(&conn, "first").unwrap();
        assert_eq!(list(&conn).unwrap(), [goals[1].clone()]);
    }

    #[test]
    fn other_things_are_not_goals() {
        let conn = empty();
        let long = "x".repeat(LONGEST);
        for bad in [json!([]), json!({ "created": 1 }), json!({ "id": "", "created": 1 }), json!({ "id": "a" }), json!({ "id": long[..65], "created": 1 }), json!({ "id": "a", "created": 1, "note": long })] {
            assert!(put(&conn, &bad).is_err());
        }
        assert!(list(&conn).unwrap().is_empty());
    }
}
