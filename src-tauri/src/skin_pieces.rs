//! What one ruleset needs of a skin on the web, without downloading all of it.
//!
//! An .osk is a zip: its list of files is at the end, and each file can be read by itself. So only those parts are
//! asked for (`Range`), of which a mania stage has a few hundred KB where the whole skin has 50 MB. They're kept in
//! `<cache>/skin-pieces/<skin>-<what>/`; `index.json` is written last, so a folder with one is complete.
//!
//! Only skins with a direct link can be read like this (skin_download.rs), and those the player has as a file, which
//! go by `file:<hash>` until the app closes.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zip::ZipArchive;

use crate::error::{Error, Result};
use crate::skin_download;

const INDEX: &str = "index.json";
/// asked for at once
const BLOCK: u64 = 128 * 1024;
const KEEP: usize = 300;
/// a skin without a link may get one
const NONE_FOR: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const PICTURES: [&str; 3] = ["png", "jpg", "jpeg"];
const SOUNDS: [&str; 3] = ["wav", "mp3", "ogg"];

/// The most of one skin: for a card's picture, and to play with.
struct Budget {
    bytes: u64,
    files: usize,
}
const CARD: Budget = Budget { bytes: 5 << 20, files: 90 };
const PLAY: Budget = Budget { bytes: 40 << 20, files: 600 };

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Pieces {
    /// its folder, for the address of its files
    key: String,
    /// `[name in the skin, file to ask for]`; empty if it has nothing of its own for the ruleset
    files: Vec<(String, String)>,
    /// the skin.ini
    ini: String,
    /// how many keys the osu!mania pieces are for
    keys: u8,
    /// false: it can't be read from here
    found: bool,
}

fn failed(why: impl std::fmt::Display) -> Error {
    Error::known("skin-pieces", why.to_string())
}

// ── a file on the web, read here and there ───────────────────────────────────

struct Remote {
    agent: ureq::Agent,
    url: String,
    size: u64,
    at: u64,
    blocks: BTreeMap<u64, Vec<u8>>,
}

impl Remote {
    fn open(agent: ureq::Agent, url: &str) -> Result<Self> {
        let mut remote = Self { agent, url: url.into(), size: 0, at: 0, blocks: BTreeMap::new() };
        let mut answer = remote.agent.get(url).header("Range", "bytes=0-0").call().map_err(failed)?;
        let size = answer.headers().get("Content-Range").and_then(|r| r.to_str().ok()).and_then(|r| r.rsplit('/').next()?.parse().ok());
        match size {
            Some(size) if answer.status() == 206 => remote.size = size,
            _ => return Err(failed("no parts")),
        }
        let _ = answer.body_mut().with_config().limit(16).read_to_vec();
        Ok(remote)
    }

    fn block(&mut self, n: u64) -> io::Result<&[u8]> {
        if !self.blocks.contains_key(&n) {
            let from = n * BLOCK;
            let to = (from + BLOCK).min(self.size) - 1;
            let mut answer = self.agent.get(&self.url).header("Range", format!("bytes={from}-{to}")).call().map_err(io::Error::other)?;
            if answer.status() != 206 {
                return Err(io::Error::other(format!("HTTP {}", answer.status().as_u16())));
            }
            let bytes = answer.body_mut().with_config().limit(BLOCK + 1).read_to_vec().map_err(io::Error::other)?;
            if bytes.len() as u64 != to - from + 1 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            self.blocks.insert(n, bytes);
        }
        Ok(&self.blocks[&n])
    }
}

impl Read for Remote {
    fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
        if self.at >= self.size || into.is_empty() {
            return Ok(0);
        }
        let (n, skip) = (self.at / BLOCK, (self.at % BLOCK) as usize);
        let bytes = &self.block(n)?[skip..];
        let count = bytes.len().min(into.len());
        into[..count].copy_from_slice(&bytes[..count]);
        self.at += count as u64;
        Ok(count)
    }
}

