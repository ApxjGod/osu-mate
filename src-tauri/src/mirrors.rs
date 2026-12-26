//! The beatmap mirrors: sites run by players that keep osu!'s sets. osu! itself gives apps like this
//! one no files, so all maps come from these, and osu!mate never asks osu!'s servers for one.
//!
//! They're free to use, so osu!mate takes care not to be a burden. Whatever it asks of a mirror, from
//! wherever in the app, has to be booked here first, and is only given out as fast as the mirror's
//! `Rule`s allow. What a mirror says about its limits in its answers is heeded too (`heed`).

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Who is asking. catboy.best refuses it with an address in it.
pub const USER_AGENT: &str = concat!("osu!mate/", env!("CARGO_PKG_VERSION"), " (osu! library manager)");

type Response = ureq::http::Response<ureq::Body>;

/// What a mirror is asked for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Ask {
    /// a whole set
    Set,
    /// one difficulty's file
    Chart,
    /// a lookup or a search
    Question,
}

/// No more than `most` within `span`, where each thing asked for counts as `weight` says.
struct Rule {
    most: u32,
    span: Duration,
    weight: fn(Ask) -> u32,
}

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(60 * 60);

/// For every mirror: two thirds of what catboy.best allows, the strictest one that says so. It counts
/// a file as 20, everything else as 1, allows 1200 a minute, and bans who doesn't stop there.
const FAIR: Rule = Rule { most: 800, span: MINUTE, weight: |ask| if ask == Ask::Question { 1 } else { 20 } };

/// What osu.direct publishes (osu.direct/api/docs) is 200 sets an hour, and of anything 120 a minute
/// and 25 in five seconds. This stays a little below.
const OSU_DIRECT: [Rule; 4] = [
    FAIR,
    Rule { most: 180, span: HOUR, weight: |ask| (ask == Ask::Set) as u32 },
    Rule { most: 100, span: MINUTE, weight: |_| 1 },
    Rule { most: 20, span: Duration::from_secs(5), weight: |_| 1 },
];

fn rules(mirror: &str) -> &'static [Rule] {
    match mirror {
        "osu.direct" => &OSU_DIRECT,
        _ => &[FAIR],
    }
}

/// What a mirror was asked for in the last hour, oldest first, and until when it wants to be left alone.
#[derive(Default)]
struct Ledger {
    asked: VecDeque<(Instant, Ask)>,
    closed_until: Option<Instant>,
}

impl Ledger {
    /// The first moment from `now` on at which `ask` breaks no rule.
    fn opens(&self, ask: Ask, rules: &[Rule], now: Instant) -> Instant {
        let by_rule = rules.iter().filter(|rule| (rule.weight)(ask) > 0).map(|rule| {
            let counted: Vec<(Instant, u32)> = self.asked.iter().filter(|(at, _)| now < *at + rule.span).map(|&(at, ask)| (at, (rule.weight)(ask))).collect();
            let mut sum: u32 = (rule.weight)(ask) + counted.iter().map(|(_, weight)| weight).sum::<u32>();
            // the oldest ones stop counting one by one
            let mut opens = now;
            for (at, weight) in counted {
                if sum <= rule.most {
                    break;
                }
                sum -= weight;
                opens = at + rule.span;
            }
            opens
        });
        by_rule.chain(self.closed_until).fold(now, Instant::max)
    }
}

