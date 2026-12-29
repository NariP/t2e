#[path = "deployment.rs"]
pub(super) mod deployment;
#[path = "engine.rs"]
pub mod engine;
#[path = "execution.rs"]
pub mod execution;
#[path = "generation.rs"]
mod generation;
#[path = "git.rs"]
pub mod git;
#[path = "github.rs"]
mod github;
#[path = "manifest.rs"]
pub mod manifest;
#[path = "market.rs"]
pub mod market;
#[path = "gmail.rs"]
pub(super) mod mime;
#[path = "peer.rs"]
pub mod peer;
#[path = "resources.rs"]
pub mod resources;
#[path = "calendar.rs"]
pub(super) mod schedule;
#[path = "script.rs"]
pub mod script;
#[path = "weather.rs"]
pub mod weather;
#[path = "workflow.rs"]
pub(crate) mod workflow;
#[path = "workflow_definition.rs"]
pub(crate) mod workflow_definition;
use manifest::{Bundle, Content, Manifest};
use rustix::fs::{flock, renameat_with, FlockOperation, RenameFlags, CWD};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Deserialize, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Context {
    #[serde(alias = "organization")]
    org: String,
    #[serde(default, alias = "project")]
    project_id: Option<String>,
}
impl Context {
    pub fn new(org: impl Into<String>, project_id: Option<String>) -> Self {
        Self {
            org: org.into(),
            project_id,
        }
    }

    pub fn org(&self) -> &str {
        &self.org
    }

    pub(crate) fn matches_scope(&self, org: &str, project_id: Option<&str>) -> bool {
        self.org == org && self.project_id.as_deref() == project_id
    }