impl Seek for Remote {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let at = match to {
            SeekFrom::Start(at) => Some(at),
            SeekFrom::End(by) => self.size.checked_add_signed(by),
            SeekFrom::Current(by) => self.at.checked_add_signed(by),
        };
        self.at = at.ok_or(io::ErrorKind::InvalidInput)?;
        Ok(self.at)
    }
}

// ── which files ──────────────────────────────────────────────────────────────

/// "Mania/Note1-0@2x.PNG" is the picture "mania/note1", number 0, large.
struct Name {
    stem: String,
    ending: String,
    number: u32,
    large: bool,
}

fn spelled(name: &str) -> String {
    name.replace('\\', "/").to_lowercase()
}

fn read_name(name: &str) -> Option<Name> {
    let name = spelled(name);
    let (stem, ending) = name.rsplit_once('.')?;
    let (stem, large) = stem.strip_suffix("@2x").map_or((stem, false), |stem| (stem, true));
    let digits = stem.len() - stem.trim_end_matches(|c: char| c.is_ascii_digit()).len();
    let (plain, number) = stem.split_at(stem.len() - digits);
    let number = number.parse().ok().filter(|_| plain.ends_with('-') || plain.ends_with("sliderb") || plain.contains("pippidon"));
    Some(Name { stem: stem.into(), ending: ending.into(), number: number.unwrap_or(0), large })
}

/// The osu!mania parts of a skin.ini: keys, and the pictures it names.
fn mania_parts(ini: &str) -> Vec<(u8, Vec<String>)> {
    let mut parts = Vec::new();
    for part in ini.split("[Mania]").skip(1) {
        let lines = part.lines().map(str::trim).take_while(|line| !line.starts_with('['));
        let set: Vec<_> = lines.filter_map(|line| line.split_once(':')).map(|(k, v)| (k.trim(), v.split("//").next().unwrap_or("").trim())).collect();
        let Some(keys) = set.iter().find(|(k, _)| *k == "Keys").and_then(|(_, v)| v.parse().ok()) else { continue };
        let named = |k: &str| ["NoteImage", "KeyImage", "Hit", "Stage", "Lighting"].iter().any(|start| k.starts_with(start)) && k != "HitPosition";
        let pictures = set.iter().filter(|(k, v)| named(k) && !v.is_empty()).map(|(_, v)| spelled(v)).collect();
        parts.push((keys, pictures));
    }
    parts
}

fn setting<'a>(ini: &'a str, name: &str) -> Option<&'a str> {
    ini.lines().filter_map(|line| line.split_once(':')).find(|(key, _)| key.trim() == name).map(|(_, value)| value.trim())
}

