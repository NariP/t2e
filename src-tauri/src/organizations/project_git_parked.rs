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
            "SELECT kept_branches FROM project_worktrees WHERE thread_id=?1",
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
        "UPDATE project_worktrees SET kept_branches=NULL WHERE thread_id=?1",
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

fn made_by_app(thread: &str) -> [String; 2] {
    [
        format!("bot/{}", &thread[..8]),
        format!("bot/{}", &thread[..12]),
    ]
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
                let fresh = pick_branch(&repo, thread);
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
            "UPDATE project_worktrees SET state=?2,kept_branches=NULL WHERE thread_id=?1",
            params![thread, if restored { "active" } else { "source" }],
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

fn named_after_the_thread(thread: &str, source: &Path) -> KeptBranches {
    let own = |repo: &Path| {
        made_by_app(thread)
            .into_iter()
            .find(|branch| branch_exists(repo, branch))
    };
    if is_repository(source) {
        return BTreeMap::from([(WHOLE_PROJECT.to_owned(), own(source))]);
    }
    super::members(source)
        .into_iter()
        .map(|(name, repo)| {
            let branch = own(&repo);
            (name, branch)
        })
        .collect()
}

fn without_merged_branches(thread: &str, source: &Path, branches: KeptBranches) -> KeptBranches {
    branches
        .into_iter()
        .map(|(name, branch)| {
            let repo = within(source, &name);
            for made in made_by_app(thread) {
                let _ = command(&repo, &["branch", "-d", "--", &made], 16384);
            }
            let still_there = branch.filter(|kept| branch_exists(&repo, kept));
            (name, still_there)
        })
        .collect()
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

fn still_open(db: &Connection, sharers: &[String]) -> Result<bool> {
    for member in sharers {
        let open: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM threads WHERE id=?1 AND archived=0)",
                [member],
                |r| r.get(0),
            )
            .map_err(err)?;
        if open {
            return Ok(true);
        }
    }
    Ok(false)
}

fn record(db: &Connection, thread: &str, state: &str, branches: &KeptBranches) -> Result<()> {
    db.execute(
        "UPDATE project_worktrees SET state=?2,kept_branches=?3 WHERE thread_id=?1",
        params![thread, state, serde_json::to_string(branches).map_err(err)?],
    )
    .map_err(err)?;
    Ok(())
}

#[path = "project_git_delete.rs"]
mod deletion;
pub(crate) use deletion::{cleanup, Cleanup};

fn park(root: &Path, db: &mut Connection, thread: &str) -> Result<Outcome> {
    usable_thread(thread)?;
    let sharers = sharing(db, thread)?;
    if sharers[0] != thread {
        return Ok(Outcome::LeftInPlace);
    }
    if still_open(db, &sharers)? {
        return Ok(Outcome::TryLater);
    }
    let raw = db
        .query_row(
            "SELECT s.path FROM spaces s JOIN threads t ON t.space_id=s.id WHERE t.id=?1 AND s.kind='project'",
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
            &named_after_the_thread(thread, &source),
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
    if still_open(&tx, &sharers)? || in_use(&tx, &sharers, &tree)? {
        return Ok(Outcome::TryLater);
    }
    record(&tx, thread, "removing", &branches)?;
    tx.commit().map_err(err)?;
    if clear_out(&source, &tree).is_err() {
        settle(db, thread, &source, &tree)?;
        return Ok(Outcome::LeftInPlace);
    }
    record(
        db,
        thread,
        "source",
        &without_merged_branches(thread, &source, branches),
    )?;
    Ok(Outcome::Parked)
}

pub fn park_archived(root: &Path) -> Result<usize> {
    let _one = ONE_SWEEP
        .get_or_init(Default::default)
        .lock()
        .map_err(err)?;
    let mut db = model::database(root)?;
    let waiting = db
        .prepare(
            "SELECT w.thread_id FROM project_worktrees w JOIN threads t ON t.id=w.thread_id
             WHERE t.archived=1 AND w.state IN ('active','removing') ORDER BY w.thread_id",
        )
        .map_err(err)?
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let mut parked = 0;
    for thread in waiting {
        let key = (root.to_path_buf(), thread.clone());
        if left_in_place().lock().map_err(err)?.contains(&key) {
            continue;
        }
        match park(root, &mut db, &thread) {
            Ok(Outcome::Parked) => parked += 1,
            Ok(Outcome::TryLater) => {}
            Ok(Outcome::LeftInPlace) | Err(_) => {
                left_in_place().lock().map_err(err)?.insert(key);
            }
        }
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
            "SELECT EXISTS(SELECT 1 FROM project_worktrees w JOIN threads t ON t.id=w.thread_id
             WHERE t.archived=1 AND w.state IN ('active','removing'))",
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
