use super::*;

pub(crate) fn repository(dir: &Path) {
    line(dir, &["init", "-b", "trunk"]).unwrap();
    fs::write(dir.join("example"), "original").unwrap();
    line(dir, &["add", "example"]).unwrap();
    line(
        dir,
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "-m",
            "Initial",
        ],
    )
    .unwrap();
}

#[test]
fn delegation_report_hands_off_only_successful_active_branches() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    let db = model::database(home.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','Project','one',?)",
        [source.path().to_str().unwrap()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES('parent','today','Parent')",
        [],
    )
    .unwrap();
    for (request, status, active) in [
        ("plain", "done", false),
        ("error", "failed", true),
        ("isolated", "done", true),
    ] {
        let task = model::delegation::create(&db, "parent", "p", "Change", request).unwrap();
        let child = task["id"].as_str().unwrap();
        let branch = format!("feat/task-{}", &child[..8]);
        if active {
            handle(home.path(), child, "isolate", None).unwrap();
            line(
                &home.path().join("worktrees").join(child),
                &["checkout", "-b", &branch],
            )
            .unwrap();
        }
        model::delegation::report(&db, child, request, "Result", status).unwrap();
        let body: String = db
            .query_row(
                "SELECT body FROM messages WHERE thread_id='parent' ORDER BY id DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let expected = format!("{status}\nChange\nResult");
        if active && status == "done" {
            assert_eq!(body,format!("{expected}\nWorktree branch: {branch} (ready for review and user-approved merge)"));
        } else {
            assert_eq!(body, expected);
        }
    }
}

#[test]
fn a_task_started_from_a_screen_gets_its_own_folder_on_its_first_message_only() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    let db = model::database(home.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','Project','one',?)",
        [source.path().to_str().unwrap()],
    )
    .unwrap();
    db.execute_batch(
        "INSERT INTO threads(id,space_id,title) VALUES('parent','today','Parent');
        INSERT INTO threads(id,space_id,title) VALUES('00000000000000000000000000000001','p','Plain');",
    )
    .unwrap();
    let task = model::delegation::create(&db, "parent", "p", "Change", "first").unwrap();
    let child = task["id"].as_str().unwrap();
    let trees = home.path().join("worktrees");
    let brief = brief_for_screen_task(home.path(), &db, child, "first", "Change").unwrap();
    let workspace = home
        .path()
        .canonicalize()
        .unwrap()
        .join("worktrees")
        .join(child);
    assert!(brief.starts_with("Change\n\n"), "{brief}");
    assert!(brief.contains(workspace.to_str().unwrap()), "{brief}");
    assert!(brief.contains("task_changes"), "{brief}");
    assert!(
        fs::read_dir(&workspace).unwrap().next().is_none(),
        "nothing is checked out until the task says what it changes"
    );
    let place = || {
        run_directory(
            &db,
            child,
            Some(source.path().to_string_lossy().into_owned()),
        )
        .unwrap()
        .unwrap()
    };
    assert_eq!(place(), workspace.to_string_lossy());
    fs::write(workspace.join("notes"), "written before the checkout").unwrap();
    fs::write(workspace.join("example"), "the task's own version").unwrap();
    assert!(check_changes(&db, "p", &["elsewhere".to_owned()])
        .unwrap_err()
        .contains("one repository"));
    let info = isolate_changes(home.path(), &db, child, &[".".to_owned()])
        .unwrap()
        .unwrap();
    assert_eq!(info.branch, format!("feat/task-{}", &child[..8]));
    assert_eq!(place(), workspace.to_string_lossy(), "the run folder stays");
    assert_eq!(
        fs::read_to_string(workspace.join("notes")).unwrap(),
        "written before the checkout"
    );
    assert_eq!(
        fs::read_to_string(workspace.join("example")).unwrap(),
        "the task's own version",
        "a file the task wrote under a tracked name is kept and shows as a change"
    );
    assert_eq!(
        handle(home.path(), child, "changes", None).unwrap(),
        json!([{"path":"example","status":" M"},{"path":"notes","status":"??"}])
    );
    assert!(!workspace.with_file_name(format!("{child}.kept")).exists());
    assert_eq!(
        brief_for_screen_task(home.path(), &db, child, "later", "More").unwrap(),
        "More",
        "only the message that starts the task carries the folder note"
    );
    let plain = "00000000000000000000000000000001";
    assert_eq!(
        brief_for_screen_task(home.path(), &db, plain, "first", "Hello").unwrap(),
        "Hello"
    );
    assert!(!trees.join(plain).exists());
}

const THREAD: &str = "abcdef0123456789abcdef0123456789";

