use super::{with_state, Profile, Result, State};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path};

#[derive(Default, Deserialize, Serialize)]
pub(super) struct Preferences {
    default: Option<Choice>,
    organizations: BTreeMap<String, String>,
    notified: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Choice {
    org: String,
    profile_id: String,
}

pub fn link_settings(root: &Path) -> Result<Value> {
    with_state(root, |s| {
        let profiles: Vec<_> = s
            .profiles
            .iter()
            .map(|p| json!({"org":p.organization,"profileId":p.profile,"paused":p.paused}))
            .collect();
        Ok((
            json!({"profiles":profiles,"defaultProfile":s.links.default,"organizations":s.links.organizations}),
            false,
        ))
    })
}

pub fn set_link_default(root: &Path, scope: &str, org: &str, profile: &str) -> Result<()> {
    with_state(root, |s| {
        select(s, Some(org), Some(profile))?;
        match scope {
            "global" => {
                s.links.default = Some(Choice {
                    org: org.into(),
                    profile_id: profile.into(),
                })
            }
            "organization" => {
                s.links.organizations.insert(org.into(), profile.into());
            }
            _ => return Err("Choose global or organization".into()),
        }
        Ok(((), true))
    })
}

fn select<'a>(s: &'a State, org: Option<&str>, profile: Option<&str>) -> Result<&'a Profile> {
    let (org, profile) = match org {
        Some(org) => (
            org,
            profile.or_else(|| s.links.organizations.get(org).map(String::as_str)),
        ),
        None => match &s.links.default {
            Some(choice) => (choice.org.as_str(), Some(choice.profile_id.as_str())),
            None => {
                return s.profiles.iter().find(|p| !p.paused).ok_or_else(|| {
                    if s.profiles.is_empty() {
                        "Pair a Chrome profile in this organization first".into()
                    } else {
                        "Selected Chrome profile is paused".into()
                    }
                })
            }
        },
    };
    let mut matches = s
        .profiles
        .iter()
        .filter(|p| p.organization == org && profile.is_none_or(|id| p.profile == id));
    let selected = matches.next().ok_or(if profile.is_some() {
        "Selected Chrome profile was disconnected"
    } else {
        "Pair a Chrome profile in this organization first"
    })?;
    if matches.next().is_some() {
        return Err("Choose the Chrome profile to open this URL".into());
    }
    if selected.paused {
        return Err("Selected Chrome profile is paused".into());
    }
    Ok(selected)
}

pub(super) fn destination(
    root: &Path,
    org: &str,
    profile: Option<&str>,
) -> Result<(String, String)> {
    with_state(root, |s| {
        let selected = select(s, Some(org), profile)?;
        Ok(((selected.digest.clone(), selected.profile.clone()), false))
    })
}

pub(super) fn web_url(raw: &str) -> Result<url::Url> {
    if raw.len() > 8192 {
        return Err("Web address exceeds limit".into());
    }
    let url = url::Url::parse(raw).map_err(|_| "Invalid web address")?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host().is_none()
    {
        return Err("Choose an HTTP(S) URL without credentials".into());
    }
    Ok(url)
}

pub fn open_links(
    root: &Path,
    org: Option<&str>,
    profile: Option<&str>,
    urls: &[String],
    authorize: impl FnOnce(&str) -> Result<()>,
) -> Result<Value> {
    open_links_with(root, org, profile, urls, |organization, id, targets| {
        authorize(organization)?;
        super::open::launch_profile(id, targets)
    })
}

pub fn open_links_with(
    root: &Path,
    org: Option<&str>,
    profile: Option<&str>,
    urls: &[String],
    launch: impl FnOnce(&str, &str, &[String]) -> Result<()>,
) -> Result<Value> {
    if !(1..=10).contains(&urls.len()) {
        return Err("Provide 1 to 10 HTTP(S) URLs".into());
    }
    if org.is_none() && profile.is_some() {
        return Err("Choose the profile's organization".into());
    }
    let mut targets = Vec::new();
    for raw in urls {
        let url = web_url(raw)?.to_string();
        if !targets.contains(&url) {
            targets.push(url);
        }
    }
    let (organization, id, notify) = with_state(root, |s| {
        let selected = select(s, org, profile)?;
        let notify = org.is_none() && s.links.default.is_none() && !s.links.notified;
        Ok((
            (
                selected.organization.clone(),
                selected.profile.clone(),
                notify,
            ),
            false,
        ))
    })?;
    launch(&organization, &id, &targets)?;
    let mut result = json!({"opened":targets.len(),"org":organization,"profileId":id});
    if notify
        && with_state(root, |s| {
            let first = !s.links.notified;
            s.links.notified = true;
            Ok((first, first))
        })?
    {
        result["notice"]=json!(format!("처음 연결한 Chrome 프로필({organization} · {id})로 열었어요. 대화에서 ‘링크를 열 기본 프로필을 바꿔 줘’라고 말해 보세요."));
    }
    Ok(result)
}
