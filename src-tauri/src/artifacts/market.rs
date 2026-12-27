use super::{
    execution::{send_http, HttpAction},
    git,
    manifest::identifier,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use url::Url;

#[derive(Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Market {
    Recommended,
    Reviewed { package_id: String },
    List { url: String },
    Preview { url: String, package_id: String },
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Catalog {
    schema_version: u32,
    name: String,
    packages: Vec<Package>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Package {
    package_id: String,
    name: String,
    repository: String,
    commit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    path: Option<String>,
}
fn title(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 180 && !s.chars().any(char::is_control)
}
pub fn handle(
    req: Market,
    read: impl FnOnce(&Url) -> Result<Value, String>,
    checkout: impl FnOnce(&str, &str, Option<&str>) -> Result<git::InstallPreview, String>,
) -> Result<Value, String> {
    handle_with_recommended(
        req,
        read,
        || {
            serde_json::from_str(include_str!("../../../marketplace/recommended.json"))
                .map_err(|e| e.to_string())
        },
        checkout,
    )
}
pub fn handle_with_recommended(
    req: Market,
    read: impl FnOnce(&Url) -> Result<Value, String>,
    recommended: impl FnOnce() -> Result<Value, String>,
    checkout: impl FnOnce(&str, &str, Option<&str>) -> Result<git::InstallPreview, String>,
) -> Result<Value, String> {
    let (raw, origin) = match &req {
        Market::List { url } | Market::Preview { url, .. } => {
            let normalized = git::remote(url)?;
            let parsed = Url::parse(&normalized).map_err(|_| "Invalid catalog URL")?;
            (read(&parsed)?, Some(format!("market:{normalized}")))
        }
        Market::Recommended | Market::Reviewed { .. } => (recommended()?, None),
    };
    let cat = validate(raw)?;
    let package_id = match req {
        Market::Preview { package_id, .. } | Market::Reviewed { package_id } => package_id,
        _ => return Ok(json!(cat)),
    };
    let package = cat
        .packages
        .iter()
        .find(|p| p.package_id == package_id)
        .ok_or("Package unavailable in this marketplace.")?;
    let release = checkout(
        &package.repository,
        &package.commit,
        package.path.as_deref(),
    )?;
    if release.commit.as_ref() != Some(&package.commit)
        || release.bundle.manifest.package_id != package.package_id
    {
        return Err("The release does not match the reviewed package and revision.".into());
    }
    Ok(
        json!({"origin":origin.unwrap_or_else(||format!("git:{}",package.repository)), "commit":package.commit,"bundle":release.bundle}),
    )
}
fn validate(raw: Value) -> Result<Catalog, String> {
    let cat: Catalog = serde_json::from_value(raw).map_err(|_| "Invalid marketplace catalog.")?;
    let mut ids = HashSet::new();
    if cat.schema_version != 1
        || !title(&cat.name)
        || cat.packages.len() > 500
        || cat.packages.iter().any(|p| {
            !identifier(&p.package_id)
                || !title(&p.name)
                || !ids.insert(&p.package_id)
                || git::remote(&p.repository).is_err()
                || p.path
                    .as_deref()
                    .is_some_and(|sub| git::validate_subpath(sub).is_err())
                || !matches!(p.commit.len(), 40 | 64)
                || !p.commit.bytes().all(|c| c.is_ascii_hexdigit())
        })
    {
        return Err("The catalog contains an invalid or duplicate package.".into());
    }
    Ok(cat)
}
pub fn review_file(
    op: &str,
    repository: &std::path::Path,
    url: &str,
    commit: &str,
    output: &std::path::Path,
    grant: Option<&str>,
) -> Result<Value, String> {
    use std::io::Write;
    let origin = git::remote(url)?;
    let bundle = git::at_commit(repository, commit)?;
    if !matches!(bundle.manifest.folder(), "addons" | "connectors") {
        return Err("Only reviewed add-ons and connectors belong in this catalog.".into());
    }
    let payload = json!({"repository":origin,"commit":commit,"bundle":bundle});
    let bytes = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    let digest = crate::sha256_hex(bytes);
    if op == "preview" {
        return Ok(json!({"repository":origin,"commit":commit,"reviewId":digest,"bundle":bundle}));
    }
    if op != "approve" || grant != Some(digest.as_str()) {
        return Err(
            "Inspect the source, revision and declared actions, then provide the review ID.".into(),
        );
    }
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(std::path::Path::new("."));
    let lock_path = parent.join(format!(
        ".{}.lock",
        output
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("Choose a catalog file.")?
    ));
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(lock_path)
        .map_err(|e| e.to_string())?;
    let _lock = crate::file_lock::FileLock::try_exclusive(lock)
        .map_err(|_| "Another reviewer is updating the catalog.")?;
    let raw = match std::fs::read(output) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "Invalid existing catalog")?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            json!({"schemaVersion":1,"name":"Recommended packages","packages":[]})
        }
        Err(e) => return Err(e.to_string()),
    };
    let mut catalog = validate(raw)?;
    let mut new = Package {
        package_id: bundle.manifest.package_id,
        name: bundle.manifest.name,
        repository: origin,
        commit: commit.to_owned(),
        path: None,
    };
    if let Some(prior) = catalog
        .packages
        .iter_mut()
        .find(|p| p.package_id == new.package_id)
    {
        if prior.repository != new.repository {
            return Err("This package ID already belongs to another reviewed origin.".into());
        }
        std::mem::swap(prior, &mut new);
    } else {
        catalog.packages.push(new);
    }
    catalog
        .packages
        .sort_by(|a, b| a.package_id.cmp(&b.package_id));
    let data = validate(json!(catalog))?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    serde_json::to_writer_pretty(&mut temp, &data).map_err(|e| e.to_string())?;
    temp.write_all(b"\n")
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    temp.persist(output).map_err(|e| e.to_string())?;
    Ok(json!({"reviewed":commit}))
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct MarketplacePackage {
    origin: String,
    commit: String,
    bundle: crate::artifacts::manifest::Bundle,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub enum MarketplaceReply {
    Catalog(Catalog),
    Package(Box<MarketplacePackage>),
}

#[tauri::command]
pub async fn artifact_market(request: Market) -> Result<MarketplaceReply, String> {
    let value = tauri::async_runtime::spawn_blocking(move || {
        handle(
            request,
            |url| {
                send_http(
                    &HttpAction {
                        auth: Default::default(),
                        response: Default::default(),
                        own_server: false,
                        oracle_cli: false,
                        public_no_credentials: true,
                        url: url.clone(),
                        organization: String::new(),
                        connector_id: String::new(),
                        account: None,
                        requires_auth: false,
                        method: "GET",
                        etag: None,
                        headers: vec![],
                        body: None,
                    },
                    None,
                )
            },
            |repo, commit, path| git::preview_ref_at(repo, Some(commit), path),
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    serde_json::from_value(value).map_err(crate::err)
}