/// The files for a ruleset among `names`, in the order they're worth having, and the keys they're for.
fn choose(names: &[String], ini: &str, mode: u8, keys: Option<u8>, card: bool) -> (Vec<String>, u8) {
    let parts = mania_parts(ini);
    let has = |keys: u8| parts.iter().any(|(k, _)| *k == keys);
    let keys = keys.unwrap_or_else(|| [4, 7].into_iter().find(|k| has(*k)).or(parts.first().map(|p| p.0)).unwrap_or(4)).clamp(1, 18);
    let starts: Vec<String> = match mode {
        1 => ["taiko", "pippidon", "approachcircle", "sliderscorepoint", "spinner-approachcircle", "spinner-circle", "spinner-osu", "spinner-warning"].map(Into::into).into(),
        2 => ["fruit-", "scoreboard-explosion"].map(Into::into).into(),
        3 => ["mania-", "lightingn", "lightingl"].map(Into::into).into(),
        _ => {
            let digits = setting(ini, "HitCirclePrefix").map_or("default".into(), spelled);
            let mut starts: Vec<String> =
                ["hitcircle", "approachcircle", "slider", "reversearrow", "followpoint", "cursor", "hit0", "hit50", "hit100", "hit300", "spinner-", "lighting"].map(Into::into).into();
            starts.push(format!("{digits}-"));
            starts
        }
    };
    let named: HashSet<&str> = parts.iter().filter(|(k, _)| mode == 3 && *k == keys).flat_map(|(_, p)| p.iter().map(|s| &**s)).collect();
    let sound = |stem: &str| {
        let stem = stem.strip_prefix("taiko-").unwrap_or(stem);
        ["normal-", "soft-", "drum-"].iter().any(|bank| stem.strip_prefix(bank).is_some_and(|s| s.starts_with("hit") || s.starts_with("slider")))
    };
    let all: Vec<(&String, Name)> = names.iter().filter_map(|name| Some((name, read_name(name)?))).collect();
    let large: HashSet<&str> = all.iter().filter(|(_, n)| n.large).map(|(_, n)| &*n.stem).collect();
    let small: HashSet<&str> = all.iter().filter(|(_, n)| !n.large && PICTURES.contains(&&*n.ending)).map(|(_, n)| &*n.stem).collect();
    let mut wanted: Vec<(u32, &String)> = Vec::new();
    for (name, n) in &all {
        if SOUNDS.contains(&&*n.ending) {
            if !card && sound(&n.stem) {
                wanted.push((1000, name));
            }
            continue;
        }
        // of a picture that's there twice a card takes the small one
        let twice = large.contains(&*n.stem) && small.contains(&*n.stem);
        if !PICTURES.contains(&&*n.ending) || twice && n.large == card {
            continue;
        }
        let base = n.stem.trim_end_matches(|c: char| c.is_ascii_digit()).trim_end_matches('-');
        let own = named.contains(&*n.stem) || named.contains(base) || named.contains(format!("{}.{}", n.stem, n.ending).as_str());
        if own || starts.iter().any(|start| n.stem.starts_with(&**start)) {
            // an animation's first pictures first, and of those the ones the skin.ini names
            wanted.push((n.number * 2 + u32::from(!own), name));
        }
    }
    wanted.sort_by_key(|(order, _)| *order);
    (wanted.into_iter().map(|(_, name)| name.clone()).collect(), keys)
}

// ── getting them ─────────────────────────────────────────────────────────────

/// An .osk that's looked into.
struct Skin<R> {
    zip: ZipArchive<R>,
    /// [name, where in the zip]
    entries: Vec<(String, usize)>,
    ini: String,
}

impl<R: Read + Seek> Skin<R> {
    fn open(source: R) -> Result<Self> {
        let zip = ZipArchive::new(source).map_err(failed)?;
        let entries = listed(&zip);
        let ini = entries.iter().find(|(name, _)| name.eq_ignore_ascii_case("skin.ini")).map(|&(_, i)| i);
        let mut skin = Self { zip, entries, ini: String::new() };
        if let Some(i) = ini {
            skin.ini = String::from_utf8_lossy(&skin.take(i, 1 << 20)?.unwrap_or_default()).into_owned();
        }
        Ok(skin)
    }

    /// `None`: it's larger than that.
    fn take(&mut self, i: usize, most: u64) -> Result<Option<Vec<u8>>> {
        let file = self.zip.by_index(i).map_err(failed)?;
        if file.compressed_size() > most || file.size() > 32 << 20 {
            return Ok(None);
        }
        let mut bytes = Vec::new();
        file.take(32 << 20).read_to_end(&mut bytes)?;
        Ok(Some(bytes))
    }

    fn names(&self) -> Vec<String> {
        self.entries.iter().map(|(name, _)| name.clone()).collect()
    }
}

/// The files of a skin, and where in the zip they are.
fn listed<R: Read + Seek>(zip: &ZipArchive<R>) -> Vec<(String, usize)> {
    // [name, where in the zip]; by its list only, as looking at each file would ask for all of the zip
    let listed = zip.file_names().enumerate().filter_map(|(i, name)| Some((name.ok()?.replace('\\', "/"), i)));
    let mut entries: Vec<(String, usize)> = listed.collect();
    // some are packed with their folder
    let root = entries
        .iter()
        .filter(|(name, _)| name.to_lowercase() == "skin.ini" || name.to_lowercase().ends_with("/skin.ini"))
        .min_by_key(|(name, _)| name.matches('/').count())
        .map_or(String::new(), |(name, _)| name[..name.len() - "skin.ini".len()].to_owned());
    entries.retain(|(name, _)| name.starts_with(&root) && !name.ends_with('/'));
    for (name, _) in &mut entries {
        name.drain(..root.len());
    }
    entries
}

