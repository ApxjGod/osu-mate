//! Gets beatmaps from the mirrors: whole sets, and single difficulties' files.
//!
//! An import downloads several sets at once, and its `Pool` hands each one to the mirror with the
//! least to do. A mirror that breaks down is left alone for a while and the set goes to the next one;
//! only when none is left that may have it does it fail.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::archive::{check_set, MAX_DOWNLOAD};
use crate::error::{Error, Result};
use crate::mirrors::{agent, book, book_now, close, config, heed, opens, Ask};

// ── links ──────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Target {
    Set(u32),
    /// one difficulty
    Beatmap(u32),
}

/// What a line someone pasted means: osu!'s addresses, new and old, `osu://` links, and plain
/// numbers, which are sets.
pub fn parse_link(line: &str) -> Option<Target> {
    let id = |text: &str| text.parse().ok().filter(|id| *id > 0);
    let line = line.trim().trim_matches(['<', '>', '"']).to_ascii_lowercase();
    if let Some(set) = id(&line) {
        return Some(Target::Set(set));
    }
    let address = match line.split_once("://")? {
        ("osu", rest) => rest,
        ("http" | "https", rest) => rest.strip_prefix("www.").unwrap_or(rest).strip_prefix("osu.ppy.sh/")?,
        _ => return None,
    };
    // what's after # is a difficulty of the set
    let address = address.split('#').next()?;
    let (path, query) = address.split_once('?').unwrap_or((address, ""));
    let mut parts = path.split('/').filter(|part| !part.is_empty());
    match (parts.next()?, parts.next()?) {
        ("beatmapsets" | "s" | "dl", set) => id(set).map(Target::Set),
        ("p", "beatmap") => query.split('&').find_map(|pair| id(pair.strip_prefix("b=")?)).map(Target::Beatmap),
        ("beatmaps" | "b", map) => id(map).map(Target::Beatmap),
        _ => None,
    }
}

/// The set that has a difficulty.
pub fn set_of_beatmap(beatmap: u32) -> Result<u32> {
    const LOOKUPS: [(&str, &str); 3] =
        [("osu.direct", "https://osu.direct/api/v2/b/"), ("nekoha.moe", "https://mirror.nekoha.moe/api/beatmaps/"), ("catboy.best", "https://catboy.best/api/v2/b/")];
    #[derive(serde::Deserialize)]
    struct Found {
        beatmapset_id: u32,
    }

    crate::online::ensure()?;
    let agent = agent(Duration::from_secs(15));
    let ask = |mirror: &'static str, url: &str| -> std::result::Result<u32, String> {
        if !book(mirror, Ask::Question, Duration::from_secs(10)) {
            return Err("resting".into());
        }
        let mut answer = agent.get(&format!("{url}{beatmap}")).call().map_err(|e| e.to_string())?;
        heed(mirror, &answer);
        if answer.status() != 200 {
            return Err(answer.status().as_str().into());
        }
        let text = answer.body_mut().read_to_string().map_err(|e| e.to_string())?;
        let found: Option<Found> = serde_json::from_str(&text).ok();
        found.map(|found| found.beatmapset_id).filter(|set| *set > 0).ok_or("answered something else".into())
    };
    let mut why = Vec::new();
    for (mirror, url) in LOOKUPS {
        match ask(mirror, url) {
            Ok(set) => return Ok(set),
            Err(reason) => why.push((mirror, reason)),
        }
    }
    Err(if why.iter().all(|(_, reason)| reason == "404") {
        Error::known("not-found", format!("No mirror knows the beatmap {beatmap}"))
    } else {
        Error::known("download-failed", format!("No mirror said which set the beatmap {beatmap} is from ({why})", why = in_words(why)))
    })
}

