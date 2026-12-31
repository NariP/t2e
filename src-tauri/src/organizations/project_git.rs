#[path = "project_git_features.rs"]
mod features;
use crate::{profile::ProfileRoot, workspace::model};
pub(crate) use features::{bind_feature, feature_id, has_repository, list_features, selection};
pub(crate) use parked::close_feature;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use rustix::fs::{flock, FlockOperation};
use serde_json::{json, Value};
use std::{
    fs::{self, File, OpenOptions},
    io::Read,
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
};

type Result<T> = std::result::Result<T, String>;
use crate::err;
const FILE_LIMIT: usize = 256 * 1024;
fn git_process(cwd: &Path) -> Command {
    let mut cmd = crate::git_pool::command();
    cmd.env("GIT_LITERAL_PATHSPECS", "1")
        .env("GIT_ALLOW_PROTOCOL", "file")
        .env("GIT_EDITOR", "/usr/bin/true")
        .env("GIT_SEQUENCE_EDITOR", "/usr/bin/false")
        .env("GIT_PAGER", "cat")
        .args([
            "-c",
            "commit.gpgSign=false",
            "-c",
            "rebase.updateRefs=false",
            "-c",
            "rebase.autoStash=false",
            "-c",
            "core.untrackedCache=false",
            "-c",
            "gc.auto=0",
        ])
        .current_dir(cwd)
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            "submodule.recurse=false",
        ]);
    cmd
}
pub(super) fn command(cwd: &Path, args: &[&str], limit: usize) -> Result<Vec<u8>> {
    command_as(cwd, args, limit, None)
}
pub(super) fn command_as(
    cwd: &Path,
    args: &[&str],
    limit: usize,
    committer: Option<(&str, &str)>,
) -> Result<Vec<u8>> {
    let _slot = crate::git_pool::acquire();
    let mut cmd = git_process(cwd);
    if let Some((name, email)) = committer {
        cmd.env("GIT_COMMITTER_NAME", name)
            .env("GIT_COMMITTER_EMAIL", email);
    }
    if matches!(
        args.first(),
        Some(
            &"worktree"
                | &"checkout"
                | &"checkout-index"
                | &"diff"
                | &"status"
                | &"rebase"
                | &"reset"
                | &"commit"
        )
    ) {
        let names = git_process(cwd)
            .args([
                "config",
                "--name-only",
                "--null",
                "--get-regexp",
                "^(filter\\..*\\.(clean|smudge|process|required)|merge\\..*\\.driver)$",
            ])
            .output()
            .map_err(err)?;
        if !names.status.success() && names.status.code() != Some(1) {
            return Err("Could not inspect repository filters.".into());
        }
        for key in names.stdout.split(|b| *b == 0).filter(|s| !s.is_empty()) {
            let key = std::str::from_utf8(key).map_err(err)?;
            if key.contains(['=', '\n', '\r']) {
                return Err("Unsupported repository filter name.".into());
            }
            let value = if key.starts_with("merge.") {
                "/usr/bin/false"
            } else if key.ends_with(".required") {
                "false"
            } else {
                ""
            };
            cmd.args(["-c", &format!("{key}={value}")]);
        }
    }
    let mut child = cmd
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(err)?;
    let mut out = Vec::new();
    let read = child
        .stdout
        .take()
        .ok_or("Missing Git output.")?
        .take(limit as u64 + 1)
        .read_to_end(&mut out);
    if read.is_err() || out.len() > limit {
        let _ = child.kill();
    }
    let status = child.wait().map_err(err)?;
    read.map_err(err)?;
    if out.len() > limit {
        return Err("Git output exceeds the display limit.".into());
    }
    if !status.success() {
        return Err("Git could not complete this repository operation.".into());
    }
    Ok(out)
}
pub(super) fn line(cwd: &Path, args: &[&str]) -> Result<String> {
    Ok(String::from_utf8(command(cwd, args, 16 * 1024)?)
        .map_err(err)?
        .trim_end_matches('\n')
        .to_owned())
}
fn common(cwd: &Path) -> Result<PathBuf> {
    PathBuf::from(line(
        cwd,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?)
    .canonicalize()
    .map_err(err)
}
fn usable_thread(thread: &str) -> Result<()> {
    if thread.len() != 32 || !thread.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid conversation ID.".into());
    }
    Ok(())
}
fn data_root(root: &Path) -> Result<PathBuf> {
    let root = root.canonicalize().map_err(err)?;
    let parent = root.join("worktrees");
    fs::create_dir_all(&parent).map_err(err)?;
    if parent.canonicalize().map_err(err)? != parent {
        return Err("Invalid worktree directory.".into());
    }
    Ok(parent)
}
pub(crate) fn migration_branch(path: &Path) -> Result<String> {
    line(path, &["branch", "--show-current"])
}
fn registered(db: &Connection, thread: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT CASE WHEN state='parked' THEN 'source' ELSE state END FROM project_features WHERE id=?1",
        [thread],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)
}
fn sharing(db: &Connection, thread: &str) -> Result<Vec<String>> {
    let fid: Option<String> = db
        .query_row(
            "SELECT feature_id FROM threads WHERE id=?1",
            [thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
        .flatten();
    let id = fid.as_deref().unwrap_or(thread);
    let mut threads = vec![id.to_owned()];
    threads.extend(
        db.prepare("SELECT id FROM threads WHERE feature_id=?1 AND id<>?1")
            .map_err(err)?
            .query_map([id], |r| r.get::<_, String>(0))
            .map_err(err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err)?,
    );

    threads.iter().try_for_each(|id| usable_thread(id))?;
    Ok(threads)
}
fn holder(db: &Connection, thread: &str) -> Result<String> {
    Ok(sharing(db, thread)?.swap_remove(0))
}
fn mapped_folder(tree: &Path, source: &Path) -> Result<PathBuf> {
    let foreign = || "The conversation worktree no longer belongs to the connected project.";
    if tree.canonicalize().map_err(err)? != tree || is_repository(tree) {
        return Err(foreign().into());
    }
    for (name, dir) in tree_members(tree)? {
        let origin = source.join(&name);
        if !origin.join(".git").exists()
            || common(&dir)? != common(&origin)?
            || PathBuf::from(line(&dir, &["rev-parse", "--show-toplevel"])?)
                .canonicalize()
                .map_err(err)?
                != dir
        {
            return Err(foreign().into());
        }
    }
    Ok(tree.to_path_buf())
}
fn nothing_checked_out(tree: &Path) -> bool {
    tree.is_dir() && tree.join(".git").symlink_metadata().is_err()
}
fn check_out_in_place(
    source: &Path,
    tree: &Path,
    branch: &str,
    start: &str,
    local: bool,
) -> Result<String> {
    let name = tree
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Worktree path must be UTF-8.")?;
    let staging = tree.with_file_name(format!("{name}.checkout"));
    let staged = staging.to_str().ok_or("Worktree path must be UTF-8.")?;
    let place = tree.to_str().ok_or("Worktree path must be UTF-8.")?;
    if staging.symlink_metadata().is_ok() {
        let _ = command(
            source,
            &["worktree", "remove", "--force", "--", staged],
            16384,
        );
        let _ = fs::remove_dir_all(&staging);
    }
    let mut args = vec!["worktree", "add", "--no-checkout"];
    if local {
        args.extend(["--", staged, branch]);
    } else {
        args.extend(["--no-track", "-b", branch, "--", staged, start]);
    }
    command(source, &args, 16384)?;
    let filled = fs::rename(staging.join(".git"), tree.join(".git"))
        .map_err(err)
        .and_then(|()| {
            let _ = fs::remove_dir(&staging);
            command(source, &["worktree", "repair", "--", place], 16384)
        })
        .and_then(|_| command(tree, &["reset", "--quiet"], 16384))
        .and_then(|_| {
            let _ = command(tree, &["checkout-index", "--all", "--quiet"], 16384);
            command(tree, &["ls-files", "--deleted"], 4 * 1024 * 1024)
        })
        .and_then(|missing| {
            if missing.is_empty() {
                Ok(())
            } else {
                Err("Git could not check out every file of the repository.".to_owned())
            }
        });
    if let Err(reason) = filled {
        let _ = fs::remove_file(tree.join(".git"));
        let _ = fs::remove_dir_all(&staging);
        let _ = command(source, &["worktree", "prune"], 16384);
        return Err(reason);
    }
    Ok(branch.to_owned())
}
fn mapped(tree: &Path, source: &Path) -> Result<PathBuf> {
    let source = source.canonicalize().map_err(err)?;
    if !is_repository(&source) {
        return mapped_folder(tree, &source);
    }
    let top = PathBuf::from(line(&source, &["rev-parse", "--show-toplevel"])?)
        .canonicalize()
        .map_err(err)?;
    let suffix = source.strip_prefix(&top).map_err(err)?;
    if tree.canonicalize().map_err(err)? == tree && nothing_checked_out(tree) {
        return Ok(tree.to_path_buf());
    }
    if tree.canonicalize().map_err(err)? != tree
        || common(tree)? != common(&source)?
        || PathBuf::from(line(tree, &["rev-parse", "--show-toplevel"])?)
            .canonicalize()
            .map_err(err)?
            != tree
    {
        return Err(
            "The conversation worktree no longer belongs to the connected repository.".into(),
        );
    }
    let location = tree.join(suffix).canonicalize().map_err(err)?;
    if !location.starts_with(tree) {
        return Err("Invalid conversation worktree path.".into());
    }
    Ok(location)
}
pub fn run_directory(
    db: &Connection,
    thread: &str,
    source: Option<String>,
) -> Result<Option<String>> {
    resolve_directory(db, thread, source, registered(db, thread)?.as_deref())
}
pub(crate) fn resolve_directory(
    db: &Connection,
    thread: &str,
    source: Option<String>,
    state: Option<&str>,
) -> Result<Option<String>> {
    let home = match usable_thread(thread) {
        Ok(()) => holder(db, thread)?,
        Err(_) => thread.to_owned(),
    };
    let shared = if home == thread {
        None
    } else {
        registered(db, &home)?
    };
    match shared.as_deref().or(state) {
        Some("active") => {
            usable_thread(thread)?;
            let db_path = Path::new(db.path().ok_or("Missing profile database path.")?);
            let parent = data_root(db_path.parent().ok_or("Missing profile root.")?)?;
            let cwd = mapped(
                &parent.join(&home),
                Path::new(source.as_deref().ok_or("Project unavailable.")?),
            )?;
            Ok(Some(cwd.to_string_lossy().into_owned()))
        }
        Some("removing") => {
            Err("Worktree removal is pending. Reopen the project tools before running.".into())
        }
        _ => Ok(source),
    }
}
fn changed_anywhere(cwd: &Path) -> Result<Vec<Value>> {
    if is_repository(cwd) {
        return changed(cwd);
    }
    let mut out = Vec::new();
    for (name, dir) in tree_members(cwd)? {
        for mut row in changed(&dir)? {
            let rel = format!("{name}/{}", row["path"].as_str().unwrap_or_default());
            row["path"] = Value::String(rel);
            out.push(row);
        }
    }
    Ok(out)
}
fn diff_place(cwd: &Path, rel: &str) -> Result<(PathBuf, String)> {
    if is_repository(cwd) {
        return Ok((cwd.to_path_buf(), rel.to_owned()));
    }
    let (name, rest) = rel
        .split_once('/')
        .ok_or("Select a file inside one of the project's repositories.")?;
    let dir = tree_members(cwd)?
        .into_iter()
        .find(|(member, _)| member == name)
        .map(|(_, dir)| dir)
        .ok_or("Select a file inside one of the project's repositories.")?;
    Ok((dir, rest.to_owned()))
}
const FINDER_NOTES: &str = ".DS_Store";

fn pending_changes(dir: &Path) -> Result<Vec<u8>> {
    command(
        dir,
        &["status", "--porcelain", "--untracked-files=normal"],
        4 * 1024 * 1024,
    )
}
fn removable(tree: &Path) -> Result<bool> {
    let clean = |dir: &Path| -> Result<bool> {
        Ok(pending_changes(dir)?.is_empty()
            && !line(
                dir,
                &[
                    "for-each-ref",
                    "--contains",
                    "HEAD",
                    "--format=%(refname)",
                    "refs/heads",
                ],
            )?
            .is_empty())
    };
    if is_repository(tree) {
        return clean(tree);
    }
    let members = tree_members(tree)?;
    let entries = fs::read_dir(tree)
        .map_err(err)?
        .flatten()
        .filter(|entry| entry.file_name() != FINDER_NOTES)
        .count();
    if entries != members.len() {
        return Ok(false);
    }
    for (_, dir) in &members {
        if !clean(dir)? {
            return Ok(false);
        }
    }
    Ok(true)
}
fn remove_tree(source: &Path, tree: &Path) -> Result<()> {
    remove_checkout(source, tree, false)
}
fn remove_checkout(source: &Path, tree: &Path, confirmed: bool) -> Result<()> {
    let remove = |repo: &Path, dir: &Path| -> Result<()> {
        let path = dir.to_str().ok_or("Invalid worktree path.")?;
        let mut args = vec!["worktree", "remove"];
        if confirmed {
            args.push("--force");
        }
        args.extend(["--", path]);
        command(repo, &args, 16384)?;
        Ok(())
    };
    if is_repository(tree) {
        return remove(source, tree);
    }
    for (name, dir) in tree_members(tree)? {
        remove(&source.join(name), &dir)?
    }
    if confirmed {
        return fs::remove_dir_all(tree).map_err(err);
    }
    let _ = fs::remove_file(tree.join(FINDER_NOTES));
    fs::remove_dir(tree).map_err(err)
}
fn changed(cwd: &Path) -> Result<Vec<Value>> {
    let data = command(
        cwd,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--ignore-submodules=all",
            "--untracked-files=all",
            "--",
            ".",
        ],
        4 * 1024 * 1024,
    )?;
    let prefix = line(cwd, &["rev-parse", "--show-prefix"])?;
    let mut out = Vec::new();
    for row in data.split(|c| *c == 0).filter(|row| row.len() > 3) {
        let entry = std::str::from_utf8(row).map_err(|_| "A changed filename is not UTF-8.")?;
        if let Some(rel) = entry.get(3..).and_then(|p| p.strip_prefix(&prefix)) {
            out.push(json!({"path":rel,"status":&entry[..2]}));
        }
    }
    Ok(out)
}
pub(super) fn read_scoped(root: &Path, rel: &str) -> Result<Option<String>> {
    use rustix::fs::{openat, Mode, OFlags};
    let components: Vec<_> = Path::new(rel).components().collect();
    if components.is_empty()
        || components
            .iter()
            .any(|c| !matches!(c,Component::Normal(seg) if !seg.eq_ignore_ascii_case(".git")))
    {
        return Err("Select a file inside the connected project.".into());
    }
    let mut dir = File::open(root).map_err(err)?;
    for (i, part) in components.iter().enumerate() {
        let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK;
        let flags = if i + 1 == components.len() {
            flags
        } else {
            flags | OFlags::DIRECTORY
        };
        match openat(&dir, part.as_os_str(), flags, Mode::empty()) {
            Ok(fd) => dir = File::from(fd),
            Err(rustix::io::Errno::NOENT) => return Ok(None),
            Err(_) => return Err("Only regular files within the project can be opened.".into()),
        }
    }
    if !dir.metadata().map_err(err)?.is_file() {
        return Err("Choose a regular project file.".into());
    }
    let mut bytes = Vec::new();
    dir.take(FILE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() > FILE_LIMIT {
        return Err("The file exceeds the text viewer limit.".into());
    }
    if bytes.contains(&0) {
        return Err("This file contains binary data.".into());
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| "This file is not UTF-8 text.".into())
}
pub(crate) fn worktree_state(db: &Connection, thread: &str, state: &str) -> Result<()> {
    let now = crate::clock::now();
    let guard = if db.is_autocommit() {
        Some(
            rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate)
                .map_err(err)?,
        )
    } else {
        None
    };
    let tx = guard.as_deref().unwrap_or(db);
    let state = if state == "source" { "parked" } else { state };
    tx.execute("INSERT INTO project_features(id,project_id,title,branch,state,created_at,last_active_at) SELECT id,space_id,title,'',?2,?3,?3 FROM threads WHERE id=?1 ON CONFLICT(id) DO UPDATE SET state=excluded.state,last_active_at=excluded.last_active_at",params![thread,state,now]).map_err(err)?;
    tx.execute(
        "UPDATE project_features SET state=?2,last_active_at=?3 WHERE id=?1",
        params![thread, state, now],
    )
    .map_err(err)?;
    tx.execute(
        "UPDATE threads SET feature_id=?1,writes_feature=1 WHERE id=?1 AND feature_id IS NULL",
        [thread],
    )
    .map_err(err)?;
    if let Some(tx) = guard {
        tx.commit().map_err(err)?;
    }
    Ok(())
}
fn directory_state(db: &Connection, thread: &str, tree: &Path, source: &Path) -> Result<Value> {
    let active = registered(db, thread)?.as_deref() == Some("active");
    let path = if tree.exists() {
        Some(mapped(tree, source)?)
    } else {
        None
    };
    Ok(json!({"active":active,"path":path}))
}
fn open_tree_lock(parent: &Path, thread: &str) -> Result<File> {
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(parent.join(format!("{thread}.lock")))
        .map_err(err)?;
    Ok(lock)
}
fn tree_lock(parent: &Path, thread: &str) -> Result<File> {
    let lock = open_tree_lock(parent, thread)?;
    flock(&lock, FlockOperation::LockExclusive).map_err(err)?;
    Ok(lock)
}
pub(super) fn lock_for_command(root: &Path, thread: &str) -> Result<File> {
    usable_thread(thread)?;
    let home = holder(&model::database(root)?, thread)?;
    tree_lock(&data_root(root)?, &home)
}
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct WorktreeIsolation {
    pub branch: String,
    pub path: String,
    #[serde(skip)]
    pub folder: Option<String>,
    #[serde(skip)]
    pub repositories: Vec<String>,
    #[serde(skip)]
    pub waiting_for: Option<String>,
}

const FOLDER_REPOSITORIES: usize = 16;
const SCANNED_FOLDERS: usize = 512;

pub(crate) fn repositories(folder: &Path, depth: usize, limit: usize) -> Vec<PathBuf> {
    let mut found = vec![];
    let mut level = vec![folder.to_path_buf()];
    for _ in 0..depth {
        let mut next = vec![];
        for dir in level {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            let mut children: Vec<PathBuf> = entries
                .flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .filter(|e| {
                    let name = e.file_name();
                    let name = name.to_string_lossy();
                    !name.starts_with('.') && name != "node_modules"
                })
                .map(|e| e.path())
                .collect();
            children.sort();
            for child in children {
                if found.len() >= limit {
                    return found;
                }
                if child.join(".git").symlink_metadata().is_ok() {
                    found.push(child);
                } else if next.len() < SCANNED_FOLDERS {
                    next.push(child);
                }
            }
        }
        level = next;
    }
    found
}

fn is_repository(dir: &Path) -> bool {
    line(dir, &["rev-parse", "--is-inside-work-tree"]).as_deref() == Ok("true")
}

fn members(source: &Path) -> Vec<(String, PathBuf)> {
    repositories(source, 1, FOLDER_REPOSITORIES + 1)
        .into_iter()
        .filter(|dir| {
            dir.canonicalize().ok().as_deref() == Some(dir.as_path())
                && line(dir, &["rev-parse", "--show-toplevel"])
                    .ok()
                    .and_then(|top| PathBuf::from(top).canonicalize().ok())
                    .as_deref()
                    == Some(dir.as_path())
                && line(dir, &["rev-parse", "--verify", "HEAD"]).is_ok()
        })
        .filter_map(|dir| {
            let name = dir.file_name()?.to_str()?.to_owned();
            Some((name, dir))
        })
        .collect()
}

fn tree_members(tree: &Path) -> Result<Vec<(String, PathBuf)>> {
    let mut out = vec![];
    for entry in fs::read_dir(tree).map_err(err)? {
        let entry = entry.map_err(err)?;
        if !entry.file_type().map_err(err)?.is_dir()
            || entry.path().join(".git").symlink_metadata().is_err()
        {
            continue;
        }
        let name = entry
            .file_name()
            .to_str()
            .ok_or("Worktree path must be UTF-8.")?
            .to_owned();
        out.push((name, entry.path()));
    }
    out.sort();
    Ok(out)
}

fn add_members(
    source: &Path,
    tree: &Path,
    repos: &[(String, PathBuf)],
    branch: Option<&str>,
) -> Result<()> {
    fs::create_dir_all(tree).map_err(err)?;
    for (name, repo) in repos {
        let dest = tree.join(name);
        if dest.try_exists().map_err(err)? {
            continue;
        }
        let dest = dest.to_str().ok_or("Worktree path must be UTF-8.")?;
        let mut args = vec!["worktree", "add"];
        match branch {
            Some(branch) => args.extend(["-b", branch]),
            None => args.push("--detach"),
        }
        args.extend(["--", dest, "HEAD"]);
        command(repo, &args, 16384)?;
    }
    mapped(tree, source).map(|_| ())
}

fn named_members(source: &Path, changes: Option<&[String]>) -> Result<Vec<(String, PathBuf)>> {
    let all = members(source);
    let Some(names) = changes else {
        return Ok(all);
    };
    if all.is_empty() || all.len() > FOLDER_REPOSITORIES {
        return Ok(all);
    }
    if let Some(unknown) = names
        .iter()
        .find(|name| !all.iter().any(|(repo, _)| repo == *name))
    {
        let known: Vec<&str> = all.iter().map(|(repo, _)| repo.as_str()).collect();
        return Err(format!(
            "Unknown repository {unknown}. This project folder has: {}.",
            known.join(", ")
        ));
    }
    Ok(all
        .into_iter()
        .filter(|(repo, _)| names.contains(repo))
        .collect())
}

pub fn check_changes(db: &Connection, project: &str, changes: &[String]) -> Result<()> {
    let raw = db
        .query_row(
            "SELECT path FROM spaces WHERE id=?1 AND kind='project' AND connected=1",
            [project],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(err)?
        .flatten();
    let Some(source) = raw.and_then(|path| PathBuf::from(path).canonicalize().ok()) else {
        return Ok(());
    };
    if is_repository(&source) {
        let own = source.file_name().and_then(|name| name.to_str());
        let named_itself = |name: &String| name == "." || Some(name.as_str()) == own;
        if changes.iter().all(named_itself) {
            return Ok(());
        }
        return Err("This project is one repository. Use changes:[\".\"].".into());
    }
    named_members(&source, Some(changes)).map(|_| ())
}

fn isolate_folder(
    root: &Path,
    db: &Connection,
    thread: &str,
    source: &Path,
    changes: Option<&[String]>,
) -> Result<Option<WorktreeIsolation>> {
    let all = members(source).len();
    if all == 0 || all > FOLDER_REPOSITORIES {
        return Ok(None);
    }
    let repos = named_members(source, changes)?;
    let parent = data_root(root)?;
    let home = holder(db, thread)?;
    let thread = home.as_str();
    let tree = parent.join(thread);
    let _guard = tree_lock(&parent, thread)?;
    parked::revive(db, thread, source, &tree)?;
    if tree.try_exists().map_err(err)? {
        mapped(&tree, source)?;
    }
    fs::create_dir_all(&tree).map_err(err)?;
    let branch = features::checkout(root, db, thread, &repos, &tree, false)?;
    parked::put_back(&tree)?;
    for (_, dir) in tree_members(&tree)? {
        if line(&dir, &["branch", "--show-current"])?.is_empty() {
            command(&dir, &["checkout", "-b", &branch], 16384)?;
        }
    }
    worktree_state(db, thread, "active")?;
    Ok(Some(WorktreeIsolation {
        branch,
        path: tree.to_string_lossy().into_owned(),
        folder: Some(source.to_string_lossy().into_owned()),
        repositories: tree_members(&tree)?
            .into_iter()
            .map(|(name, _)| name)
            .collect(),
        waiting_for: None,
    }))
}

fn pick_branch(source: &Path, thread: &str) -> Result<String> {
    features::feature_name(
        "feat",
        &format!("task-{}", &thread[..8]),
        &[(".".into(), source.to_owned())],
    )
}
pub fn isolate_for_task(
    root: &Path,
    db: &Connection,
    thread: &str,
) -> Result<Option<WorktreeIsolation>> {
    isolate(root, db, thread, None)
}

pub fn named_changes(raw: &Value) -> Result<Option<Vec<String>>> {
    if raw.is_null() {
        return Ok(None);
    }
    let wrong = || {
        "changes is a list of the repository folders this task edits, or [] when it edits none."
            .to_owned()
    };
    let items = raw.as_array().ok_or_else(wrong)?;
    if items.len() > FOLDER_REPOSITORIES {
        return Err(format!(
            "changes takes up to {FOLDER_REPOSITORIES} repository folders."
        ));
    }
    let mut names: Vec<String> = Vec::new();
    for item in items {
        let name = item
            .as_str()
            .map(str::trim)
            .filter(|name| !name.is_empty() && name.chars().count() <= 120)
            .ok_or_else(wrong)?;
        if !names.iter().any(|known| known == name) {
            names.push(name.to_owned());
        }
    }
    Ok(Some(names))
}

pub fn scope_decided(db: &Connection, thread: &str) -> Result<bool> {
    if usable_thread(thread).is_err() {
        return Ok(false);
    }
    let empty:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM threads WHERE id=?1 AND feature_id IS NOT NULL AND writes_feature=0)",[thread],|r|r.get(0)).map_err(err)?;
    Ok(empty || registered(db, &holder(db, thread)?)?.is_some())
}

pub fn existing_isolation(
    root: &Path,
    db: &Connection,
    thread: &str,
) -> Result<Option<WorktreeIsolation>> {
    usable_thread(thread)?;
    let raw = db.query_row(
        "SELECT s.path FROM spaces s JOIN threads t ON t.space_id=s.id WHERE t.id=?1 AND s.kind='project' AND s.connected=1",
        [thread], |r| r.get::<_,Option<String>>(0),
    ).optional().map_err(err)?.flatten();
    let Some(source) = raw.and_then(|path| PathBuf::from(path).canonicalize().ok()) else {
        return Ok(None);
    };
    let parent = data_root(root)?;
    let home = holder(db, thread)?;
    let tree = parent.join(&home);
    let _guard = tree_lock(&parent, &home)?;
    parked::revive(db, &home, &source, &tree)?;
    if registered(db, &home)?.as_deref() != Some("active") || !tree.try_exists().map_err(err)? {
        return Ok(None);
    }
    describe(&tree, &source)
}

fn describe(tree: &Path, source: &Path) -> Result<Option<WorktreeIsolation>> {
    let cwd = mapped(tree, source)?;
    let whole = is_repository(source);
    if whole && !nothing_checked_out(tree) {
        return Ok(Some(WorktreeIsolation {
            branch: line(tree, &["branch", "--show-current"])?,
            path: cwd.to_string_lossy().into_owned(),
            folder: None,
            repositories: vec![],
            waiting_for: None,
        }));
    }
    let members = if whole { vec![] } else { tree_members(tree)? };
    let mut branch = String::new();
    for (_, dir) in &members {
        branch = line(dir, &["branch", "--show-current"])?;
        if !branch.is_empty() {
            break;
        }
    }
    let project = source.to_string_lossy().into_owned();
    Ok(Some(WorktreeIsolation {
        branch,
        path: tree.to_string_lossy().into_owned(),
        folder: (!whole).then(|| project.clone()),
        waiting_for: members.is_empty().then_some(project),
        repositories: members.into_iter().map(|(name, _)| name).collect(),
    }))
}

pub fn open_workspace(
    root: &Path,
    db: &Connection,
    thread: &str,
) -> Result<Option<WorktreeIsolation>> {
    usable_thread(thread)?;
    let raw = db.query_row(
        "SELECT s.path FROM spaces s JOIN threads t ON t.space_id=s.id WHERE t.id=?1 AND s.kind='project' AND s.connected=1",
        [thread], |r| r.get::<_,Option<String>>(0),
    ).optional().map_err(err)?.flatten();
    let Some(source) = raw.and_then(|path| PathBuf::from(path).canonicalize().ok()) else {
        return Ok(None);
    };
    if is_repository(&source) {
        let top = line(&source, &["rev-parse", "--show-toplevel"])
            .ok()
            .and_then(|top| PathBuf::from(top).canonicalize().ok());
        if top.as_deref() != Some(source.as_path()) {
            return isolate_for_task(root, db, thread);
        }
        if line(&source, &["rev-parse", "--verify", "HEAD"]).is_err() {
            return Ok(None);
        }
    } else {
        let repositories = members(&source).len();
        if repositories == 0 || repositories > FOLDER_REPOSITORIES {
            return Ok(None);
        }
    }
    let parent = data_root(root)?;
    if is_repository(&parent) {
        return isolate_for_task(root, db, thread);
    }
    let home = holder(db, thread)?;
    let tree = parent.join(&home);
    let _guard = tree_lock(&parent, &home)?;
    parked::revive(db, &home, &source, &tree)?;
    let made = !tree.try_exists().map_err(err)?;
    fs::create_dir_all(&tree).map_err(err)?;
    let described = match describe(&tree, &source) {
        Ok(described) => described,
        Err(reason) => {
            if made {
                let _ = fs::remove_dir(&tree);
            }
            return Err(reason);
        }
    };
    worktree_state(db, &home, "active")?;
    Ok(described)
}

pub fn has_workspace(db: &Connection, thread: &str) -> Result<bool> {
    if usable_thread(thread).is_err() {
        return Ok(false);
    }
    Ok(registered(db, &holder(db, thread)?)?.as_deref() == Some("active"))
}

pub fn view_directory(
    db: &Connection,
    thread: &str,
    source: Option<String>,
) -> Result<Option<String>> {
    let running = run_directory(db, thread, source.clone())?;
    let empty = running.as_deref().is_some_and(|dir| {
        running != source && fs::read_dir(dir).is_ok_and(|mut entries| entries.next().is_none())
    });
    Ok(if empty { source } else { running })
}

pub fn apply_changes(
    root: &Path,
    db: &Connection,
    thread: &str,
    changes: Option<&[String]>,
) -> Result<Option<WorktreeIsolation>> {
    match changes {
        None => isolate_for_task(root, db, thread),
        Some([]) => {
            usable_thread(thread)?;
            if feature_id(db, thread)?.is_none() {
                worktree_state(db, thread, "source")?;
            }
            db.execute("UPDATE threads SET writes_feature=0 WHERE id=?1", [thread])
                .map_err(err)?;
            Ok(None)
        }
        Some(names) => isolate_changes(root, db, thread, names),
    }
}

pub fn isolate_changes(
    root: &Path,
    db: &Connection,
    thread: &str,
    changes: &[String],
) -> Result<Option<WorktreeIsolation>> {
    if changes.is_empty() {
        return Ok(None);
    }
    isolate(root, db, thread, Some(changes))
}

fn isolate(
    root: &Path,
    db: &Connection,
    thread: &str,
    changes: Option<&[String]>,
) -> Result<Option<WorktreeIsolation>> {
    usable_thread(thread)?;
    let raw = db.query_row(
        "SELECT s.path FROM spaces s JOIN threads t ON t.space_id=s.id WHERE t.id=?1 AND s.kind='project' AND s.connected=1",
        [thread], |r| r.get::<_,Option<String>>(0),
    ).optional().map_err(err)?.flatten();
    let Some(raw) = raw else {
        return Ok(None);
    };
    let source = Path::new(&raw);
    if !source.try_exists().map_err(err)? {
        return Ok(None);
    }
    let source = source.canonicalize().map_err(err)?;
    if !is_repository(&source) {
        return isolate_folder(root, db, thread, &source, changes);
    }
    if line(&source, &["rev-parse", "--verify", "HEAD"]).is_err() {
        return Ok(None);
    }
    let parent = data_root(root)?;
    let home = holder(db, thread)?;
    let thread = home.as_str();
    let tree = parent.join(thread);
    let _guard = tree_lock(&parent, thread)?;
    parked::revive(db, thread, &source, &tree)?;
    if !tree.join(".git").exists() {
        features::checkout(
            root,
            db,
            thread,
            &[(".".into(), source.clone())],
            &tree,
            tree.exists(),
        )?;
    }
    let cwd = mapped(&tree, &source)?;
    parked::put_back(&tree)?;
    let mut branch = line(&tree, &["branch", "--show-current"])?;
    if branch.is_empty() {
        branch = pick_branch(&source, thread)?;
        let sha = line(&tree, &["rev-parse", "HEAD"])?;
        db.execute(
            "UPDATE project_features SET branch=?2,worktrees=?3 WHERE id=?1",
            params![
                thread,
                branch,
                json!({".":{"branch":branch,"app_owned":true,"start_sha":sha}}).to_string()
            ],
        )
        .map_err(err)?;
        command(&tree, &["checkout", "-b", &branch], 16384)?;
    }
    worktree_state(db, thread, "active")?;
    Ok(Some(WorktreeIsolation {
        branch,
        path: cwd.to_string_lossy().into_owned(),
        folder: None,
        repositories: vec![],
        waiting_for: None,
    }))
}

pub fn active_branch(db: &Connection, thread: &str) -> Result<Option<String>> {
    if usable_thread(thread).is_err() {
        return Ok(None);
    }
    let home = holder(db, thread)?;
    let thread = home.as_str();
    if registered(db, thread)?.as_deref() != Some("active") {
        return Ok(None);
    }
    let Some(root) = db
        .path()
        .filter(|p| !p.is_empty())
        .and_then(|p| Path::new(p).parent())
    else {
        return Ok(None);
    };
    let tree = root.join("worktrees").join(thread);
    if !tree.try_exists().map_err(err)? {
        return Ok(None);
    }
    if !is_repository(&tree) {
        for (_, dir) in tree_members(&tree)? {
            let branch = line(&dir, &["branch", "--show-current"])?;
            if !branch.is_empty() {
                return Ok(Some(branch));
            }
        }
        return Ok(None);
    }
    let branch = line(&tree, &["branch", "--show-current"])?;
    Ok((!branch.is_empty()).then_some(branch))
}

pub(crate) fn read_repo(
    dir: &Path,
    operation: &str,
    target: Option<&str>,
    query: Option<&str>,
    limit: usize,
) -> Result<Value> {
    let top = PathBuf::from(line(dir, &["rev-parse", "--show-toplevel"])?);
    match operation {
        "state" => {
            let branch = line(&top, &["branch", "--show-current"]).unwrap_or_default();
            let head = line(&top, &["rev-parse", "HEAD"]).ok();
            let raw_status = String::from_utf8_lossy(&command(
                &top,
                &["status", "--short", "--", "."],
                FILE_LIMIT,
            )?)
            .into_owned();
            let changed = raw_status.lines().filter(|l| !l.trim().is_empty()).count();
            Ok(json!({
                "branch": branch,
                "head": head,
                "changed": changed,
                "status": raw_status,
            }))
        }
        "diff" | "changes" => {
            let status = String::from_utf8_lossy(&command(
                &top,
                &["status", "--short", "--", "."],
                FILE_LIMIT,
            )?)
            .into_owned();
            let mut args = vec!["diff", "--no-ext-diff", "--no-textconv", "--relative"];
            if line(&top, &["rev-parse", "HEAD"]).is_ok() {
                args.push("HEAD");
            }
            args.extend(["--", "."]);
            let diff = String::from_utf8_lossy(&command(&top, &args, FILE_LIMIT)?).into_owned();
            Ok(json!({"status": status, "diff": diff}))
        }
        "branches" => {
            let cap = limit.clamp(1, 50);
            let raw = String::from_utf8_lossy(&command(
                &top,
                &[
                    "for-each-ref",
                    "--sort=-committerdate",
                    "--format=%(refname:short)\t%(authorname)\t%(authoremail)\t%(committerdate:iso-strict)\t%(subject)",
                    "refs/heads",
                    "refs/remotes",
                ],
                FILE_LIMIT,
            )?)
            .into_owned();
            let filter = query
                .map(|q| q.trim().to_lowercase())
                .filter(|q| !q.is_empty());
            let mut items = Vec::new();
            let mut total = 0usize;
            for entry in raw.lines() {
                let mut cols = entry.splitn(5, '\t');
                let name = cols.next().unwrap_or("");
                if name.is_empty() {
                    continue;
                }
                let author = cols.next().unwrap_or("");
                let email = cols.next().unwrap_or("");
                let date = cols.next().unwrap_or("");
                let subject = cols.next().unwrap_or("");
                if let Some(q) = &filter {
                    let hay = format!("{name} {author} {email} {subject}").to_lowercase();
                    if !hay.contains(q) {
                        continue;
                    }
                }
                total += 1;
                if items.len() < cap {
                    items.push(json!({
                        "name": name,
                        "author": author,
                        "email": email,
                        "date": date,
                        "subject": subject,
                    }));
                }
            }
            Ok(json!({"branches": items, "total": total}))
        }
        "log" => {
            let cap = limit.clamp(1, 30);
            let count_arg = format!("-n{cap}");
            let mut args = vec![
                "log",
                count_arg.as_str(),
                "--date=iso-strict",
                "--format=%H\t%an\t%ae\t%ad\t%s",
            ];
            if let Some(t) = target.map(str::trim).filter(|s| !s.is_empty()) {
                if t.starts_with('-') || t.contains('\0') {
                    return Err("Invalid git log target.".into());
                }
                args.push(t);
            }
            let raw = String::from_utf8_lossy(&command(&top, &args, FILE_LIMIT)?).into_owned();
            let commits: Vec<Value> = raw
                .lines()
                .filter_map(|entry| {
                    let mut cols = entry.splitn(5, '\t');
                    let sha = cols.next()?.trim();
                    if sha.is_empty() {
                        return None;
                    }
                    Some(json!({
                        "sha": sha,
                        "author": cols.next().unwrap_or(""),
                        "email": cols.next().unwrap_or(""),
                        "date": cols.next().unwrap_or(""),
                        "subject": cols.next().unwrap_or(""),
                    }))
                })
                .collect();
            Ok(json!({"commits": commits}))
        }
        _ => Err(format!("Unsupported git read operation: {operation}")),
    }
}

pub(crate) fn thread_repo_dir(root: &Path, thread: &str) -> Result<PathBuf> {
    Ok(super::git_actions::run_location(root, thread)?.cwd)
}

pub(crate) fn brief_for_screen_task(
    root: &Path,
    db: &Connection,
    thread: &str,
    request: &str,
    text: &str,
) -> Result<String> {
    if !model::delegation::starts_task(db, thread, request)? {
        return Ok(text.to_owned());
    }
    if db.query_row("SELECT EXISTS(SELECT 1 FROM threads WHERE id=?1 AND feature_id IS NOT NULL AND writes_feature=0)",[thread],|r|r.get::<_,bool>(0)).map_err(err)?{return Ok(text.to_owned())}

    let placed = if scope_decided(db, thread)? {
        existing_isolation(root, db, thread)
    } else {
        open_workspace(root, db, thread)
    };
    let info = match placed {
        Ok(Some(info)) => info,
        Ok(None) => return Ok(text.to_owned()),
        Err(reason) => {
            model::delegation::abandon(db, thread, request, &reason)?;
            return Err(reason);
        }
    };
    let merge_allowed = crate::today::bots::allowed_actions(db, thread)
        .is_ok_and(|kinds| kinds.iter().any(|kind| kind == "merge"));
    Ok(format!(
        "{text}\n\n{}",
        worktree_instruction_with_merge(&info, merge_allowed)
    ))
}
pub fn worktree_instruction_with_merge(info: &WorktreeIsolation, merge_allowed: bool) -> String {
    let WorktreeIsolation {
        branch,
        path,
        folder,
        repositories,
        waiting_for,
    } = info;
    if let Some(project) = waiting_for {
        let ask = match folder {
            Some(_) => "call T2E task_changes {\"changes\":[\"<repository folder>\"]} first; its worktree then appears in the workspace under that name",
            None => "call T2E task_changes {\"changes\":[\".\"]} first; the repository is then checked out into the workspace",
        };
        return format!(
            "Your workspace is {path} and it starts empty. The project is in {project}: read it there. To change a repository, {ask}, on its own branch, and you edit and commit there. A task that changes no repository needs no call. Do not create other Git worktrees."
        );
    }
    let place = match folder {
        Some(folder) => format!(
            "These repositories of the project folder {folder} each have an isolated worktree under {path}, named after the repository folder, on branch {branch}: {}. \
             Change files only in those worktrees. Read everything else from {folder} without changing it, and name in your report any other repository that has to change.",
            repositories.join(", ")
        ),
        None => format!("Work only in the isolated Git worktree {path} on branch {branch}."),
    };
    let merge = if merge_allowed {
        format!(
            "Commit verified changes to {branch}. Standing approval allows fast-forward merging verified changes into main or the base branch without force-push; stop and report if conflicts or unrelated test failures appear."
        )
    } else {
        format!(
            "Commit verified changes to {branch}. Do not merge directly into main or the base branch. \
             Include the branch in your completion report for review and user approval before merging."
        )
    };
    format!("{place} Do not create other Git worktrees. {merge} Share this feature worktree across conversations. Commit on {branch}. The app cleans it up after merge into the base or parks it after seven idle days.")
}

pub fn handle(root: &Path, thread: &str, action: &str, rel: Option<&str>) -> Result<Value> {
    usable_thread(thread)?;
    let mut db = model::database(root)?;
    let raw:String=db.query_row("SELECT s.path FROM spaces s JOIN threads t ON t.space_id=s.id WHERE t.id=?1 AND s.kind='project' AND s.connected=1",[thread],|r|r.get(0)).map_err(|_|"Choose a connected project conversation.")?;
    let source = PathBuf::from(raw).canonicalize().map_err(err)?;
    if action == "listFeatures" {
        let project = model::thread_space(&db, thread).map_err(err)?;
        let (_, path): (String, String) = db
            .query_row(
                "SELECT org,path FROM spaces WHERE id=? AND kind='project' AND connected=1",
                [&project],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(err)?;
        if Path::new(&path).canonicalize().map_err(err)? != source {
            return Err("Project path changed.".into());
        }
        return Ok(json!(list_features(&db, &project)?));
    }
    let parent = data_root(root)?;
    let sharers = sharing(&db, thread)?;
    let thread = sharers[0].as_str();
    let tree = parent.join(thread);
    if action == "closeFeature" {
        return parked::close_feature(root, &db, thread);
    }
    let _guard = tree_lock(&parent, thread)?;
    features::touch(&db, thread)?;
    let state = registered(&db, thread)?;
    if matches!(state.as_deref(), Some("merged" | "closed")) {
        return Err("Choose an open feature to continue.".into());
    }
    if state.as_deref() == Some("removing") {
        worktree_state(&db, thread, if tree.exists() { "active" } else { "source" })?;
    }
    match action {
        "status" => directory_state(&db, thread, &tree, &source),
        "isolate" => {
            parked::revive(&db, thread, &source, &tree)?;
            if !is_repository(&source) {
                let repos = members(&source);
                if repos.is_empty() || repos.len() > FOLDER_REPOSITORIES {
                    return Err("This project folder has no Git repository to isolate.".into());
                }
                add_members(&source, &tree, &repos, None)?;
            } else if tree.try_exists().map_err(err)? && nothing_checked_out(&tree) {
                features::checkout(
                    root,
                    &db,
                    thread,
                    &[(".".into(), source.clone())],
                    &tree,
                    true,
                )?;
            } else if !tree.try_exists().map_err(err)? {
                let name = tree.to_str().ok_or("Worktree path must be UTF-8.")?;
                command(
                    &source,
                    &["worktree", "add", "--detach", "--", name, "HEAD"],
                    16384,
                )?;
            }
            mapped(&tree, &source)?;
            parked::put_back(&tree)?;
            worktree_state(&db, thread, "active")?;
            directory_state(&db, thread, &tree, &source)
        }
        "source" => {
            worktree_state(&db, thread, "source")?;
            parked::forget_branches(&db, thread)?;
            directory_state(&db, thread, &tree, &source)
        }
        "remove" => {
            if !tree.exists() {
                return directory_state(&db, thread, &tree, &source);
            }
            mapped(&tree, &source)?;
            if !removable(&tree)? {
                return Err("Keep or commit local files and place detached commits on a branch before removing the worktree.".into());
            }
            let tx = db
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(err)?;
            for member in &sharers {
                let busy: bool = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM deliveries WHERE thread_id=?1 AND state='submitted')",
                        [member],
                        |r| r.get(0),
                    )
                    .map_err(err)?;
                if busy {
                    return Err(
                        "Finish the running conversation before removing its worktree.".into(),
                    );
                }
                if super::background::busy_tree(&tx, member, &tree)? {
                    return Err(
                        "Wait for this worktree's background commands before removing it.".into(),
                    );
                }
            }
            worktree_state(&tx, thread, "removing")?;
            tx.commit().map_err(err)?;
            let result = parked::clear_out(&source, &tree);
            worktree_state(
                &db,
                thread,
                if result.is_ok() {
                    "source"
                } else {
                    state.as_deref().unwrap_or("source")
                },
            )?;
            result?;
            directory_state(&db, thread, &tree, &source)
        }
        "changes" | "file" | "reference" => {
            let cwd = if registered(&db, thread)?.as_deref() == Some("active") {
                mapped(&tree, &source)?
            } else {
                source
            };
            if action == "changes" {
                return Ok(json!(changed_anywhere(&cwd)?));
            }
            let rel = rel.ok_or("Choose a changed file.")?;
            let text = read_scoped(&cwd, rel)?;
            if action == "reference" {
                return text
                    .map(Value::String)
                    .ok_or_else(|| "This project file no longer exists.".into());
            }
            let mut args = vec![
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--ignore-submodules=all",
                "--no-renames",
                "--relative",
            ];
            let (repo, inner) = diff_place(&cwd, rel)?;
            if line(&repo, &["rev-parse", "--verify", "HEAD"]).is_ok() {
                args.push("HEAD");
            }
            args.extend(["--", inner.as_str()]);
            let diff = command(&repo, &args, FILE_LIMIT)?;
            Ok(json!({"path":rel,"text":text,"diff":String::from_utf8_lossy(&diff)}))
        }
        _ => Err("Unknown repository tool.".into()),
    }
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorktreeState {
    active: bool,
    path: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct ChangedPath {
    path: String,
    status: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkingFile {
    path: String,
    text: Option<String>,
    diff: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(untagged)]
pub enum ProjectGitReply {
    Worktree(WorktreeState),
    Changes(Vec<ChangedPath>),
    File(WorkingFile),
    Reference(String),
}

#[tauri::command]
pub async fn project_git(
    root: tauri::State<'_, ProfileRoot>,
    thread: String,
    action: String,
    path: Option<String>,
) -> Result<ProjectGitReply> {
    let root = root.0.clone();
    let value = tauri::async_runtime::spawn_blocking(move || {
        handle(&root, &thread, &action, path.as_deref())
    })
    .await
    .map_err(err)??;
    serde_json::from_value(value).map_err(err)
}

#[path = "project_git_parked.rs"]
mod parked;
pub(crate) use parked::{cleanup, Cleanup};
pub use parked::{park_after_archive, park_archived, park_archived_in_background, revive_for_run};

#[cfg(test)]
#[path = "project_git_tests.rs"]
pub(crate) mod tests;