/// Copies what a ruleset needs into `dir`.
fn read_all<R: Read + Seek>(mut skin: Skin<R>, mode: u8, keys: Option<u8>, card: bool, dir: &Path) -> Result<Pieces> {
    let (chosen, keys) = choose(&skin.names(), &skin.ini, mode, keys, card);
    let budget = if card { CARD } else { PLAY };
    let at: BTreeMap<&str, usize> = skin.entries.iter().map(|(name, i)| (&**name, *i)).collect();
    // as they lie in the file, so what's side by side comes at once
    let mut wanted: Vec<(usize, String)> = chosen.into_iter().take(budget.files).map(|name| (at[&*name], name)).collect();
    wanted.sort();
    let mut left = budget.bytes;
    fs::create_dir_all(dir)?;
    let mut files = Vec::new();
    for (n, (i, name)) in wanted.into_iter().enumerate() {
        let ending = name.rsplit('.').next().unwrap_or("png").to_lowercase();
        let saved = format!("{n}.{ending}");
        let Some(bytes) = skin.take(i, left)? else { continue };
        left = left.saturating_sub(bytes.len() as u64);
        fs::write(dir.join(&saved), bytes)?;
        files.push((name, saved));
    }
    Ok(Pieces { key: String::new(), files, ini: skin.ini, keys, found: true })
}

// ── the player's own files ───────────────────────────────────────────────────

/// What a skin file is called here, and which file that is.
static LOCAL: Mutex<Option<HashMap<String, PathBuf>>> = Mutex::new(None);

/// A skin file to try out.
#[derive(Serialize, Debug)]
pub struct Local {
    slug: String,
    name: String,
    creator: String,
    modes: Vec<&'static str>,
}

/// The rulesets a skin has something of its own for.
fn modes(names: &[String], ini: &str) -> Vec<&'static str> {
    let stems: Vec<String> = names.iter().filter_map(|name| read_name(name)).filter(|n| PICTURES.contains(&&*n.ending)).map(|n| n.stem).collect();
    let any = |starts: &[&str]| stems.iter().any(|stem| starts.iter().any(|start| stem.starts_with(start)));
    let has = [
        ("standard", any(&["hitcircle", "approachcircle", "sliderb", "cursor"])),
        ("taiko", any(&["taiko"])),
        ("catch", any(&["fruit-"])),
        ("mania", !choose(names, ini, 3, None, true).0.is_empty()),
    ];
    has.into_iter().filter(|(_, has)| *has).map(|(mode, _)| mode).collect()
}

/// Looks into a file the player has, which stays where it is.
pub fn open_local(path: &Path) -> Result<Local> {
    let no_skin = |_| Error::known("skin-pieces", "That file isn't an osu! skin.");
    let skin = Skin::open(fs::File::open(path)?).map_err(no_skin)?;
    let modes = modes(&skin.names(), &skin.ini);
    if modes.is_empty() {
        return Err(failed("There's nothing in this file to try out."));
    }
    // another one saved under the same name is another skin
    let about = fs::metadata(path)?;
    let hash = Sha256::digest(format!("{}|{}|{:?}", path.display(), about.len(), about.modified().ok()));
    let slug = format!("file:{}", hash[..8].iter().map(|b| format!("{b:02x}")).collect::<String>());
    LOCAL.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(slug.clone(), path.into());
    let said = |name| setting(&skin.ini, name).filter(|said| !said.is_empty()).map(str::to_owned);
    let called = || path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    Ok(Local { slug, name: said("Name").unwrap_or_else(called), creator: said("Author").unwrap_or_default(), modes })
}

/// The file behind such a slug.
pub fn local(slug: &str) -> Option<PathBuf> {
    LOCAL.lock().unwrap_or_else(|e| e.into_inner()).as_ref()?.get(slug).cloned()
}

