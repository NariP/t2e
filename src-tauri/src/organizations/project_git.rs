use crate::{profile::ProfileRoot, workspace::model};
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
pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS project_worktrees(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE, state TEXT NOT NULL CHECK(state IN ('active','source','removing')))";
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
const FILE_LIMIT: usize = 256 * 1024;
fn git_process(cwd: &Path) -> Command {
    let mut cmd = Command::new("/usr/bin/git");
    cmd.env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_LITERAL_PATHSPECS", "1")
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
            "core.hooksPath=/dev/null",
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
        Some(&"worktree" | &"checkout" | &"diff" | &"status" | &"rebase" | &"reset" | &"commit")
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
fn registered(db: &Connection, thread: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT state FROM project_worktrees WHERE thread=?1",
        [thread],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)
}
fn mapped(tree: &Path, source: &Path) -> Result<PathBuf> {
    let source = source.canonicalize().map_err(err)?;
    let top = PathBuf::from(line(&source, &["rev-parse", "--show-toplevel"])?)
        .canonicalize()
        .map_err(err)?;
    let suffix = source.strip_prefix(&top).map_err(err)?;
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
    match state {
        Some("active") => {
            usable_thread(thread)?;
            let db_path = Path::new(db.path().ok_or("Missing profile database path.")?);
            let parent = data_root(db_path.parent().ok_or("Missing profile root.")?)?;
            let cwd = mapped(
                &parent.join(thread),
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
fn worktree_state(db: &Connection, thread: &str, state: &str) -> Result<()> {
    db.execute("INSERT INTO project_worktrees(thread,state) VALUES(?1,?2) ON CONFLICT(thread) DO UPDATE SET state=excluded.state",params![thread,state]).map_err(err)?;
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
fn tree_lock(parent: &Path, thread: &str) -> Result<File> {
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(parent.join(format!("{thread}.lock")))
        .map_err(err)?;
    flock(&lock, FlockOperation::LockExclusive).map_err(err)?;
    Ok(lock)
}
pub(super) fn lock_for_command(root: &Path, thread: &str) -> Result<File> {
    usable_thread(thread)?;
    tree_lock(&data_root(root)?, thread)
}
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct WorktreeIsolation {
    pub branch: String,
    pub path: String,
}

fn pick_branch(source: &Path, thread: &str) -> String {
    let first = format!("bot/{}", &thread[..8]);
    if line(
        source,
        &["rev-parse", "--verify", &format!("refs/heads/{first}")],
    )
    .is_ok()
    {
        format!("bot/{}", &thread[..12])
    } else {
        first
    }
}

pub fn isolate_for_task(
    root: &Path,
    db: &Connection,
    thread: &str,
) -> Result<Option<WorktreeIsolation>> {
    usable_thread(thread)?;
    let raw = db.query_row(
        "SELECT s.path FROM spaces s JOIN threads t ON t.space=s.id WHERE t.id=?1 AND s.kind='project' AND s.connected=1",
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
    if line(&source, &["rev-parse", "--is-inside-work-tree"]).as_deref() != Ok("true")
        || line(&source, &["rev-parse", "--verify", "HEAD"]).is_err()
    {
        return Ok(None);
    }
    let parent = data_root(root)?;
    let tree = parent.join(thread);
    let _guard = tree_lock(&parent, thread)?;
    if !tree.try_exists().map_err(err)? {
        let branch = pick_branch(&source, thread);
        let name = tree.to_str().ok_or("Worktree path must be UTF-8.")?;
        command(
            &source,
            &["worktree", "add", "-b", &branch, "--", name, "HEAD"],
            16384,
        )?;
    }
    let cwd = mapped(&tree, &source)?;
    let mut branch = line(&tree, &["branch", "--show-current"])?;
    if branch.is_empty() {
        branch = pick_branch(&source, thread);
        command(&tree, &["checkout", "-b", &branch], 16384)?;
    }
    worktree_state(db, thread, "active")?;
    Ok(Some(WorktreeIsolation {
        branch,
        path: cwd.to_string_lossy().into_owned(),
    }))
}

pub fn active_branch(db: &Connection, thread: &str) -> Result<Option<String>> {
    if usable_thread(thread).is_err() || registered(db, thread)?.as_deref() != Some("active") {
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
    let branch = line(&tree, &["branch", "--show-current"])?;
    Ok((!branch.is_empty()).then_some(branch))
}

pub fn worktree_instruction(info: &WorktreeIsolation) -> String {
    let WorktreeIsolation { branch, path } = info;
    format!(
        "Work only in the isolated Git worktree {path} on branch {branch}. \
         Commit verified changes to {branch}. Do not merge directly into main or the base branch. \
         Include the branch in your completion report for review and user approval before merging."
    )
}

pub fn handle(root: &Path, thread: &str, action: &str, rel: Option<&str>) -> Result<Value> {
    usable_thread(thread)?;
    let mut db = model::database(root)?;
    let raw:String=db.query_row("SELECT s.path FROM spaces s JOIN threads t ON t.space=s.id WHERE t.id=?1 AND s.kind='project' AND s.connected=1",[thread],|r|r.get(0)).map_err(|_|"Choose a connected project conversation.")?;
    let source = PathBuf::from(raw).canonicalize().map_err(err)?;
    let parent = data_root(root)?;
    let tree = parent.join(thread);
    let _guard = tree_lock(&parent, thread)?;
    let state = registered(&db, thread)?;
    if state.as_deref() == Some("removing") {
        worktree_state(&db, thread, if tree.exists() { "active" } else { "source" })?;
    }
    match action {
        "status" => directory_state(&db, thread, &tree, &source),
        "isolate" => {
            if !tree.try_exists().map_err(err)? {
                let name = tree.to_str().ok_or("Worktree path must be UTF-8.")?;
                command(
                    &source,
                    &["worktree", "add", "--detach", "--", name, "HEAD"],
                    16384,
                )?;
            }
            mapped(&tree, &source)?;
            worktree_state(&db, thread, "active")?;
            directory_state(&db, thread, &tree, &source)
        }
        "source" => {
            worktree_state(&db, thread, "source")?;
            directory_state(&db, thread, &tree, &source)
        }
        "remove" => {
            if !tree.exists() {
                return directory_state(&db, thread, &tree, &source);
            }
            mapped(&tree, &source)?;
            if !command(
                &tree,
                &[
                    "status",
                    "--porcelain",
                    "--ignored",
                    "--untracked-files=all",
                ],
                4 * 1024 * 1024,
            )?
            .is_empty()
                || line(
                    &tree,
                    &[
                        "for-each-ref",
                        "--contains",
                        "HEAD",
                        "--format=%(refname)",
                        "refs/heads",
                    ],
                )?
                .is_empty()
            {
                return Err("Keep or commit local files and place detached commits on a branch before removing the worktree.".into());
            }
            let tx = db
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(err)?;
            let busy: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM deliveries WHERE thread=?1 AND state='submitted')",
                    [thread],
                    |r| r.get(0),
                )
                .map_err(err)?;
            if busy {
                return Err("Finish the running conversation before removing its worktree.".into());
            }
            if super::background::busy_tree(&tx, thread, &tree)? {
                return Err(
                    "Wait for this worktree's background commands before removing it.".into(),
                );
            }
            worktree_state(&tx, thread, "removing")?;
            tx.commit().map_err(err)?;
            let result = command(
                &source,
                &[
                    "worktree",
                    "remove",
                    "--",
                    tree.to_str().ok_or("Invalid worktree path.")?,
                ],
                16384,
            );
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
                return Ok(json!(changed(&cwd)?));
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
            if line(&cwd, &["rev-parse", "--verify", "HEAD"]).is_ok() {
                args.push("HEAD");
            }
            args.extend(["--", rel]);
            let diff = command(&cwd, &args, FILE_LIMIT)?;
            Ok(json!({"path":rel,"text":text,"diff":String::from_utf8_lossy(&diff)}))
        }
        _ => Err("Unknown repository tool.".into()),
    }
}
#[tauri::command]
pub async fn project_git(
    app: tauri::AppHandle,
    root: tauri::State<'_, ProfileRoot>,
    thread: String,
    action: String,
    path: Option<String>,
) -> Result<Value> {
    let root = root.0.clone();
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<super::process::Processes>()
            .git(&root, &thread, &action, path.as_deref())
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
#[path = "project_git_tests.rs"]
pub(crate) mod tests;
