//! Keeps logins on Windows so that only the same Windows user can read them: a copy of the folder is
//! worth nothing to anyone else. Other systems have no such thing for every desktop, there they're
//! kept as they are.

use std::io;

const SEAL: &[u8] = b"osu-mate-sealed-1\n";
/// How a sealed file's first line ends. Before 1.8 it began with another name.
const SEALED: &[u8] = b"-sealed-1";

pub fn seal(secret: &[u8]) -> io::Result<Vec<u8>> {
    let mut file = SEAL.to_vec();
    file.extend(system::lock(secret)?);
    Ok(file)
}

/// What's in a file, and if it was sealed: the first versions didn't. None if it isn't this user's.
pub fn open(file: &[u8]) -> Option<(Vec<u8>, bool)> {
    let line = file.iter().take(40).position(|byte| *byte == b'\n').map(|end| file.split_at(end));
    let Some((_, locked)) = line.filter(|(name, _)| name.ends_with(SEALED)) else { return Some((file.to_vec(), false)) };
    system::unlock(&locked[1..]).map(|secret| (secret, true)).ok()
}

#[cfg(windows)]
mod system {
    use std::io;
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN as NO_QUESTIONS, CRYPT_INTEGER_BLOB as Blob};

    /// Windows' two functions are alike: something in, something out that has to be freed.
    fn ask(data: &[u8], windows: impl FnOnce(&Blob, &mut Blob) -> i32) -> io::Result<Vec<u8>> {
        let given = Blob { cbData: data.len() as u32, pbData: data.as_ptr().cast_mut() };
        let mut got = Blob { cbData: 0, pbData: null_mut() };
        if windows(&given, &mut got) == 0 || got.pbData.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: it worked, so there are that many bytes, and they're ours to free
        unsafe {
            let bytes = std::slice::from_raw_parts(got.pbData, got.cbData as usize).to_vec();
            LocalFree(got.pbData.cast());
            Ok(bytes)
        }
    }

    pub fn lock(secret: &[u8]) -> io::Result<Vec<u8>> {
        // SAFETY: both blobs live for as long as the call; the rest may be null
        ask(secret, |given, got| unsafe { CryptProtectData(given, null(), null(), null(), null(), NO_QUESTIONS, got) })
    }
    pub fn unlock(locked: &[u8]) -> io::Result<Vec<u8>> {
        // SAFETY: as above
        ask(locked, |given, got| unsafe { CryptUnprotectData(given, null_mut(), null(), null(), null(), NO_QUESTIONS, got) })
    }
}

#[cfg(not(windows))]
mod system {
    pub fn lock(secret: &[u8]) -> std::io::Result<Vec<u8>> {
        Ok(secret.to_vec())
    }
    pub use lock as unlock;
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &[u8] = b"{\"access_token\":\"abcdef\"}";

    #[test]
    fn a_login_is_sealed_and_opened() {
        let file = seal(TOKEN).unwrap();
        assert_eq!(open(&file), Some((TOKEN.to_vec(), true)));
        assert_eq!(cfg!(windows), !file.windows(6).any(|part| part == b"abcdef"), "it can't be read in the file");
    }

    #[test]
    fn older_files_still_open() {
        assert_eq!(open(TOKEN), Some((TOKEN.to_vec(), false)));
        let sealed = [&b"before-sealed-1\n"[..], &system::lock(TOKEN).unwrap()].concat();
        assert_eq!(open(&sealed), Some((TOKEN.to_vec(), true)));
    }

    #[test]
    #[cfg(windows)]
    fn a_broken_one_does_not() {
        assert_eq!(open(&[SEAL, b"nonsense"].concat()), None);
    }
}