fn root(cache_dir: &Path) -> PathBuf {
    cache_dir.join("skin-pieces")
}

fn plain(name: &str) -> bool {
    !name.is_empty() && name.len() <= 190 && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A piece's path, or `None` for names that could leave the folder.
pub fn file(cache_dir: &Path, key: &str, name: &str) -> Option<PathBuf> {
    let (number, ending) = name.split_once('.')?;
    let fine = plain(key) && !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()) && (PICTURES.contains(&ending) || SOUNDS.contains(&ending));
    fine.then(|| root(cache_dir).join(key).join(name))
}

/// `keys`: for osu!mania; without them it's those the skin is made for. `card`: only for a small picture.
pub fn get(cache_dir: &Path, slug: &str, mode: u8, keys: Option<u8>, card: bool) -> Result<Pieces> {
    /// those on their way
    static BUSY: Mutex<Option<HashSet<String>>> = Mutex::new(None);
    let own = local(slug);
    let name = slug.replacen("file:", "file-", usize::from(own.is_some()));
    if !plain(&name) || mode > 3 {
        return Ok(Pieces::default());
    }
    let keys = keys.filter(|_| mode == 3);
    let key = format!("{name}-{mode}{}{}", keys.map_or(String::new(), |k| format!("k{k}")), if card { "-card" } else { "" });
    if !BUSY.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashSet::new).insert(key.clone()) {
        return Err(failed("busy"));
    }
    let got = get_once(cache_dir, slug, own.as_deref(), &key, mode, keys, card);
    BUSY.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashSet::new).remove(&key);
    got
}

fn get_once(cache_dir: &Path, slug: &str, own: Option<&Path>, key: &str, mode: u8, keys: Option<u8>, card: bool) -> Result<Pieces> {
    let dir = root(cache_dir).join(key);
    let index = dir.join(INDEX);
    if let Some(kept) = fs::read(&index).ok().and_then(|json| serde_json::from_slice::<Pieces>(&json).ok()) {
        let age = fs::metadata(&index).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
        if kept.found || age.is_some_and(|age| age < NONE_FOR) {
            return Ok(kept);
        }
    }
    let mut pieces = None;
    let mut last = None;
    if let Some(file) = own {
        pieces = Some(read_all(Skin::open(fs::File::open(file)?)?, mode, keys, card, &dir)?);
    }
    let links = if own.is_some() { Vec::new() } else { skin_download::links(slug)? };
    let agent = skin_download::agent();
    for url in &links {
        match Remote::open(agent.clone(), url).and_then(Skin::open).and_then(|skin| read_all(skin, mode, keys, card, &dir)) {
            Ok(got) => {
                pieces = Some(got);
                break;
            }
            Err(e) => last = Some(e),
        }
    }
    // a host that's away isn't "none"
    if let (None, Some(error)) = (&pieces, last) {
        fs::remove_dir_all(&dir).ok();
        return Err(error);
    }
    let pieces = Pieces { key: key.into(), ..pieces.unwrap_or_default() };
    fs::create_dir_all(&dir)?;
    fs::write(&index, serde_json::to_vec(&pieces).map_err(failed)?)?;
    prune(cache_dir);
    Ok(pieces)
}