type Ledgers = Mutex<Vec<(&'static str, Ledger)>>;

fn with_ledger<T>(mirror: &'static str, work: impl FnOnce(&mut Ledger, Instant) -> T) -> T {
    let work = |ledgers: &Ledgers| {
        let mut ledgers = ledgers.lock().unwrap_or_else(|e| e.into_inner());
        let at = ledgers.iter().position(|(name, _)| *name == mirror).unwrap_or_else(|| {
            ledgers.push((mirror, Ledger::default()));
            ledgers.len() - 1
        });
        let (ledger, now) = (&mut ledgers[at].1, Instant::now());
        while ledger.asked.front().is_some_and(|(at, _)| *at + HOUR <= now) {
            ledger.asked.pop_front();
        }
        work(ledger, now)
    };
    #[cfg(not(test))]
    {
        static ALL: Ledgers = Mutex::new(Vec::new());
        work(&ALL)
    }
    // tests run at the same time, and each has its own
    #[cfg(test)]
    {
        thread_local!(static ALL: Ledgers = const { Mutex::new(Vec::new()) });
        ALL.with(work)
    }
}

/// When `mirror` can be asked; not later than now if it can be right away.
pub fn opens(mirror: &'static str, ask: Ask) -> Instant {
    with_ledger(mirror, |ledger, now| ledger.opens(ask, rules(mirror), now))
}

/// Books it if it can be asked right away. Who gets a yes has to ask.
pub fn book_now(mirror: &'static str, ask: Ask) -> bool {
    with_ledger(mirror, |ledger, now| {
        let open = ledger.opens(ask, rules(mirror), now) <= now;
        if open {
            ledger.asked.push_back((now, ask));
        }
        open
    })
}

/// Books it, waiting for that no longer than `patience`.
pub fn book(mirror: &'static str, ask: Ask, patience: Duration) -> bool {
    let give_up = Instant::now() + patience;
    while !book_now(mirror, ask) {
        let opens = opens(mirror, ask);
        if opens > give_up {
            return false;
        }
        std::thread::sleep(opens.saturating_duration_since(Instant::now()).clamp(Duration::from_millis(5), Duration::from_millis(500)));
    }
    true
}

/// Leaves `mirror` alone for that long, though never for more than an hour.
pub fn close(mirror: &'static str, how_long: Duration) {
    with_ledger(mirror, |ledger, now| ledger.closed_until = ledger.closed_until.max(Some(now + how_long.min(HOUR))));
}

/// Leaves `mirror` alone for as long as its answer asks for. If that was "too many requests", it
/// returns how long.
pub fn heed(mirror: &'static str, answer: &Response) -> Option<Duration> {
    let number = |name: &str| answer.headers().get(name)?.to_str().ok()?.trim().parse::<u64>().ok();
    let today = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_secs());
    let refused = (answer.status().as_u16() == 429).then(|| asked_to_wait(number));
    if let Some(how_long) = used_up(number, today).max(refused) {
        close(mirror, how_long);
    }
    refused
}

fn asked_to_wait(number: impl Fn(&str) -> Option<u64>) -> Duration {
    let seconds = number("retry-after").or_else(|| number("x-ratelimit-reset").filter(|seconds| *seconds <= HOUR.as_secs()));
    seconds.map_or(MINUTE, |seconds| Duration::from_secs(seconds.max(1)))
}

/// osu.direct says with each answer what's left of its limits, and when there's more again. This is
/// how long that takes if one is used up.
fn used_up(number: impl Fn(&str) -> Option<u64>, today: u64) -> Option<Duration> {
    // the least that has to be left. Of the bytes, enough for another big set
    const LIMITS: [(&str, u64); 4] = [("x-ratelimit", 1), ("x-ratelimit-burst", 1), ("x-download-budget", 1), ("x-download-budget-bytes", 256 << 20)];
    let waits = LIMITS.iter().filter_map(|(limit, enough)| {
        number(&format!("{limit}-remaining")).filter(|left| left < enough)?;
        let more = number(&format!("{limit}-reset"))?;
        // in seconds from now, or as a date
        Some(Duration::from_secs(if more > 1_000_000_000 { more.saturating_sub(today) } else { more }.max(1)))
    });
    waits.max()
}

/// For asking mirrors. Only over https: whoever sits in between could swap files otherwise.
pub fn agent(patience: Duration) -> ureq::Agent {
    config(patience).build().into()
}