fn project(home: &Path, source: &Path) -> Connection {
    let db = model::database(home).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','Project','one',?)",
        [source.to_str().unwrap()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES(?,'p','Build')",
        [THREAD],
    )
    .unwrap();
    db
}

#[test]
fn project_git_task_isolation_reuses_the_branch_and_transaction_and_keeps_local_changes_separate() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    fs::write(source.path().join("example"), "local").unwrap();
    let mut db = project(home.path(), source.path());
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let info = isolate_for_task(home.path(), &tx, THREAD).unwrap().unwrap();
    assert_eq!(info.branch, "feat/task-abcdef01");
    let tree = home
        .path()
        .canonicalize()
        .unwrap()
        .join("worktrees")
        .join(THREAD);
    assert_eq!(Path::new(&info.path), tree);
    assert_eq!(
        fs::read_to_string(tree.join("example")).unwrap(),
        "original"
    );
    assert_eq!(registered(&tx, THREAD).unwrap().as_deref(), Some("active"));
    assert_eq!(
        active_branch(&tx, THREAD).unwrap().as_deref(),
        Some("feat/task-abcdef01")
    );
    assert_eq!(
        run_directory(
            &tx,
            THREAD,
            Some(source.path().to_string_lossy().into_owned())
        )
        .unwrap()
        .as_deref(),
        Some(info.path.as_str())
    );
    tx.commit().unwrap();
    fs::write(tree.join("example"), "work").unwrap();
    assert_eq!(
        isolate_for_task(home.path(), &db, THREAD).unwrap(),
        Some(info)
    );
    assert_eq!(fs::read_to_string(tree.join("example")).unwrap(), "work");
    assert_eq!(
        line(source.path(), &["branch", "--show-current"]).unwrap(),
        "trunk"
    );
    assert_eq!(
        fs::read_to_string(source.path().join("example")).unwrap(),
        "local"
    );
}

#[test]
fn project_git_task_uses_twelve_digits_on_conflict_for_new_and_detached_trees() {
    for detached in [false, true] {
        let home = tempfile::tempdir().unwrap();
        let source = tempfile::tempdir().unwrap();
        repository(source.path());
        line(source.path(), &["branch", "feat/task-abcdef01"]).unwrap();
        let db = project(home.path(), source.path());
        if detached {
            handle(home.path(), THREAD, "isolate", None).unwrap();
            assert_eq!(active_branch(&db, THREAD).unwrap(), None);
        }
        let info = isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
        assert_eq!(info.branch, "feat/task-abcdef01-2");
        assert_eq!(
            line(Path::new(&info.path), &["branch", "--show-current"]).unwrap(),
            info.branch
        );
        handle(home.path(), THREAD, "source", None).unwrap();
        assert_eq!(active_branch(&db, THREAD).unwrap(), None);
    }
}

#[test]
fn project_git_task_skips_unavailable_plain_unborn_and_disconnected_projects() {
    let home = tempfile::tempdir().unwrap();
    let source = home.path().join("source");
    let db = project(home.path(), &source);
    let skip = || {
        assert_eq!(isolate_for_task(home.path(), &db, THREAD).unwrap(), None);
        assert_eq!(registered(&db, THREAD).unwrap(), None);
        assert!(!home.path().join("worktrees").exists());
    };
    skip();
    fs::create_dir(&source).unwrap();
    skip();
    line(&source, &["init", "-b", "trunk"]).unwrap();
    skip();
    db.execute("UPDATE spaces SET connected=0 WHERE id='p'", [])
        .unwrap();
    repository(&source);
    skip();
}

#[test]
fn project_git_task_never_attaches_a_branch_to_an_unrelated_checkout() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    let db = project(home.path(), source.path());
    let other = home.path().join("worktrees").join(THREAD);
    fs::create_dir_all(&other).unwrap();
    repository(&other);
    line(&other, &["checkout", "--detach"]).unwrap();
    assert!(isolate_for_task(home.path(), &db, THREAD).is_err());
    assert_eq!(line(&other, &["branch", "--show-current"]).unwrap(), "");
    assert_eq!(registered(&db, THREAD).unwrap(), None);
}