    fn validate(&self) -> Result<(), String> {
        if !manifest::identifier(&self.org)
            || self
                .project_id
                .as_deref()
                .is_some_and(|p| !manifest::identifier(p))
        {
            return Err("Choose an organization and project".into());
        }
        Ok(())
    }
    fn includes(&self, other: &Context) -> bool {
        self.org == other.org && (self.project_id.is_none() || self.project_id == other.project_id)
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    Preview {
        bundle: Bundle,
    },
    ListPeers {
        #[serde(default)]
        orgs: Vec<String>,
        #[serde(default)]
        project_id: Option<String>,
    },
    List {
        context: Option<Context>,
    },
    Get {
        id: Uuid,
        context: Option<Context>,
    },
    Create {
        request_id: Uuid,
        bundle: Bundle,
        context: Option<Context>,
    },
    Edit {
        id: Uuid,
        revision: u64,
        bundle: Bundle,
        context: Option<Context>,
    },
    Share {
        id: Uuid,
        revision: u64,
        grants: Vec<Context>,
        context: Context,
    },
    Copy {
        id: Uuid,
        request_id: Uuid,
        context: Option<Context>,
    },
    Install {
        origin: String,
        bundle: Bundle,
        context: Option<Context>,
    },
    WorkflowAuto {
        id: Uuid,
        context: Context,
        enabled: bool,
    },
    Export {
        id: Uuid,
        context: Option<Context>,
    },
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Meta {
    id: Uuid,
    revision: u64,
    owner: Option<String>,
    #[serde(default)]
    auto: bool,
    grants: Vec<Context>,
    origin: Option<String>,
}
impl Meta {
    fn visible(&self, context: Option<&Context>) -> bool {
        self.owner.is_none()
            || context.is_some_and(|c| {
                self.owner.as_ref() == Some(&c.org) || self.grants.iter().any(|g| g.includes(c))
            })
    }
    fn owns(&self, context: Option<&Context>) -> bool {
        self.owner.is_none() || self.owner.as_ref() == context.map(|c| &c.org)
    }
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    #[serde(flatten)]
    meta: Meta,
    folder: String,
    bundle: Bundle,
}

const FOLDERS: [&str; 4] = ["connectors", "addons", "workflows", "scripts"];
const LOCAL: &str = ".t2e-local.json";
const EXPORT: &str = ".t2e-distribution-id";
fn read_json<T: DeserializeOwned>(file: &Path) -> Result<T, String> {
    if !fs::symlink_metadata(file)
        .map_err(|e| e.to_string())?
        .is_file()
    {
        return Err("Expected a regular package file".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(file)
        .map_err(|e| e.to_string())?
        .take(1_000_001)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > 1_000_000 {
        return Err("Package file exceeds 1 MB".into());
    }
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}
fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    fs::write(
        path,
        serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}
fn dirs(base: &Path, relative: &Path, create: bool) -> Result<PathBuf, String> {
    let mut result = base.to_owned();
    for part in relative.components() {
        if let std::path::Component::Normal(name) = part {
            result.push(name);
        } else {
            return Err("Invalid package directory".into());
        }
        match fs::symlink_metadata(&result) {
            Ok(meta) if meta.is_dir() => (),
            Ok(_) => return Err(format!("Expected a directory: {}", result.display())),
            Err(e) if e.kind() == ErrorKind::NotFound && create => {
                fs::create_dir(&result).map_err(|e| e.to_string())?
            }
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(result)
}
pub fn read_bundle(folder: &Path) -> Result<Bundle, String> {
    let manifest: Manifest = read_json(&folder.join("artifact.json"))?;
    manifest.validate()?;
    let mut files = BTreeMap::new();
    for reference in manifest.references() {
        let path = Path::new(reference);
        dirs(folder, path.parent().ok_or("Invalid reference")?, false)?;
        files.insert(reference.into(), read_json(&folder.join(path))?);
    }
    let bundle = Bundle { manifest, files };
    bundle.validate()?;
    Ok(bundle)
}
struct Record {
    meta: Meta,
    path: PathBuf,
}
impl Record {
    fn item(self, bundle: Bundle) -> Result<Value, String> {
        let folder = self
            .path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("Invalid artifact folder")?
            .to_owned();
        serde_json::to_value(Item {
            meta: self.meta,
            folder,
            bundle,
        })
        .map_err(|e| e.to_string())
    }
    fn read(self) -> Result<Value, String> {
        let b = read_bundle(&self.path)?;
        self.item(b)
    }
}
fn entries(root: &Path) -> Result<Vec<Record>, String> {
    let mut all = Vec::new();
    for base in ["studio", ""] {
        for kind in FOLDERS {
            let folder = dirs(root, &Path::new(base).join(kind), false)?;
            if !folder.exists() {
                continue;
            }
            for entry in fs::read_dir(folder).map_err(|e| e.to_string())? {
                let entry = entry.map_err(|e| e.to_string())?;
                if entry.file_name().to_string_lossy().starts_with('.')
                    || !entry.file_type().map_err(|e| e.to_string())?.is_dir()
                {
                    continue;
                }
                let path = entry.path();
                if !path.join(LOCAL).try_exists().map_err(|e| e.to_string())? {
                    continue;
                }
                let meta: Meta = read_json(&path.join(LOCAL))?;
                if meta.origin.is_some() != base.is_empty() {
                    return Err("Mismatched artifact origin".into());
                }
                all.push(Record { meta, path });
            }
        }
    }
    Ok(all)
}
fn allocate(parent: &Path, name: &str, id: Uuid) -> Result<PathBuf, String> {
    let prefix: String = name
        .chars()
        .take(48)
        .flat_map(char::to_lowercase)
        .map(|c| if c.is_alphanumeric() { c } else { '-' })
        .collect();
    let clean = prefix.trim_matches('-');
    let clean = if clean.is_empty() { "artifact" } else { clean };
    for candidate in [clean.to_owned(), format!("{clean}-{id}")] {
        let path = parent.join(candidate);
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(path),
            Err(e) => return Err(e.to_string()),
            Ok(_) => (),
        }
    }
    Err("An unmanaged folder already uses this artifact's path".into())
}
fn preserve_extra_files(
    root: &Path,
    stage: &Path,
    relative: &Path,
    managed: &std::collections::BTreeSet<PathBuf>,
    distribution: bool,
) -> Result<(), String> {
    for entry in fs::read_dir(root.join(relative)).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let file = relative.join(entry.file_name());
        if managed.contains(&file) {
            continue;
        }
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        if kind.is_dir() {
            dirs(stage, &file, true)?;
            preserve_extra_files(root, stage, &file, managed, distribution)?;
        } else {
            if distribution || !kind.is_file() || stage.join(&file).exists() {
                return Err(format!(
                    "Preserve the unregistered file before replacing this package: {}",
                    file.display()
                ));
            }
            fs::hard_link(entry.path(), stage.join(file)).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
fn save(
    path: &Path,
    bundle: &Bundle,
    meta: Option<&Meta>,
    export: Option<Uuid>,
    replace: bool,
) -> Result<(), String> {
    bundle.validate()?;
    let parent = path.parent().ok_or("Invalid artifact directory")?;
    let stage = tempfile::Builder::new()
        .prefix(".t2e-stage-")
        .tempdir_in(parent)
        .map_err(|e| e.to_string())?;
    write_json(&stage.path().join("artifact.json"), &bundle.manifest)?;
    for (reference, document) in &bundle.files {
        let rel = Path::new(reference);
        dirs(stage.path(), rel.parent().ok_or("Invalid entry")?, true)?;
        write_json(&stage.path().join(rel), document)?;
    }
    if let Some(meta) = meta {
        write_json(&stage.path().join(LOCAL), meta)?;
    }
    if let Some(id) = export {
        write_json(&stage.path().join(EXPORT), &id)?;
    }
    if replace {
        let old = read_bundle(path)?;
        let mut managed = std::collections::BTreeSet::from([
            PathBuf::from("artifact.json"),
            PathBuf::from(if export.is_some() { EXPORT } else { LOCAL }),
        ]);
        managed.extend(old.manifest.references().iter().map(PathBuf::from));
        preserve_extra_files(
            path,
            stage.path(),
            Path::new(""),
            &managed,
            export.is_some(),
        )?;
    }
    let mode = if replace {
        RenameFlags::EXCHANGE
    } else {
        RenameFlags::NOREPLACE
    };
    renameat_with(CWD, stage.path(), CWD, path, mode).map_err(|e| e.to_string())?;
    Ok(())
}
fn assert_revision(record: &Record, rev: u64) -> Result<(), String> {
    if record.meta.revision != rev {
        return Err("This artifact changed. Reopen it before saving.".into());
    }
    Ok(())
}
fn normalize_owner(bundle: &Bundle, context: Option<&Context>) -> Result<Option<String>, String> {
    if matches!(bundle.manifest.content, Content::Addon { .. }) {
        return Ok(None);
    }
    Ok(Some(
        context
            .ok_or("Select an organization for this artifact")?
            .org
            .clone(),
    ))
}
fn create(
    root: &Path,
    records: &[Record],
    id: Uuid,
    bundle: Bundle,
    context: Option<&Context>,
) -> Result<Value, String> {
    bundle.validate()?;
    let owner = normalize_owner(&bundle, context)?;
    if let Some(r) = records.iter().find(|r| r.meta.id == id) {
        if r.meta.owner != owner || r.meta.origin.is_some() || read_bundle(&r.path)? != bundle {
            return Err("The creation ID is already in use".into());
        }
        return Record {
            meta: r.meta.clone(),
            path: r.path.clone(),
        }
        .item(bundle);
    }
    let parent = dirs(
        root,
        &Path::new("studio").join(bundle.manifest.folder()),
        true,
    )?;
    let path = allocate(&parent, &bundle.manifest.name, id)?;
    let meta = Meta {
        id,
        owner,
        auto: false,
        grants: vec![],
        origin: None,
        revision: 1,
    };
    save(&path, &bundle, Some(&meta), None, false)?;
    Record { path, meta }.item(bundle)
}
fn origin_valid(origin: &str) -> bool {
    if let Some(name) = origin.strip_prefix("local:") {
        return !name.trim().is_empty()
            && name.len() <= 4096
            && !name.chars().any(char::is_control);
    }
    origin
        .strip_prefix("git:")
        .or_else(|| origin.strip_prefix("market:"))
        .is_some_and(|s| git::remote(s).is_ok_and(|u| u == s))
}
pub fn replace_retired(root: &Path, templates: &Path) -> Result<usize, String> {
    if !root.join("studio").exists() && !root.join("connectors").exists() {
        return Ok(0);
    }
    let folder = dirs(root, Path::new("studio"), true)?;
    let lock = fs::File::open(folder).map_err(|e| e.to_string())?;
    flock(&lock, FlockOperation::LockExclusive).map_err(|e| e.to_string())?;
    let mut replaced = 0;
    for record in entries(root)? {
        let raw: Value = read_json(&record.path.join("artifact.json"))?;
        let (Some("connector"), Some(provider), Some(base)) = (
            raw["kind"].as_str(),
            raw["provider"].as_str(),
            raw["baseUrl"].as_str(),
        ) else {
            continue;
        };
        let Some(host) = url::Url::parse(base)
            .ok()
            .and_then(|u| u.host_str().map(str::to_owned))
        else {
            continue;
        };
        let Some(mut bundle) =
            crate::artifacts::templates::replacement(templates, provider, &host)?
        else {
            continue;
        };
        if let Some(name) = raw["name"].as_str() {
            bundle.manifest.name = name.to_owned();
        }
        bundle.validate()?;
        write_json(&record.path.join("artifact.json"), &bundle.manifest)?;
        let mut meta = record.meta.clone();
        meta.revision += 1;
        save(&record.path, &bundle, Some(&meta), None, true)?;
        replaced += 1;
    }
    Ok(replaced)
}

const WITHDRAWN_PROVIDERS: [&str; 1] = ["geminiText"];
const WITHDRAWN_ADDONS: &str = include_str!("../../declarations/withdrawn-addons.json");

fn withdrawn_addon_forms() -> Result<Vec<Value>, String> {
    let shipped: Vec<Bundle> = serde_json::from_str(WITHDRAWN_ADDONS).map_err(|e| e.to_string())?;
    let mut forms = vec![];
    for bundle in shipped {
        bundle.validate()?;
        let form = serde_json::to_value(bundle).map_err(|e| e.to_string())?;
        forms.push(super::without_per_language_names(&form));
        forms.push(form);
    }
    Ok(forms)
}

fn is_shipped_withdrawn_addon(record: &Record, raw: &Value, forms: &[Value]) -> bool {
    record.meta.origin.is_some()
        && raw["kind"] == "addon"
        && forms
            .iter()
            .any(|form| form["manifest"]["packageId"] == raw["packageId"])
        && read_bundle(&record.path)
            .ok()
            .and_then(|bundle| serde_json::to_value(bundle).ok())
            .is_some_and(|stored| forms.contains(&stored))
}

pub fn remove_withdrawn(root: &Path) -> Result<usize, String> {
    if !["studio", "connectors", "addons"]
        .iter()
        .any(|folder| root.join(folder).exists())
    {
        return Ok(0);
    }
    let forms = withdrawn_addon_forms()?;
    let folder = dirs(root, Path::new("studio"), true)?;
    let lock = fs::File::open(folder).map_err(|e| e.to_string())?;
    flock(&lock, FlockOperation::LockExclusive).map_err(|e| e.to_string())?;
    let mut removed = 0;
    for record in entries(root)? {
        let raw: Value = read_json(&record.path.join("artifact.json"))?;
        let withdrawn = raw["kind"] == "connector"
            && raw["provider"]
                .as_str()
                .is_some_and(|provider| WITHDRAWN_PROVIDERS.contains(&provider));
        if withdrawn || is_shipped_withdrawn_addon(&record, &raw, &forms) {
            fs::remove_dir_all(&record.path).map_err(|e| e.to_string())?;
            removed += 1;
        }
    }
    Ok(removed)
}

#[path = "../../../addons/bundled.rs"]
mod bundled;
use bundled::bundled_addons;

fn replace_manifest(folder: &Path, manifest: &impl Serialize) -> Result<(), String> {
    let file = folder.join("artifact.json");
    let stage = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
    write_json(stage.path(), manifest)?;
    fs::set_permissions(
        stage.path(),
        fs::metadata(&file)
            .map_err(|e| e.to_string())?
            .permissions(),
    )
    .map_err(|e| e.to_string())?;
    stage.persist(&file).map_err(|e| e.error.to_string())?;
    Ok(())
}

fn restore_addon_name(path: &Path, forms: &[(Value, Value)]) -> Result<bool, String> {
    if !path.join(LOCAL).exists() || read_json::<Meta>(&path.join(LOCAL))?.origin.is_none() {
        return Ok(false);
    }
    let stored = serde_json::to_value(read_bundle(path)?).map_err(crate::err)?;
    let Some((_, manifest)) = forms.iter().find(|(old, _)| *old == stored) else {
        return Ok(false);
    };
    let raw: Value = read_json(&path.join("artifact.json"))?;
    if raw != stored["manifest"] {
        return Ok(false);
    }
    replace_manifest(path, manifest)?;
    Ok(true)
}

pub fn restore_addon_names(root: &Path) -> Result<usize, String> {
    let addons = dirs(root, Path::new("addons"), false)?;
    if !addons.exists() {
        return Ok(0);
    }
    let folder = dirs(root, Path::new("studio"), true)?;
    let lock = fs::File::open(folder).map_err(crate::err)?;
    flock(&lock, FlockOperation::LockExclusive).map_err(crate::err)?;
    let mut forms = Vec::new();
    for bundle in bundled_addons()? {
        let old = super::without_per_language_names(&bundle);
        if old != bundle {
            forms.push((old, bundle["manifest"].clone()));
        }
    }
    let mut updated = 0;
    for entry in fs::read_dir(addons).map_err(crate::err)? {
        let entry = match entry {
            Ok(entry)
                if entry.file_type().is_ok_and(|kind| kind.is_dir())
                    && !entry.file_name().to_string_lossy().starts_with('.') =>
            {
                entry
            }
            _ => continue,
        };
        match restore_addon_name(&entry.path(), &forms) {
            Ok(true) => updated += 1,
            Ok(false) => (),
            Err(e) => eprintln!("add-on names in {}: {e}", entry.path().display()),
        }
    }
    Ok(updated)
}

pub fn declare_credential_headers(root: &Path) -> Result<usize, String> {
    if !root.join("studio").exists() && !root.join("connectors").exists() {
        return Ok(0);
    }
    let folder = dirs(root, Path::new("studio"), true)?;
    let lock = fs::File::open(folder).map_err(|e| e.to_string())?;
    flock(&lock, FlockOperation::LockExclusive).map_err(|e| e.to_string())?;
    let mut declared = 0;
    for record in entries(root)? {
        let file = record.path.join("artifact.json");
        let mut raw: Value = read_json(&file)?;
        if raw["kind"] != "connector" || raw.get("auth").is_some() {
            continue;
        }
        let Some(header) = serde_json::from_value::<manifest::Provider>(raw["provider"].clone())
            .ok()
            .and_then(|p| p.credential_header())
        else {
            continue;
        };
        raw["auth"] = serde_json::json!({ "header": header });
        let Ok(manifest) = serde_json::from_value::<Manifest>(raw) else {
            continue;
        };
        if manifest.validate().is_err() {
            continue;
        }
        replace_manifest(&record.path, &manifest)?;
        declared += 1;
    }
    Ok(declared)
}

pub fn dispatch(root: &Path, request: Request) -> Result<Value, String> {
    if let Request::ListPeers { orgs, project_id } = request {
        return serde_json::to_value(peer::list_peers(root, &orgs, project_id.as_deref())?)
            .map_err(crate::err);
    }
    if let Request::Preview { bundle } = request {
        bundle.validate()?;
        return serde_json::to_value(bundle).map_err(|e| e.to_string());
    }
    let context = match &request {
        Request::Share { context, .. } | Request::WorkflowAuto { context, .. } => {
            Some(context.clone())
        }
        Request::List { context }
        | Request::Get { context, .. }
        | Request::Create { context, .. }
        | Request::Edit { context, .. }
        | Request::Install { context, .. }
        | Request::Copy { context, .. }
        | Request::Export { context, .. } => context.clone(),
        Request::Preview { .. } | Request::ListPeers { .. } => unreachable!(),
    };
    if let Some(ctx) = &context {
        ctx.validate()?;
    }
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let folder = dirs(root, Path::new("studio"), true)?;
    let lock = fs::File::open(folder).map_err(|e| e.to_string())?;
    flock(&lock, FlockOperation::LockExclusive).map_err(|e| e.to_string())?;
    let records = entries(root)?;
    let ctx = context.as_ref();
    let lookup = |id: Uuid| -> Result<Record, String> {
        records
            .iter()
            .find(|r| r.meta.id == id && r.meta.visible(ctx))
            .map(|r| Record {
                path: r.path.clone(),
                meta: r.meta.clone(),
            })
            .ok_or_else(|| "Artifact unavailable in this work scope".into())
    };
    match request {
        Request::List { .. } => {
            let mut result = Vec::new();
            for r in records {
                if r.meta.visible(ctx) {
                    result.push(r.read()?);
                }
            }
            result.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
            Ok(Value::Array(result))
        }
        Request::Get { id, .. } => lookup(id)?.read(),
        Request::Create {
            request_id, bundle, ..
        } => create(root, &records, request_id, bundle, ctx),
        Request::Edit {
            id,
            revision,
            bundle,
            ..
        } => {
            let mut record = lookup(id)?;
            assert_revision(&record, revision)?;
            let old = read_bundle(&record.path)?;
            if record.meta.origin.is_some()
                || old.manifest.package_id != bundle.manifest.package_id
                || old.manifest.folder() != bundle.manifest.folder()
            {
                return Err("Edit the authored package with its existing identity".into());
            }
            record.meta.revision += 1;
            save(&record.path, &bundle, Some(&record.meta), None, true)?;
            record.item(bundle)
        }
        Request::Share {
            id,
            revision,
            grants,
            ..
        } => {
            let mut record = lookup(id)?;
            assert_revision(&record, revision)?;
            if !record.meta.owns(ctx) || record.meta.owner.is_none() {
                return Err("Only the owning organization can share this artifact".into());
            }
            if grants.len() > 256 {
                return Err("Too many scope entries".into());
            }
            for grant in &grants {
                grant.validate()?;
            }
            record.meta.grants = grants;
            record.meta.revision += 1;
            let bundle = read_bundle(&record.path)?;
            save(&record.path, &bundle, Some(&record.meta), None, true)?;
            record.item(bundle)
        }
        Request::WorkflowAuto { id, enabled, .. } => {
            let mut record = lookup(id)?;
            let bundle = read_bundle(&record.path)?;
            if !record.meta.owns(ctx)
                || record.meta.origin.is_some()
                || !matches!(
                    bundle.manifest.content,
                    Content::Workflow {
                        steps: workflow_definition::Steps::Sequence(_),
                        ..
                    }
                )
            {
                return Err("Only the owner of this workflow can change auto mode.".into());
            }
            record.meta.auto = enabled;
            save(&record.path, &bundle, Some(&record.meta), None, true)?;
            record.item(bundle)
        }
        Request::Copy { id, request_id, .. } => {
            let r = lookup(id)?;
            let mut bundle = read_bundle(&r.path)?;
            bundle.manifest.package_id = request_id.to_string();
            create(root, &records, request_id, bundle, ctx)
        }
        Request::Export { id, .. } => {
            let r = lookup(id)?;
            let bundle = read_bundle(&r.path)?;
            if r.meta.origin.is_some() {
                return Err("Copy an installed package to your studio before exporting".into());
            }
            let parent = dirs(
                root,
                &Path::new("studio/.out").join(bundle.manifest.folder()),
                true,
            )?;
            let mut prior = None;
            for item in fs::read_dir(&parent).map_err(|e| e.to_string())? {
                let item = item.map_err(|e| e.to_string())?;
                if !item.file_name().to_string_lossy().starts_with('.')
                    && item.file_type().map_err(|e| e.to_string())?.is_dir()
                    && read_json::<Uuid>(&item.path().join(EXPORT)).ok() == Some(id)
                {
                    prior = Some(item.path());
                    break;
                }
            }
            let replace = prior.is_some();
            let path = match prior {
                Some(path) => path,
                None => allocate(&parent, &bundle.manifest.name, id)?,
            };
            save(&path, &bundle, None, Some(id), replace)?;
            Ok(Value::String(path.to_string_lossy().into_owned()))
        }
        Request::Install { origin, bundle, .. } => {
            bundle.validate()?;
            if !origin_valid(&origin) {
                return Err("Choose a valid package source".into());
            }
            for rec in &records {
                if rec.meta.origin.as_ref() != Some(&origin)
                    || (matches!(bundle.manifest.content, Content::Connector { .. })
                        && !rec.meta.owns(ctx))
                {
                    continue;
                }
                let old = read_bundle(&rec.path)?;
                if old.manifest.package_id != bundle.manifest.package_id
                    || old.manifest.folder() != bundle.manifest.folder()
                {
                    continue;
                }
                if !rec.meta.owns(ctx) {
                    return Err("Only the owning organization can update this installation".into());
                }
                let mut r = Record {
                    path: rec.path.clone(),
                    meta: rec.meta.clone(),
                };
                if old != bundle {
                    r.meta.revision += 1;
                    save(&r.path, &bundle, Some(&r.meta), None, true)?;
                }
                return r.item(bundle);
            }
            let id = Uuid::new_v4();
            let owner = normalize_owner(&bundle, ctx)?;
            let parent = dirs(root, Path::new(bundle.manifest.folder()), true)?;
            let path = allocate(&parent, &bundle.manifest.name, id)?;
            let meta = Meta {
                id,
                owner,
                revision: 1,
                origin: Some(origin),
                auto: false,
                grants: vec![],
            };
            save(&path, &bundle, Some(&meta), None, false)?;
            Record { meta, path }.item(bundle)
        }
        Request::Preview { .. } | Request::ListPeers { .. } => unreachable!(),
    }
}
#[cfg(test)]
#[path = "adapters_tests.rs"]
mod adapters_tests;
#[cfg(test)]
#[path = "cloud_tests.rs"]
mod cloud_tests;
#[cfg(test)]
#[path = "credentials_tests.rs"]
mod credentials_tests;
#[cfg(test)]
#[path = "engine_tests.rs"]
mod engine_tests;
#[cfg(test)]
#[path = "names_tests.rs"]
mod names_tests;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;
