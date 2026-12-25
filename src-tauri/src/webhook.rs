//! Posts to the player's own Discord channel, through a webhook they made there and pasted in. Only
//! to Discord, only what the window hands over, and never a mention.
use std::time::Duration;

use serde::Deserialize;
use serde_json::json;

use crate::error::{Error, Result};

#[derive(Debug, Deserialize)]
pub struct Post {
    pub title: String,
    pub text: String,
    /// a page on osu!'s site
    pub url: Option<String>,
    /// a picture from osu!'s own servers
    pub image: Option<String>,
}

/// The webhook's address when it's one of Discord's (`https://discord.com/api/webhooks/<id>/<token>`).
fn checked(url: &str) -> Result<String> {
    let bad = || Error::known("webhook", "That isn't a Discord webhook address.");
    let rest = ["https://discord.com/api/webhooks/", "https://discordapp.com/api/webhooks/"].iter().find_map(|p| url.trim().strip_prefix(p)).ok_or_else(bad)?;
    let (id, token) = rest.split_once('/').ok_or_else(bad)?;
    let id_ok = (15..=22).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit());
    let token_ok = (40..=100).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if id_ok && token_ok { Ok(format!("https://discord.com/api/webhooks/{id}/{token}")) } else { Err(bad()) }
}

fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn body(p: &Post) -> serde_json::Value {
    let on = |u: &Option<String>, hosts: &[&str]| u.clone().filter(|u| hosts.iter().any(|h| u.starts_with(h)));
    let mut embed = json!({ "title": cut(&p.title, 250), "description": cut(&p.text, 2000), "color": 0xff66aa });
    if let Some(u) = on(&p.url, &["https://osu.ppy.sh/"]) {
        embed["url"] = json!(u);
    }
    if let Some(u) = on(&p.image, &["https://assets.ppy.sh/"]) {
        embed["image"] = json!({ "url": u });
    }
    json!({ "username": "osu!mate", "embeds": [embed], "allowed_mentions": { "parse": [] } })
}

pub fn post(url: &str, p: &Post) -> Result<()> {
    crate::online::ensure()?;
    let url = checked(url)?;
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(15))).http_status_as_error(false).max_redirects(0).build().into();
    // the address is a secret of the player's: it stays out of the message
    let res = agent
        .post(&url)
        .header("Content-Type", "application/json")
        .send(body(p).to_string())
        .map_err(|_| Error::known("webhook", "Couldn't reach Discord."))?;
    match res.status().as_u16() {
        200..=299 => Ok(()),
        401 | 403 | 404 => Err(Error::known("webhook", "Discord doesn't know that webhook any more. Make a new one.")),
        429 => Err(Error::known("webhook", "Discord asked osu!mate to slow down.")),
        s => Err(Error::known("webhook", format!("Discord said {s}."))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_discords_webhooks() {
        let token = "a".repeat(68);
        assert!(checked(&format!(" https://discord.com/api/webhooks/123456789012345678/{token} ")).is_ok());
        for bad in [format!("http://discord.com/api/webhooks/123456789012345678/{token}"), format!("https://evil.example/api/webhooks/123456789012345678/{token}"), format!("https://discord.com/api/webhooks/123456789012345678/{token}/../x"), "https://discord.com/api/webhooks/1/short".into(), String::new()] {
            assert!(checked(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn no_mentions_and_no_foreign_links() {
        let b = body(&Post { title: "@everyone".into(), text: "x".repeat(5000), url: Some("https://evil.example/".into()), image: Some("https://assets.ppy.sh/a.jpg".into()) });
        assert_eq!(b["allowed_mentions"]["parse"], json!([]));
        assert!(b["embeds"][0]["url"].is_null());
        assert_eq!(b["embeds"][0]["image"]["url"], "https://assets.ppy.sh/a.jpg");
        assert_eq!(b["embeds"][0]["description"].as_str().unwrap().len(), 2000);
    }
}
