//! Shows on a stream which of osu!'s keys are held (docs/OBS.md). tosu can only tell that for osu!'s own two keys,
//! so osu!mate listens to the keyboard. That's on Windows only, and nobody should have to worry about it:
//!
//! - it's off until it's turned on for the stream, and only works while the stream's pages are there
//! - keys that don't play anything in lazer are left out before anything is done with them
//! - it only counts while osu!'s window is in front
//! - nothing is written down. It goes to the pages on this computer
//!
//! A key is known by its place on the keyboard, like in lazer: "Z" is the one left of X, whatever is on it.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;

/// A place on the keyboard: its scan code, and 0x100 for those that have a second key's (like the arrows).
pub type Code = u16;

/// lazer's numbers for keys. Those that follow each other are in one row here, from the number of the first.
#[rustfmt::skip]
const KEYS: [(i64, &[Code]); 5] = [
    (9, &[
        0x15D, // menu
        0x3B, 0x3C, 0x3D, 0x3E, 0x3F, 0x40, 0x41, 0x42, 0x43, 0x44, 0x57, 0x58, // F1 to F12
    ]),
    (45, &[
        0x148, 0x150, 0x14B, 0x14D, // up, down, left, right
        0x1C, 0x01, 0x39, 0x0F, 0x0E, // enter, escape, space, tab, backspace
        0x152, 0x153, 0x149, 0x151, 0x147, 0x14F, // insert, delete, page up and down, home, end
        0x3A, 0x46, // caps lock, scroll lock
    ]),
    (67, &[
        0x52, 0x4F, 0x50, 0x51, 0x4B, 0x4C, 0x4D, 0x47, 0x48, 0x49, // the number pad's 0 to 9
        0x135, 0x37, 0x4A, 0x4E, 0x53, 0x11C, // and its / * - + . and enter
    ]),
    (83, &[
        0x1E, 0x30, 0x2E, 0x20, 0x12, 0x21, 0x22, 0x23, 0x17, 0x24, 0x25, 0x26, 0x32, // A to M
        0x31, 0x18, 0x19, 0x10, 0x13, 0x1F, 0x14, 0x16, 0x2F, 0x11, 0x2D, 0x15, 0x2C, // N to Z
        0x0B, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, // 0 to 9
        0x29, 0x0C, 0x0D, 0x1A, 0x1B, 0x27, 0x28, 0x33, 0x34, 0x35, 0x2B, 0x56, // ` - = [ ] ; ' , . / \ and the one next to shift
    ]),
    (SIDES, &[0x2A, 0x36, 0x1D, 0x11D, 0x38, 0x138, 0x15B, 0x15C]), // shift, control, alt and Windows, left and right
];
const SIDES: i64 = 263;

/// Where a key can be. Nowhere, if it's a mouse button or something else that isn't on a keyboard.
fn places(key: i64) -> Vec<Code> {
    let place = |key: i64| KEYS.iter().find_map(|(first, codes)| codes.get(usize::try_from(key - first).ok()?).copied());
    match key {
        // shift, control, alt and Windows on either side
        1 | 3 | 5 | 7 => (SIDES + key - 1..=SIDES + key).filter_map(place).collect(),
        _ => place(key).into_iter().collect(),
    }
}

/// lazer's keys (as `lazer.keyBindings` has them: for "mania/4" and so on a list with the keys of each column, or of
/// whatever else they do) with their places.
pub fn keymap(bindings: &Value) -> BTreeMap<String, Vec<Vec<Code>>> {
    let list = |value: &Value| value.as_array().cloned().unwrap_or_default();
    let of_one = |keys: &Value| list(keys).iter().filter_map(Value::as_i64).flat_map(places).collect();
    let modes = bindings.as_object().into_iter().flatten().filter(|(_, all)| all.is_array());
    modes.map(|(mode, all)| (mode.clone(), list(all).iter().map(of_one).collect())).collect()
}

