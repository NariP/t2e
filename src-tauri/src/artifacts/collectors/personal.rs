use super::{endpoint, response, search, HttpAction};
use chrono::Duration;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::time::{Duration as StdDuration, Instant};
use url::Url;

const PROFILE_BUDGET: StdDuration = StdDuration::from_secs(15);
const PROFILE_TIMEOUT: &str = "User profile lookup budget exhausted";

fn field<'a>(row: &'a Value, k: &str) -> &'a str {
    row[k].as_str().unwrap_or("")
}
fn channel(row: &Value) -> &str {
    field(&row["channel"], "id")
}
fn valid_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric())
}
fn is_user_id(s: &str) -> bool {
    s.len() >= 8
        && s.starts_with(['U', 'W'])
        && s.bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}
fn readable_name(s: &str) -> Option<&str> {
    let s = s.trim();
    (!s.is_empty() && s.len() < 120 && !s.contains(char::is_control) && !is_user_id(s)).then_some(s)
}
fn profile_name(user: &Value) -> String {
    [
        &user["profile"]["display_name"],
        &user["profile"]["real_name"],
        &user["real_name"],
        &user["name"],
    ]
    .into_iter()
    .filter_map(Value::as_str)
    .find_map(readable_name)
    .unwrap_or_default()
    .to_owned()
}
fn mention(part: &str) -> Option<(&str, &str, &str)> {
    let (prefix, token) = part.strip_suffix('>')?.rsplit_once("<@")?;
    let (id, label) = token.split_once('|').unwrap_or((token, ""));
    (is_user_id(id) && !label.contains('<')).then_some((prefix, id, label))
}
fn mentioned_users(text: &str) -> Vec<String> {
    text.split_inclusive('>')
        .filter_map(mention)
        .map(|(_, id, _)| id.to_owned())
        .collect()
}
fn replace_mentions(text: &str, names: &HashMap<String, String>) -> String {
    let mut out = String::with_capacity(text.len());
    for part in text.split_inclusive('>') {
        if let Some((prefix, id, label)) = mention(part) {
            if let Some(name) = names
                .get(id)
                .and_then(|n| readable_name(n))
                .or_else(|| readable_name(label))
            {
                out.push_str(prefix);
                out.push('@');
                out.push_str(name);
                continue;
            }
        }
        out.push_str(part);
    }
    out
}
fn user_info(
    plan: &HttpAction,
    id: &str,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let mut call = plan.clone();
    call.method = "GET";
    call.url = endpoint(&plan.url, "/api/users.info")?;
    call.url.query_pairs_mut().append_pair("user", id);
    response(&call, send)
}
fn apply_names(rows: &mut [Value], names: &HashMap<String, String>) {
    for row in rows {
        let sender = names
            .get(field(row, "user"))
            .and_then(|n| readable_name(n))
            .or_else(|| readable_name(field(row, "username")))
            .or_else(|| readable_name(field(&row["bot_profile"], "name")));
        if let Some(name) = sender {
            row["senderName"] = name.into();
        }
        if let Some(text) = row["text"].as_str().filter(|s| s.contains("<@")) {
            row["text"] = replace_mentions(text, names).into();
        }
    }
}
pub(super) fn enrich_rows(
    plan: &HttpAction,
    rows: &mut [Value],
    seed: HashMap<String, String>,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) {
    let mut names = seed;
    let start = Instant::now();
    'lookup: for row in rows.iter() {
        let sender = std::iter::once(field(row, "user").to_owned());
        for id in sender.chain(mentioned_users(field(row, "text"))) {
            if names.len() >= 40 || start.elapsed() >= PROFILE_BUDGET {
                break 'lookup;
            }
            if !is_user_id(&id) || names.contains_key(&id) {
                continue;
            }
            let name = match user_info(plan, &id, send) {
                Ok(profile) => profile_name(&profile["user"]),
                Err(err) if err.contains("missing_scope") || err == PROFILE_TIMEOUT => {
                    break 'lookup
                }
                Err(_) => String::new(),
            };
            names.insert(id, name);
        }
    }
    apply_names(rows, &names);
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
fn names(profile: &Value, rule: &super::super::NameRule) -> Vec<String> {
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
        let suffix = &rule.suffix;
        let matches = name.chars().all(|c| (rule.first..=rule.last).contains(&c));
        let mut forms = vec![if matches {
            format!("{name}{suffix}")
        } else {
            name.into()
        }];
        if matches && name.chars().count() == rule.omit_first_at {
            forms.push(format!(
                "{}{suffix}",
                name.chars().skip(1).collect::<String>()
            ));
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
    rule: &super::super::NameRule,
    plan: &HttpAction,
    now: chrono::DateTime<chrono::Utc>,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let mut call = plan.clone();
    call.method = "POST";
    call.url = endpoint(&plan.url, "/api/auth.test")?;
    let identity = response(&call, send)?;
    let user = field(&identity, "user_id");
    if !valid_id(user) {
        return Err("Invalid messaging user ID".into());
    }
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
        result.direct(search(plan, &q, send)?);
    }
    let started = Instant::now();
    let profile = user_info(plan, user, send);
    let remaining = PROFILE_BUDGET.saturating_sub(started.elapsed());
    let mut partial = profile.is_err();
    let missing_scope = profile
        .as_ref()
        .is_err_and(|err| err.contains("missing_scope"));
    let self_name = match profile {
        Ok(profile) => {
            for n in names(&profile["user"], rule) {
                match search(plan, &format!("\"{n}\" -from:me after:{date}"), send) {
                    Ok(rows) => result.direct(rows),
                    Err(_) => partial = true,
                }
            }
            profile_name(&profile["user"])
        }
        Err(_) => String::new(),
    };
    let seed = HashMap::from([(user.to_owned(), self_name)]);
    let week = (now - Duration::days(7)).format("%Y-%m-%d");
    let mut replies = Vec::new();
    match search(plan, &format!("from:me after:{week}"), send) {
        Ok(posts) => {
            let mut channels = Vec::new();
            let mut mine = BTreeSet::new();
            for row in &posts {
                let id = channel(row);
                let ts = field(row, "ts");
                if field(row, "user") != user || !valid_id(id) || seconds(ts).is_none() {
                    continue;
                }
                let root = parent(row);
                let dm = id.starts_with('D') || row["channel"]["is_im"] == true;
                if dm || root != ts {
                    replies.push(json!({"channel":id,"root":root,"ts":ts}));
                }
                if dm {
                    continue;
                }
                mine.insert((id.to_owned(), root));
                if channels.len() < 6 && !channels.contains(&id) {
                    channels.push(id);
                }
            }
            for id in channels {
                match search(plan, &format!("in:<#{id}> -from:me after:{date}"), send) {
                    Ok(rows) => result.recent(id, rows, &mine),
                    Err(_) => partial = true,
                }
            }
        }
        Err(_) => partial = true,
    }
    if missing_scope || remaining.is_zero() {
        apply_names(&mut result.rows, &seed);
    } else {
        let deadline = Instant::now() + remaining;
        enrich_rows(plan, &mut result.rows, seed, &mut |request| {
            if Instant::now() >= deadline {
                return Err(PROFILE_TIMEOUT.into());
            }
            send(request)
        });
    }
    Ok(json!({"messages":result.rows,"partialSearch":partial,"ownReplies":replies}))
}