#[test]
fn repositories_lists_child_repositories_two_levels_deep_and_skips_hidden_and_dependencies() {
    let folder = tempfile::tempdir().unwrap();
    let folder = folder.path();
    for rel in [
        "alpha",
        "group/beta",
        "group/deep/gamma",
        ".hidden/delta",
        "node_modules/epsilon",
    ] {
        fs::create_dir_all(folder.join(rel)).unwrap();
        line(&folder.join(rel), &["init", "-q", "-b", "trunk"]).unwrap();
    }
    fs::create_dir_all(folder.join("notes")).unwrap();
    let found: Vec<String> = repositories(folder, 2, 32)
        .iter()
        .map(|p| {
            p.strip_prefix(folder)
                .unwrap()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert_eq!(found, ["alpha", "group/beta"]);
    assert_eq!(repositories(folder, 1, 32).len(), 1);
    assert_eq!(repositories(folder, 2, 1).len(), 1);
}

#[test]
fn project_git_task_isolates_each_repository_of_a_plain_project_folder_under_one_thread_folder() {
    let home = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let source = folder.path();
    for name in ["alpha", "beta", ".hidden"] {
        fs::create_dir(source.join(name)).unwrap();
        repository(&source.join(name));
    }
    fs::create_dir(source.join("unborn")).unwrap();
    line(&source.join("unborn"), &["init", "-q", "-b", "trunk"]).unwrap();
    fs::write(source.join("notes.md"), "shared").unwrap();
    let db = project(home.path(), source);
    let info = isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
    let tree = home
        .path()
        .canonicalize()
        .unwrap()
        .join("worktrees")
        .join(THREAD);
    assert_eq!(info.branch, "feat/task-abcdef01");
    assert_eq!(Path::new(&info.path), tree);
    assert_eq!(
        info.folder.as_deref(),
        Some(source.canonicalize().unwrap().to_str().unwrap())
    );
    let instruction = worktree_instruction_with_merge(&info, false);
    assert!(instruction.contains(&info.path));
    assert!(instruction.contains(info.folder.as_deref().unwrap()));
    for name in ["alpha", "beta"] {
        assert_eq!(
            fs::read_to_string(tree.join(name).join("example")).unwrap(),
            "original"
        );
        assert_eq!(
            line(&tree.join(name), &["branch", "--show-current"]).unwrap(),
            "feat/task-abcdef01"
        );
        assert_eq!(
            line(&source.join(name), &["branch", "--show-current"]).unwrap(),
            "trunk"
        );
    }
    for name in [".hidden", "unborn", "notes.md"] {
        assert!(!tree.join(name).exists(), "{name}");
    }
    assert_eq!(
        active_branch(&db, THREAD).unwrap().as_deref(),
        Some("feat/task-abcdef01")
    );
    assert_eq!(
        run_directory(&db, THREAD, Some(source.to_string_lossy().into_owned()))
            .unwrap()
            .as_deref(),
        Some(info.path.as_str())
    );
    fs::write(tree.join("alpha/example"), "work").unwrap();
    assert_eq!(
        isolate_for_task(home.path(), &db, THREAD).unwrap(),
        Some(info.clone())
    );
    assert_eq!(
        handle(home.path(), THREAD, "changes", None).unwrap(),
        json!([{"path":"alpha/example","status":" M"}])
    );
    let file = handle(home.path(), THREAD, "file", Some("alpha/example")).unwrap();
    assert_eq!(file["text"], "work");
    assert!(file["diff"].as_str().unwrap().contains("+work"));
    assert!(handle(home.path(), THREAD, "remove", None).is_err());
    line(&tree.join("alpha"), &["checkout", "--", "example"]).unwrap();
    fs::write(tree.join("stray.txt"), "left").unwrap();
    assert!(handle(home.path(), THREAD, "remove", None).is_err());
    fs::remove_file(tree.join("stray.txt")).unwrap();
    handle(home.path(), THREAD, "remove", None).unwrap();
    assert!(!tree.exists());
    assert_eq!(registered(&db, THREAD).unwrap().as_deref(), Some("source"));
    line(
        &source.join("alpha"),
        &["rev-parse", "--verify", "feat/task-abcdef01"],
    )
    .unwrap();
}

#[test]
fn project_git_task_never_adopts_an_unrelated_checkout_inside_a_folder_isolation() {
    let home = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    fs::create_dir(folder.path().join("alpha")).unwrap();
    repository(&folder.path().join("alpha"));
    let db = project(home.path(), folder.path());
    let other = home.path().join("worktrees").join(THREAD).join("alpha");
    fs::create_dir_all(&other).unwrap();
    repository(&other);
    assert!(isolate_for_task(home.path(), &db, THREAD).is_err());
    assert_eq!(registered(&db, THREAD).unwrap(), None);
}

pub(crate) fn commit_all(dir: &Path, message: &str) {
    line(dir, &["add", "-A"]).unwrap();
    line(
        dir,
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "-m",
            message,
        ],
    )
    .unwrap();
}

fn set_archived(db: &Connection, archived: bool) {
    db.execute(
        "UPDATE threads SET archived=?2 WHERE id=?1",
        params![THREAD, archived],
    )
    .unwrap();
}

fn thread_tree(home: &Path) -> PathBuf {
    home.canonicalize().unwrap().join("worktrees").join(THREAD)
}

fn kept_files(home: &Path) -> PathBuf {
    thread_tree(home).with_file_name(format!("{THREAD}.kept"))
}

fn has_branch(repo: &Path, branch: &str) -> bool {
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

fn folder_of(names: &[&str]) -> tempfile::TempDir {
    let folder = tempfile::tempdir().unwrap();
    for name in names {
        fs::create_dir(folder.path().join(name)).unwrap();
        repository(&folder.path().join(name));
    }
    folder
}

#[test]
fn a_task_gets_worktrees_only_for_the_repositories_it_changes() {
    let home = tempfile::tempdir().unwrap();
    let folder = folder_of(&["alpha", "beta", "gamma"]);
    let source = folder.path();
    let db = project(home.path(), source);
    let tree = thread_tree(home.path());
    let only = |names: &[&str]| {
        let names: Vec<String> = names.iter().map(|name| (*name).to_owned()).collect();
        isolate_changes(home.path(), &db, THREAD, &names)
    };

    assert_eq!(only(&[]).unwrap(), None);
    assert_eq!(check_changes(&db, "p", &["beta".into()]), Ok(()));
    for refusal in [
        check_changes(&db, "p", &["delta".into()]).unwrap_err(),
        only(&["delta"]).unwrap_err(),
    ] {
        assert!(refusal.contains("delta"), "{refusal}");
        assert!(refusal.contains("alpha, beta, gamma"), "{refusal}");
    }
    assert_eq!(registered(&db, THREAD).unwrap(), None);
    assert!(!tree.exists());

    let info = only(&["beta"]).unwrap().unwrap();
    assert_eq!(info.repositories, ["beta"]);
    assert_eq!(
        fs::read_to_string(tree.join("beta/example")).unwrap(),
        "original"
    );
    assert!(!tree.join("alpha").exists());
    for untouched in ["alpha", "gamma"] {
        assert!(!has_branch(&source.join(untouched), "feat/task-abcdef01"));
    }
    let instruction = worktree_instruction_with_merge(&info, false);
    assert!(instruction.contains(": beta."), "{instruction}");
    assert!(!instruction.contains("alpha"), "{instruction}");

    let more = only(&["alpha"]).unwrap().unwrap();
    assert_eq!(more.repositories, ["alpha", "beta"]);
    assert_eq!(more.branch, "feat/task-abcdef01");
    assert!(tree.join("alpha/example").is_file());
    assert!(!has_branch(&source.join("gamma"), "feat/task-abcdef01"));
}

#[test]
fn an_archived_conversation_gives_up_its_clean_worktree_and_gets_the_branch_back_when_it_runs() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    let mut db = project(home.path(), source.path());
    isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
    let tree = thread_tree(home.path());
    fs::write(tree.join(".gitignore"), "scratch/\n").unwrap();
    fs::write(tree.join("example"), "work").unwrap();
    commit_all(&tree, "Work");
    fs::create_dir(tree.join("scratch")).unwrap();
    fs::write(tree.join("scratch/log"), "noise").unwrap();

    assert_eq!(park_archived(home.path()).unwrap(), 0);
    assert!(tree.exists(), "an open conversation keeps its folder");

    model::mutate(
        &mut db,
        model::Mutation::ArchiveThread {
            id: THREAD.into(),
            archived: true,
        },
    )
    .unwrap();
    assert!(tree.exists(), "archiving keeps the active feature");
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(park_archived(home.path()).unwrap(), 1);
    assert!(!tree.exists(), "idle features give the folder up");
    assert_eq!(
        fs::read_to_string(kept_files(home.path()).join("scratch/log")).unwrap(),
        "noise",
        "files Git ignores are set aside, not deleted"
    );
    assert_eq!(registered(&db, THREAD).unwrap().as_deref(), Some("source"));
    assert!(has_branch(source.path(), "feat/task-abcdef01"));
    let original = source.path().to_string_lossy().into_owned();
    assert_eq!(
        run_directory(&db, THREAD, Some(original.clone())).unwrap(),
        Some(original)
    );
    assert_eq!(active_branch(&db, THREAD).unwrap(), None);

    model::mutate(
        &mut db,
        model::Mutation::ArchiveThread {
            id: THREAD.into(),
            archived: false,
        },
    )
    .unwrap();
    let turn = model::Turn {
        id: THREAD.into(),
        request: "again".into(),
        text: "Continue".into(),
    };
    model::turn(&mut db, &turn, |run| {
        assert_eq!(run.cwd.as_deref(), tree.to_str());
        Ok("Done".into())
    })
    .unwrap();
    assert_eq!(fs::read_to_string(tree.join("example")).unwrap(), "work");
    assert_eq!(
        line(&tree, &["branch", "--show-current"]).unwrap(),
        "feat/task-abcdef01"
    );
    assert_eq!(
        fs::read_to_string(tree.join("scratch/log")).unwrap(),
        "noise"
    );
    assert!(!kept_files(home.path()).exists());
    assert_eq!(registered(&db, THREAD).unwrap().as_deref(), Some("active"));
}

type LeaveBehind = fn(&Path);

#[test]
fn an_archived_worktree_holding_unsaved_work_stays() {
    let unsaved: [(&str, LeaveBehind); 3] = [
        ("a new file", |tree| {
            fs::write(tree.join("note"), "kept").unwrap()
        }),
        ("an edit", |tree| {
            fs::write(tree.join("example"), "edited").unwrap()
        }),
        ("a commit on no branch", |tree| {
            line(tree, &["checkout", "--detach"]).unwrap();
            fs::write(tree.join("example"), "loose").unwrap();
            commit_all(tree, "Loose");
        }),
    ];
    for (what, leave) in unsaved {
        let home = tempfile::tempdir().unwrap();
        let source = tempfile::tempdir().unwrap();
        repository(source.path());
        let db = project(home.path(), source.path());
        isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
        let tree = thread_tree(home.path());
        leave(&tree);
        set_archived(&db, true);
        db.execute("UPDATE project_features SET last_active_at=0", [])
            .unwrap();
        assert_eq!(park_archived(home.path()).unwrap(), 0, "{what}");
        assert!(tree.join("example").is_file(), "{what}");
        assert_eq!(
            registered(&db, THREAD).unwrap().as_deref(),
            Some("active"),
            "{what}"
        );
    }
}

#[test]
fn a_task_branch_with_nothing_of_its_own_goes_away_with_the_worktree() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    let db = project(home.path(), source.path());
    isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
    let tree = thread_tree(home.path());
    line(&tree, &["checkout", "-b", "feature/named-by-the-worker"]).unwrap();
    set_archived(&db, true);
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(park_archived(home.path()).unwrap(), 1);
    assert!(has_branch(source.path(), "feat/task-abcdef01"));
    assert!(has_branch(source.path(), "feature/named-by-the-worker"));

    set_archived(&db, false);
    revive_for_run(&db, THREAD).unwrap();
    assert_eq!(
        line(&tree, &["branch", "--show-current"]).unwrap(),
        "feature/named-by-the-worker"
    );

    set_archived(&db, true);
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(park_archived(home.path()).unwrap(), 1);
    line(
        source.path(),
        &["branch", "-D", "feature/named-by-the-worker"],
    )
    .unwrap();
    set_archived(&db, false);
    revive_for_run(&db, THREAD).unwrap();
    assert_eq!(
        line(&tree, &["branch", "--show-current"]).unwrap(),
        "feat/task-abcdef01-2",
        "a branch that is gone is replaced by a fresh one"
    );
}