#[cfg(windows)]
pub use listener::{name_of, start, stop};

/// What's on a key, if that's known.
#[cfg(not(windows))]
pub fn name_of(_: Code) -> String {
    String::new()
}
#[cfg(not(windows))]
pub fn start(_: BTreeSet<Code>, _: impl FnMut(&BTreeSet<Code>, &BTreeMap<Code, u64>) + Send + 'static) -> bool {
    false
}
#[cfg(not(windows))]
pub fn stop() {}

/// Which keys are held, and how often each was hit.
#[derive(Default)]
#[cfg_attr(not(windows), allow(dead_code))]
struct Held {
    down: BTreeSet<Code>,
    count: BTreeMap<Code, u64>,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl Held {
    /// Whether that changed something. A key that's held is told again and again.
    fn hear(&mut self, key: Code, hit: bool, in_osu: bool) -> bool {
        if !hit {
            return self.down.remove(&key);
        }
        let new = in_osu && self.down.insert(key);
        if new {
            *self.count.entry(key).or_default() += 1;
        }
        new
    }
}

/// Windows calls `on_key` for every key, on the thread that asked for it, and waits for it. So all it does is to pass
/// it on to another thread.
#[cfg(windows)]
mod listener {
    use std::ptr::{null, null_mut};
    use std::sync::mpsc::{channel, Sender};
    use std::sync::{Mutex, MutexGuard};
    use std::thread;

    use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetKeyNameTextW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx, HC_ACTION, KBDLLHOOKSTRUCT, LLKHF_EXTENDED, LLKHF_UP, MSG, WH_KEYBOARD_LL, WM_QUIT,
    };

    use super::*;

    enum News {
        /// a key was hit or let go while this process was in front
        Key { key: Code, hit: bool, process: u32 },
        /// others are listened to from now on
        Keys(BTreeSet<Code>),
    }

    struct Listener {
        keys: BTreeSet<Code>,
        tell: Sender<News>,
        thread: u32,
    }

    static LISTENER: Mutex<Option<Listener>> = Mutex::new(None);

