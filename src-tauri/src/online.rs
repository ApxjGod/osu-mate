//! Local online-feature consent. osu!mate makes requests directly to osu! and public beatmap
//! mirrors; no app-specific service checks or analytics are sent.

use std::sync::atomic::{AtomicBool, Ordering};

use crate::error::{Error, Result};

static ON: AtomicBool = AtomicBool::new(false);

pub fn set(on: bool) {
    ON.store(on, Ordering::SeqCst);
}

pub fn is_on() -> bool {
    cfg!(test) || ON.load(Ordering::SeqCst)
}

pub fn ensure() -> Result<()> {
    if is_on() {
        Ok(())
    } else {
        Err(Error::known("online-off", "Turn on online features in Settings to use this."))
    }
}
