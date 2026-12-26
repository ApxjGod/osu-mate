//! What someone is doing in osu!mate, on their Discord profile. Discord listens for that on a pipe of its
//! own; src/lib/discord.ts makes what's to be shown. When osu!mate closes the pipe is gone, and what
//! was shown with it.

use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

/// osu!mate, as Discord knows it (discord.com/developers). Nothing is shown without.
const APP: &str = "1571535832924295269";
/// Discord takes five changes in twenty seconds.
const BETWEEN: Duration = Duration::from_millis(4500);
/// until it's looked again if Discord has been started
const AGAIN: Duration = Duration::from_secs(15);
const LONGEST: usize = 1 << 20;

// the kinds of messages
const HELLO: u32 = 0;
const MESSAGE: u32 = 1;
const CLOSE: u32 = 2;
const PING: u32 = 3;
const PONG: u32 = 4;

static THERE: AtomicBool = AtomicBool::new(false);

pub fn configured() -> bool {
    !APP.is_empty()
}
/// Discord runs, and has been told something.
pub fn connected() -> bool {
    THERE.load(Ordering::Relaxed)
}

/// Shows this from now on, or nothing.
pub fn set(activity: Option<Value>) {
    static TELLER: OnceLock<Mutex<Sender<Option<Value>>>> = OnceLock::new();
    if !configured() {
        return;
    }
    let teller = TELLER.get_or_init(|| {
        let (tell, told) = channel();
        thread::spawn(move || keep_shown(&told));
        Mutex::new(tell)
    });
    teller.lock().unwrap_or_else(PoisonError::into_inner).send(activity).ok();
}

/// Waits until `until` and longer than that for nothing; what's said meanwhile takes the place of
/// `activity`. False if osu!mate is closing.
fn wait(told: &Receiver<Option<Value>>, until: Instant, activity: &mut Option<Value>) -> bool {
    loop {
        match told.recv_timeout(until.saturating_duration_since(Instant::now())) {
            Ok(newer) => *activity = newer,
            Err(RecvTimeoutError::Timeout) => return true,
            Err(RecvTimeoutError::Disconnected) => return false,
        }
    }
}

fn keep_shown(told: &Receiver<Option<Value>>) {
    let mut discord: Option<Discord<Pipe>> = None;
    let mut not_before = Instant::now();
    while let Ok(mut activity) = told.recv() {
        // it's said until Discord has heard it, or until there's nothing to take back
        while wait(told, not_before, &mut activity) && (discord.is_some() || activity.is_some()) {
            if discord.is_none() {
                discord = open().and_then(|pipe| Discord::meet(pipe).ok());
            }
            let heard = discord.as_mut().map(|discord| discord.show(&activity).is_ok());
            not_before = Instant::now() + if heard.is_none() { AGAIN } else { BETWEEN };
            THERE.store(heard == Some(true), Ordering::Relaxed);
            if heard == Some(true) {
                break;
            }
            discord = None;
        }
    }
}

// ── the pipe ──

#[cfg(windows)]
type Pipe = std::fs::File;
#[cfg(unix)]
type Pipe = std::os::unix::net::UnixStream;

#[cfg(windows)]
fn open() -> Option<Pipe> {
    (0..10).find_map(|n| std::fs::File::options().read(true).write(true).open(format!(r"\\.\pipe\discord-ipc-{n}")).ok())
}
/// It's with the temporary files, or in a folder there if Discord came as a Flatpak or a Snap.
#[cfg(unix)]
fn open() -> Option<Pipe> {
    let named = ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"].into_iter().filter_map(std::env::var_os).map(std::path::PathBuf::from);
    let folders = named.chain(["/tmp".into()]).flat_map(|folder| ["", "app/com.discordapp.Discord", "snap.discord", ".flatpak/dev.vencord.Vesktop/xdg-run"].map(|inside| folder.join(inside)));
    let pipe = folders.flat_map(|folder| (0..10).map(move |n| folder.join(format!("discord-ipc-{n}")))).find_map(|path| Pipe::connect(path).ok())?;
    // one that hangs isn't waited for forever
    pipe.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    Some(pipe)
}

/// Discord at the other end. A pipe on Windows does one thing at a time: someone who waited on it for
/// an answer would keep everyone else from writing. So it's all said and heard in turn.
struct Discord<P> {
    pipe: P,
    count: u64,
}

impl<P: Read + Write> Discord<P> {
    fn meet(pipe: P) -> io::Result<Self> {
        let mut discord = Discord { pipe, count: 0 };
        discord.write(HELLO, &json!({ "v": 1, "client_id": APP }))?;
        match discord.read()? {
            (MESSAGE, hello) if hello["evt"] == "READY" => Ok(discord),
            (_, other) => Err(io::Error::other(format!("Discord said {other}"))),
        }
    }

