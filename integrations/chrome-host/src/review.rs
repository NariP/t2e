use super::{hash, with_state, Profile, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

#[derive(Serialize, Deserialize)]
pub(super) struct Review {
    grant: String,
    group: String,
    origin: String,
    expires: u64,
    result: Option<(Step, Outcome, u64)>,
}
#[derive(Serialize, Deserialize, Copy, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Step {
    Inspect,
    Scroll,
    Navigate,
    Search,
    Button,
    ChooseFile,
    Publish,
}
#[derive(Serialize, Deserialize, Copy, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Outcome {
    Completed,
    Dispatched,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Submission {
    grant: String,
    step: Step,
    state: Outcome,
}
pub(super) fn offer(
    root: &Path,
    digest: &str,
    grant: &str,
    group: &str,
    origin: &str,
    now: u64,
) -> Result<()> {
    with_state(root, |s| {
        let p = s
            .profiles
            .iter_mut()
            .find(|p| !p.paused && p.digest == digest)
            .ok_or("Profile disconnected")?;
        p.reviews.retain(|r| r.expires > now);
        if p.reviews.len() >= 64 {
            p.reviews.remove(0);
        }
        p.reviews.push(Review {
            grant: hash(grant),
            group: group.into(),
            origin: origin.into(),
            expires: now + 600,
            result: None,
        });
        Ok(((), true))
    })
}
pub(super) fn submit(p: &mut Profile, request: &Value, now: u64) -> Result<(Value, bool)> {
    if p.paused {
        return Err("Profile paused".into());
    }
    let fields = request
        .as_object()
        .ok_or("Invalid receipt")?
        .iter()
        .filter(|(k, _)| !["action", "token", "protocol"].contains(&k.as_str()))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let data: Submission =
        serde_json::from_value(Value::Object(fields)).map_err(|_| "Invalid receipt")?;
    if (data.step == Step::Publish) != (data.state == Outcome::Dispatched) {
        return Err("Invalid step outcome".into());
    }
    let r = p
        .reviews
        .iter_mut()
        .find(|r| r.grant == hash(&data.grant) && r.expires > now && r.result.is_none())
        .ok_or("This review grant has expired or was used")?;
    r.result = Some((data.step, data.state, now));
    r.expires = now + 86400;
    Ok((json!({"ok":true}), true))
}
pub fn receipts(root: &Path, org: &str, group: &str, now: u64) -> Result<Vec<Value>> {
    with_state(root, |s| {
        let mut entries=s.profiles.iter().filter(|p|!p.paused&&p.organization==org).flat_map(|p|p.reviews.iter()).filter(|r|r.group==group&&r.expires>now).filter_map(|r|r.result.map(|(step,state,at)|json!({"origin":r.origin,"step":step,"state":state,"at":at}))).collect::<Vec<_>>();
        entries.sort_by_key(|r| std::cmp::Reverse(r["at"].as_u64()));
        entries.truncate(12);
        Ok((entries, false))
    })
}