#[test]
fn a_project_folder_is_given_up_and_brought_back_repository_by_repository() {
    let home = tempfile::tempdir().unwrap();
    let folder = folder_of(&["alpha", "beta", "gamma"]);
    let source = folder.path();
    let db = project(home.path(), source);
    let both = ["alpha".to_owned(), "beta".to_owned()];
    isolate_changes(home.path(), &db, THREAD, &both)
        .unwrap()
        .unwrap();
    let tree = thread_tree(home.path());
    fs::write(tree.join("alpha/example"), "work").unwrap();
    commit_all(&tree.join("alpha"), "Work");
    set_archived(&db, true);
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(park_archived(home.path()).unwrap(), 1);
    assert!(!tree.exists());
    assert!(has_branch(&source.join("alpha"), "feat/task-abcdef01"));
    assert!(has_branch(&source.join("beta"), "feat/task-abcdef01"));

    set_archived(&db, false);
    let info = isolate_changes(home.path(), &db, THREAD, &["alpha".to_owned()])
        .unwrap()
        .unwrap();
    assert_eq!(info.repositories, ["alpha", "beta"]);
    assert_eq!(
        fs::read_to_string(tree.join("alpha/example")).unwrap(),
        "work"
    );
    assert_eq!(
        fs::read_to_string(tree.join("beta/example")).unwrap(),
        "original"
    );
    assert!(!tree.join("gamma").exists());
}

