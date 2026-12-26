//! The video behind a map, if it has one. It's named in the chart, or in the set's storyboard.

use rusqlite::Connection;
use serde::Serialize;

use crate::beatmap::{events, number};
use crate::error::Result;
use crate::paths::Files;
use crate::set_files::MapFiles;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Video {
    /// the library's key for the file
    pub file: String,
    /// ms into the song at which it starts; often before it
    pub offset: f64,
}

/// `Video,<offset>,"<name>",x,y`, or 1 for the word.
fn named(text: &str, storyboard: bool) -> Option<(&str, f64)> {
    let line = events(text, storyboard).find(|line| matches!(line.split(',').next().map(str::trim), Some("Video" | "1")))?;
    let mut fields = line.splitn(3, ',').skip(1);
    let offset = number(fields.next()).unwrap_or(0.0);
    let rest = fields.next()?.trim();
    // a name in quotes may have commas
    let name = match rest.strip_prefix('"') {
        Some(quoted) => quoted.split('"').next(),
        None => rest.split(',').next(),
    };
    name.map(str::trim).filter(|name| !name.is_empty()).map(|name| (name, offset))
}

pub fn for_map(conn: &Connection, files: &Files, id: &str) -> Result<Option<Video>> {
    let Some(map) = MapFiles::open(conn, files, id)? else { return Ok(None) };
    let osb = if named(&map.osu, false).is_none() { map.osb().unwrap_or_default() } else { String::new() };
    let video = named(&map.osu, false).or_else(|| named(&osb, true));
    Ok(video.and_then(|(name, offset)| Some(Video { file: map.find(name)?, offset })))
}

#[cfg(test)]
mod tests {
    use super::named;

    #[test]
    fn it_is_found_in_a_chart() {
        let chart = |events: &str| format!("osu file format v14\n\n[Events]\n//Background and Video events\n{events}\n[TimingPoints]\n0,500\n");
        assert_eq!(named(&chart("0,0,\"bg.jpg\",0,0\nVideo,-120,\"sb\\a, b.mp4\""), false), Some(("sb\\a, b.mp4", -120.0)));
        assert_eq!(named(&chart("1,500,v.avi,0,0"), false), Some(("v.avi", 500.0)));
        assert_eq!(named(&chart("Video,0,\"\""), false), None);
        assert_eq!(named("[HitObjects]\nVideo,0,\"x.mp4\"\n", false), None);
    }

    #[test]
    fn it_is_found_in_a_storyboard() {
        assert_eq!(named("Video,10,v.mp4\n", true), Some(("v.mp4", 10.0)));
        assert_eq!(named("[Variables]\nVideo,0,\"no.mp4\"\n[Events]\nVideo,x,\"yes.mp4\"\n", true), Some(("yes.mp4", 0.0)));
        assert_eq!(named("[Events]\nSprite,Background,Centre,\"bg.jpg\",320,240\n", true), None);
    }
}
