use super::{
    command, data_root, holder, is_repository, line, mapped, pick_branch, registered, removable,
    remove_tree, sharing, tree_lock, tree_members, usable_thread, worktree_state, Result,
};
use crate::{err, workspace::model};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::{
    collections::{BTreeMap, HashSet},
    ffi::OsStr,
    fs,
    os::unix::ffi::OsStrExt,
    path::{Component, Path, PathBuf},
    sync::{Mutex, OnceLock},
};

type KeptBranches = BTreeMap<String, Option<String>>;

const WHOLE_PROJECT: &str = ".";

#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Parked,
    TryLater,
    LeftInPlace,
}

static ONE_SWEEP: OnceLock<Mutex<()>> = OnceLock::new();
static LEFT_IN_PLACE: OnceLock<Mutex<HashSet<(PathBuf, String)>>> = OnceLock::new();

fn left_in_place() -> &'static Mutex<HashSet<(PathBuf, String)>> {
    LEFT_IN_PLACE.get_or_init(Default::default)
}

fn single_folder(name: &str) -> bool {
    matches!(Path::new(name).components().next(), Some(Component::Normal(part)) if part == name)
}

fn kept(db: &Connection, thread: &str) -> Result<Option<KeptBranches>> {
    let raw: Option<String> = db
        .query_row(
            "SELECT kept_branches FROM project_features WHERE id=?1",
            [thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
        .flatten();
    let Some(raw) = raw else {
        return Ok(None);
    };
    let branches: KeptBranches = serde_json::from_str(&raw).map_err(err)?;
    if branches
        .keys()
        .any(|name| name != WHOLE_PROJECT && !single_folder(name))
    {
        return Err("The saved worktree record names a folder outside the project.".into());
    }
    Ok(Some(branches))
}

pub(super) fn forget_branches(db: &Connection, thread: &str) -> Result<()> {
    db.execute(
        "UPDATE project_features SET kept_branches=NULL WHERE id=?1",
        [thread],
    )
    .map_err(err)?;
    Ok(())
}

fn branch_exists(repo: &Path, branch: &str) -> bool {
    line(
        repo,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch}"),
        ],
    )
    .is_ok()
}

fn open_elsewhere(repo: &Path, branch: &str) -> Option<String> {
    let listed = command(repo, &["worktree", "list", "--porcelain"], 1024 * 1024).ok()?;
    let listed = String::from_utf8_lossy(&listed);
    let wanted = format!("branch refs/heads/{branch}");
    listed
        .split("\n\n")
        .find(|entry| entry.lines().any(|row| row == wanted))
        .and_then(|entry| entry.lines().find_map(|row| row.strip_prefix("worktree ")))
        .map(str::to_owned)
}

fn within(base: &Path, name: &str) -> PathBuf {
    if name == WHOLE_PROJECT {
        base.to_path_buf()
    } else {
        base.join(name)
    }
}

fn repositories_of(tree: &Path) -> Result<Vec<(String, PathBuf)>> {
    if is_repository(tree) {
        return Ok(vec![(WHOLE_PROJECT.to_owned(), tree.to_path_buf())]);
    }
    tree_members(tree)
}

fn shelf(tree: &Path) -> Result<PathBuf> {
    let name = tree
        .file_name()
        .and_then(OsStr::to_str)
        .ok_or("Invalid worktree path.")?;
    Ok(tree.with_file_name(format!("{name}.kept")))
}

fn ignored_paths(dir: &Path) -> Result<Vec<PathBuf>> {
    let listed = command(
        dir,
        &[
            "status",
            "--porcelain",
            "--ignored",
            "--untracked-files=normal",
            "-z",
        ],
        4 * 1024 * 1024,
    )?;
    let mut paths = Vec::new();
    for row in listed.split(|byte| *byte == 0) {
        let Some(raw) = row.strip_prefix(b"!! ") else {
            continue;
        };
        let path = PathBuf::from(OsStr::from_bytes(raw));
        if !path
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
        {
            return Err("An ignored path leaves the worktree.".into());
        }
        paths.push(path);
    }
    Ok(paths)
}

fn put_aside(tree: &Path) -> Result<()> {
    let shelf = shelf(tree)?;
    for (name, dir) in repositories_of(tree)? {
        let keep = within(&shelf, &name);
        for path in ignored_paths(&dir)? {
            let to = keep.join(&path);
            if to.symlink_metadata().is_ok() {
                return Err("Files kept from an earlier removal are in the way.".into());
            }
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent).map_err(err)?;
            }
            fs::rename(dir.join(&path), &to).map_err(err)?;
        }
    }
    Ok(())
}