#[test]
fn a_worktree_a_development_server_runs_from_waits_until_the_server_is_gone() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    let db = project(home.path(), source.path());
    isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
    let tree = thread_tree(home.path());
    let servers = home.path().join("dev-servers");
    fs::create_dir(&servers).unwrap();
    fs::write(
        servers.join("one.json"),
        json!({"cwd":tree.join("app"),"pid":std::process::id()}).to_string(),
    )
    .unwrap();
    set_archived(&db, true);
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(park_archived(home.path()).unwrap(), 0);
    assert!(tree.exists());
    assert_eq!(
        db.query_row("SELECT last_active_at>0 FROM project_features", [], |r| {
            r.get::<_, bool>(0)
        }),
        Ok(true)
    );
    fs::remove_file(servers.join("one.json")).unwrap();
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(park_archived(home.path()).unwrap(), 1);
    assert!(!tree.exists());
}

#[test]
fn a_worktree_folder_that_is_already_gone_keeps_only_a_record_of_its_branch() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    let db = project(home.path(), source.path());
    isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
    let tree = thread_tree(home.path());
    fs::write(tree.join("example"), "work").unwrap();
    commit_all(&tree, "Work");
    fs::remove_dir_all(&tree).unwrap();
    line(source.path(), &["worktree", "prune"]).unwrap();
    set_archived(&db, true);
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(park_archived(home.path()).unwrap(), 1);
    assert_eq!(registered(&db, THREAD).unwrap().as_deref(), Some("source"));
    assert!(has_branch(source.path(), "feat/task-abcdef01"));
    handle(home.path(), THREAD, "status", None).unwrap();

    set_archived(&db, false);
    revive_for_run(&db, THREAD).unwrap();
    assert_eq!(fs::read_to_string(tree.join("example")).unwrap(), "work");
}

