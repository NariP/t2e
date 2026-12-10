use super::{endpoint, response, slack_search, HttpAction, Provider};
use chrono::{Duration, Utc};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use url::Url;

fn field<'a>(row: &'a Value, k: &str) -> &'a str {
    row[k].as_str().unwrap_or("")
}
fn channel(row: &Value) -> &str {
    field(&row["channel"], "id")
}
fn valid_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric())
}
fn seconds(s: &str) -> Option<i64> {
    let (n, f) = s.split_once('.')?;
    if n.len() > 12 || f.is_empty() || f.len() > 12 || !f.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    n.parse().ok()
}
fn parent(row: &Value) -> String {
    if let Some(ts) = row["thread_ts"].as_str().filter(|s| seconds(s).is_some()) {
        return ts.into();
    }
    Url::parse(field(row, "permalink"))
        .ok()
        .and_then(|url| {
            url.query_pairs()
                .find(|(k, v)| k == "thread_ts" && seconds(v).is_some())
                .map(|(_, v)| v.into_owned())
        })
        .unwrap_or_else(|| field(row, "ts").into())
}
fn names(profile: &Value) -> Vec<String> {
    let mut terms = Vec::new();
    for raw in [
        &profile["profile"]["display_name"],
        &profile["profile"]["real_name"],
        &profile["real_name"],
    ] {
        let Some(name) = raw
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() < 120 && !s.contains(['"', '\n', '\r']))
        else {
            continue;
        };
        let korean = name.chars().all(|c| ('가'..='힣').contains(&c));
        let mut forms = vec![if korean {
            format!("{name}님")
        } else {
            name.into()
        }];
        if korean && name.chars().count() == 3 {
            forms.push(format!("{}님", name.chars().skip(1).collect::<String>()));
        }
        for n in forms {
            if !terms.contains(&n) && terms.len() < 3 {
                terms.push(n);
            }
        }
    }
    terms
}
struct Feed<'a> {
    user: &'a str,
    since: i64,
    seen: BTreeSet<(String, String)>,
    rows: Vec<Value>,
}
impl Feed<'_> {
    fn accept(&mut self, row: &Value) -> bool {
        let ts = field(row, "ts");
        let ch = channel(row);
        let sender = field(row, "user");
        valid_id(ch)
            && !sender.is_empty()
            && sender != self.user
            && seconds(ts).is_some_and(|v| v >= self.since)
            && self.seen.insert((ch.into(), ts.into()))
    }
    fn push(&mut self, mut row: Value) {
        row["thread_ts"] = parent(&row).into();
        row["important"] = true.into();
        self.rows.push(row);
    }
    fn direct(&mut self, rows: Vec<Value>) {
        for row in rows {
            if self.accept(&row) {
                self.push(row);
            }
        }
    }
    fn recent(&mut self, ch: &str, rows: Vec<Value>, mine: &BTreeSet<(String, String)>) {
        let mut talks = BTreeMap::<String, Vec<Value>>::new();
        for row in rows {
            if channel(&row) != ch || !self.accept(&row) {
                continue;
            }
            let ts = parent(&row);
            if mine.contains(&(ch.into(), ts.clone())) {
                self.push(row);
            } else {
                talks.entry(ts).or_default().push(row);
            }
        }
        for (thread, mut items) in talks {
            items.sort_by(|a, b| field(a, "ts").cmp(field(b, "ts")));
            let body = items
                .iter()
                .map(|r| format!("<@{}> {}", field(r, "user"), field(r, "text")))
                .collect::<Vec<_>>()
                .join("\n");
            let mut row = items.pop().expect("nonempty grouped discussion");
            row["thread_ts"] = thread.into();
            row["discussion"] = true.into();
            row["text"] = body.into();
            self.rows.push(row);
        }
    }
}
pub(super) fn collect(
    plan: &HttpAction,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let mut call = plan.clone();
    call.method = "POST";
    call.url = endpoint("https://slack.com", "/api/auth.test")?;
    let identity = response(&Provider::Slack, &call, send)?;
    let user = field(&identity, "user_id");
    if !valid_id(user) {
        return Err("Invalid Slack user ID".into());
    }
    let now = Utc::now();
    let recent = now - Duration::days(2);
    let date = recent.format("%Y-%m-%d");
    let mut result = Feed {
        user,
        since: recent.timestamp(),
        rows: vec![],
        seen: BTreeSet::new(),
    };
    for q in [
        format!("<@{user}> after:{date}"),
        format!("to:me after:{date}"),
    ] {
        result.direct(slack_search(plan, &q, send)?);
    }
    call.method = "GET";
    call.url = endpoint("https://slack.com", "/api/users.info")?;
    call.url.query_pairs_mut().append_pair("user", user);
    let mut partial = false;
    match response(&Provider::Slack, &call, send) {
        Ok(profile) => {
            for n in names(&profile["user"]) {
                match slack_search(plan, &format!("\"{n}\" -from:me after:{date}"), send) {
                    Ok(rows) => result.direct(rows),
                    Err(_) => partial = true,
                }
            }
        }
        Err(_) => partial = true,
    }
    let week = (now - Duration::days(7)).format("%Y-%m-%d");
    match slack_search(plan, &format!("from:me after:{week}"), send) {
        Ok(posts) => {
            let mut channels = Vec::new();
            let mut mine = BTreeSet::new();
            for row in &posts {
                let id = channel(row);
                if field(row, "user") != user
                    || !valid_id(id)
                    || id.starts_with('D')
                    || row["channel"]["is_im"] == true
                {
                    continue;
                }
                mine.insert((id.to_owned(), parent(row)));
                if channels.len() < 6 && !channels.contains(&id) {
                    channels.push(id);
                }
            }
            for id in channels {
                match slack_search(plan, &format!("in:<#{id}> -from:me after:{date}"), send) {
                    Ok(rows) => result.recent(id, rows, &mine),
                    Err(_) => partial = true,
                }
            }
        }
        Err(_) => partial = true,
    }
    Ok(json!({"messages":result.rows,"partialSearch":partial}))
}
