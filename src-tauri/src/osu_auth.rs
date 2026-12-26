//! Logging in with osu!, and asking its API.
//!
//! osu! only gives logins to apps with a secret, and an app that's on everyone's computer can't have one. So a small
//! service of osu!mate's has it. The browser goes to osu!, which sends it to the service, and that sends it on to
//! a port here with a code. The service makes a login of the code, and later a new one when it runs out. All other
//! questions go from here to osu! directly.

use std::fs;
use std::io;
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use ureq::http::Response;
use ureq::Body;

use crate::error::{Error, Result};
use crate::lazer::now_ms;
use crate::local_http::{encoded, Answer, Asked};
use crate::{entry, online, secret};

/// Where osu! is and the service for logins. In tests they're here.
#[derive(Clone, Debug)]
pub struct Endpoints {
    pub osu: String,
    pub site: String,
}

impl Default for Endpoints {
    fn default() -> Self {
        // a build without a service has no logins
        let site = option_env!("OSU_MATE_OAUTH_API_URL").unwrap_or_default().trim_end_matches('/');
        Self { osu: "https://osu.ppy.sh".into(), site: site.into() }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: u64,
    pub username: String,
    pub avatar: Option<String>,
    pub country: Option<String>,
    /// what they mostly play, as osu! calls it ("fruits" is osu!catch). The rest is for that.
    pub mode: Option<String>,
    pub rank: Option<u64>,
    pub country_rank: Option<u64>,
    pub pp: Option<f64>,
}

// ── the login on this computer ─────────────────────────────────────────────

#[derive(Deserialize, Serialize)]
struct Login {
    tokens: Tokens,
    account: Account,
}

#[derive(Clone, Deserialize, Serialize)]
struct Tokens {
    /// for questions
    access: String,
    /// for new ones
    refresh: String,
    /// when the first one runs out, in ms since 1970
    expires_at: i64,
}

const FILE: &str = "osu-account.json";

impl Login {
    fn read(folder: &Path) -> Option<Self> {
        let (login, sealed) = secret::open(&fs::read(folder.join(FILE)).ok()?)?;
        let login: Self = serde_json::from_slice(&login).ok()?;
        if !sealed {
            // the first versions didn't
            let _ = login.keep(folder);
        }
        Some(login)
    }

    fn keep(&self, folder: &Path) -> Result<()> {
        fs::create_dir_all(folder)?;
        // the old one is there until the new one is whole
        let new = folder.join(format!("{FILE}.tmp"));
        fs::write(&new, secret::seal(&serde_json::to_vec(self)?)?)?;
        Ok(fs::rename(new, folder.join(FILE))?)
    }