#[test]
fn removing_a_worktree_by_hand_is_not_blocked_by_files_git_ignores() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    let _db = project(home.path(), source.path());
    handle(home.path(), THREAD, "isolate", None).unwrap();
    let tree = thread_tree(home.path());
    line(&tree, &["checkout", "-b", "work"]).unwrap();
    fs::write(tree.join(".gitignore"), "node_modules/\n").unwrap();
    commit_all(&tree, "Ignore packages");
    fs::create_dir(tree.join("node_modules")).unwrap();
    fs::write(tree.join("node_modules/package"), "installed").unwrap();
    handle(home.path(), THREAD, "remove", None).unwrap();
    assert!(!tree.exists());
    assert_eq!(
        fs::read_to_string(kept_files(home.path()).join("node_modules/package")).unwrap(),
        "installed"
    );
    handle(home.path(), THREAD, "isolate", None).unwrap();
    assert_eq!(
        fs::read_to_string(tree.join("node_modules/package")).unwrap(),
        "installed",
        "they come back with the next worktree of the conversation"
    );
    assert!(!kept_files(home.path()).exists());
}

#[test]
fn a_project_in_a_subfolder_of_its_repository_gets_its_worktree_back() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    fs::create_dir(source.path().join("app")).unwrap();
    fs::write(source.path().join("app/page"), "original").unwrap();
    commit_all(source.path(), "App");
    let app = source.path().join("app");
    let db = project(home.path(), &app);
    isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
    let tree = thread_tree(home.path());
    fs::write(tree.join("app/page"), "work").unwrap();
    commit_all(&tree, "Work");
    set_archived(&db, true);
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(park_archived(home.path()).unwrap(), 1);
    assert!(!tree.exists());

    set_archived(&db, false);
    revive_for_run(&db, THREAD).unwrap();
    assert_eq!(fs::read_to_string(tree.join("app/page")).unwrap(), "work");
    assert_eq!(
        run_directory(&db, THREAD, Some(app.to_string_lossy().into_owned())).unwrap(),
        Some(tree.join("app").to_string_lossy().into_owned())
    );
}

#[test]
fn a_kept_branch_open_in_another_folder_stops_the_run_and_says_where() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    let db = project(home.path(), source.path());
    isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
    let tree = thread_tree(home.path());
    fs::write(tree.join("example"), "work").unwrap();
    commit_all(&tree, "Work");
    set_archived(&db, true);
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(park_archived(home.path()).unwrap(), 1);
    line(source.path(), &["checkout", "feat/task-abcdef01"]).unwrap();

    set_archived(&db, false);
    let refusal = revive_for_run(&db, THREAD).unwrap_err();
    assert!(refusal.contains("feat/task-abcdef01"), "{refusal}");
    assert!(refusal.contains("is open in"), "{refusal}");
    assert!(!tree.exists());
    assert_eq!(registered(&db, THREAD).unwrap().as_deref(), Some("source"));

    line(source.path(), &["checkout", "trunk"]).unwrap();
    revive_for_run(&db, THREAD).unwrap();
    assert_eq!(fs::read_to_string(tree.join("example")).unwrap(), "work");
}