    fn listener() -> MutexGuard<'static, Option<Listener>> {
        LISTENER.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Listens to these keys, and no longer to the ones before. `show` is told what's held whenever that changes, if
    /// it wasn't listening yet. Whether it works.
    pub fn start(keys: BTreeSet<Code>, mut show: impl FnMut(&BTreeSet<Code>, &BTreeMap<Code, u64>) + Send + 'static) -> bool {
        if let Some(listener) = listener().as_mut() {
            listener.keys.clone_from(&keys);
            return listener.tell.send(News::Keys(keys)).is_ok();
        }
        let (tell, news) = channel();
        let (say, works) = channel();
        thread::spawn(move || {
            // SAFETY: `on_key` is what such a hook has to be, and it's gone before the thread is
            unsafe {
                let hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_key), GetModuleHandleW(null()), 0);
                if !hook.is_null() {
                    *listener() = Some(Listener { keys, tell, thread: GetCurrentThreadId() });
                }
                let _ = say.send(!hook.is_null());
                if hook.is_null() {
                    return;
                }
                // it's called in here, until `stop` says to quit
                let mut message: MSG = std::mem::zeroed();
                while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {}
                UnhookWindowsHookEx(hook);
            }
        });
        if !works.recv().unwrap_or(false) {
            return false;
        }
        thread::spawn(move || {
            let mut held = Held::default();
            let mut front = (0, false);
            while let Ok(first) = news.recv() {
                let mut changed = false;
                for news in std::iter::once(first).chain(news.try_iter()) {
                    changed |= match news {
                        News::Key { key, hit, process } => {
                            if front.0 != process {
                                front = (process, is_osu(process));
                            }
                            held.hear(key, hit, front.1)
                        }
                        News::Keys(keys) => {
                            held.down.retain(|key| keys.contains(key));
                            true
                        }
                    };
                }
                if changed {
                    show(&held.down, &held.count);
                }
            }
        });
        true
    }

    pub fn stop() {
        // with it goes what the other thread waits for
        if let Some(listener) = listener().take() {
            // SAFETY: only a message
            unsafe { PostThreadMessageW(listener.thread, WM_QUIT, 0, 0) };
        }
    }

    fn is_osu(process: u32) -> bool {
        crate::launch::program(process).is_some_and(|program| program.file_name().is_some_and(|name| name.eq_ignore_ascii_case("osu!.exe")))
    }

    unsafe extern "system" fn on_key(code: i32, message: WPARAM, about: LPARAM) -> LRESULT {
        if code == HC_ACTION as i32 {
            // SAFETY: that's what it is for this kind of hook
            let about = unsafe { &*(about as *const KBDLLHOOKSTRUCT) };
            let key = (about.scanCode & 0xFF) as Code | if about.flags & LLKHF_EXTENDED != 0 { 0x100 } else { 0 };
            if let Some(listener) = listener().as_ref().filter(|listener| listener.keys.contains(&key)) {
                let mut process = 0;
                // SAFETY: it's fine if no window is in front
                unsafe { GetWindowThreadProcessId(GetForegroundWindow(), &mut process) };
                let _ = listener.tell.send(News::Key { key, hit: about.flags & LLKHF_UP == 0, process });
            }
        }
        // SAFETY: as it came
        unsafe { CallNextHookEx(null_mut(), code, message, about) }
    }

    /// What's on a key of this keyboard ("Y" where others have "Z"), or nothing.
    pub fn name_of(key: Code) -> String {
        let mut name = [0; 64];
        // the code and that it's a second one are bits 16 to 24
        // SAFETY: the buffer is as long as said
        let length = unsafe { GetKeyNameTextW(i32::from(key) << 16, name.as_mut_ptr(), name.len() as i32) };
        String::from_utf16_lossy(&name[..length.max(0) as usize])
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn where_keys_are() {
        // F1, F12, left, space, 9 and enter on the number pad, D, Z, 0, 9, the one next to shift, right alt
        let known = [(10, 0x3B), (21, 0x58), (47, 0x14B), (51, 0x39), (76, 0x49), (82, 0x11C), (86, 0x20), (108, 0x2C), (109, 0x0B), (118, 0x0A), (130, 0x56), (268, 0x138)];
        for (key, code) in known {
            assert_eq!(places(key), [code], "{key}");
        }
        assert_eq!([places(1), places(3), places(7)], [[0x2A, 0x36], [0x1D, 0x11D], [0x15B, 0x15C]]);
        assert!([0, 2, 8, 22, 44, 62, 131, 132, 271, -5].into_iter().all(|key| places(key).is_empty()));
    }

    #[test]
    fn lazers_bindings() {
        let map = keymap(&json!({ "mania/4": [[86], [88], [92], [93]], "osu/0": [[108, 132], [134]], "odd": 5 }));
        let of = |name: &str, keys: &[&[Code]]| (name.to_string(), keys.iter().map(|keys| keys.to_vec()).collect());
        assert_eq!(map, BTreeMap::from([of("mania/4", &[&[0x20], &[0x21], &[0x24], &[0x25]]), of("osu/0", &[&[0x2C], &[]])]));
        assert!(keymap(&Value::Null).is_empty());
    }

    #[test]
    fn what_is_held() {
        let mut held = Held::default();
        let heard = [(1, true, true), (1, true, true), (2, true, false), (1, false, false), (1, true, true), (2, false, true)].map(|(key, hit, in_osu)| held.hear(key, hit, in_osu));
        assert_eq!(heard, [true, false, false, true, true, false]);
        assert_eq!((held.down, held.count), (BTreeSet::from([1]), BTreeMap::from([(1, 2)])));
    }
}
