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
        let branch = format!("bot/{}", &child[..8]);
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
    assert!(brief.starts_with("Change\n\n"), "{brief}");
    assert!(brief.contains(&format!("bot/{}", &child[..8])), "{brief}");
    assert!(trees.join(child).join("example").is_file());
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
    assert_eq!(info.branch, "bot/abcdef01");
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
        Some("bot/abcdef01")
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
        line(source.path(), &["branch", "bot/abcdef01"]).unwrap();
        let db = project(home.path(), source.path());
        if detached {
            handle(home.path(), THREAD, "isolate", None).unwrap();
            assert_eq!(active_branch(&db, THREAD).unwrap(), None);
        }
        let info = isolate_for_task(home.path(), &db, THREAD).unwrap().unwrap();
        assert_eq!(info.branch, "bot/abcdef012345");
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
    assert_eq!(info.branch, "bot/abcdef01");
    assert_eq!(Path::new(&info.path), tree);
    assert_eq!(
        info.folder.as_deref(),
        Some(source.canonicalize().unwrap().to_str().unwrap())
    );
    let instruction = worktree_instruction(&info);
    assert!(instruction.contains(&info.path));
    assert!(instruction.contains(info.folder.as_deref().unwrap()));
    for name in ["alpha", "beta"] {
        assert_eq!(
            fs::read_to_string(tree.join(name).join("example")).unwrap(),
            "original"
        );
        assert_eq!(
            line(&tree.join(name), &["branch", "--show-current"]).unwrap(),
            "bot/abcdef01"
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
        Some("bot/abcdef01")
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
        &["rev-parse", "--verify", "bot/abcdef01"],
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
