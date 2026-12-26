//! What a skin looks like, which screens it's made for and what players take it for.
//!
//! The Skinship Compendium says the first two of its skins. For the others it's read from the title, where makers
//! write it. What one is good for is never guessed from its looks: either the title names the mod, or players
//! recommend it by name (see [`PICKS`]).

/// Shapes of screens a skin can be asked for by.
pub const RATIOS: [&str; 5] = ["16:9", "16:10", "4:3", "21:9", "32:9"];
/// Said by a skin that fits every screen.
pub const EVERY: &str = "all";

/// Skins that players name, by how the title starts:
/// - osu! forum topics 1863675 and 664753 (tech, reading), post 6770358 (streams), topic 1455695 (Otonashi's)
/// - "Best osu! skins used by top players", positioniseverything.net (Rafis, Mathi, WhiteCat, FlyingTuna, Cookiezi)
const PICKS: [(&str, &[&str]); 3] = [
    ("streams", &["vaxei ck bacon boi", "bacon boi", "rafis", "mathi", "flyingtuna", "idke", "monkoedit"]),
    ("aim", &["whitecat", "flyingtuna", "mrekk"]),
    ("tech", &["vaxei ck bacon boi", "bacon boi", "monkoedit", "cookiezi", "shigetora", "aimnotfound", "crystallized", "blueberry", "otonashi"]),
];
/// Words in a title that say which mod it's for. "HD" alone mostly means the resolution, so it isn't one.
const MODS: [(&str, &[&str]); 4] = [
    ("dt", &["dt", "hddt", "dthd", "nc"]),
    ("hidden", &["hidden", "hddt", "dthd", "hdhr"]),
    ("easy", &["ez", "hdez", "ezhd"]),
    ("instafade", &["instafade", "instantfade", "insta fade"]),
];
const PLAYERS: [&str; 24] = [
    "mrekk", "karcher", "whitecat", "saragi", "vaxei", "rafis", "flowfy", "xootynator", "idke", "cookiezi", "funorange", "btmc",
    "flyingtuna", "tekkito", "beasttrollmc", "shigetora", "ryuk", "aetrna", "mathi", "wubwoofwolf", "varvalian", "hvick225", "rohulk",
    "freddie benson",
];

/// Lower-case words with one space around each, so that whole words can be looked for.
pub fn words(text: &str) -> String {
    let mut out = String::from(" ");
    for c in text.chars() {
        if c.is_alphanumeric() {
            out.extend(c.to_lowercase());
        } else if !out.ends_with(' ') {
            out.push(' ');
        }
    }
    if !out.ends_with(' ') {
        out.push(' ');
    }
    out
}

fn has(text: &str, word: &str) -> bool {
    text.contains(&format!(" {word} "))
}

/// The screens a title names.
pub fn ratios(title: &str) -> Vec<String> {
    let title = title.to_lowercase().replace('/', ":");
    if ["all aspect", "every aspect", "any aspect", "all ratio", "any ratio"].iter().any(|all| title.contains(all)) {
        return vec![EVERY.into()];
    }
    let named = |ratio: &&str| {
        title.match_indices(ratio).any(|(at, _)| {
            let digit = |c: Option<char>| c.is_some_and(|c| c.is_ascii_digit());
            !digit(title[..at].chars().next_back()) && !digit(title[at + ratio.len()..].chars().next())
        })
    };
    RATIOS.iter().filter(|ratio| named(ratio)).map(|ratio| ratio.to_string()).collect()
}

/// What a skin of this title is good for. `tags` are the Compendium's.
pub fn good_for(title: &str, tags: &[String]) -> Vec<&'static str> {
    let text = words(title);
    let picked = PICKS.iter().filter(|(_, names)| names.iter().any(|name| text.starts_with(&format!(" {name}"))));
    let moded = MODS.iter().filter(|(_, names)| names.iter().any(|name| has(&text, name)));
    let mut good: Vec<_> = picked.chain(moded).map(|(what, _)| *what).collect();
    if PLAYERS.iter().any(|player| has(&text, player)) {
        good.push("players");
    }
    if tags.iter().any(|tag| ["protanopia", "deuteranopia", "tritanopia"].contains(&tag.as_str())) {
        good.push("colourblind");
    }
    good
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn screens_are_read_from_titles() {
        assert_eq!(ratios("Miku [HD/SD - 16:9 | 16:10]"), ["16:9", "16:10"]);
        assert_eq!(ratios("WhiteCat 43:18, 21:9, 5:4, 4/3"), ["4:3", "21:9"]);
        assert_eq!(ratios("Default Reforged [All Aspect Ratios]"), [EVERY]);
        assert!(ratios("Aristia 2016-9 14:3").is_empty());
    }

    #[test]
    fn good_for_what_players_or_the_title_say() {
        assert_eq!(good_for("Vaxei (CK Bacon boi 1.0 blue)", &[]), ["streams", "tech", "players"]);
        assert_eq!(good_for("Rafis HDDT 2018-03-26", &[]), ["streams", "dt", "hidden", "players"]);
        assert_eq!(good_for("WhiteCat 2.1 EZ (CK/RK)", &[]), ["aim", "easy", "players"]);
        assert!(good_for("[STD|4k]Viola [HD/SD]", &[]).is_empty());
        assert_eq!(good_for("Plain", &["tritanopia".into()]), ["colourblind"]);
    }
}