#[test]
fn a_removal_cut_short_is_finished_or_undone_from_what_was_recorded_first() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    let db = project(home.path(), source.path());
    isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
    let tree = thread_tree(home.path());
    fs::write(tree.join("example"), "work").unwrap();
    commit_all(&tree, "Work");
    let cut_short = |folder_gone: bool| {
        db.execute(
            "UPDATE project_features SET state='removing',kept_branches=?2 WHERE id=?1",
            params![THREAD, json!({".":"feat/task-abcdef01"}).to_string()],
        )
        .unwrap();
        if folder_gone {
            line(
                source.path(),
                &["worktree", "remove", "--", tree.to_str().unwrap()],
            )
            .unwrap();
        }
    };

    cut_short(true);
    revive_for_run(&db, THREAD).unwrap();
    assert_eq!(fs::read_to_string(tree.join("example")).unwrap(), "work");
    assert_eq!(registered(&db, THREAD).unwrap().as_deref(), Some("active"));

    cut_short(false);
    revive_for_run(&db, THREAD).unwrap();
    assert_eq!(registered(&db, THREAD).unwrap().as_deref(), Some("active"));
    assert!(tree.join("example").is_file());

    cut_short(true);
    set_archived(&db, true);
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(park_archived(home.path()).unwrap(), 1);
    assert_eq!(registered(&db, THREAD).unwrap().as_deref(), Some("source"));
    set_archived(&db, false);
    revive_for_run(&db, THREAD).unwrap();
    assert_eq!(
        line(&tree, &["branch", "--show-current"]).unwrap(),
        "feat/task-abcdef01"
    );
}

#[test]
fn choosing_the_project_folder_forgets_the_put_away_worktree() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    let db = project(home.path(), source.path());
    isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
    let tree = thread_tree(home.path());
    fs::write(tree.join("example"), "work").unwrap();
    commit_all(&tree, "Work");
    set_archived(&db, true);
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(park_archived(home.path()).unwrap(), 1);
    set_archived(&db, false);
    handle(home.path(), THREAD, "source", None).unwrap();
    revive_for_run(&db, THREAD).unwrap();
    assert!(!tree.exists());
    assert!(has_branch(source.path(), "feat/task-abcdef01"));
}

#[test]
fn an_empty_workspace_is_given_up_and_brought_back_empty() {
    let home = tempfile::tempdir().unwrap();
    let folder = folder_of(&["alpha", "beta"]);
    let db = project(home.path(), folder.path());
    let opened = open_workspace(home.path(), &db, THREAD).unwrap().unwrap();
    let tree = thread_tree(home.path());
    assert_eq!(Path::new(&opened.path), tree);
    assert!(opened.repositories.is_empty());
    assert!(opened.waiting_for.is_some());
    assert!(worktree_instruction_with_merge(&opened, false).contains("task_changes"));
    let source = folder.path().to_string_lossy().into_owned();
    assert_eq!(
        view_directory(&db, THREAD, Some(source.clone())).unwrap(),
        Some(source.clone()),
        "the code view shows the project while nothing is checked out"
    );
    set_archived(&db, true);
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(park_archived(home.path()).unwrap(), 1);
    assert!(!tree.exists());
    for name in ["alpha", "beta"] {
        assert!(!has_branch(&folder.path().join(name), "feat/task-abcdef01"));
    }

    set_archived(&db, false);
    revive_for_run(&db, THREAD).unwrap();
    assert!(fs::read_dir(&tree).unwrap().next().is_none());
    assert_eq!(registered(&db, THREAD).unwrap().as_deref(), Some("active"));
    let info = isolate_changes(home.path(), &db, THREAD, &["beta".to_owned()])
        .unwrap()
        .unwrap();
    assert_eq!(info.repositories, ["beta"]);
    assert_eq!(info.waiting_for, None);
    assert_eq!(
        view_directory(&db, THREAD, Some(source)).unwrap(),
        Some(tree.to_string_lossy().into_owned())
    );
}

#[test]
fn a_project_in_a_subfolder_of_its_repository_is_still_checked_out_at_once() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    fs::create_dir(source.path().join("app")).unwrap();
    fs::write(source.path().join("app/page"), "original").unwrap();
    commit_all(source.path(), "App");
    let db = project(home.path(), &source.path().join("app"));
    let opened = open_workspace(home.path(), &db, THREAD).unwrap().unwrap();
    assert_eq!(opened.waiting_for, None);
    assert!(thread_tree(home.path()).join("app/page").is_file());
}

