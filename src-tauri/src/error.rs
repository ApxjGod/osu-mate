//! What can go wrong, as the window hears of it: `{ code, message }`. It acts on the codes it knows and
//! shows the message for the rest.

use serde::ser::{Serialize, Serializer};

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// one of osu!mate's own, with its code
    #[error("{1}")]
    Known(&'static str, String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Db(#[from] rusqlite::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Tauri(#[from] tauri::Error),
}

impl Error {
    pub fn known(code: &'static str, message: impl Into<String>) -> Self {
        Self::Known(code, message.into())
    }
    pub fn code(&self) -> &'static str {
        match self {
            Self::Known(code, _) => code,
            Self::Db(_) => "database",
            Self::Io(_) => "io",
            Self::Json(_) => "json",
            Self::Tauri(_) => "tauri",
        }
    }
}

impl Serialize for Error {
    fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        to.collect_map([("code", self.code().to_string()), ("message", self.to_string())])
    }
}

#[cfg(test)]
mod tests {
    use super::Error;

    #[test]
    fn the_window_gets_a_code_and_words() {
        let told = |error: Error| serde_json::to_value(error).unwrap();
        assert_eq!(told(Error::known("busy", "Not now")), serde_json::json!({ "code": "busy", "message": "Not now" }));
        assert_eq!(told(rusqlite::Error::InvalidQuery.into())["code"], "database");
    }
}