    fn forget(folder: &Path) -> io::Result<()> {
        fs::remove_file(folder.join(FILE)).or_else(|error| if error.kind() == io::ErrorKind::NotFound { Ok(()) } else { Err(error) })
    }
}

/// Who's logged in, as osu! last said it.
pub fn account(folder: &Path) -> Option<Account> {
    Login::read(folder).map(|login| login.account)
}

fn ran_out() -> Error {
    Error::known("osu-logged-out", "osu! doesn't accept your login any more, please log in again.")
}

/// Does something with a login that's still good. One that osu! doesn't take any more is forgotten.
pub fn with_token<T>(folder: &Path, osu: &Endpoints, ask: impl FnOnce(&str) -> Result<T>) -> Result<T> {
    online::ensure()?;
    let mut login = Login::read(folder).ok_or_else(|| Error::known("osu-logged-out", "You're not logged in to osu!."))?;
    let current = || {
        const SOON: i64 = 5 * 60 * 1000;
        if login.tokens.expires_at <= now_ms() + SOON {
            login.tokens = new_tokens(osu, "refresh", &json!({ "refresh_token": login.tokens.refresh }))?;
            login.keep(folder)?;
        }
        Ok(login.tokens.access)
    };
    current().and_then(|token| ask(&token)).inspect_err(|error| {
        if error.code() == "osu-logged-out" {
            let _ = Login::forget(folder);
        }
    })
}

/// Asks osu! who's logged in, as their pp and rank change.
pub fn refresh_account(folder: &Path, osu: &Endpoints) -> Result<Account> {
    let account = with_token(folder, osu, |token| who_is(osu, token))?;
    if let Some(login) = Login::read(folder) {
        Login { account: account.clone(), ..login }.keep(folder)?;
    }
    Ok(account)
}

/// Forgets the login. osu! is told to do that, too, but if it doesn't hear it that's no problem: it runs out.
pub fn logout(folder: &Path, osu: &Endpoints) -> Result<()> {
    if let Some(login) = Login::read(folder) {
        let _ = agent().delete(format!("{}/api/v2/oauth/tokens/current", osu.osu)).header("Authorization", format!("Bearer {}", login.tokens.access)).call();
    }
    Ok(Login::forget(folder)?)
}

// ── logging in ─────────────────────────────────────────────────────────────

/// `open` shows an address in the browser, and then it's up to the player. It waits until they're back, `cancel`
/// is set or it takes too long.
pub fn login(folder: &Path, osu: &Endpoints, cancel: &AtomicBool, open: impl FnOnce(&str) -> Result<()>) -> Result<Account> {
    // from when everyone had to make an app of their own at osu!
    let _ = fs::remove_file(folder.join("osu-oauth-client.json"));
    let (app, back) = our_app(osu)?;
    let door = TcpListener::bind(("127.0.0.1", 0)).map_err(|error| Error::known("login-listener", format!("Couldn't wait for your browser here: {error}")))?;
    // the service (oauth-worker/) finds the port in it, and only takes it with 48 digits after that. They're so that
    // nobody else can say they're the browser.
    let state = format!("{}-{}{}", door.local_addr()?.port(), entry::id(), &entry::id()[..16]);
    open(&format!("{}/oauth/authorize?client_id={app}&redirect_uri={}&response_type=code&scope=identify%20public&state={state}", osu.osu, encoded(&back)))?;

    let (asked, mut browser, code) = wait_for_browser(&door, &state, cancel)?;
    let done = new_tokens(osu, "token", &json!({ "code": code })).and_then(|tokens| {
        let account = who_is(osu, &tokens.access)?;
        Login { tokens, account: account.clone() }.keep(folder)?;
        Ok(account)
    });
    match &done {
        Ok(account) => say(&asked, &mut browser, 200, "Logged in", &format!("Hi {}! You can close this tab and go back to osu!mate.", account.username)),
        Err(error) => say(&asked, &mut browser, 200, "That didn't work", &format!("{error} Go back to osu!mate and try again.")),
    }
    done
}

/// The browser with the code from osu!. It's still waiting for an answer then.
fn wait_for_browser(door: &TcpListener, state: &str, cancel: &AtomicBool) -> Result<(Asked, TcpStream, String)> {
    const PATIENCE: Duration = Duration::from_secs(5 * 60);
    let began = Instant::now();
    door.set_nonblocking(true)?;
    while began.elapsed() < PATIENCE {
        if cancel.load(Ordering::Relaxed) {
            return Err(Error::known("login-cancelled", "The login was cancelled."));
        }
        let mut browser = match door.accept() {
            Ok((browser, _)) => browser,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
            Err(error) => return Err(error.into()),
        };
        let Ok(Some(asked)) = Asked::read(&mut browser, Duration::from_secs(5)) else { continue };
        if asked.method != "GET" || asked.path != "/callback" {
            // browsers want an icon, for one
            say(&asked, &mut browser, 404, "Nothing here", "osu!mate waits for osu! at another address.");
        } else if asked.value("state").as_deref() != Some(state) {
            say(&asked, &mut browser, 400, "That didn't work", "This tab is from an earlier try. Use the newest one, or start again in osu!mate.");
        } else if let Some(code) = asked.value("code").filter(|code| !code.is_empty()) {
            return Ok((asked, browser, code));
        } else {
            say(&asked, &mut browser, 200, "Not logged in", "The login was cancelled. You can close this tab.");
            return Err(Error::known("login-cancelled", "The login was cancelled on osu!."));
        }
    }
    Err(Error::known("login-timeout", "The login took too long, so osu!mate stopped waiting for the browser."))
}

/// Answers the browser with a page. If it's gone already nobody misses it.
fn say(asked: &Asked, browser: &mut TcpStream, status: u16, title: &str, text: &str) {
    const PAGE: &str = include_str!("login.html");
    let plain = |text: &str| text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let kind = if title == "Logged in" { "good" } else { "bad" };
    let page = PAGE.replace("{kind}", kind).replace("{title}", &plain(title)).replace("{text}", &plain(text));
    let _ = Answer::to(asked, browser).header("Referrer-Policy", "no-referrer").send(status, "text/html; charset=utf-8", page.as_bytes());
}

// ── osu!mate's service ─────────────────────────────────────────────────────

/// Which app osu!mate is at osu!, and where osu! sends the browser after the login.
fn our_app(osu: &Endpoints) -> Result<(u64, String)> {
    let (status, about) = ask_service(osu, "config", None)?;
    let back = about["callback_url"].as_str().filter(|back| back.ends_with("/oauth/callback") && back.starts_with(if cfg!(test) { "http" } else { "https://" }));
    match (about["client_id"].as_u64().filter(|id| *id > 0), back) {
        (Some(id), Some(back)) if status == 200 => Ok((id, back.into())),
        _ => Err(Error::known("oauth-config", format!("osu!mate's login service isn't working right now ({status}). Try again later."))),
    }
}

/// A login for a code from osu! ("token"), or for one that runs out ("refresh").
fn new_tokens(osu: &Endpoints, way: &str, with: &Value) -> Result<Tokens> {
    let (status, answer) = ask_service(osu, way, Some(with))?;
    let text = |name: &str| answer[name].as_str().map(String::from);
    match (status, text("access_token"), text("refresh_token")) {
        (200, Some(access), Some(refresh)) => Ok(Tokens { access, refresh, expires_at: now_ms() + answer["expires_in"].as_i64().unwrap_or(3600) * 1000 }),
        (400 | 401, ..) if way == "refresh" => Err(ran_out()),
        _ => Err(Error::known("login-failed", text("message").unwrap_or_else(|| format!("osu!mate's login service isn't working right now ({status}). Try again later.")))),
    }
}

/// Its status and answer, null if it's not JSON.
fn ask_service(osu: &Endpoints, way: &str, with: Option<&Value>) -> Result<(u16, Value)> {
    online::ensure()?;
    if osu.site.is_empty() {
        return Err(Error::known("oauth-config", "This build of osu!mate has no login service."));
    }
    let address = format!("{}/oauth/{way}", osu.site);
    let answer = match with {
        None => agent().get(address).header("Accept", "application/json").call(),
        Some(with) => agent().post(address).header("Accept", "application/json").header("Content-Type", "application/json").send(with.to_string()),
    };
    let mut answer = answer.map_err(|error| no_answer("login-failed", "osu!mate's login service", &osu.site, &error))?;
    let text = answer.body_mut().read_to_string().unwrap_or_default();
    Ok((answer.status().as_u16(), serde_json::from_str(&text).unwrap_or_default()))
}

// ── osu! ───────────────────────────────────────────────────────────────────

fn agent() -> ureq::Agent {
    crate::mirrors::agent(Duration::from_secs(20))
}

/// What to say if nothing came back. Mostly it's that the name of the server isn't known, which is the network's fault
/// and not the server's.
fn no_answer(code: &'static str, who: &str, address: &str, error: &ureq::Error) -> Error {
    let error = error.to_string();
    let unknown = ["11001", "No such host", "failed to lookup", "Name or service not known"].iter().any(|sign| error.contains(sign));
    let host = address.trim_start_matches("https://");
    Error::known(code, if unknown { format!("Your network couldn't find {host}. Check the internet connection, or try again in a few minutes.") } else { format!("{who} didn't answer ({error}).") })
}

fn half_an_answer(error: impl std::fmt::Display) -> Error {
    Error::known("osu-unreachable", format!("osu!'s answer wasn't readable ({error})."))
}

/// Gets something from osu!, with a login or without one.
fn from_osu(osu: &Endpoints, path: &str, token: Option<&str>, kind: &str) -> Result<Response<Body>> {
    let mut question = agent().get(format!("{}/{path}", osu.osu)).header("Accept", kind);
    if let Some(token) = token {
        // from that version on scores have the numbers that lazer knows them by
        question = question.header("Authorization", format!("Bearer {token}")).header("x-api-version", "20240529");
    }
    let answer = question.call().map_err(|error| no_answer("osu-unreachable", "osu!", &osu.osu, &error))?;
    match answer.status().as_u16() {
        200 => Ok(answer),
        401 => Err(ran_out()),
        403 => Err(Error::known("osu-forbidden", "osu! doesn't let osu!mate have this.")),
        404 => Err(Error::known("osu-not-found", "osu! doesn't have this.")),
        429 => Err(Error::known("osu-busy", "That was too much at once for osu!. Wait a minute.")),
        status => Err(Error::known("osu-unreachable", format!("osu! said {status}."))),
    }
}

/// Asks again when osu! says that it's too much at once, after a while and not forever.
pub fn patiently<T>(mut ask: impl FnMut() -> Result<T>) -> Result<T> {
    const PAUSE: Duration = Duration::from_secs(if cfg!(test) { 0 } else { 20 });
    for _ in 0..3 {
        match ask() {
            Err(error) if error.code() == "osu-busy" => std::thread::sleep(PAUSE),
            answer => return answer,
        }
    }
    ask()
}

/// Asks osu!'s API. The path is what comes after "/api/v2/".
pub fn api_get(osu: &Endpoints, token: &str, path: &str) -> Result<Value> {
    let answer = from_osu(osu, &format!("api/v2/{path}"), Some(token), "application/json")?.body_mut().read_to_string().map_err(half_an_answer)?;
    serde_json::from_str(&answer).map_err(half_an_answer)
}

/// The same for files, like replays.
pub fn api_get_bytes(osu: &Endpoints, token: &str, path: &str) -> Result<Vec<u8>> {
    const MOST: u64 = 32 << 20;
    from_osu(osu, &format!("api/v2/{path}"), Some(token), "*/*")?.body_mut().with_config().limit(MOST).read_to_vec().map_err(half_an_answer)
}

/// A page of osu!'s website, as HTML. Some things the API doesn't tell.
pub fn page_get(osu: &Endpoints, path: &str) -> Result<String> {
    from_osu(osu, path, None, "text/html")?.body_mut().read_to_string().map_err(half_an_answer)
}

fn who_is(osu: &Endpoints, token: &str) -> Result<Account> {
    let me = api_get(osu, token, "me")?;
    let (Some(id), Some(username)) = (me["id"].as_u64(), me["username"].as_str()) else { return Err(half_an_answer("no player")) };
    let text = |name: &str| me[name].as_str().map(String::from);
    let numbers = &me["statistics"];
    Ok(Account {
        id,
        username: username.into(),
        avatar: text("avatar_url"),
        country: text("country_code"),
        mode: text("playmode"),
        rank: numbers["global_rank"].as_u64(),
        country_rank: numbers["country_rank"].as_u64(),
        pp: numbers["pp"].as_f64(),
    })
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::thread::{sleep, spawn, JoinHandle};

    use super::*;
    use crate::local_http::ask;
    use crate::test_http::mock;

    /// A service that takes the code "good" and the token "refresh1", and an osu! that knows both logins it gives.
    fn servers() -> Endpoints {
        let login = |n: u8| (200, json!({ "access_token": format!("access{n}"), "refresh_token": format!("refresh{n}"), "expires_in": 86_400 }).to_string());
        let site = mock(Box::new(move |method, path, _, body| match (method, path, serde_json::from_str(body).unwrap_or(Value::Null)) {
            ("GET", "/oauth/config", _) => (200, json!({ "client_id": 71003, "callback_url": "http://service/oauth/callback" }).to_string()),
            ("POST", "/oauth/token", with) if with["code"] == "good" => login(1),
            ("POST", "/oauth/refresh", with) if with["refresh_token"] == "refresh1" => login(2),
            _ => (400, json!({ "message": "osu! doesn't know this code." }).to_string()),
        }));
        let osu = mock(Box::new(|method, path, token, _| match (method, path, token) {
            ("GET", "/api/v2/me", "Bearer access1" | "Bearer access2") => {
                let numbers = json!({ "global_rank": 1234, "country_rank": 56, "pp": 7890.5 });
                (200, json!({ "id": 2, "username": "peppy <3", "avatar_url": "https://a.ppy.sh/2", "country_code": "AU", "playmode": "mania", "statistics": numbers }).to_string())
            }
            ("GET", "/api/v2/odd", _) => (200, "<html>".into()),
            ("GET", "/users/2", "") => (200, "<html>".into()),
            ("GET", "/api/v2/busy", _) => (429, String::new()),
            ("GET", "/api/v2/nothing", _) => (404, String::new()),
            _ => (401, String::new()),
        }));
        Endpoints { osu, site }
    }
    fn peppy() -> Account {
        let text = |text: &str| Some(text.to_string());
        Account { id: 2, username: "peppy <3".into(), avatar: text("https://a.ppy.sh/2"), country: text("AU"), mode: text("mania"), rank: Some(1234), country_rank: Some(56), pp: Some(7890.5) }
    }
    fn folder() -> PathBuf {
        std::env::temp_dir().join(format!("osu-mate-login-{}", entry::id()))
    }

    /// Logs in with a browser that asks for these, one after the other ({} is the state). What it saw is given back, too.
    fn log_in(folder: &Path, osu: &Endpoints, asks: &'static [&'static str]) -> (Result<Account>, Vec<(String, String)>) {
        let mut browser: Option<JoinHandle<Vec<(String, String)>>> = None;
        let done = login(folder, osu, &AtomicBool::new(false), |address| {
            let (page, state) = address.split_once("&state=").unwrap();
            assert_eq!(page, format!("{}/oauth/authorize?client_id=71003&redirect_uri=http%3A%2F%2Fservice%2Foauth%2Fcallback&response_type=code&scope=identify%20public", osu.osu));
            let state = state.to_string();
            let (port, digits) = state.split_once('-').unwrap();
            assert!(digits.len() == 48 && digits.bytes().all(|digit| matches!(digit, b'0'..=b'9' | b'a'..=b'f')));
            let port = port.parse().unwrap();
            browser = Some(spawn(move || {
                let see = |path: &&str| {
                    let (first, _, page) = ask(port, &format!("GET {}", path.replace("{}", &state)), &[]);
                    (first, String::from_utf8(page).unwrap())
                };
                asks.iter().map(see).collect()
            }));
            Ok(())
        });
        (done, browser.unwrap().join().unwrap())
    }

