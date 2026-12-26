//! Scores that very early versions fetched from the player's other computers. Nothing is fetched or sent
//! any more, but what's there is still part of the history.

use rusqlite::Connection;

use crate::error::Result;

const COLUMNS: [&str; 16] = [
    "key TEXT PRIMARY KEY", "md5 TEXT NOT NULL", "ruleset TEXT NOT NULL", "date INTEGER NOT NULL", "accuracy REAL NOT NULL", "rank INTEGER NOT NULL",
    "score INTEGER NOT NULL", "combo INTEGER NOT NULL", "pp REAL", "mods TEXT", "statistics TEXT NOT NULL DEFAULT '{}'",
    "maximum_statistics TEXT NOT NULL DEFAULT '{}'", "online_id INTEGER", "stable INTEGER NOT NULL DEFAULT 0", "user TEXT", "replay TEXT",
];

pub fn ensure_table(conn: &Connection) -> Result<()> {
    let columns = COLUMNS.join(", ");
    conn.execute_batch(&format!("CREATE TABLE IF NOT EXISTS cloud_scores ({columns}); CREATE INDEX IF NOT EXISTS cloud_scores_md5 ON cloud_scores (md5)"))?;
    Ok(())
}

/// For a query with such a score as `c`: osu! on this computer doesn't have it, within two seconds.
pub const NOT_LOCAL: &str = "NOT EXISTS (
    SELECT 1 FROM scores here WHERE here.map_md5 = c.md5 AND here.date BETWEEN c.date - 2000 AND c.date + 2000)";