fn merge_into(from: &Path, to: &Path) -> Result<()> {
    for entry in fs::read_dir(from).map_err(err)? {
        let entry = entry.map_err(err)?;
        let target = to.join(entry.file_name());
        let folder = entry.file_type().map_err(err)?.is_dir();
        match target.symlink_metadata() {
            Err(_) => fs::rename(entry.path(), &target).map_err(err)?,
            Ok(found) if folder && found.is_dir() => {
                merge_into(&entry.path(), &target)?;
                let _ = fs::remove_dir(entry.path());
            }
            Ok(_) => {}
        }
    }
    Ok(())
}

pub(super) fn put_back(tree: &Path) -> Result<()> {
    let shelf = shelf(tree)?;
    if !shelf.is_dir() || !tree.is_dir() {
        return Ok(());
    }
    for (name, dir) in repositories_of(tree)? {
        let kept = within(&shelf, &name);
        if kept.is_dir() {
            merge_into(&kept, &dir)?;
            let _ = fs::remove_dir(&kept);
        }
    }
    let _ = fs::remove_dir(&shelf);
    Ok(())
}

pub(super) fn clear_out(source: &Path, tree: &Path) -> Result<()> {
    let cleared = put_aside(tree).and_then(|()| remove_tree(source, tree));
    if cleared.is_err() {
        let _ = put_back(tree);
    }
    cleared
}

pub(super) fn revive(db: &Connection, thread: &str, source: &Path, tree: &Path) -> Result<bool> {
    let branches = kept(db, thread)?;
    for (name, branch) in branches.iter().flatten() {
        let (repo, dest) = (within(source, name), within(tree, name));
        if dest.try_exists().map_err(err)? || !is_repository(&repo) {
            continue;
        }
        if name != WHOLE_PROJECT {
            fs::create_dir_all(tree).map_err(err)?;
        }
        let dest = dest.to_str().ok_or("Worktree path must be UTF-8.")?;
        match branch.as_deref().filter(|kept| branch_exists(&repo, kept)) {
            Some(kept) => {
                if let Some(place) = open_elsewhere(&repo, kept) {
                    return Err(format!(
                        "Branch {kept} is open in {place}. Switch that folder to another branch and send again."
                    ));
                }
                command(&repo, &["worktree", "add", "--", dest, kept], 16384)?
            }
            None => {
                let fresh = pick_branch(&repo, thread)?;
                command(
                    &repo,
                    &["worktree", "add", "-b", &fresh, "--", dest, "HEAD"],
                    16384,
                )?
            }
        };
    }
    if branches.as_ref().is_some_and(BTreeMap::is_empty) {
        fs::create_dir_all(tree).map_err(err)?;
    }
    let restored = tree.try_exists().map_err(err)?;
    if restored {
        mapped(tree, source)?;
        put_back(tree)?;
    }
    if branches.is_some() {
        db.execute(
            "UPDATE project_features SET state=?2,kept_branches=NULL WHERE id=?1",
            params![thread, if restored { "active" } else { "parked" }],
        )
        .map_err(err)?;
    }
    Ok(branches.is_some())
}

fn settle(db: &Connection, thread: &str, source: &Path, tree: &Path) -> Result<()> {
    if revive(db, thread, source, tree)? {
        return Ok(());
    }
    if registered(db, thread)?.as_deref() == Some("removing") {
        let state = if tree.try_exists().map_err(err)? {
            "active"
        } else {
            "source"
        };
        worktree_state(db, thread, state)?;
    }
    Ok(())
}

