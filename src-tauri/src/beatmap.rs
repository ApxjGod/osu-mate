//! The text of `.osu` and `.osb` files, line by line, for everything that reads something in them.

/// The number in "osu file format v14". Files without one are read as if they were new.
pub fn version(text: &str) -> i32 {
    let first = text.trim_start_matches('\u{feff}').lines().next().unwrap_or_default();
    first.trim().strip_prefix("osu file format v").and_then(|number| number.trim().parse().ok()).unwrap_or(14)
}

/// Every line that says something, with the section it's in ("" before the first). The spaces it
/// begins with stay: a storyboard's commands have a meaning by them.
pub fn lines(text: &str) -> impl Iterator<Item = (&str, &str)> {
    let mut section = "";
    text.trim_start_matches('\u{feff}').lines().filter_map(move |line| {
        let line = line.trim_end();
        let bare = line.trim_start();
        if bare.is_empty() || bare.starts_with("//") {
            return None;
        }
        if let Some(name) = bare.strip_prefix('[').and_then(|rest| rest.strip_suffix(']')) {
            section = name;
            return None;
        }
        Some((section, line))
    })
}

/// The lines about pictures, videos and sounds. All of an `.osb` is about them, with or without a
/// heading, except its variables.
pub fn events(text: &str, storyboard: bool) -> impl Iterator<Item = &str> {
    lines(text).filter(move |(section, _)| *section == "Events" || (storyboard && *section != "Variables")).map(|(_, line)| line)
}

/// "Key: value"
pub fn pair(line: &str) -> Option<(&str, &str)> {
    line.split_once(':').map(|(key, value)| (key.trim(), value.trim()))
}

/// A number that can be reckoned with.
pub fn number(field: Option<&str>) -> Option<f64> {
    field?.trim().parse().ok().filter(|n: &f64| n.is_finite())
}

/// A whole number, 0 if it isn't any. Some editors wrote decimals where osu! doesn't.
pub fn whole(field: &str) -> i64 {
    field.trim().parse().unwrap_or_else(|_| number(Some(field)).unwrap_or(0.0) as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_know_their_section() {
        let text = "\u{feff}osu file format v9\r\n\r\n[General]\r\nMode: 3 \r\n// a note\r\n[Events]\r\n  F,0,1\r\n";
        assert_eq!(version(text), 9);
        assert_eq!(lines(text).collect::<Vec<_>>(), [("", "osu file format v9"), ("General", "Mode: 3"), ("Events", "  F,0,1")]);
        assert_eq!(version("[General]"), 14);
    }

    #[test]
    fn a_storyboard_is_all_events() {
        let osb = "Sprite,a\n[Variables]\n$a=1\n[Events]\nSprite,b\n";
        assert_eq!(events(osb, true).collect::<Vec<_>>(), ["Sprite,a", "Sprite,b"]);
        assert_eq!(events(osb, false).collect::<Vec<_>>(), ["Sprite,b"]);
    }

    #[test]
    fn numbers_as_people_write_them() {
        assert_eq!([whole(" 12 "), whole("12.7"), whole("-3"), whole("x"), whole("")], [12, 12, -3, 0, 0]);
        assert_eq!([number(Some("1.5")), number(Some("inf")), number(None)], [Some(1.5), None, None]);
        assert_eq!(pair("Title : a: b "), Some(("Title", "a: b")));
    }
}