    fn write(&mut self, kind: u32, value: &Value) -> io::Result<()> {
        let text = value.to_string();
        let mut message = [kind, text.len() as u32].map(u32::to_le_bytes).concat();
        message.extend(text.bytes());
        // in one go, or Discord takes it for two
        self.pipe.write_all(&message)
    }
    fn read(&mut self) -> io::Result<(u32, Value)> {
        let mut number = || {
            let mut bytes = [0; 4];
            self.pipe.read_exact(&mut bytes).map(|()| u32::from_le_bytes(bytes))
        };
        let (kind, length) = (number()?, number()? as usize);
        if length > LONGEST {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut text = vec![0; length];
        self.pipe.read_exact(&mut text)?;
        Ok((kind, serde_json::from_slice(&text).unwrap_or_default()))
    }

    /// Says it and waits until Discord has answered.
    fn show(&mut self, activity: &Option<Value>) -> io::Result<()> {
        self.count += 1;
        let number = self.count.to_string();
        let mut about = json!({ "pid": std::process::id() });
        if let Some(activity) = activity {
            about["activity"] = activity.clone();
        }
        self.write(MESSAGE, &json!({ "cmd": "SET_ACTIVITY", "args": about, "nonce": number }))?;
        loop {
            match self.read()? {
                (PING, value) => self.write(PONG, &value)?,
                (CLOSE, why) => {
                    eprintln!("[discord] closed: {why}");
                    return Err(io::ErrorKind::ConnectionAborted.into());
                }
                (_, answer) if answer["nonce"] == number => {
                    if answer["evt"] == "ERROR" {
                        eprintln!("[discord] not shown: {answer}");
                    }
                    return Ok(());
                }
                _ => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Says what it was told to, and keeps what it hears.
    #[derive(Default)]
    struct Fake {
        says: io::Cursor<Vec<u8>>,
        heard: Vec<u8>,
    }
    impl Read for Fake {
        fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
            self.says.read(into)
        }
    }
    impl Write for Fake {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.heard.write(bytes)
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    fn saying(messages: &[(u32, Value)]) -> Fake {
        let mut discord = Discord { pipe: Fake::default(), count: 0 };
        messages.iter().for_each(|(kind, value)| discord.write(*kind, value).unwrap());
        Fake { says: io::Cursor::new(discord.pipe.heard), heard: Vec::new() }
    }

    #[test]
    fn it_greets_answers_pings_and_waits_for_its_own_answer() {
        let ready = (MESSAGE, json!({ "evt": "READY" }));
        let fake = saying(&[ready, (PING, json!(5)), (MESSAGE, json!({ "nonce": "7" })), (MESSAGE, json!({ "nonce": "1" })), (CLOSE, json!({}))]);
        let mut discord = Discord::meet(fake).unwrap();
        discord.show(&Some(json!({ "details": "A map" }))).unwrap();
        assert!(discord.show(&None).is_err(), "it closed");
        let mut heard = Discord { pipe: Fake { says: io::Cursor::new(discord.pipe.heard), heard: Vec::new() }, count: 0 };
        assert_eq!(heard.read().unwrap(), (HELLO, json!({ "v": 1, "client_id": APP })));
        let (kind, shown) = heard.read().unwrap();
        assert_eq!((kind, &shown["args"]["activity"]["details"], &shown["nonce"]), (MESSAGE, &json!("A map"), &json!("1")));
        assert_eq!(heard.read().unwrap(), (PONG, json!(5)));
        assert!(heard.read().unwrap().1["args"].get("activity").is_none());
    }

    #[test]
    fn it_does_not_take_everything() {
        assert!(Discord::meet(saying(&[(CLOSE, json!({ "message": "no" }))])).is_err());
        let long = Fake { says: io::Cursor::new([1u32, LONGEST as u32 + 1].map(u32::to_le_bytes).concat()), heard: Vec::new() };
        assert!(Discord { pipe: long, count: 0 }.read().is_err());
    }

    #[test]
    #[ignore = "shows something in the Discord that runs here"]
    fn the_real_one_hears_it() {
        let mut discord = Discord::meet(open().expect("Discord is open")).unwrap();
        for words in [Some("One"), Some("Two"), None] {
            discord.show(&words.map(|words| json!({ "type": 0, "details": words, "state": "A test of osu!mate" }))).unwrap();
            thread::sleep(Duration::from_millis(1500));
        }
    }
}
