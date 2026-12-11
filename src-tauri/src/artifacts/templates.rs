use crate::artifacts::manifest::{Bundle, Content, Manifest};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use url::Url;

static FOLDER: OnceLock<PathBuf> = OnceLock::new();

pub fn use_folder(path: PathBuf) {
    let _ = FOLDER.set(path);
}

pub fn folder() -> Result<&'static Path, String> {
    FOLDER
        .get()
        .map(PathBuf::as_path)
        .ok_or_else(|| "Connector templates are unavailable".into())
}

#[tauri::command]
pub async fn connector_templates() -> Result<Vec<Value>, String> {
    let path = folder()?;
    tauri::async_runtime::spawn_blocking(move || list(path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn connector_template_bundle(
    id: String,
    region: Option<String>,
) -> Result<Bundle, String> {
    let path = folder()?;
    tauri::async_runtime::spawn_blocking(move || bundle(path, &id, region.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

struct Template {
    manifest: Manifest,
    regions: Vec<(String, String)>,
    hint: Option<String>,
    replaces: Option<String>,
}

fn template_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn region_key(key: &str) -> bool {
    (2..=8).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_lowercase())
}

fn with_host(base: &str, host: &str) -> Result<String, String> {
    let mut url = Url::parse(base).map_err(|_| "Invalid connector base URL")?;
    if url.set_host(Some(host)).is_err() || url.host_str() != Some(host) {
        return Err("Invalid region host".into());
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

fn base_url(manifest: &mut Manifest) -> Result<&mut String, String> {
    match &mut manifest.content {
        Content::Connector { base_url, .. } => Ok(base_url),
        _ => Err("A template must declare a connector".into()),
    }
}

fn load(folder: &Path, id: &str) -> Result<Template, String> {
    if !template_id(id) {
        return Err("Unknown connector template".into());
    }
    let path = folder.join(format!("{id}.json"));
    let meta = std::fs::symlink_metadata(&path).map_err(|_| "Unknown connector template")?;
    if !meta.is_file() || meta.len() > 256 * 1024 {
        return Err("Unknown connector template".into());
    }
    let mut text = String::new();
    std::fs::File::open(&path)
        .and_then(|mut f| f.read_to_string(&mut text))
        .map_err(|e| e.to_string())?;
    let mut fields: Map<String, Value> = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let regions: BTreeMap<String, String> = match fields.remove("regions") {
        Some(v) => serde_json::from_value(v).map_err(|e| e.to_string())?,
        None => BTreeMap::new(),
    };
    let hint = match fields.remove("authHint") {
        Some(Value::String(h)) if !h.trim().is_empty() && h.chars().count() <= 200 => Some(h),
        Some(_) => return Err("Write the account hint as one short line".into()),
        None => None,
    };
    let replaces = match fields.remove("replaces") {
        Some(Value::String(p)) if template_id(&p) => Some(p),
        Some(_) => return Err("Name the retired service adapter this template replaces".into()),
        None => None,
    };
    let mut manifest: Manifest =
        serde_json::from_value(Value::Object(fields)).map_err(|e| e.to_string())?;
    if manifest.package_id != id {
        return Err("A template's packageId must match its file name".into());
    }
    Bundle {
        manifest: manifest.clone(),
        files: BTreeMap::new(),
    }
    .validate()?;
    let base = base_url(&mut manifest)?.clone();
    let current = Url::parse(&base)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .ok_or("Invalid connector base URL")?;
    let mut ordered = Vec::new();
    let mut rest = Vec::new();
    for (key, host) in regions {
        if !region_key(&key) {
            return Err("Name regions with a few lowercase letters".into());
        }
        let url = with_host(&base, &host)?;
        let mut check = manifest.clone();
        *base_url(&mut check)? = url;
        check.validate()?;
        if host == current && ordered.is_empty() {
            ordered.push((key, host));
        } else {
            rest.push((key, host));
        }
    }
    if !rest.is_empty() && ordered.is_empty() {
        return Err("The base URL must use one of the template's regions".into());
    }
    ordered.extend(rest);
    Ok(Template {
        manifest,
        regions: ordered,
        hint,
        replaces,
    })
}

fn ids(folder: &Path) -> Result<Vec<String>, String> {
    let mut ids = Vec::new();
    for entry in std::fs::read_dir(folder).map_err(|e| e.to_string())? {
        let name = entry.map_err(|e| e.to_string())?.file_name();
        if let Some(id) = name.to_str().and_then(|n| n.strip_suffix(".json")) {
            ids.push(id.to_owned());
        }
    }
    ids.sort();
    Ok(ids)
}

pub fn list(folder: &Path) -> Result<Vec<Value>, String> {
    let mut items = Vec::new();
    for id in ids(folder)? {
        let Ok(t) = load(folder, &id) else {
            continue;
        };
        let mut item = json!({"id": id, "name": t.manifest.name, "manifest": t.manifest});
        if !t.regions.is_empty() {
            item["regions"] = json!(t.regions.iter().map(|(k, _)| k).collect::<Vec<_>>());
        }
        if let Some(hint) = t.hint {
            item["authHint"] = json!(hint);
        }
        items.push(item);
    }
    Ok(items)
}

pub fn bundle(folder: &Path, id: &str, region: Option<&str>) -> Result<Bundle, String> {
    let mut t = load(folder, id)?;
    if let Some(key) = region {
        let (_, host) = t
            .regions
            .iter()
            .find(|(k, _)| k == key)
            .ok_or("Unknown region for this template")?;
        let url = with_host(base_url(&mut t.manifest)?, host)?;
        *base_url(&mut t.manifest)? = url;
    }
    let bundle = Bundle {
        manifest: t.manifest,
        files: BTreeMap::new(),
    };
    bundle.validate()?;
    Ok(bundle)
}

pub fn replacement(folder: &Path, provider: &str, host: &str) -> Result<Option<Bundle>, String> {
    for id in ids(folder)? {
        let Ok(t) = load(folder, &id) else {
            continue;
        };
        if t.replaces.as_deref() != Some(provider) {
            continue;
        }
        if let Some((key, _)) = t.regions.iter().find(|(_, h)| h == host) {
            return bundle(folder, &id, Some(key)).map(Some);
        }
    }
    Ok(None)
}

#[cfg(test)]
#[path = "templates_tests.rs"]
mod tests;