fn in_words(why: impl IntoIterator<Item = (&'static str, impl AsRef<str>)>) -> String {
    let each = why.into_iter().map(|(mirror, reason)| format!("{mirror} {}", reason.as_ref()));
    each.collect::<Vec<_>>().join(", ")
}

// ── who gets the next set ──────────────────────────────────────────────────

struct Mirror {
    name: &'static str,
    /// where set `{}` is, without its video if there's a choice
    url: &'static str,
    /// It has sets nobody else has, but under 1 MB a second, where the others give 4 to 20. So it's
    /// only asked when no other one can help.
    slow: bool,
}

/// The better ones first.
const MIRRORS: [Mirror; 6] = [
    Mirror { name: "osu.direct", url: "https://osu.direct/api/d/{}", slow: false },
    Mirror { name: "nekoha.moe", url: "https://mirror.nekoha.moe/api/beatmapsets/{}/download?noVideo=1", slow: false },
    Mirror { name: "catboy.best", url: "https://catboy.best/d/{}n", slow: false },
    Mirror { name: "beatconnect.io", url: "https://beatconnect.io/b/{}/", slow: false },
    Mirror { name: "nerinyan.moe", url: "https://api.nerinyan.moe/d/{}?nv=1", slow: false },
    Mirror { name: "sayobot.cn", url: "https://dl.sayobot.cn/beatmaps/download/novideo/{}", slow: true },
];

/// Sets one mirror sends at a time.
const AT_ONCE: u32 = 2;
/// A mirror is asked for a set again if something broke, but not more often than this in all.
const TRIES: u32 = 2;
/// How long a mirror is left alone when something broke; twice as long each time it happens again.
const BROKEN: Duration = Duration::from_secs(20);
/// Some answer "forbidden" for a set they don't have. When they do so again and again, it's meant.
const FORBIDDEN: u32 = 3;
const AFTER_FORBIDDEN: Duration = Duration::from_secs(5 * 60);
/// This is worth waiting for, rather than asking the slow mirror or taking another set first.
pub const SOON: Duration = Duration::from_secs(15);
/// No set waits longer than this. An hour's limit is over by then.
const PATIENCE: Duration = Duration::from_secs(65 * 60);

/// How one try went wrong.
#[derive(Debug, PartialEq)]
enum Trouble {
    /// the mirror doesn't have it, or something that isn't it
    NotThere(String),
    Forbidden,
    TooMany(Duration),
    Broken(String),
    Cancelled,
}

/// What came of asking a mirror for one set so far.
#[derive(Clone, Default)]
struct Asked {
    hasnt: bool,
    broke: u32,
    why: String,
}

impl Asked {
    fn may_have(&self) -> bool {
        !self.hasnt && self.broke < TRIES
    }
}

type AllAsked = [Asked; MIRRORS.len()];

#[derive(Clone, Default)]
struct Worker {
    busy: u32,
    given: u32,
    broke: u32,
    forbidden: u32,
    back: Option<Instant>,
}

/// The mirrors, as one import uses them.
#[derive(Default)]
pub struct Pool(Mutex<[Worker; MIRRORS.len()]>);

impl Pool {
    fn workers(&self) -> std::sync::MutexGuard<'_, [Worker; MIRRORS.len()]> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Books a mirror for a set.
    fn take(&self, asked: &AllAsked) -> Option<usize> {
        let mut workers = self.workers();
        let now = Instant::now();
        let open = |at: usize| opens(MIRRORS[at].name, Ask::Set).max(workers[at].back.unwrap_or(now));
        let may_have = |at: &usize| asked[*at].may_have();
        let without_slow = (0..MIRRORS.len()).filter(may_have).any(|at| !MIRRORS[at].slow && open(at) <= now + SOON);
        let best = (0..MIRRORS.len())
            .filter(may_have)
            .filter(|at| !(MIRRORS[*at].slow && without_slow) && workers[*at].busy < AT_ONCE && open(*at) <= Instant::now())
            .min_by_key(|at| (asked[*at].broke, workers[*at].busy, workers[*at].given))?;
        book_now(MIRRORS[best].name, Ask::Set).then(|| {
            workers[best].busy += 1;
            workers[best].given += 1;
            best
        })
    }

    /// The mirror taken is done with it.
    fn give_back(&self, at: usize, trouble: Option<&Trouble>) {
        let worker = &mut self.workers()[at];
        worker.busy -= 1;
        let pause = match trouble {
            None => {
                (worker.broke, worker.forbidden) = (0, 0);
                return;
            }
            Some(Trouble::Cancelled) => return,
            Some(Trouble::NotThere(_)) => {
                worker.forbidden = 0;
                return;
            }
            Some(Trouble::Forbidden) => {
                worker.forbidden = (worker.forbidden + 1) % FORBIDDEN;
                if worker.forbidden > 0 {
                    return;
                }
                AFTER_FORBIDDEN
            }
            Some(Trouble::Broken(_)) => {
                worker.broke += 1;
                (BROKEN * (1 << (worker.broke - 1).min(8))).min(Duration::from_secs(60 * 60))
            }
            Some(Trouble::TooMany(pause)) => {
                close(MIRRORS[at].name, *pause);
                return;
            }
        };
        worker.back = worker.back.max(Some(Instant::now() + pause));
    }

    /// When a mirror that may have the set can be asked. Those busy with other sets count as free.
    fn opens(&self, asked: &AllAsked) -> Option<Instant> {
        let workers = self.workers();
        let each = (0..MIRRORS.len()).filter(|at| asked[*at].may_have()).map(|at| workers[at].back.into_iter().fold(opens(MIRRORS[at].name, Ask::Set), Instant::max));
        each.min()
    }

    /// Whether a set that's new to all of them gets one soon.
    pub fn opens_soon(&self) -> bool {
        self.opens(&AllAsked::default()).is_some_and(|opens| opens <= Instant::now() + SOON)
    }
}

// ── a set ──────────────────────────────────────────────────────────────────

pub enum Progress {
    /// so many bytes, of how many if that's known
    Loading(u64, Option<u64>),
    /// every mirror that may have it is busy, or its limit used up until then
    Waiting(Instant),
}

/// Downloads a set to `<folder>/<set>.osz`; returns where that is and which mirror it's from.
/// `go_on` is told how it goes, and with a no it's cancelled.
pub fn download_set(set: u32, folder: &Path, pool: &Pool, mut go_on: impl FnMut(Progress) -> bool) -> Result<(PathBuf, &'static str)> {
    crate::online::ensure()?;
    fs::create_dir_all(folder)?;
    let cancelled = || Error::known("cancelled", "Cancelled");
    let file = folder.join(format!("{set}.osz"));
    let part = file.with_extension("osz.part");
    let agent: ureq::Agent = config(Duration::from_secs(300)).max_redirects(0).build().into();
    let mut asked = AllAsked::default();
    let in_words = |asked: &AllAsked| in_words(MIRRORS.iter().zip(asked).filter(|(_, asked)| !asked.why.is_empty()).map(|(mirror, asked)| (mirror.name, asked.why.clone())));
    let mut waiting: Option<Instant> = None;

    while let Some(opens) = pool.opens(&asked) {
        let Some(at) = pool.take(&asked) else {
            if opens > *waiting.get_or_insert_with(Instant::now) + PATIENCE {
                return Err(Error::known("rate-limited", format!("The mirrors allow no more downloads for now, so this set has to wait until later ({why})", why = in_words(&asked))));
            }
            if !go_on(Progress::Waiting(opens)) {
                return Err(cancelled());
            }
            std::thread::sleep(Duration::from_millis(250));
            continue;
        };
        waiting = None;
        let Mirror { name, url, .. } = MIRRORS[at];
        let loaded = fetch(&agent, name, url.replace("{}", &set.to_string()), &part, &mut go_on);
        pool.give_back(at, loaded.as_ref().err());
        // it may still be another set, or do harm
        let loaded = loaded.and_then(|()| check_set(&part, set).map_err(|what| Trouble::NotThere(format!("sent {what}"))));
        let asked = &mut asked[at];
        let trouble = match loaded {
            Ok(()) => {
                fs::rename(&part, &file)?;
                return Ok((file, name));
            }
            Err(trouble) => trouble,
        };
        fs::remove_file(&part).ok();
        match trouble {
            Trouble::Cancelled => return Err(cancelled()),
            Trouble::NotThere(why) => (asked.hasnt, asked.why) = (true, why),
            Trouble::Forbidden => (asked.hasnt, asked.why) = (true, "403".into()),
            Trouble::TooMany(_) => asked.why = "429".into(),
            Trouble::Broken(why) => (asked.broke, asked.why) = (asked.broke + 1, why),
        }
    }
    let why = in_words(&asked);
    Err(if asked.iter().all(|asked| asked.hasnt && !asked.why.starts_with("sent ")) {
        Error::known("not-found", format!("No download mirror has this set ({why})"))
    } else {
        Error::known("download-failed", format!("The download of this set failed on every mirror ({why})"))
    })
}

fn broken(why: impl ToString) -> Trouble {
    Trouble::Broken(why.to_string())
}

fn fetch(agent: &ureq::Agent, mirror: &'static str, mut url: String, to: &Path, go_on: &mut impl FnMut(Progress) -> bool) -> std::result::Result<(), Trouble> {
    // Most send one on to where the file is. What they say about their limits is in their own answer,
    // which is why that isn't left to the agent.
    let mut answer = agent.get(&url).call().map_err(broken)?;
    let too_many = heed(mirror, &answer);
    for _ in 0..5 {
        if !answer.status().is_redirection() {
            break;
        }
        let next = answer.headers().get("location").and_then(|next| resolve(&url, next.to_str().ok()?));
        url = next.ok_or_else(|| broken("sent on to nowhere"))?;
        answer = agent.get(&url).call().map_err(broken)?;
    }
    match answer.status().as_u16() {
        200 => {}
        403 => return Err(Trouble::Forbidden),
        code @ (404 | 410 | 451) => return Err(Trouble::NotThere(code.to_string())),
        429 => return Err(Trouble::TooMany(too_many.unwrap_or(Duration::from_secs(60)))),
        code => return Err(broken(code)),
    }

    let too_big = || Trouble::NotThere("too big for a set".into());
    let size = answer.body().content_length();
    if size > Some(MAX_DOWNLOAD) {
        return Err(too_big());
    }
    let mut from = answer.body_mut().as_reader();
    let mut to = File::create(to).map_err(broken)?;
    let mut buffer = vec![0; 1 << 16];
    let (mut loaded, mut archive) = (0, true);
    loop {
        let some = match from.read(&mut buffer).map_err(broken)? {
            0 => break,
            count => &buffer[..count],
        };
        // some say in JSON or on a page that they don't have it
        archive &= loaded > 0 || some.starts_with(b"PK");
        to.write_all(some).map_err(broken)?;
        loaded += some.len() as u64;
        if loaded > MAX_DOWNLOAD {
            return Err(too_big());
        }
        if !go_on(Progress::Loading(loaded, size)) {
            return Err(Trouble::Cancelled);
        }
    }
    match size {
        Some(size) if size != loaded => Err(Trouble::Broken(format!("stopped after {loaded} of {size} bytes"))),
        _ if !archive || loaded < 1024 => Err(Trouble::NotThere("not a beatmap archive".into())),
        _ => Ok(()),
    }
}

/// Where `next`, seen at `url`, leads. Only to https.
fn resolve(url: &str, next: &str) -> Option<String> {
    let whole = match next {
        _ if next.contains("://") => next.to_owned(),
        _ if next.starts_with("//") => format!("https:{next}"),
        _ => {
            let path = url.find("://")? + 3;
            let root = url[path..].find('/').map_or(url.len(), |slash| path + slash);
            if next.starts_with('/') {
                format!("{}{next}", &url[..root])
            } else {
                // in the same folder
                let page = url.find('?').unwrap_or(url.len());
                let folder = url[..page].rfind('/').filter(|slash| *slash >= root).unwrap_or(root);
                format!("{}/{next}", &url[..folder])
            }
        }
    };
    whole.starts_with(if cfg!(test) { "http" } else { "https://" }).then_some(whole)
}

// ── one difficulty ─────────────────────────────────────────────────────────

/// For `download_chart`; many can use the same one.
pub fn chart_agent() -> ureq::Agent {
    agent(Duration::from_secs(30))
}

/// The `.osu` file of a difficulty, or none if no mirror has it. Whoever wants many at once gives each
/// its own `first`, so that they start with different mirrors.
pub fn download_chart(agent: &ureq::Agent, beatmap: i64, first: usize) -> Result<Option<String>> {
    const CHARTS: [(&str, &str); 3] = [("osu.direct", "https://osu.direct/api/osu/"), ("nekoha.moe", "https://mirror.nekoha.moe/api4/osu/"), ("catboy.best", "https://catboy.best/osu/")];
    const PATIENCE: Duration = Duration::from_secs(90);
    const LARGEST: u64 = 32 << 20;

    crate::online::ensure()?;
    let mut left = CHARTS.to_vec();
    left.rotate_left(first % CHARTS.len());
    let mut why: Vec<(&str, String)> = Vec::new();
    while !left.is_empty() {
        // the next one, or else the one that can be asked first
        let now = Instant::now();
        let next = (0..left.len()).min_by_key(|at| opens(left[*at].0, Ask::Chart).max(now)).unwrap_or(0);
        let (mirror, url) = left.remove(next);
        if !book(mirror, Ask::Chart, PATIENCE) {
            why.push((mirror, "resting".into()));
            continue;
        }
        let mut answer = match agent.get(&format!("{url}{beatmap}")).call() {
            Ok(answer) => answer,
            Err(e) => {
                why.push((mirror, e.to_string()));
                continue;
            }
        };
        heed(mirror, &answer);
        match answer.status().as_u16() {
            200 => {
                let text = answer.body_mut().with_config().limit(LARGEST).read_to_string().unwrap_or_default();
                if text.trim_start_matches(|c: char| c == '\u{feff}' || c.is_whitespace()).starts_with("osu file format") {
                    return Ok(Some(text));
                }
            }
            404 | 410 => {}
            code => why.push((mirror, code.to_string())),
        }
    }
    if why.is_empty() {
        return Ok(None);
    }
    Err(Error::known("download-failed", format!("The difficulty {beatmap} didn't download ({why})", why = in_words(why))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_of_every_kind() {
        for line in ["https://osu.ppy.sh/beatmapsets/7#mania/12", "http://www.osu.ppy.sh/s/7", "osu://s/7/", "osu://dl/7", " 7 ", "<HTTPS://osu.ppy.sh/beatmapsets/7?x=1>", "https://osu.ppy.sh/beatmapsets/7/discussion"] {
            assert_eq!(parse_link(line), Some(Target::Set(7)), "{line}");
        }
        for line in ["https://osu.ppy.sh/b/12", "https://osu.ppy.sh/beatmaps/12?mode=mania", "https://osu.ppy.sh/p/beatmap?m=0&b=12", "osu://b/12"] {
            assert_eq!(parse_link(line), Some(Target::Beatmap(12)), "{line}");
        }
        for line in ["", "0", "-7", "map", "https://osu.ppy.sh", "https://osu.ppy.sh/users/7", "https://osu.ppy.sh.example.com/s/7", "https://example.com/s/7", "https://osu.ppy.sh/p/beatmap?b=0", "ftp://osu.ppy.sh/s/7"] {
            assert_eq!(parse_link(line), None, "{line}");
        }
    }

    /// Only `at` is left to ask.
    fn only(at: &[usize]) -> AllAsked {
        std::array::from_fn(|i| Asked { hasnt: !at.contains(&i), ..Asked::default() })
    }

    #[test]
    fn sets_are_spread_over_the_mirrors() {
        let pool = Pool::default();
        let new = AllAsked::default();
        let fast = MIRRORS.iter().filter(|mirror| !mirror.slow).count();
        let taken: Vec<_> = (0..fast * 2).map_while(|_| pool.take(&new)).collect();
        assert_eq!(taken, [(0..fast).collect::<Vec<_>>(), (0..fast).collect()].concat());
        // busy ones are free soon, so the slow one isn't asked, unless it's the only one to have it
        assert_eq!(pool.take(&new), None);
        assert!(pool.opens_soon());
        assert_eq!(pool.take(&only(&[fast])), Some(fast));
        pool.give_back(2, None);
        assert_eq!(pool.take(&new), Some(2));
    }

    #[test]
    fn the_slow_one_steps_in_when_the_others_cant() {
        let pool = Pool::default();
        for mirror in MIRRORS.iter().filter(|mirror| !mirror.slow) {
            close(mirror.name, Duration::from_secs(5));
        }
        assert_eq!(pool.take(&AllAsked::default()), None, "that's soon");
        for mirror in MIRRORS.iter().filter(|mirror| !mirror.slow) {
            close(mirror.name, Duration::from_secs(100));
        }
        assert_eq!(pool.take(&AllAsked::default()), Some(5));
    }

    #[test]
    fn a_mirror_in_trouble_is_left_alone() {
        let pool = Pool::default();
        let first = only(&[0]);
        let wait = |pool: &Pool| pool.opens(&first).unwrap().saturating_duration_since(Instant::now()).as_secs_f64().round();
        let ask = |trouble| {
            assert_eq!(pool.take(&first), Some(0));
            pool.give_back(0, Some(&trouble));
            let wait = wait(&pool);
            pool.workers()[0].back = None;
            wait
        };
        assert_eq!([ask(broken("x")), ask(broken("x"))], [20.0, 40.0]);
        assert_eq!([ask(Trouble::Forbidden), ask(Trouble::Forbidden), ask(Trouble::Forbidden)], [0.0, 0.0, 300.0]);
        assert_eq!(ask(Trouble::NotThere(String::new())), 0.0);
        assert_eq!(ask(Trouble::TooMany(Duration::from_secs(30))), 30.0);
        assert_eq!(wait(&Pool::default()), 30.0, "that's for all of osu!mate");
        // broken twice for the same set: no third time
        assert!(!Asked { broke: TRIES, ..Asked::default() }.may_have());
        assert_eq!(pool.opens(&only(&[])), None);
    }

    #[test]
    fn redirects() {
        let at = "https://a.example/d/1?x=/y";
        for (next, whole) in [("https://b.example/f", "https://b.example/f"), ("//b.example/f", "https://b.example/f"), ("/f?z", "https://a.example/f?z"), ("f", "https://a.example/d/f")] {
            assert_eq!(resolve(at, next).as_deref(), Some(whole));
        }
        assert_eq!(resolve("https://a.example", "f").as_deref(), Some("https://a.example/f"));
        assert_eq!(resolve(at, "file://f"), None);
    }

    #[test]
    #[ignore = "asks the real mirrors"]
    fn real_mirrors() {
        assert_eq!(set_of_beatmap(75).unwrap(), 1);
        assert!(download_chart(&chart_agent(), 75, 1).unwrap().unwrap().contains("[HitObjects]"));
        let folder = std::env::temp_dir().join(format!("osu-mate-mirrors-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let agent: ureq::Agent = config(Duration::from_secs(120)).max_redirects(0).build().into();
        for mirror in &MIRRORS {
            let file = folder.join(mirror.name);
            let loaded = fetch(&agent, mirror.name, mirror.url.replace("{}", "1"), &file, &mut |_| true);
            println!("{}: {:?}, {:?}", mirror.name, loaded, check_set(&file, 1));
        }
        println!("{:?}", download_set(1, &folder, &Pool::default(), |_| true).unwrap());
        fs::remove_dir_all(folder).ok();
    }
}