pub fn config(patience: Duration) -> ureq::config::ConfigBuilder<ureq::typestate::AgentScope> {
    ureq::Agent::config_builder().user_agent(USER_AGENT).https_only(!cfg!(test)).http_status_as_error(false).max_redirects(5).timeout_global(Some(patience))
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: fn(u64) -> Duration = Duration::from_secs;

    #[test]
    fn a_mirror_gets_no_more_than_the_rules_allow() {
        let now = Instant::now() + S(10_000);
        let mut ledger = Ledger::default();
        assert_eq!(ledger.opens(Ask::Set, &[FAIR], now), now);
        // 40 files a minute, one each second
        ledger.asked.extend((0..40).map(|i| (now - S(40 - i), Ask::Chart)));
        assert_eq!(ledger.opens(Ask::Set, &[FAIR], now), now + S(20));
        // a question is there as soon as the first one of them is gone, too
        assert_eq!(ledger.opens(Ask::Question, &[FAIR], now), now + S(20));
        ledger.asked.pop_back();
        assert_eq!(ledger.opens(Ask::Set, &[FAIR], now), now);
        ledger.asked.push_back((now, Ask::Question));
        assert_eq!(ledger.opens(Ask::Set, &[FAIR], now), now + S(20));
        assert_eq!(ledger.opens(Ask::Question, &[FAIR], now), now);
    }

    #[test]
    fn osu_direct_counts_sets_by_the_hour() {
        let now = Instant::now() + S(10_000);
        let mut ledger = Ledger::default();
        ledger.asked.extend((0..180).map(|i| (now - S(3000 - 10 * i), Ask::Set)));
        assert_eq!(ledger.opens(Ask::Set, &OSU_DIRECT, now), now + S(600));
        assert_eq!(ledger.opens(Ask::Chart, &OSU_DIRECT, now), now);
        ledger.asked.extend([(now - S(1), Ask::Question); 20]);
        assert_eq!(ledger.opens(Ask::Chart, &OSU_DIRECT, now), now + S(4));
    }

    #[test]
    fn booked_and_closed() {
        assert!((0..40).all(|_| book_now("a", Ask::Set)));
        assert!(!book_now("a", Ask::Set) && !book("a", Ask::Question, S(1)));
        assert!(book_now("b", Ask::Set), "each mirror by itself");
        close("b", S(5));
        close("b", S(2));
        assert!(opens("b", Ask::Question) > Instant::now() + S(4));
        close("c", S(1_000_000));
        assert!(opens("c", Ask::Question) <= Instant::now() + HOUR);
    }

    #[test]
    fn what_the_headers_ask_for() {
        let headers = |all: &'static [(&str, u64)]| move |name: &str| all.iter().find(|(header, _)| *header == name).map(|(_, value)| *value);
        const TODAY: u64 = 1_800_000_000;
        assert_eq!(used_up(headers(&[]), TODAY), None);
        assert_eq!(used_up(headers(&[("x-ratelimit-remaining", 1), ("x-ratelimit-reset", 9)]), TODAY), None);
        assert_eq!(used_up(headers(&[("x-ratelimit-remaining", 0), ("x-ratelimit-reset", 9), ("x-download-budget-remaining", 0), ("x-download-budget-reset", TODAY + 70)]), TODAY), Some(S(70)));
        assert_eq!(used_up(headers(&[("x-download-budget-bytes-remaining", 1000), ("x-download-budget-bytes-reset", 500)]), TODAY), Some(S(500)));
        assert_eq!(asked_to_wait(headers(&[("retry-after", 0)])), S(1));
        assert_eq!(asked_to_wait(headers(&[("x-ratelimit-reset", 30)])), S(30));
        assert_eq!(asked_to_wait(headers(&[("x-ratelimit-reset", TODAY)])), MINUTE);
    }

    #[test]
    fn the_name_has_no_address() {
        assert!(USER_AGENT.starts_with("osu!mate/") && !USER_AGENT.contains("://") && !USER_AGENT.contains("www"));
    }
}