/// Drops those fetched longest ago.
fn prune(cache_dir: &Path) {
    let Ok(entries) = fs::read_dir(root(cache_dir)) else { return };
    let mut dirs: Vec<_> = entries.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, dir) in dirs.into_iter().skip(KEEP) {
        fs::remove_dir_all(dir).ok();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const INI: &str = "[General]\nName: x\n[Mania]\nKeys: 7\nNoteImage0: Seven\\a\n[Mania]\nKeys: 4 // four\nNoteImage0: Mania\\Note1\nKeyImage0D: keys/down\nHitPosition: 440\n[Fonts]\nHitCirclePrefix: Num\\d";

    fn pick(mode: u8, keys: Option<u8>, card: bool) -> Vec<String> {
        let names = ["Mania/note1-1.png", "mania/Note1-0@2x.png", "mania/note1-0.png", "seven/a.png", "keys/down@2x.png", "mania-hit300.png", "fruit-pear.png", "taiko-glow.png", "num/d-1.png", "hitcircle.png", "normal-hitnormal.wav", "menu-back.png", "readme.txt"];
        choose(&names.map(String::from), INI, mode, keys, card).0
    }

    #[test]
    fn a_ruleset_gets_its_own_pieces() {
        assert_eq!(pick(3, None, true), ["mania/note1-0.png", "keys/down@2x.png", "mania-hit300.png", "Mania/note1-1.png"]);
        assert_eq!(pick(3, Some(7), false), ["seven/a.png", "mania-hit300.png", "normal-hitnormal.wav"]);
        assert_eq!(pick(1, None, true), ["taiko-glow.png"]);
        assert_eq!(pick(2, None, true), ["fruit-pear.png"]);
        assert_eq!(pick(0, None, true), ["hitcircle.png", "num/d-1.png"]);
    }

    #[test]
    fn a_file_is_opened_from_this_pc() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("osumate-own-skin-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let pack = |name: &str, files: &[(&str, &str)]| {
            let path = dir.join(name);
            let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
            for (name, text) in files {
                zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
                zip.write_all(text.as_bytes()).unwrap();
            }
            zip.finish().unwrap();
            path
        };
        let skin = pack("a.osk", &[("My/skin.ini", "[General]\nName: Rose\nAuthor: me\n[Mania]\nKeys: 7"), ("My/hitcircle.png", "c"), ("My/mania-hit300.png", "m"), ("My/menu-back.png", "x")]);
        let got = open_local(&skin).unwrap();
        assert_eq!((&*got.name, &*got.creator, &*got.modes), ("Rose", "me", &["standard", "mania"][..]));
        let pieces = get(&dir, &got.slug, 3, None, false).unwrap();
        assert_eq!((pieces.found, pieces.keys, pieces.files.len(), &*pieces.files[0].0), (true, 7, 1, "mania-hit300.png"));
        assert_eq!(fs::read(file(&dir, &pieces.key, &pieces.files[0].1).unwrap()).unwrap(), b"m");
        assert_eq!(open_local(&pack("b.osk", &[("hitcircle.png", "c")])).unwrap().name, "b");
        assert!(open_local(&pack("c.osk", &[("readme.txt", "c")])).is_err());
        fs::write(dir.join("d.osk"), "no").unwrap();
        assert!(open_local(&dir.join("d.osk")).is_err());
        assert!(local("file:other").is_none());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn paths_stay_inside() {
        let c = Path::new("C");
        assert!(file(c, "a-3-card", "12.png").is_some());
        for (key, name) in [("..", "1.png"), ("a/b", "1.png"), ("a", "../1.png"), ("a", "index.json"), ("a", "1.exe"), ("A", "1.png")] {
            assert!(file(c, key, name).is_none(), "{key} {name}");
        }
    }

    /// `cargo test real_pieces -- --ignored --nocapture`
    #[test]
    #[ignore = "asks the sites"]
    fn real_pieces() {
        let dir = std::env::temp_dir().join("osumate-pieces-test");
        for (slug, mode, card) in [("105-c-chocolate", 3, true), ("105-c-chocolate", 3, false), ("steposu-mania", 3, true), ("minimaly", 1, true), ("yugen", 2, true), ("tekkito", 0, false)] {
            let at = std::time::Instant::now();
            let got = get(&dir, slug, mode, None, card).unwrap();
            let bytes: u64 = got.files.iter().map(|(_, f)| fs::metadata(root(&dir).join(&got.key).join(f)).unwrap().len()).sum();
            println!("{slug} {mode} {card}: {} files, {} KB, {} keys, {:?}: {:?}", got.files.len(), bytes / 1024, got.keys, at.elapsed(), got.files.iter().take(5).map(|f| &f.0).collect::<Vec<_>>());
            assert!(got.found);
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
