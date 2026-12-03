//! Local online-feature consent. osu!mate makes requests directly to osu! and public beatmap
//! mirrors; this module contains no Fumen server checks, identifiers, or reporting.

use std::sync::atomic::{AtomicBool, Ordering};

use crate::error::{Error, Result};

static ON: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Block {
    pub scope: String,
    pub message: String,
}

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

pub fn set_block(_block: Option<Block>) {}

pub fn noted(_data_dir: &std::path::Path) -> Option<Block> {
    None
}

pub fn check(_data_dir: &std::path::Path, _site: &str, _machine: bool) -> Result<Option<Block>> {
    Ok(None)
}

pub fn forget_machine(_site: String) {}

pub fn is_official() -> bool {
    true
}

/// Kept as a pass-through for disabled cloud modules; it never adds Fumen headers.
pub fn signed<B>(req: ureq::RequestBuilder<B>, _method: &str, _path: &str) -> ureq::RequestBuilder<B> {
    req
}