#[test]
fn feature_schema_opens_without_legacy_rows() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let db = project(home.path(), source.path());
    assert_eq!(
        db.query_row("SELECT count(*) FROM project_features", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn feature_creation_fetches_without_tracking_and_reuses_late_children() {
    for invalid in ["", "Upper", "a.b", "-bad", "a--b", "bad-", &"x".repeat(49)] {
        assert!(features::feature_name("feat", invalid, &[]).is_err());
    }
    assert!(features::feature_name("bot", "task", &[]).is_err());
    let home = tempfile::tempdir().unwrap();
    let source = folder_of(&["alpha", "beta"]);
    let db = project(home.path(), source.path());
    let a = source.path().join("alpha");
    line(&a, &["branch", "feat/share"]).unwrap();
    worktree_state(&db, THREAD, "active").unwrap();
    db.execute(
        "UPDATE project_features SET branch=?1",
        [features::feature_name("feat", "share", &[("alpha".into(), a.clone())]).unwrap()],
    )
    .unwrap();

    line(&a, &["remote", "add", "origin", "."]).unwrap();
    line(&a, &["branch", "develop"]).unwrap();
    line(&a, &["checkout", "--detach"]).unwrap();
    isolate_changes(home.path(), &db, THREAD, &["alpha".into()]).unwrap();
    assert_eq!(
        active_branch(&db, THREAD).unwrap().as_deref(),
        Some("feat/share-2")
    );
    let tree = thread_tree(home.path());
    assert!(line(&tree.join("alpha"), &["rev-parse", "@{u}"]).is_err());
    isolate_changes(home.path(), &db, THREAD, &["beta".into()]).unwrap();
    assert_eq!(
        line(&tree.join("beta"), &["branch", "--show-current"]).unwrap(),
        "feat/share-2"
    );
}

#[test]
fn feature_idle_merge_and_purge() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    let db = project(home.path(), source.path());
    isolate_for_task(home.path(), &db, THREAD).unwrap();
    set_archived(&db, true);
    assert!(thread_tree(home.path()).exists());
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(park_archived(home.path()).unwrap(), 1);
    revive_for_run(&db, THREAD).unwrap();
    assert!(thread_tree(home.path()).exists());
}

#[test]
fn feature_close_keeps_unpushed_work() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    repository(source.path());
    let db = project(home.path(), source.path());
    let info = isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
    fs::write(thread_tree(home.path()).join("new"), "data").unwrap();
    commit_all(&thread_tree(home.path()), "new");
    assert_eq!(
        handle(home.path(), THREAD, "listFeatures", None).unwrap()[0]["id"],
        THREAD
    );
    assert!(cleanup(&db, &[THREAD.to_owned()])
        .unwrap()
        .warnings
        .is_empty());
    assert!(thread_tree(home.path()).exists());
    let report = handle(home.path(), THREAD, "closeFeature", None).unwrap();
    assert_eq!(report["keptUnpushedBranches"][0], info.branch);
    assert!(has_branch(source.path(), &info.branch));
}

#[test]
fn feature_sweep_distinguishes_equivalent_changes_and_expires_caches() {
    for cherry in [false, true] {
        let home = tempfile::tempdir().unwrap();
        let source = tempfile::tempdir().unwrap();
        repository(source.path());
        let db = project(home.path(), source.path());
        let info = isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
        let tree = thread_tree(home.path());
        let repo = source.path();
        line(repo, &["branch", "main"]).unwrap();
        let now = 2_000_000_000;
        db.execute("UPDATE project_features SET last_active_at=?1", [now])
            .unwrap();
        assert_eq!(parked::sweep(home.path(), now).unwrap(), 0);
        fs::write(tree.join(".gitignore"), ".env.local\nnode_modules/\n").unwrap();
        commit_all(&tree, "feature");
        fs::write(tree.join(".env.local"), "private").unwrap();
        fs::create_dir(tree.join("node_modules")).unwrap();
        fs::write(tree.join("node_modules/lib"), "cache").unwrap();
        if cherry {
            fs::write(repo.join("other"), "different").unwrap();
            commit_all(repo, "other");
            line(repo, &["cherry-pick", &info.branch]).unwrap();
        }
        line(
            repo,
            &[
                "branch",
                "-f",
                "main",
                if cherry { "HEAD" } else { &info.branch },
            ],
        )
        .unwrap();
        assert_eq!(parked::sweep(home.path(), now).unwrap(), 1);
        assert!(!tree.exists());
        assert!(!has_branch(repo, &info.branch));
        assert!(!kept_files(home.path()).join("node_modules").exists());
        assert!(kept_files(home.path()).join(".env.local").exists());
        parked::sweep(home.path(), now + 1209600).unwrap();
        assert!(!kept_files(home.path()).exists());
        assert!(!tree.with_extension("lock").exists());
    }
}
