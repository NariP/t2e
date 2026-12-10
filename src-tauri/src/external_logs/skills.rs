use crate::{profile::ProfileRoot, workspace::model};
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
fn folders(runner: &str, home: Option<&Path>, project: Option<&Path>) -> Result<Vec<Folder>> {
    let rels: &[&str] = match runner {
        "claude" => &[".claude/skills"],
        "codex" => &[".agents/skills", ".codex/skills"],
        "gemini" => &[".gemini/skills"],
        _ => return Err("Unknown runner.".into()),
    };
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
fn scopes(root: &ProfileRoot, project: Option<String>, runner: String) -> Result<Vec<Folder>> {
    let proj = project
        .map(|id| {
            model::database(&root.0)?
                .query_row(
                    "SELECT path FROM spaces WHERE connected=1 AND kind='project' AND id=?",
                    [id],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .map(PathBuf::from)
                .ok_or_else(|| "Choose a connected project.".to_string())
        })
        .transpose()?;
    let home = if std::env::var_os("T2E_PROFILE_ROOT").is_some() || crate::dev::isolated() {
        Some(root.0.join("runner-home"))
    } else {
        std::env::var_os("HOME").map(PathBuf::from)
    };
    folders(&runner, home.as_deref(), proj.as_deref())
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
#[tauri::command(async)]
pub fn runner_skills(
    root: State<'_, ProfileRoot>,
    project: Option<String>,
    runner: String,
) -> Result<Vec<Value>> {
    list_for(&root, project, runner)
}
pub fn list_for(root: &ProfileRoot, project: Option<String>, runner: String) -> Result<Vec<Value>> {
    list_rows(&scopes(root, project, runner)?)
}
pub fn handle(
    root: &ProfileRoot,
    project: Option<String>,
    runner: String,
    change: Change,
) -> Result<Value> {
    edit(&scopes(root, project, runner)?, change)
}
#[tauri::command(async)]
pub fn runner_skill_change(
    root: State<'_, ProfileRoot>,
    project: Option<String>,
    runner: String,
    change: Change,
) -> Result<Value> {
    handle(&root, project, runner, change)
}
#[cfg(test)]
#[path = "skills_tests.rs"]
mod tests;
