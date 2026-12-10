use crate::profile::ProfileRoot;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use tauri::State;
pub mod control;
pub mod model;
#[cfg(test)]
mod tests;

fn require_addon(root: &ProfileRoot) -> Result<(), String> {
    let manifest: Value =
        serde_json::from_str(include_str!("../../addons/youtube-player/artifact.json"))
            .map_err(|e| e.to_string())?;
    let panel: Value = serde_json::from_str(include_str!(
        "../../addons/youtube-player/panels/player.json"
    ))
    .map_err(|e| e.to_string())?;
    let wanted = json!({"manifest":manifest,"files":{"panels/player.json":panel}});
    crate::artifacts::require_installed(&root.0, &wanted, "YouTube player")
}
fn check_org(root: &ProfileRoot, org: &str) -> Result<(), String> {
    let dir = root.read("organizations").map_err(|e| e.to_string())?;
    if dir.as_ref().map_or(org == "personal", |v| {
        v["organizations"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|r| r["id"] == org))
    }) {
        Ok(())
    } else {
        Err("Choose an available organization.".into())
    }
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    List,
    Save {
        id: Option<String>,
        name: String,
        remote: Option<String>,
        tracks: Vec<model::Track>,
    },
    Remove {
        id: String,
    },
}
#[tauri::command(async)]
pub fn youtube_library(
    root: State<'_, ProfileRoot>,
    organization: String,
    profile: Option<String>,
    request: Request,
) -> Result<Value, String> {
    require_addon(&root)?;
    check_org(&root, &organization)?;
    if let Some(ref name) = profile {
        let state = root.read("onboarding").map_err(|e| e.to_string())?;
        if !state
            .as_ref()
            .and_then(|s| s["chrome"][&organization].as_array())
            .is_some_and(|rows| rows.iter().any(|r| r["id"] == *name))
        {
            return Err("Select a paired Chrome profile.".into());
        }
    }
    let db = crate::workspace::model::database(&root.0)?;
    model::install_schema(&db)?;
    match request {
        Request::List => model::list(&db, &organization, profile.as_deref()),
        Request::Save {
            id,
            name,
            remote,
            tracks,
        } => model::save(
            &db,
            &organization,
            profile.as_deref(),
            id.as_deref(),
            &name,
            remote.as_deref(),
            &tracks,
        )
        .map(Value::String),
        Request::Remove { id } => {
            model::remove(&db, &organization, profile.as_deref(), &id).map(|_| Value::Null)
        }
    }
}
#[tauri::command(async)]
pub fn youtube_search(
    root: State<'_, ProfileRoot>,
    organization: String,
    profile: String,
    query: String,
) -> Result<(), String> {
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("Opening a personal browser is disabled in isolated profiles.".into());
    }
    let url = search_url(&root, &organization, &profile, &query)?;
    let exe = Path::new("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    let mut child = std::process::Command::new(exe)
        .arg(format!("--profile-directory={profile}"))
        .arg(url.as_str())
        .spawn()
        .map_err(|_| "Could not open the selected Chrome profile.".to_owned())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn search_url(
    root: &ProfileRoot,
    organization: &str,
    profile: &str,
    query: &str,
) -> Result<url::Url, String> {
    require_addon(root)?;
    check_org(root, organization)?;
    if t2e_chrome_host::status(&root.0, organization, profile, t2e_chrome_host::now())? != "paired"
    {
        return Err("Pair this Chrome profile before opening YouTube search.".into());
    }
    if profile.is_empty()
        || profile.len() > 160
        || profile.starts_with('.')
        || profile.contains(['/', '\\'])
        || profile.chars().any(char::is_control)
    {
        return Err("Invalid Chrome profile.".into());
    }
    if query.trim().is_empty() || query.chars().count() > 500 {
        return Err("Enter a search term of up to 500 characters.".into());
    }
    let mut url = url::Url::parse("https://www.youtube.com/results").map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("search_query", query.trim());
    Ok(url)
}