    #[test]
    fn in_and_out() {
        let (osu, folder) = (servers(), folder());
        let (done, saw) = log_in(&folder, &osu, &["/favicon.ico", "/callback?state=1-old&code=good", "/callback?code=good&state={}"]);
        assert_eq!((done.unwrap(), account(&folder)), (peppy(), Some(peppy())));
        for ((status, page), (its, says)) in saw.iter().zip([("404 Not Found", "Nothing here"), ("400 Bad Request", "an earlier try"), ("200 OK", "Hi peppy &lt;3! You")]) {
            assert!(status == its && page.contains(says) && !page.contains("{t"), "{status} {page}");
        }

        let token = || with_token(&folder, &osu, |token| Ok(token.to_string()));
        let run_out = || {
            let mut login = Login::read(&folder).unwrap();
            login.tokens.expires_at = 0;
            login.keep(&folder).unwrap();
        };
        assert_eq!(token().unwrap(), "access1");
        run_out();
        assert_eq!((token().unwrap(), refresh_account(&folder, &osu).unwrap()), ("access2".into(), peppy()));
        // there's only one new one to be had
        run_out();
        assert_eq!((token().unwrap_err().code(), account(&folder), token().unwrap_err().code()), ("osu-logged-out", None, "osu-logged-out"));

        log_in(&folder, &osu, &["/callback?code=good&state={}"]).0.unwrap();
        assert!(with_token(&folder, &osu, |_| Err::<(), _>(Error::known("osu-busy", "x"))).is_err() && account(&folder).is_some());
        assert!(with_token(&folder, &osu, |_| Err::<(), _>(ran_out())).is_err() && account(&folder).is_none());
        log_in(&folder, &osu, &["/callback?code=good&state={}"]).0.unwrap();
        logout(&folder, &osu).unwrap();
        logout(&folder, &osu).unwrap();
        assert!(account(&folder).is_none());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn not_in() {
        let (osu, folder) = (servers(), folder());
        let (done, saw) = log_in(&folder, &osu, &["/callback?state={}&error=access_denied"]);
        assert!(done.unwrap_err().code() == "login-cancelled" && saw[0].1.contains("Not logged in"));
        let (done, saw) = log_in(&folder, &osu, &["/callback?state={}&code=made+up"]);
        assert!(done.unwrap_err().code() == "login-failed" && saw[0].1.contains("osu! doesn't know this code."));

        let cancel = Arc::new(AtomicBool::new(false));
        let later = cancel.clone();
        spawn(move || {
            sleep(Duration::from_millis(200));
            later.store(true, Ordering::Relaxed);
        });
        assert_eq!(login(&folder, &osu, &cancel, |_| Ok(())).unwrap_err().code(), "login-cancelled");
        let nowhere = Endpoints { site: String::new(), ..osu };
        assert_eq!(login(&folder, &nowhere, &cancel, |_| Ok(())).unwrap_err().code(), "oauth-config");
        assert!(account(&folder).is_none());
    }

    #[test]
    fn what_osu_says() {
        let osu = servers();
        assert_eq!(["odd", "busy", "nothing", "else"].map(|path| api_get(&osu, "x", path).unwrap_err().code()), ["osu-unreachable", "osu-busy", "osu-not-found", "osu-logged-out"]);
        assert_eq!((page_get(&osu, "users/2").unwrap(), api_get_bytes(&osu, "x", "odd").unwrap()), ("<html>".into(), b"<html>".to_vec()));
        let mut asked = 0;
        let mut third_time = |good: &str| patiently(|| {
            asked += 1;
            if asked % 3 == 0 { Ok(asked) } else { api_get(&osu, "x", good).map(|_| 0) }
        });
        assert_eq!((third_time("busy").unwrap(), third_time("nothing").unwrap_err().code()), (3, "osu-not-found"));
        assert_eq!(patiently(|| api_get(&osu, "x", "busy")).unwrap_err().code(), "osu-busy");
        let error = no_answer("x", "osu!", "https://osu.ppy.sh", &ureq::Error::HostNotFound);
        assert!(error.to_string().starts_with("osu! didn't answer"), "{error}");
        let offline = Endpoints { osu: "https://no-such-host.invalid".into(), ..osu };
        assert!(api_get(&offline, "x", "me").unwrap_err().to_string().starts_with("Your network couldn't find no-such-host.invalid."));
    }
}
