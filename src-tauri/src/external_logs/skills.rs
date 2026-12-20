use crate::{onboarding::RunnerId, profile::ProfileRoot, workspace::model};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
use tauri::State;
type Result<T> = std::result::Result<T, String>;
struct Folder {
    kind: &'static str,
    base: PathBuf,
    rel: &'static str,
}
fn folders(runner: RunnerId, home: Option<&Path>, project: Option<&Path>) -> Result<Vec<Folder>> {
    let rels = runner.adapter().skill_folders();
    let mut out = vec![];
    for (kind, base) in [("Project", project), ("User", home)] {
        if let Some(b) = base {
            for rel in rels {
                out.push(Folder {
                    kind,
                    base: if b.exists() {
                        b.canonicalize().map_err(|e| e.to_string())?
                    } else {
                        b.parent()
                            .and_then(|p| p.canonicalize().ok())
                            .and_then(|parent| b.file_name().map(|name| parent.join(name)))
                            .unwrap_or_else(|| b.to_owned())
                    },
                    rel,
                });
            }
        }
    }
    Ok(out)
}
fn resolve_paths(
    root: &ProfileRoot,
    project: Option<String>,
) -> Result<(Option<PathBuf>, Option<PathBuf>)> {
    resolve_space(root, project, false)
}
fn resolve_space(
    root: &ProfileRoot,
    space: Option<String>,
    any_conversation: bool,
) -> Result<(Option<PathBuf>, Option<PathBuf>)> {
    let proj = space
        .map(|id| {
            let found: Option<(String, Option<String>)> = model::database(&root.0)?
                .query_row(
                    "SELECT kind,path FROM spaces WHERE connected=1 AND id=?",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            match found {
                Some((kind, Some(path))) if kind == "project" => Ok(Some(PathBuf::from(path))),
                Some((kind, _)) if any_conversation && kind != "project" => Ok(None),
                _ => Err("Choose a connected project.".to_string()),
            }
        })
        .transpose()?
        .flatten();
    let home =
        if cfg!(test) || std::env::var_os("T2E_PROFILE_ROOT").is_some() || crate::dev::isolated() {
            Some(root.0.join("runner-home"))
        } else {
            std::env::var_os("HOME").map(PathBuf::from)
        };
    Ok((home, proj))
}
fn scopes(root: &ProfileRoot, project: Option<String>, runner: String) -> Result<Vec<Folder>> {
    let (home, proj) = resolve_paths(root, project)?;
    folders(runner.parse()?, home.as_deref(), proj.as_deref())
}
fn metadata(root: &Folder, dir: &Path, enabled: bool) -> Value {
    let base = root.base.join(root.rel);
    let key = dir.strip_prefix(&base).unwrap_or(dir).to_string_lossy();
    let file = dir.join(if enabled {
        "SKILL.md"
    } else {
        "SKILL.disabled.md"
    });
    let inside = base.canonicalize().is_ok_and(|canonical| {
        canonical == base
            && file
                .canonicalize()
                .is_ok_and(|p| p.starts_with(canonical) && p == file)
    });
    json!({"folder":format!("{}:{key}",root.rel),"name":dir.file_name().and_then(|v|v.to_str()).unwrap_or(""),"scope":root.kind,"enabled":enabled,"editable":inside})
}
fn list_rows(roots: &[Folder]) -> Result<Vec<Value>> {
    let mut out = vec![];
    for root in roots {
        let base = root.base.join(root.rel);
        if !base.is_dir() || !base.canonicalize().is_ok_and(|p| p == base) {
            continue;
        }
        for e in walkdir::WalkDir::new(&base)
            .max_depth(3)
            .follow_links(true)
            .into_iter()
            .filter_map(|r| r.ok())
        {
            if !e.file_type().is_file() {
                continue;
            }
            let enabled = match e.file_name().to_str() {
                Some("SKILL.md") => true,
                Some("SKILL.disabled.md") => false,
                _ => continue,
            };
            if let Some(dir) = e.path().parent() {
                out.push(metadata(root, dir, enabled));
            }
        }
    }
    out.sort_by_key(|v| {
        (
            v["name"].as_str().unwrap_or("").to_owned(),
            v["scope"].as_str().unwrap_or("").to_owned(),
        )
    });
    Ok(out)
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change {
    op: String,
    scope: String,
    folder: String,
    #[serde(default)]
    content: String,
    #[serde(default)]
    revision: String,
}
fn read_content(path: &Path, enabled: bool) -> Result<Value> {
    let f = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut txt = String::new();
    f.take(100001)
        .read_to_string(&mut txt)
        .map_err(|e| e.to_string())?;
    if txt.len() > 100000 {
        return Err("Skill document is too large.".into());
    }
    use sha2::{Digest, Sha256};
    Ok(
        json!({"content":txt,"enabled":enabled,"revision":format!("{}:{:x}",enabled,Sha256::digest(txt.as_bytes()))}),
    )
}
fn put(path: &Path, txt: &str, create: bool) -> Result<()> {
    if txt.len() > 100000
        || !txt.starts_with("---\n")
        || !txt.split("\n---").next().is_some_and(|head| {
            head.lines()
                .any(|l| l.starts_with("name:") && !l[5..].trim().is_empty())
        })
        || !txt.contains("\n---")
    {
        return Err("Include a YAML header with a skill name.".into());
    }
    let dir = path.parent().ok_or("Missing skill folder")?;
    let mut draft = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    draft
        .write_all(txt.as_bytes())
        .and_then(|_| draft.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    if create {
        draft.persist_noclobber(path)
    } else {
        draft.persist(path)
    }
    .map_err(|e| e.to_string())?;
    fs::File::open(dir)
        .and_then(|f| f.sync_all())
        .map_err(|e| e.to_string())
}
fn edit(roots: &[Folder], v: Change) -> Result<Value> {
    let creating = v.op == "create";
    let (prefix, name) = if creating {
        ("", v.folder.as_str())
    } else {
        v.folder.split_once(':').ok_or("Choose a listed skill.")?
    };
    let root = roots
        .iter()
        .find(|r| r.kind == v.scope && (creating || r.rel == prefix))
        .ok_or("Choose a skill scope.")?;
    if name.is_empty()
        || name.len() > 250
        || Path::new(name)
            .components()
            .any(|p| !matches!(p, Component::Normal(_)))
        || (creating
            && (name.len() > 64
                || !name
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')))
    {
        return Err("Invalid skill folder.".into());
    }
    let base = root.base.join(root.rel);
    if creating {
        let mut checked = root.base.clone();
        for part in Path::new(root.rel).components() {
            checked.push(part);
            if fs::symlink_metadata(&checked).is_ok_and(|m| m.file_type().is_symlink()) {
                return Err("Linked skill directories are read-only.".into());
            }
        }
        fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    }
    let dir = base.join(name);
    let allow_write = base.canonicalize().is_ok_and(|path| path == base);
    if v.op != "read" && !allow_write {
        return Err("Linked skill directories are read-only.".into());
    }
    let lock = fs::File::open(&base).map_err(|e| e.to_string())?;
    rustix::fs::flock(&lock, rustix::fs::FlockOperation::LockExclusive)
        .map_err(|e| e.to_string())?;
    let active = dir.join("SKILL.md");
    let inactive = dir.join("SKILL.disabled.md");
    if creating {
        fs::create_dir(&dir).map_err(|_| "This skill folder already exists.")?;
        if let Err(e) = put(&active, &v.content, true) {
            let _ = fs::remove_dir(&dir);
            return Err(e);
        }
        return Ok(metadata(root, &dir, true));
    }
    let enabled = active.is_file();
    let path = if enabled { &active } else { &inactive };
    if !list_rows(std::slice::from_ref(root))?
        .iter()
        .any(|row| row["folder"] == v.folder)
    {
        return Err("Choose a listed skill.".into());
    }
    let resolved = path.canonicalize().map_err(|e| e.to_string())?;
    if resolved.file_name() != path.file_name() || !resolved.starts_with(&base) {
        return Err("This document is outside the selected skill directory.".into());
    }
    let current = read_content(&resolved, enabled)?;
    if v.op == "read" {
        return Ok(current);
    }
    if metadata(root, &dir, enabled)["editable"] != true {
        return Err("Linked skill documents are read-only.".into());
    }
    if current["revision"] != v.revision {
        return Err("The skill changed. Reopen it before saving.".into());
    }
    match v.op.as_str() {
        "save" => put(path, &v.content, false)?,
        "enable" | "disable" => {
            let next = v.op == "enable";
            if next != enabled {
                let destination = if next { &active } else { &inactive };
                rustix::fs::renameat_with(
                    rustix::fs::CWD,
                    path,
                    rustix::fs::CWD,
                    destination,
                    rustix::fs::RenameFlags::NOREPLACE,
                )
                .map_err(|e| e.to_string())?;
                fs::File::open(&dir)
                    .and_then(|f| f.sync_all())
                    .map_err(|e| e.to_string())?;
            }
        }
        _ => return Err("Unknown skill operation.".into()),
    }
    Ok(Value::Null)
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct RunnerSkill {
    folder: String,
    name: String,
    scope: String,
    enabled: bool,
    editable: bool,
}

#[tauri::command(async)]
pub fn runner_skills(
    root: State<'_, ProfileRoot>,
    project: Option<String>,
    runner: String,
) -> Result<Vec<RunnerSkill>> {
    list_for(&root, project, runner)?
        .into_iter()
        .map(|v| serde_json::from_value(v).map_err(crate::err))
        .collect()
}
pub fn list_for(root: &ProfileRoot, project: Option<String>, runner: String) -> Result<Vec<Value>> {
    let (home, proj) = resolve_space(root, project, true)?;
    list_rows(&folders(runner.parse()?, home.as_deref(), proj.as_deref())?)
}
pub fn elsewhere(
    root: &ProfileRoot,
    project: Option<String>,
    runner: &str,
    known: &[Value],
) -> Result<Vec<Value>> {
    let mut names: std::collections::HashSet<String> = known
        .iter()
        .filter_map(|row| row["name"].as_str().map(str::to_owned))
        .collect();
    let mut found = vec![];
    for other in [RunnerId::Claude, RunnerId::Codex, RunnerId::Gemini] {
        let name = json!(other);
        if name == runner {
            continue;
        }
        let id = name.as_str().ok_or("Unknown runner.")?.to_owned();
        for folder in scopes(root, project.clone(), id)? {
            let base = folder.base.join(folder.rel);
            for row in list_rows(std::slice::from_ref(&folder))? {
                let title = row["name"].as_str().unwrap_or_default();
                let readable = row["enabled"] == true && row["editable"] == true;
                if !readable || !names.insert(title.to_owned()) {
                    continue;
                }
                let key = row["folder"].as_str().and_then(|f| f.split_once(':'));
                let path = key.map(|(_, inner)| base.join(inner));
                found.push(json!({"name":title,"runner":name,"scope":row["scope"],"folder":row["folder"],"path":path}));
            }
        }
    }
    Ok(found)
}
pub fn handle(
    root: &ProfileRoot,
    project: Option<String>,
    runner: String,
    change: Change,
) -> Result<Value> {
    let parsed: RunnerId = runner.parse()?;
    let (home, proj) = resolve_paths(root, project)?;
    let folders = folders(parsed, home.as_deref(), proj.as_deref())?;
    let mutating = matches!(change.op.as_str(), "create" | "save" | "enable" | "disable");
    if mutating {
        if let Some(h) = home.as_deref() {
            for rel in parsed.adapter().skill_folders() {
                let _ = fs::create_dir_all(h.join(rel));
            }
        }
    }
    let result = edit(&folders, change)?;
    if mutating {
        crate::onboarding::profiles::sync_shared_assets(&root.0, parsed, home.as_deref())?;
    }
    Ok(result)
}
const PACKAGE_FILES: usize = 200;
const PACKAGE_BYTES: u64 = 20 * 1024 * 1024;

pub struct Package {
    pub name: String,
    pub files: Vec<PathBuf>,
    pub bytes: u64,
    pub digest: String,
    dir: PathBuf,
}
impl Package {
    pub fn only_text(&self) -> bool {
        self.files.iter().all(|file| {
            file.extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| matches!(ext.to_ascii_lowercase().as_str(), "md" | "txt"))
        })
    }
}
fn open_plain(path: &Path) -> Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
        .open(path)
        .map_err(|_| "A skill file could not be read.")?;
    if !file.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err("A skill can only contain ordinary files.".into());
    }
    Ok(file)
}
fn pack(dir: &Path) -> Result<Package> {
    use sha2::{Digest, Sha256};
    let mut files = vec![];
    let mut bytes = 0;
    let mut hash = Sha256::new();
    let walk = walkdir::WalkDir::new(dir)
        .follow_links(false)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|e| !matches!(e.file_name().to_str(), Some(".git" | ".DS_Store")));
    for entry in walk {
        let entry = entry.map_err(|e| e.to_string())?;
        if entry.file_type().is_dir() {
            continue;
        }
        if !entry.file_type().is_file() {
            return Err(
                "This skill contains links or special files, so it cannot be added.".into(),
            );
        }
        let file = open_plain(entry.path())?;
        bytes += file.metadata().map_err(|e| e.to_string())?.len();
        let relative = entry.path().strip_prefix(dir).map_err(|e| e.to_string())?;
        files.push(relative.to_owned());
        if files.len() > PACKAGE_FILES || bytes > PACKAGE_BYTES {
            return Err(format!(
                "A skill can be added with up to {PACKAGE_FILES} files and 20 MB."
            ));
        }
        hash.update(relative.to_string_lossy().as_bytes());
        hash.update([0]);
        std::io::copy(&mut file.take(PACKAGE_BYTES), &mut hash).map_err(|e| e.to_string())?;
    }
    Ok(Package {
        name: dir
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("Choose a listed skill.")?
            .to_owned(),
        files,
        bytes,
        digest: format!("{:x}", hash.finalize()),
        dir: dir.to_owned(),
    })
}
pub fn package(
    root: &ProfileRoot,
    project: Option<String>,
    runner: &str,
    scope: &str,
    folder: &str,
) -> Result<Package> {
    for place in scopes(root, project, runner.to_owned())? {
        let listed = place.kind == scope
            && list_rows(std::slice::from_ref(&place))?.iter().any(|row| {
                row["folder"] == folder && row["enabled"] == true && row["editable"] == true
            });
        if let Some((_, name)) = folder.split_once(':').filter(|_| listed) {
            return pack(&place.base.join(place.rel).join(name));
        }
    }
    Err("Choose a listed skill.".into())
}
pub fn installed(
    root: &ProfileRoot,
    project: Option<String>,
    runner: &str,
    scope: &str,
    name: &str,
) -> Result<bool> {
    Ok(scopes(root, project, runner.to_owned())?
        .iter()
        .filter(|place| place.kind == scope)
        .any(|place| fs::symlink_metadata(place.base.join(place.rel).join(name)).is_ok()))
}
pub fn add(
    root: &ProfileRoot,
    project: Option<String>,
    runner: &str,
    scope: &str,
    package: &Package,
) -> Result<()> {
    let mut document = String::new();
    open_plain(&package.dir.join("SKILL.md"))?
        .take(100_001)
        .read_to_string(&mut document)
        .map_err(|e| e.to_string())?;
    let change = Change {
        op: "create".into(),
        scope: scope.into(),
        folder: package.name.clone(),
        content: document,
        revision: String::new(),
    };
    let created = handle(root, project.clone(), runner.into(), change)?;
    let target = scopes(root, project, runner.to_owned())?
        .iter()
        .filter(|place| place.kind == scope)
        .find_map(|place| {
            let (rel, name) = created["folder"].as_str()?.split_once(':')?;
            (rel == place.rel).then(|| place.base.join(rel).join(name))
        })
        .ok_or("The skill folder was not created.")?;
    let copied = copy_files(package, &target).and_then(|()| {
        if pack(&target)?.digest == package.digest {
            Ok(())
        } else {
            Err("The skill changed while it was being added.".into())
        }
    });
    if copied.is_err() {
        let _ = fs::remove_dir_all(&target);
    }
    copied
}
fn copy_files(package: &Package, target: &Path) -> Result<()> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    for file in package.files.iter().filter(|f| *f != Path::new("SKILL.md")) {
        let source = open_plain(&package.dir.join(file))?;
        let mode = source
            .metadata()
            .map_err(|e| e.to_string())?
            .permissions()
            .mode();
        let path = target.join(file);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut out = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(if mode & 0o100 == 0 { 0o644 } else { 0o755 })
            .open(path)
            .map_err(|e| e.to_string())?;
        std::io::copy(&mut source.take(PACKAGE_BYTES), &mut out).map_err(|e| e.to_string())?;
    }
    Ok(())
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct SkillDocument {
    content: String,
    enabled: bool,
    revision: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(untagged)]
pub enum SkillChange {
    Created(RunnerSkill),
    Document(SkillDocument),
    Empty,
}

#[tauri::command(async)]
pub fn runner_skill_change(
    root: State<'_, ProfileRoot>,
    project: Option<String>,
    runner: String,
    change: Change,
) -> Result<SkillChange> {
    serde_json::from_value(handle(&root, project, runner, change)?).map_err(crate::err)
}
fn command_description(path: &Path) -> String {
    let Ok(file) = fs::File::open(path) else {
        return String::new();
    };
    let mut text = String::new();
    let _ = file.take(8192).read_to_string(&mut text);
    let trimmed = text.trim_start();
    let body = if let Some(rest) = trimmed.strip_prefix("---\n") {
        if let Some((head, tail)) = rest.split_once("\n---") {
            if let Some(found) = head.lines().find_map(|line| {
                line.trim_start()
                    .strip_prefix("description:")
                    .map(|v| v.trim().trim_matches('"').trim_matches('\''))
                    .filter(|v| !v.is_empty())
            }) {
                return found.chars().take(160).collect();
            }
            tail
        } else {
            trimmed
        }
    } else {
        trimmed
    };
    body.lines()
        .map(str::trim)
        .map(|l| l.trim_start_matches('#').trim())
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .chars()
        .take(160)
        .collect()
}
pub fn list_commands(
    runner: RunnerId,
    home: Option<&Path>,
    project: Option<&Path>,
) -> Result<Vec<Value>> {
    let (rel, prefix) = runner.adapter().command_folder();
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (scope, base) in [("Project", project), ("User", home)] {
        let Some(base) = base else {
            continue;
        };
        let root = base.join(rel);
        let Ok(canonical) = root.canonicalize() else {
            continue;
        };
        if !canonical.is_dir() {
            continue;
        }
        for entry in walkdir::WalkDir::new(&canonical)
            .max_depth(3)
            .follow_links(false)
            .into_iter()
            .filter_map(|r| r.ok())
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("md") {
                continue;
            }
            let Ok(resolved) = path.canonicalize() else {
                continue;
            };
            if !resolved.starts_with(&canonical) {
                continue;
            }
            let Ok(relative) = path.strip_prefix(&canonical) else {
                continue;
            };
            let stem = relative.with_extension("");
            let parts: Vec<&str> = stem
                .components()
                .filter_map(|c| c.as_os_str().to_str())
                .collect();
            if parts.is_empty() {
                continue;
            }
            let name = parts.join(":");
            if !seen.insert((name.clone(), scope.to_owned())) {
                continue;
            }
            out.push(json!({
                "name": name,
                "description": command_description(&resolved),
                "insert": format!("{prefix}{name}"),
                "kind": "command",
                "enabled": true,
                "scope": scope,
                "builtin": false,
            }));
        }
    }
    for &(name, description) in runner.adapter().builtin_commands() {
        if seen.insert((name.to_owned(), "Built-in".into())) {
            out.push(json!({
                "name": name,
                "description": description,
                "insert": format!("/{name}"),
                "kind": "command",
                "enabled": true,
                "scope": "Built-in",
                "builtin": true,
            }));
        }
    }
    let rank = |scope: &str| match scope {
        "Project" => 0u8,
        "User" => 1,
        _ => 2,
    };
    out.sort_by_key(|v| {
        (
            rank(v["scope"].as_str().unwrap_or("")),
            v["name"].as_str().unwrap_or("").to_owned(),
        )
    });
    Ok(out)
}
pub fn commands_for(
    root: &ProfileRoot,
    project: Option<String>,
    runner: String,
) -> Result<Vec<Value>> {
    let (home, proj) = resolve_space(root, project, true)?;
    list_commands(runner.parse()?, home.as_deref(), proj.as_deref())
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct RunnerCommand {
    name: String,
    description: String,
    insert: String,
    kind: String,
    enabled: bool,
    scope: String,
    builtin: bool,
}

#[tauri::command(async)]
pub fn runner_commands(
    root: State<'_, ProfileRoot>,
    project: Option<String>,
    runner: String,
) -> Result<Vec<RunnerCommand>> {
    commands_for(&root, project, runner)?
        .into_iter()
        .map(|v| serde_json::from_value(v).map_err(crate::err))
        .collect()
}
#[cfg(test)]
#[path = "skills_tests.rs"]
mod tests;
