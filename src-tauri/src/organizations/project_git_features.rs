use super::*;
use std::os::unix::process::CommandExt;

pub(crate) fn feature_name(kind: &str, name: &str, repos: &[(String, PathBuf)]) -> Result<String> {
    if !matches!(
        kind,
        "feat" | "fix" | "refactor" | "test" | "chore" | "docs"
    ) || name.len() > 48
        || name.split('-').any(|w| {
            w.is_empty()
                || !w
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
    {
        return Err("Invalid feature kind or name.".into());
    }
    let mut refs = vec![];
    for (_, repo) in repos {
        let names = line(
            repo,
            &[
                "for-each-ref",
                "--format=%(refname)",
                "refs/heads",
                "refs/remotes/origin",
            ],
        )?;
        for item in names.lines() {
            if let Some(key) = item
                .strip_prefix("refs/heads/")
                .or_else(|| item.strip_prefix("refs/remotes/origin/"))
            {
                if key == kind {
                    return Err("The branch prefix already exists.".into());
                }
                refs.push(key.to_owned());
            }
        }
    }
    for n in 1..=10000 {
        let mut branch = format!("{kind}/{name}");
        if n > 1 {
            branch.push_str(&format!("-{n}"));
        }
        if !refs
            .iter()
            .any(|r| r == &branch || r.starts_with(&format!("{branch}/")))
        {
            return Ok(branch);
        }
    }
    Err("Choose another branch name.".into())
}

fn fetch(root: &Path, thread: &str, repo: &Path) -> bool {
    if line(repo, &["remote", "get-url", "origin"]).is_err() {
        return false;
    }
    let mut cmd = git_process(repo);
    let routing = super::super::git_routing::prepare(
        root,
        thread,
        &|id| super::super::vault::read_secret(root, &super::super::vault::Keychain, id),
        &|n| std::env::var_os(n),
    )
    .ok()
    .flatten();
    if let Some(route) = routing.as_ref() {
        route.apply(&mut cmd);
    }
    if !cfg!(test) {
        cmd.env("GIT_ALLOW_PROTOCOL", "https:ssh:file");
    }
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_SSH_COMMAND", "ssh -oBatchMode=yes -oConnectTimeout=5")
        .args(["fetch", "--no-tags", "--no-recurse-submodules", "origin"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
    let Ok(mut child) = cmd.spawn() else {
        return false;
    };
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(6);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(40))
            }
            _ => {
                let _ = Command::new("/bin/kill")
                    .args(["-KILL", "--", &format!("-{}", child.id())])
                    .status();
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

pub(super) fn base(repo: &Path, wanted: Option<&str>) -> Result<String> {
    let mut choices = vec![];
    if let Some(b) = wanted {
        line(repo, &["check-ref-format", "--branch", b])?;
        choices.extend([
            format!("refs/remotes/origin/{b}"),
            format!("refs/heads/{b}"),
        ]);
    } else {
        choices.push("refs/remotes/origin/HEAD".into());
        for prefix in ["refs/remotes/origin", "refs/heads"] {
            for name in ["develop", "main", "master"] {
                choices.push(format!("{prefix}/{name}"));
            }
        }
    }
    choices.push("HEAD".into());
    for key in choices {
        if let Ok(sha) = line(
            repo,
            &["rev-parse", "--verify", &format!("{key}^{{commit}}")],
        ) {
            return Ok(sha);
        }
    }
    Err("Missing base commit.".into())
}

pub(super) fn metadata(db: &Connection, id: &str) -> Result<Value> {
    let raw: String = db
        .query_row(
            "SELECT worktrees FROM project_features WHERE id=?1",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
        .unwrap_or_else(|| "{}".into());
    serde_json::from_str(&raw).map_err(err)
}

pub(super) fn checkout(
    root: &Path,
    db: &Connection,
    id: &str,
    repos: &[(String, PathBuf)],
    tree: &Path,
    staging: bool,
) -> Result<String> {
    let (mut branch, wanted): (String, Option<String>) = db
        .query_row(
            "SELECT branch,base_branch FROM project_features WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?
        .unwrap_or_default();
    let mut data = metadata(db, id)?;
    let mut fetched = std::collections::BTreeMap::new();
    for (key, repo) in repos {
        let dest = tree.join(key);
        if !dest.join(".git").exists() {
            fetched.insert(key, fetch(root, id, repo));
        }
    }
    if branch.is_empty() {
        branch = feature_name("feat", &format!("task-{}", &id[..8]), repos)?;
    }
    worktree_state(db, id, "active")?;
    for (key, repo) in repos {
        let dest = if key == "." {
            tree.to_owned()
        } else {
            tree.join(key)
        };
        if dest.join(".git").exists() {
            continue;
        }
        let local = format!("refs/heads/{branch}");
        let remote = format!("refs/remotes/origin/{branch}");
        let existing = line(repo, &["rev-parse", "--verify", &local]).ok();
        let upstream = line(repo, &["rev-parse", "--verify", &remote]).ok();
        let owned = existing.is_none() && upstream.is_none();
        let start = match existing.as_ref().or(upstream.as_ref()) {
            Some(sha) => sha.clone(),
            None => base(repo, wanted.as_deref())?,
        };
        let path = dest.to_str().ok_or("Invalid worktree path.")?;
        if staging {
            check_out_in_place(repo, &dest, &branch, &start, existing.is_some())?;
        } else if existing.is_some() {
            command(repo, &["worktree", "add", "--", path, &branch], 16384)?;
        } else {
            command(
                repo,
                &[
                    "worktree",
                    "add",
                    "--no-track",
                    "-b",
                    &branch,
                    "--",
                    path,
                    &start,
                ],
                16384,
            )?;
        }
        if data.get(key).is_none() {
            data[key] = json!({"branch":branch,"start_sha":start,"app_owned":owned,"fetched":fetched.get(key)});
        }
        db.execute(
            "UPDATE project_features SET branch=?2,worktrees=?3 WHERE id=?1",
            params![id, branch, data.to_string()],
        )
        .map_err(err)?;
    }
    Ok(branch)
}

pub(crate) fn list_features(db: &Connection, project: &str) -> Result<Vec<Value>> {
    let mut stmt=db.prepare("SELECT id,title,branch,base_branch,state,worktrees,last_active_at,created_at FROM project_features WHERE project_id=?1 AND branch<>'' AND state IN ('active','parked') ORDER BY last_active_at DESC,id").map_err(err)?;
    let rows=stmt.query_map([project],|r|{
 let data:Value=serde_json::from_str(&r.get::<_,String>(5)?).unwrap_or_default();
 let keys=data.as_object().map(|obj|obj.keys().collect::<Vec<_>>());
 Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"branch":r.get::<_,String>(2)?,"base":r.get::<_,Option<String>>(3)?,"state":r.get::<_,String>(4)?,"repositories":keys,"lastActiveAt":r.get::<_,i64>(6)?,"createdAt":r.get::<_,i64>(7)?}))
 }).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    Ok(rows)
}

pub(super) fn touch(db: &Connection, id: &str) -> Result<()> {
    match db.execute(
        "UPDATE project_features SET last_active_at=?2 WHERE id=?1 AND state='active'",
        params![id, crate::clock::now()],
    ) {
        Ok(_) => Ok(()),
        Err(e) if crate::workspace::model::write_locked(&e) => Ok(()),
        Err(e) => Err(err(e)),
    }
}
pub(crate) fn feature_id(db: &Connection, thread: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT feature_id FROM threads WHERE id=?1",
        [thread],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)
    .map(Option::flatten)
}

pub(crate) fn selection(
    db: &Connection,
    project: &str,
    source: &str,
    requested: &Value,
    choose: bool,
) -> Result<Value> {
    let inherited = if requested.is_null() {
        db.query_row("SELECT f.id FROM threads t JOIN project_features f ON f.id=t.feature_id WHERE t.id=?1 AND f.project_id=?2 AND f.branch<>'' AND f.state IN ('active','parked')",params![source,project],|r|r.get::<_,String>(0)).optional().map_err(err)?
    } else {
        None
    };
    let choice = if let Some(id) = inherited {
        json!({"id":id})
    } else {
        requested.clone()
    };
    if choice.is_null() {
        if choose {
            return Ok(
                json!({"chooseFeature":true,"features":list_features(db,project)?,"instruction":"Pass feature:{id} to continue on its branch, or feature:{new:{title,kind,name}} to start a new feature."}),
            );
        }
        return Ok(Value::Null);
    }
    if let Some(id) = choice["id"].as_str() {
        if !db.query_row("SELECT EXISTS(SELECT 1 FROM project_features WHERE project_id=?1 AND id=?2 AND branch<>'' AND state IN ('active','parked'))",params![project,id],|r|r.get::<_,bool>(0)).map_err(err)?{
 return Err("Create a new feature or choose an open feature in this project.".into())
 }
        return Ok(json!({"id":id}));
    }
    let item = &choice["new"];
    let title = item["title"].as_str().unwrap_or_default().trim();
    if title.is_empty() || title.chars().count() > 200 {
        return Err("Give the feature a title.".into());
    }
    let source: String = db
        .query_row(
            "SELECT path FROM spaces WHERE id=?1 AND connected=1 AND kind='project'",
            [project],
            |r| r.get(0),
        )
        .map_err(err)?;
    let path = Path::new(&source);
    let repos = if is_repository(path) {
        vec![(".".into(), path.to_owned())]
    } else {
        members(path)
    };
    if let Some(base) = item["base"].as_str() {
        for (_, repo) in &repos {
            line(repo, &["check-ref-format", "--branch", base])?;
        }
    }
    let branch = feature_name(
        item["kind"].as_str().unwrap_or(""),
        item["name"].as_str().unwrap_or(""),
        &repos,
    )?;
    Ok(json!({"title":title,"branch":branch,"base":item["base"]}))
}

pub(crate) fn has_repository(db: &Connection, project: &str) -> Result<bool> {
    let source: Option<String> = db
        .query_row(
            "SELECT path FROM spaces WHERE id=?1 AND connected=1 AND kind='project'",
            [project],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(err)?
        .flatten();
    Ok(source.is_some_and(|source| {
        let path = Path::new(&source);
        is_repository(path) || !members(path).is_empty()
    }))
}

pub(crate) fn bind_feature(
    root: &Path,
    db: &Connection,
    thread: &str,
    spec: &Value,
    write: bool,
) -> Result<Option<String>> {
    if spec.is_null() {
        return feature_id(db, thread);
    }
    usable_thread(thread)?;
    let old = feature_id(db, thread)?;
    let id = spec["id"].as_str().unwrap_or(thread);
    usable_thread(id)?;
    let parent = data_root(root)?;
    let pending = parent.join(thread);
    if old.as_deref().is_some_and(|fid| fid != id && fid != thread) {
        return Err("Finish this task before switching features.".into());
    }
    let remove = old.as_deref() == Some(thread) && thread != id;
    if remove&&db.query_row("SELECT EXISTS(SELECT 1 FROM project_features WHERE id=?1 AND (branch<>'' OR worktrees<>'{}' OR kept_branches IS NOT NULL))",[thread],|r|r.get::<_,bool>(0)).map_err(err)?{return Err("Continue this feature in its current folder.".into())}
    if remove
        && (pending.is_symlink()
            || pending.exists() && fs::read_dir(&pending).map_err(err)?.next().is_some())
    {
        return Err(
            "The current folder has files. Continue this feature or start a new conversation."
                .into(),
        );
    }
    let transaction = if db.is_autocommit() {
        Some(
            rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate)
                .map_err(err)?,
        )
    } else {
        None
    };
    let now = crate::clock::now();
    if spec["branch"].is_string() {
        let updated=db.execute("INSERT INTO project_features(id,project_id,title,branch,base_branch,state,created_at,last_active_at) SELECT id,space_id,?2,?3,?4,'active',?5,?5 FROM threads WHERE id=?1 ON CONFLICT(id) DO UPDATE SET title=excluded.title,branch=excluded.branch,base_branch=excluded.base_branch WHERE project_features.branch='' AND project_features.state IN ('active','parked')",params![thread,spec["title"].as_str(),spec["branch"].as_str(),spec["base"].as_str(),now]).map_err(err)?;
        if updated == 0 {
            return Err("Choose a new conversation for a new feature.".into());
        }
    }
    let changed=db.execute("UPDATE threads SET feature_id=?2,writes_feature=?3 WHERE id=?1 AND EXISTS(SELECT 1 FROM project_features f WHERE f.id=?2 AND f.project_id=threads.space_id AND f.state IN ('active','parked'))",params![thread,id,write]).map_err(err)?;
    if changed == 0 {
        return Err("Choose an open feature in this project.".into());
    }
    if remove {
        db.execute("DELETE FROM project_features WHERE id=?1 AND branch='' AND worktrees='{}' AND NOT EXISTS(SELECT 1 FROM threads WHERE feature_id=?1)",[thread]).map_err(err)?;
        if pending.exists() {
            fs::remove_dir(&pending).map_err(err)?;
        }
        let _ = fs::remove_file(pending.with_extension("lock"));
    }
    if write
        && db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM run_jobs WHERE thread_id=?1 AND state='running')",
                [thread],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?
        && crate::jobs::waiting_for_feature(db, thread)?.is_some()
    {
        return Err("Another task is writing this feature. Wait until it finishes.".into());
    }
    if let Some(tx) = transaction {
        tx.commit().map_err(err)?;
    }
    Ok(Some(id.to_owned()))
}
