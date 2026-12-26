//! What only the profile page shows of a player: their medals, pinned scores and favourites. They go to the page
//! as osu! has them, with pictures and all.

use std::collections::HashMap;

use serde::Serialize;
use serde_json::Value;

use crate::error::{Error, Result};
use crate::osu_auth::{api_get, page_get, Account, Endpoints};
use crate::osu_scores::{list, RULESETS};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Extras {
    cover_url: Option<String>,
    pinned: Vec<Value>,
    /// the latest fifty, and how many there are
    favourites: Vec<Value>,
    favourites_total: u64,
    /// all there are, with "achieved" and maybe "achieved_at"
    achievements: Vec<Value>,
}

pub fn extras(osu: &Endpoints, token: &str, account: &Account, mode: &str) -> Result<Extras> {
    if !RULESETS.contains(&mode) {
        return Err(Error::known("invalid-mode", "That osu! ruleset is not supported."));
    }
    let id = account.id;
    let user = api_get(osu, token, &format!("users/{id}/{mode}"))?;
    // a profile without one of these is better than none
    let some = |path: String| api_get(osu, token, &path).map(|found| list(&found).to_vec()).unwrap_or_default();
    let page = page_get(osu, &format!("users/{id}/{mode}")).unwrap_or_default();
    Ok(Extras {
        cover_url: user["cover"]["url"].as_str().or_else(|| user["cover_url"].as_str()).map(String::from),
        pinned: some(format!("users/{id}/scores/pinned?mode={mode}&limit=10")),
        favourites: some(format!("users/{id}/beatmapsets/favourite?limit=50&offset=0")),
        favourites_total: user["favourite_beatmapset_count"].as_u64().unwrap_or_default(),
        achievements: medals(&page, list(&user["user_achievements"])),
    })
}

/// osu!'s API only has the numbers of the medals someone got. What they're called and look like is on the website,
/// in the page of any player.
fn medals(page: &str, got: &[Value]) -> Vec<Value> {
    let data = page.split("data-initial-data=\"").skip(1).filter(|data| data.starts_with("{&quot;achievements&quot;:"));
    let Some(data) = data.filter_map(|data| data.split('"').next()).next().map(plain) else { return Vec::new() };
    let data: Value = serde_json::from_str(&data).unwrap_or_default();
    let when: HashMap<i64, &Value> = got.iter().filter_map(|medal| Some((medal["achievement_id"].as_i64()?, &medal["achieved_at"]))).collect();
    let mut medals: Vec<Value> = list(&data["achievements"]).iter().filter(|medal| medal["id"].is_i64()).cloned().collect();
    for medal in &mut medals {
        let when = medal["id"].as_i64().and_then(|id| when.get(&id));
        medal["achieved"] = when.is_some().into();
        if let Some(when) = when.filter(|when| !when.is_null()) {
            medal["achieved_at"] = (*when).clone();
        }
    }
    // as the website has them
    let text = |medal: &Value, name: &str| medal[name].as_str().map(String::from);
    medals.sort_by_cached_key(|medal| (text(medal, "grouping"), medal["ordering"].as_i64(), text(medal, "name")));
    medals
}

/// HTML as the text it stands for.
fn plain(html: &str) -> String {
    let signs = [("&quot;", "\""), ("&#039;", "'"), ("&#39;", "'"), ("&lt;", "<"), ("&gt;", ">"), ("&amp;", "&")];
    signs.iter().fold(html.to_string(), |text, (code, sign)| text.replace(code, sign))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::test_http::mock;

    #[test]
    fn all_of_it() {
        let shown = json!({ "achievements": [
            { "id": 2, "name": "Bob's \"&\" <b>", "grouping": "Skill", "ordering": 1 },
            { "id": 3, "name": "A", "grouping": "Skill", "ordering": 1 },
            { "id": 1, "name": "B", "grouping": "Dedication", "ordering": 5 },
        ] });
        let html = shown.to_string().replace('&', "&amp;").replace('"', "&quot;").replace('\'', "&#039;").replace('<', "&lt;");
        let page = format!("<a data-initial-data=\"[]\"><div data-initial-data=\"{html}\" class=\"x\">");
        let osu = mock(Box::new(move |_, address, _, _| match address.split('?').next().unwrap() {
            "/api/v2/users/2/mania" => {
                let got = json!([{ "achievement_id": 2, "achieved_at": "2026-01-01" }, { "achievement_id": 77 }]);
                (200, json!({ "cover": { "url": "c" }, "favourite_beatmapset_count": 3, "user_achievements": got }).to_string())
            }
            "/users/2/mania" => (200, page.clone()),
            "/api/v2/users/2/scores/pinned" => (200, "[1]".into()),
            _ => (500, String::new()),
        }));
        let osu = Endpoints { site: String::new(), osu };
        let me = Account { id: 2, username: "Me".into(), mode: None, avatar: None, country: None, rank: None, country_rank: None, pp: None };
        let extras = serde_json::to_value(extras(&osu, "t", &me, "mania").unwrap()).unwrap();
        assert_eq!([&extras["coverUrl"], &extras["pinned"], &extras["favourites"], &extras["favouritesTotal"]], [&json!("c"), &json!([1]), &json!([]), &json!(3)]);
        let medals: Vec<_> = list(&extras["achievements"]).iter().map(|medal| (medal["name"].as_str().unwrap(), &medal["achieved"], &medal["achieved_at"])).collect();
        assert_eq!(medals, [("B", &json!(false), &Value::Null), ("A", &json!(false), &Value::Null), ("Bob's \"&\" <b>", &json!(true), &json!("2026-01-01"))]);
        assert!(super::medals("<html>", &[]).is_empty());
        assert_eq!(super::extras(&osu, "t", &me, "x").unwrap_err().code(), "invalid-mode");
    }
}