fn connected_source(db: &Connection, thread: &str) -> Result<Option<PathBuf>> {
    let raw = db
        .query_row(
            "SELECT s.path FROM spaces s JOIN threads t ON t.space_id=s.id WHERE t.id=?1 AND s.kind='project' AND s.connected=1",
            [thread],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(err)?
        .flatten();
    Ok(raw.and_then(|path| PathBuf::from(path).canonicalize().ok()))
}

pub fn revive_for_run(db: &Connection, thread: &str) -> Result<()> {
    if usable_thread(thread).is_err() {
        return Ok(());
    }
    let home = holder(db, thread)?;
    if registered(db, &home)?.as_deref() == Some("active")
        && connected_source(db, thread)?.is_some_and(|source| source.is_dir())
    {
        super::features::touch(db, &home)?;
    }
    let Some(root) = db
        .path()
        .filter(|file| !file.is_empty())
        .and_then(|file| Path::new(file).parent())
        .map(Path::to_path_buf)
    else {
        return Ok(());
    };
    if let Ok(mut left) = left_in_place().lock() {
        left.remove(&(root.clone(), home.clone()));
    }
    let unsettled =
        kept(db, &home)?.is_some() || registered(db, &home)?.as_deref() == Some("removing");
    if !unsettled {
        return Ok(());
    }
    let Some(source) = connected_source(db, thread)? else {
        return Ok(());
    };
    let parent = data_root(&root)?;
    let tree = parent.join(&home);
    let _guard = tree_lock(&parent, &home)?;
    settle(db, &home, &source, &tree)
}

fn open_branches(tree: &Path) -> Result<KeptBranches> {
    repositories_of(tree)?
        .into_iter()
        .map(|(name, dir)| {
            let branch = line(&dir, &["branch", "--show-current"])?;
            Ok((name, (!branch.is_empty()).then_some(branch)))
        })
        .collect()
}

fn recorded_branches(db: &Connection, id: &str, source: &Path) -> Result<KeptBranches> {
    let data = super::features::metadata(db, id)?;
    let mut result = KeptBranches::new();
    for (key, info) in data.as_object().ok_or("Invalid repositories.")? {
        if key != "." && !single_folder(key) {
            return Err("Invalid repository.".into());
        }
        let branch = info["branch"]
            .as_str()
            .filter(|b| branch_exists(&within(source, key), b));
        result.insert(key.clone(), branch.map(str::to_owned));
    }
    Ok(result)
}
fn serving_from(root: &Path, tree: &Path) -> bool {
    let Ok(records) = fs::read_dir(root.join("dev-servers")) else {
        return false;
    };
    records
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
        .filter_map(|entry| fs::read(entry.path()).ok())
        .filter_map(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .any(|record| {
            let inside = record["cwd"]
                .as_str()
                .is_some_and(|cwd| Path::new(cwd).starts_with(tree));
            let running = record["pid"]
                .as_i64()
                .and_then(|pid| i32::try_from(pid).ok())
                .and_then(rustix::process::Pid::from_raw)
                .is_some_and(|pid| {
                    !rustix::process::test_kill_process(pid)
                        .is_err_and(|e| e == rustix::io::Errno::SRCH)
                });
            inside && running
        })
}

fn in_use(db: &Connection, sharers: &[String], tree: &Path) -> Result<bool> {
    for member in sharers {
        let running: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM deliveries WHERE thread_id=?1 AND state='submitted')",
                [member],
                |r| r.get(0),
            )
            .map_err(err)?;
        if running || super::super::background::busy_tree(db, member, tree)? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn idle(db: &Connection, id: &str, now: i64) -> Result<bool> {
    db.query_row("SELECT state='removing' OR (state='active' AND last_active_at<=?2) FROM project_features WHERE id=?1",params![id,now-604800],|r|r.get(0)).map_err(err)
}

fn merged_tip(
    repo: &Path,
    entry: &serde_json::Value,
    base: Option<&str>,
    pr: bool,
) -> Result<(String, bool)> {
    let branch = entry["branch"].as_str().ok_or("Missing branch.")?;
    let head = line(
        repo,
        &["rev-parse", "--verify", &format!("refs/heads/{branch}")],
    )?;
    if pr {
        return Ok((head, true));
    }
    if entry["start_sha"].as_str() == Some(&head) {
        return Ok((head, false));
    }
    let target = super::features::base(repo, base)?;
    let merged = command(
        repo,
        &["merge-base", "--is-ancestor", &head, &target],
        16384,
    )
    .is_ok()
        || line(repo, &["cherry", &target, &head])
            .is_ok_and(|out| !out.is_empty() && out.lines().all(|v| v.starts_with("- ")));
    Ok((head, merged))
}
fn drop_caches(dir: &Path) -> Result<()> {
    if !dir.is_dir() || dir.is_symlink() {
        return Ok(());
    }
    for entry in fs::read_dir(dir).map_err(err)? {
        let child = entry.map_err(err)?.path();
        if matches!(
            child.file_name().and_then(OsStr::to_str),
            Some(
                "node_modules"
                    | ".next"
                    | "dist"
                    | "build"
                    | ".turbo"
                    | "target"
                    | ".venv"
                    | ".cache"
            )
        ) && child.is_dir()
            && !child.is_symlink()
        {
            fs::remove_dir_all(child).map_err(err)?;
        } else {
            drop_caches(&child)?;
        }
    }
    Ok(())
}

fn finish_feature(
    db: &Connection,
    id: &str,
    source: &Path,
    tree: &Path,
    now: i64,
    close: bool,
    pr: bool,
) -> Result<Option<serde_json::Value>> {
    let data = super::features::metadata(db, id)?;
    let base: Option<String> = db
        .query_row(
            "SELECT base_branch FROM project_features WHERE id=?1",
            [id],
            |r| r.get(0),
        )
        .map_err(err)?;
    let mut tips = vec![];
    let entries = data.as_object().ok_or("Invalid feature repositories.")?;
    if entries.is_empty() && !close {
        return Ok(None);
    }
    for (key, entry) in entries {
        if key != "." && !single_folder(key) {
            return Err("Invalid repository.".into());
        }
        let repo = within(source, key);
        let branch = entry["branch"].as_str().ok_or("Missing branch.")?;
        let (tip, merged) = merged_tip(&repo, entry, base.as_deref(), pr)?;
        if !merged && !close {
            return Ok(None);
        }
        if entry["app_owned"].as_bool() == Some(true) {
            let pushed = close
                && line(&repo, &["rev-list", "--count", &tip, "--not", "--remotes"]).as_deref()
                    == Ok("0");
            tips.push((repo, branch, tip, merged || pushed));
        }
    }
    if tree.exists() {
        mapped(tree, source)?;
        if !removable(tree)? {
            return Err("Keep or commit local files first.".into());
        }
        clear_out(source, tree)?;
    }
    let kept = shelf(tree)?;
    if close && kept.exists() {
        fs::remove_dir_all(&kept).map_err(err)?;
    } else {
        drop_caches(&kept)?;
    }
    let mut left = vec![];
    for (repo, branch, tip, delete) in tips {
        if !delete
            || open_elsewhere(&repo, branch).is_some()
            || command(
                &repo,
                &["update-ref", "-d", &format!("refs/heads/{branch}"), &tip],
                16384,
            )
            .is_err()
        {
            left.push(branch);
        }
    }
    db.execute(
        "UPDATE project_features SET state=?2,kept_branches=NULL,merged_at=?3 WHERE id=?1",
        params![
            id,
            if close { "closed" } else { "merged" },
            (!close).then_some(now)
        ],
    )
    .map_err(err)?;
    fs::remove_file(tree.with_extension("lock")).map_err(err)?;
    Ok(Some(serde_json::json!({"keptUnpushedBranches":left})))
}
pub(crate) fn close_feature(root: &Path, db: &Connection, id: &str) -> Result<serde_json::Value> {
    usable_thread(id)?;
    let parent = data_root(root)?;
    let _lock = tree_lock(&parent, id)?;
    let tree = parent.join(id);
    let source:String=db.query_row("SELECT s.path FROM spaces s JOIN project_features f ON f.project_id=s.id WHERE f.id=?1 AND f.state IN ('active','parked')",[id],|r|r.get(0)).map_err(err)?;
    if serving_from(root, &tree) || in_use(db, &sharing(db, id)?, &tree)? {
        return Err("This feature is busy.".into());
    }
    finish_feature(
        db,
        id,
        Path::new(&source),
        &tree,
        crate::clock::now(),
        true,
        false,
    )?
    .ok_or("Cannot close feature.".into())
}
fn record(db: &Connection, thread: &str, state: &str, branches: &KeptBranches) -> Result<()> {
    db.execute(
        "UPDATE project_features SET state=?2,kept_branches=?3 WHERE id=?1",
        params![
            thread,
            if state == "source" { "parked" } else { state },
            serde_json::to_string(branches).map_err(err)?
        ],
    )
    .map_err(err)?;
    Ok(())
}

#[path = "project_git_delete.rs"]
mod deletion;
pub(crate) use deletion::{cleanup, Cleanup};

fn park(root: &Path, db: &mut Connection, thread: &str, now: i64) -> Result<Outcome> {
    usable_thread(thread)?;
    if registered(db, thread)?.as_deref() == Some("parked") && kept(db, thread)?.is_none() {
        return Ok(Outcome::TryLater);
    }
    let sharers = sharing(db, thread)?;
    if sharers[0] != thread {
        return Ok(Outcome::LeftInPlace);
    }

    let raw = db
        .query_row(
            "SELECT s.path FROM spaces s JOIN project_features f ON f.project_id=s.id WHERE f.id=?1 AND s.kind='project'",
            [thread],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(err)?
        .flatten();
    let Some(source) = raw.and_then(|path| PathBuf::from(path).canonicalize().ok()) else {
        return Ok(Outcome::LeftInPlace);
    };
    let parent = data_root(root)?;
    let tree = parent.join(thread);
    let _guard = tree_lock(&parent, thread)?;
    if !matches!(
        registered(db, thread)?.as_deref(),
        Some("active" | "source" | "removing")
    ) {
        return Ok(Outcome::TryLater);
    }
    if serving_from(root, &tree) || in_use(db, &sharers, &tree)? {
        super::features::touch(db, thread)?;
        return Ok(Outcome::TryLater);
    }
    if registered(db, thread)?.as_deref() != Some("removing")
        && (!tree.exists() || (mapped(&tree, &source).is_ok() && removable(&tree)?))
        && finish_feature(db, thread, &source, &tree, now, false, false)?.is_some()
    {
        return Ok(Outcome::Parked);
    }
    if !idle(db, thread, now)? {
        return Ok(Outcome::TryLater);
    }
    let gone = !tree.try_exists().map_err(err)?;
    let interrupted = registered(db, thread)?.as_deref() == Some("removing");
    if interrupted && gone && kept(db, thread)?.is_some() {
        worktree_state(db, thread, "source")?;
        return Ok(Outcome::Parked);
    }
    settle(db, thread, &source, &tree)?;
    if registered(db, thread)?.as_deref() != Some("active") {
        return Ok(Outcome::TryLater);
    }
    if !tree.try_exists().map_err(err)? {
        record(
            db,
            thread,
            "source",
            &recorded_branches(db, thread, &source)?,
        )?;
        return Ok(Outcome::Parked);
    }
    if mapped(&tree, &source).is_err() || !removable(&tree)? {
        return Ok(Outcome::LeftInPlace);
    }
    if serving_from(root, &tree) {
        return Ok(Outcome::TryLater);
    }
    let branches = open_branches(&tree)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    if !idle(&tx, thread, now)? || in_use(&tx, &sharers, &tree)? {
        return Ok(Outcome::TryLater);
    }
    record(&tx, thread, "removing", &branches)?;
    tx.commit().map_err(err)?;
    if clear_out(&source, &tree).is_err() {
        settle(db, thread, &source, &tree)?;
        return Ok(Outcome::LeftInPlace);
    }
    record(db, thread, "source", &branches)?;
    Ok(Outcome::Parked)
}

pub fn park_archived(root: &Path) -> Result<usize> {
    sweep(root, crate::clock::now())
}
pub(super) fn sweep(root: &Path, now: i64) -> Result<usize> {
    let _one = ONE_SWEEP
        .get_or_init(Default::default)
        .lock()
        .map_err(err)?;
    let mut db = model::database(root)?;
    let waiting = db
        .prepare(
            "SELECT id FROM project_features WHERE state IN ('active','parked','removing') ORDER BY id",
        )
        .map_err(err)?
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let mut parked = 0;
    for thread in waiting {
        match park(root, &mut db, &thread, now) {
            Ok(Outcome::Parked) => parked += 1,
            Ok(Outcome::TryLater) => {}
            Ok(Outcome::LeftInPlace) | Err(_) => {}
        }
    }
    let expired = db
        .prepare("SELECT id FROM project_features WHERE state='merged' AND merged_at<=?1")
        .map_err(err)?
        .query_map([now - 1209600], |r| r.get::<_, String>(0))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    for id in expired {
        usable_thread(&id)?;
        let parent = data_root(root)?;
        let _lock = tree_lock(&parent, &id)?;
        let kept = shelf(&parent.join(&id))?;
        if kept.exists() {
            fs::remove_dir_all(kept).map_err(err)?;
        }
        let _ = fs::remove_file(parent.join(format!("{id}.lock")));
    }
    Ok(parked)
}

pub fn park_archived_in_background(root: &Path) {
    let root = root.to_path_buf();
    std::thread::spawn(move || {
        if let Err(reason) = park_archived(&root) {
            eprintln!("Archived worktree cleanup failed: {reason}");
        }
    });
}

pub fn park_after_archive(db: &Connection) {
    let Some(root) = db
        .path()
        .filter(|file| !file.is_empty())
        .and_then(|file| Path::new(file).parent())
        .map(Path::to_path_buf)
    else {
        return;
    };
    let waiting = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM project_features WHERE state IN ('active','parked','removing'))",
            [],
            |r| r.get::<_, bool>(0),
        )
        .unwrap_or(false);
    if !waiting {
        return;
    }
    #[cfg(test)]
    let _ = park_archived(&root);
    #[cfg(not(test))]
    park_archived_in_background(&root);
}
