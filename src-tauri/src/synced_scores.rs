//! Local score rows synced from osu! by earlier versions. Their table remains for history
//! compatibility, but osu!mate no longer uploads or downloads scores through a cloud service.
use rusqlite::Connection;

use crate::error::Result;

/// Keep the existing table so local cached score records survive app upgrades.
pub fn ensure_table(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS cloud_scores (
            key                TEXT PRIMARY KEY,
            md5                TEXT NOT NULL,
            ruleset            TEXT NOT NULL,
            date               INTEGER NOT NULL,
            accuracy           REAL NOT NULL,
            rank               INTEGER NOT NULL,
            score              INTEGER NOT NULL,
            combo              INTEGER NOT NULL,
            pp                 REAL,
            mods               TEXT,
            statistics         TEXT NOT NULL DEFAULT '{}',
            maximum_statistics TEXT NOT NULL DEFAULT '{}',
            online_id          INTEGER,
            stable             INTEGER NOT NULL DEFAULT 0,
            user               TEXT,
            replay             TEXT
        );
        CREATE INDEX IF NOT EXISTS cloud_scores_md5 ON cloud_scores(md5);",
    )?;
    Ok(())
}

/// Avoid counting older cloud snapshots as extra local plays when osu! already has that score.
pub const NOT_LOCAL: &str = "NOT EXISTS (SELECT 1 FROM scores l WHERE l.map_md5 = c.md5 AND ABS(l.date - c.date) <= 2000)
    AND NOT (c.id LIKE 'st-%' AND EXISTS (SELECT 1 FROM scores l WHERE l.id NOT LIKE 'st-%' AND l.map_md5 = c.md5 AND ABS(l.date - c.date) <= 2000))";
