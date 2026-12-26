use super::*;
use crate::workspace::model::{mutate, Mutation};
use std::process::Command;
use std::sync::{Arc, Mutex};
use tempfile::tempdir;

fn git(dir: &Path, args: &[&str]) {
    let output = Command::new("/usr/bin/git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .args(["-c", "user.name=Test", "-c", "user.email=test@example.com"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn parse_pr_entry_extracts_github_pr_fields_and_rejects_foreign_urls() {
    let valid = br#"[{"number":42,"url":"https://github.com/acme/app/pull/42","state":"OPEN","baseRefName":"main","isDraft":false}]"#;
    assert_eq!(
        parse_pr(valid),
        Some(json!({
            "number": 42,
            "url": "https://github.com/acme/app/pull/42",
            "state": "OPEN",
            "base": "main",
            "draft": false
        }))
    );
    assert_eq!(parse_pr(b"[]"), None);
    let foreign = br#"[{"number":1,"url":"https://evil.example/pull/1","state":"OPEN","baseRefName":"main","isDraft":false}]"#;
    assert_eq!(parse_pr(foreign), None);
}

#[test]
fn session_status_with_populates_pr_only_when_requested_and_off_base_branch() {
    let profile = tempdir().unwrap();
    let repo = tempdir().unwrap();
    let repo_path = repo.path().canonicalize().unwrap();
    git(&repo_path, &["init", "-b", "main"]);
    std::fs::write(repo_path.join("README.md"), "hello\n").unwrap();
    git(&repo_path, &["add", "README.md"]);
    git(&repo_path, &["commit", "-m", "initial"]);

    let mut db = database(profile.path()).unwrap();
    let connected = mutate(
        &mut db,
        Mutation::ConnectProject {
            path: repo_path.to_str().unwrap().to_owned(),
            org: "org-test".to_owned(),
        },
    )
    .unwrap();
    let space = connected["id"].as_str().unwrap().to_owned();
    let created = mutate(
        &mut db,
        Mutation::NewThread {
            space,
            title: "PR test".to_owned(),
        },
    )
    .unwrap();
    let thread = created["id"].as_str().unwrap().to_owned();
    drop(db);

    let root = ProfileRoot(profile.path().to_path_buf());
    let calls = Arc::new(Mutex::new(Vec::<(PathBuf, String, String, PathBuf)>::new()));
    let c1 = Arc::clone(&calls);
    let on_main = session_status_with(&root, &thread, true, move |cwd, org, branch, source| {
        c1.lock().unwrap().push((
            cwd.to_path_buf(),
            org.to_owned(),
            branch.to_owned(),
            source.to_path_buf(),
        ));
        Some(json!({"number": 7, "url": "https://github.com/acme/app/pull/7", "state": "OPEN", "base": "main", "draft": false}))
    })
    .unwrap();
    assert_eq!(on_main["branch"], "main");
    assert_eq!(on_main["pr"], Value::Null);
    assert!(calls.lock().unwrap().is_empty());

    git(&repo_path, &["checkout", "-b", "feat/demo"]);
    std::fs::write(repo_path.join("feature.txt"), "demo\n").unwrap();
    git(&repo_path, &["add", "feature.txt"]);
    git(&repo_path, &["commit", "-m", "feat"]);

    let c2 = Arc::clone(&calls);
    let no_pr = session_status_with(&root, &thread, false, move |cwd, org, branch, source| {
        c2.lock().unwrap().push((
            cwd.to_path_buf(),
            org.to_owned(),
            branch.to_owned(),
            source.to_path_buf(),
        ));
        Some(json!({"number": 7, "url": "https://github.com/acme/app/pull/7", "state": "OPEN", "base": "main", "draft": false}))
    })
    .unwrap();
    assert_eq!(no_pr["branch"], "feat/demo");
    assert_eq!(no_pr["pr"], Value::Null);
    assert!(calls.lock().unwrap().is_empty());

    let pr_row = json!({"number": 42, "url": "https://github.com/acme/app/pull/42", "state": "OPEN", "base": "main", "draft": true});
    let c3 = Arc::clone(&calls);
    let expected_pr = pr_row.clone();
    let with_pr = session_status_with(&root, &thread, true, move |cwd, org, branch, source| {
        c3.lock().unwrap().push((
            cwd.to_path_buf(),
            org.to_owned(),
            branch.to_owned(),
            source.to_path_buf(),
        ));
        Some(expected_pr)
    })
    .unwrap();
    assert_eq!(with_pr["branch"], "feat/demo");
    assert_eq!(with_pr["pr"], pr_row);
    let recorded = calls.lock().unwrap();
    assert_eq!(recorded.len(), 1);
    assert_eq!(
        recorded[0],
        (
            repo_path.clone(),
            "org-test".to_owned(),
            "feat/demo".to_owned(),
            repo_path
        )
    );
}

fn plain_profile() -> (tempfile::TempDir, ProfileRoot, PathBuf, String, String) {
    let dir = tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let db = database(&root).unwrap();
    let project = root.join("project");
    std::fs::create_dir_all(project.join("moved")).unwrap();
    std::fs::write(project.join("moved/a.txt"), "moved").unwrap();
    std::fs::write(project.join("page.html"), "<p>project</p>").unwrap();
    for (id, kind, path) in [
        ("p", "project", Some(project.to_str().unwrap())),
        ("b", "bot", None),
        ("t", "today", None),
    ] {
        db.execute(
            "INSERT INTO spaces(id,kind,name,org,path) VALUES(?,?,?,'shared',?)",
            rusqlite::params![id, kind, id, path],
        )
        .unwrap();
    }
    let bot = crate::workspace::model::new_thread(&db, "b", "bot").unwrap();
    let today = crate::workspace::model::new_thread(&db, "t", "today").unwrap();
    db.execute(
        "INSERT INTO project_transfers(thread_id,entry,project_id) VALUES(?,'moved','p')",
        [&bot],
    )
    .unwrap();
    let home = root.join("agent-home").join(&bot);
    std::fs::create_dir_all(home.join("reference")).unwrap();
    std::fs::write(home.join("reference/index_v2_6.html"), "<h1>v2</h1>").unwrap();
    for hidden in [".cache/x.txt", "node_modules/m/index.js", "target/out.txt"] {
        let file = home.join(hidden);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, "skip").unwrap();
    }
    std::fs::create_dir_all(root.join("private")).unwrap();
    std::fs::write(root.join("private/secret.txt"), "secret").unwrap();
    std::os::unix::fs::symlink(root.join("private"), home.join("outside")).unwrap();
    std::os::unix::fs::symlink(project.join("moved"), home.join("moved")).unwrap();
    std::os::unix::fs::symlink(&home, home.join("loop")).unwrap();
    let home = root.join("agent-home").join(&today);
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(home.join("note.md"), "today").unwrap();
    (dir, ProfileRoot(root.clone()), project, bot, today)
}

#[test]
fn bot_and_today_conversations_open_their_own_plain_folders_without_git() {
    let (_dir, root, _project, bot, today) = plain_profile();
    let home = root.0.join("agent-home").join(&bot);
    let files = view_for(&root, Some(&bot), Some("b"), "files", &Value::Null).unwrap();
    assert_eq!(
        files,
        json!({"files":["moved/a.txt","outside/secret.txt","reference/index_v2_6.html"],"git":false,"truncated":false})
    );
    let page = json!({"path":"reference/index_v2_6.html"});
    assert_eq!(
        view_for(&root, Some(&bot), Some("b"), "file", &page).unwrap(),
        json!({"path":"reference/index_v2_6.html","location":home.join("reference/index_v2_6.html"),"from":null,"before":{"text":""},"after":{"text":"<h1>v2</h1>"}})
    );
    for (path, text) in [
        ("moved/a.txt", "moved"),
        ("outside/secret.txt", "secret"),
        ("../../private/secret.txt", "secret"),
    ] {
        let read = view_for(&root, Some(&bot), None, "file", &json!({ "path": path })).unwrap();
        assert_eq!(read["after"], json!({ "text": text }), "{path}");
    }
    assert!(view_for(
        &root,
        Some(&bot),
        None,
        "file",
        &json!({"path":"loop/missing.txt"})
    )
    .is_err());
    assert_eq!(
        view_for(&root, Some(&bot), None, "changes", &Value::Null).unwrap(),
        json!({"base":null,"from":null,"files":[],"git":false})
    );
    assert!(view_for(&root, Some(&bot), Some("t"), "files", &Value::Null).is_err());
    let today_files = view_for(&root, Some(&today), Some("t"), "files", &Value::Null).unwrap();
    assert_eq!(today_files["files"], json!(["note.md"]));
}

#[test]
fn plain_projects_list_files_with_a_cap_and_absolute_paths_open_anywhere() {
    let (_dir, root, project, bot, today) = plain_profile();
    let listed = view_for(&root, None, Some("p"), "files", &Value::Null).unwrap();
    assert_eq!(listed["files"], json!(["moved/a.txt", "page.html"]));
    assert_eq!(
        view_for(&root, None, Some("p"), "changes", &Value::Null).unwrap()["git"],
        json!(false)
    );
    let (names, truncated) = super::super::code_folder::listing(&project, 1);
    assert_eq!((names.len(), truncated), (1, true));

    let elsewhere = tempdir().unwrap();
    let elsewhere = elsewhere.path().canonicalize().unwrap();
    let preview = elsewhere.join("preview.html");
    std::fs::write(&preview, "<b>preview</b>").unwrap();
    let binary = elsewhere.join("blob.bin");
    std::fs::write(&binary, [0u8, 1, 2]).unwrap();
    let large = elsewhere.join("large.txt");
    std::fs::write(&large, "a".repeat(256 * 1024 + 10)).unwrap();
    let open = |session: Option<&str>, project: Option<&str>, path: &Path| {
        view_for(
            &root,
            session,
            project,
            "file",
            &json!({"path": path.to_str().unwrap()}),
        )
        .unwrap()
    };
    for (session, space) in [
        (Some(bot.as_str()), None),
        (Some(today.as_str()), None),
        (None, Some("p")),
    ] {
        let opened = open(session, space, &preview);
        assert_eq!(opened["after"], json!({"text":"<b>preview</b>"}));
        assert_eq!(opened["location"], json!(preview));
        assert_eq!(
            (opened["from"].clone(), opened["before"].clone()),
            (Value::Null, json!({"text":""}))
        );
    }
    assert_eq!(
        open(None, Some("p"), &binary)["after"],
        json!({"skipped":"binary"})
    );
    assert_eq!(
        open(None, Some("p"), &large)["after"],
        json!({"text":"a".repeat(256 * 1024),"truncated":true})
    );
}

#[test]
fn git_projects_keep_their_git_file_list_and_changes() {
    let profile = tempdir().unwrap();
    let repo = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let repo_path = repo.path().canonicalize().unwrap();
    git(&repo_path, &["init", "-b", "main"]);
    std::fs::write(repo_path.join("a.txt"), "one\n").unwrap();
    std::fs::write(repo_path.join(".env.example"), "x\n").unwrap();
    git(&repo_path, &["add", "."]);
    git(&repo_path, &["commit", "-m", "initial"]);
    std::fs::write(repo_path.join("a.txt"), "two\n").unwrap();
    std::fs::write(outside.path().join("shared.txt"), "shared\n").unwrap();
    std::os::unix::fs::symlink(outside.path(), repo_path.join("linked")).unwrap();
    let mut db = database(profile.path()).unwrap();
    let connected = mutate(
        &mut db,
        Mutation::ConnectProject {
            path: repo_path.to_str().unwrap().to_owned(),
            org: "org-test".to_owned(),
        },
    )
    .unwrap();
    let space = connected["id"].as_str().unwrap().to_owned();
    drop(db);
    let root = ProfileRoot(profile.path().to_path_buf());
    let files = view_for(&root, None, Some(&space), "files", &Value::Null).unwrap();
    assert_eq!(files["files"], json!(["linked", ".env.example", "a.txt"]));
    assert_eq!(files["git"], json!(true));
    let changes = view_for(&root, None, Some(&space), "changes", &Value::Null).unwrap();
    assert_eq!(changes["git"], json!(true));
    assert_eq!(changes["files"][0]["path"], json!("a.txt"));
    let file = view_for(&root, None, Some(&space), "file", &json!({"path":"a.txt"})).unwrap();
    assert_eq!(
        (file["before"].clone(), file["after"].clone()),
        (json!({"text":"one\n"}), json!({"text":"two\n"}))
    );
    assert!(changes.get("first").is_none());
    let opened = view_for(&root, None, Some(&space), "changes", &json!({"first":true})).unwrap();
    assert_eq!(opened["files"], changes["files"]);
    assert_eq!(
        opened["first"], file,
        "the first changed file arrives with the list"
    );
    for from in [
        changes["from"].clone(),
        json!("not-a-commit"),
        json!("--help"),
    ] {
        let again = view_for(
            &root,
            None,
            Some(&space),
            "file",
            &json!({"path":"a.txt","from":from}),
        )
        .unwrap();
        assert_eq!(
            again, file,
            "a known comparison commit is reused, anything else is recomputed"
        );
    }
    std::fs::write(repo_path.join(".git/index.lock"), "").unwrap();
    let locked = view_for(&root, None, Some(&space), "changes", &Value::Null).unwrap();
    assert_eq!(
        locked["files"], changes["files"],
        "a busy index does not stop the list"
    );
    std::fs::remove_file(repo_path.join(".git/index.lock")).unwrap();
    let linked = view_for(
        &root,
        None,
        Some(&space),
        "file",
        &json!({"path":"linked/shared.txt","diff":false}),
    )
    .unwrap();
    assert_eq!(linked["after"], json!({"text":"shared\n"}));
}

#[test]
fn phones_read_any_file_like_the_desktop() {
    let (_dir, root, _project, bot, _today) = plain_profile();
    let home = root.0.join("agent-home").join(&bot);
    let read =
        |path: &str| remote_view_for(&root, Some(&bot), None, "file", &json!({ "path": path }));
    assert_eq!(
        read("reference/index_v2_6.html").unwrap()["after"],
        json!({"text":"<h1>v2</h1>"})
    );
    assert_eq!(
        read("moved/a.txt").unwrap()["after"],
        json!({"text":"moved"})
    );
    let inside = home.join("reference/index_v2_6.html");
    assert!(read(inside.to_str().unwrap()).is_ok());
    assert_eq!(
        read("outside/secret.txt").unwrap()["after"],
        json!({"text":"secret"})
    );
    let secret = root.0.join("private/secret.txt");
    assert_eq!(
        read(secret.to_str().unwrap()).unwrap()["after"],
        json!({"text":"secret"})
    );
}

#[test]
fn an_html_file_gets_a_page_address_on_the_desktop_and_the_phone() {
    use crate::organizations::pages::SITES;
    let (_dir, root, _project, bot, _today) = plain_profile();
    let input = json!({"path":"reference/index_v2_6.html"});
    let (token, path) = page_for(&root, Some(&bot), None, &input).unwrap();
    assert_eq!(path, "reference/index_v2_6.html");
    assert_eq!(
        SITES.serve(&token, &format!("/{path}"), None).body,
        b"<h1>v2</h1>"
    );
    assert_eq!(
        remote_view_for(&root, Some(&bot), None, "page", &input).unwrap(),
        json!({"url": format!("/api/page/{token}/{path}")})
    );
    let outside = root.0.join("private/page.html");
    std::fs::write(&outside, "far").unwrap();
    let (far, name) = page_for(
        &root,
        Some(&bot),
        None,
        &json!({"path": outside.to_str().unwrap()}),
    )
    .unwrap();
    assert_eq!(name, "page.html");
    assert_eq!(SITES.serve(&far, "/page.html", None).body, b"far");
    for path in ["moved/a.txt", "reference/gone.html"] {
        assert!(
            page_for(&root, Some(&bot), None, &json!({ "path": path })).is_err(),
            "{path}"
        );
    }
}

#[test]
fn only_html_files_open_in_the_browser() {
    for path in ["page.html", "docs/INDEX.HTM", "/abs/a.b.html"] {
        assert!(is_page(Path::new(path)), "{path}");
    }
    for path in [
        "run.command",
        "tool.app",
        "notes.html.md",
        "html",
        "script.sh",
    ] {
        assert!(!is_page(Path::new(path)), "{path}");
    }
}

#[test]
fn code_view_errors_follow_the_display_language() {
    let (_dir, root, _project, bot, _today) = plain_profile();
    let errors = |root: &ProfileRoot| {
        [
            view_for(root, Some(&bot), None, "nope", &Value::Null).unwrap_err(),
            view_for(root, None, None, "files", &Value::Null).unwrap_err(),
            view_for(root, Some("missing"), None, "files", &Value::Null).unwrap_err(),
            view_for(root, Some(&bot), Some("p"), "files", &Value::Null).unwrap_err(),
            view_for(root, Some(&bot), None, "file", &Value::Null).unwrap_err(),
            view_for(root, Some(&bot), None, "file", &json!({"path": "gone.txt"})).unwrap_err(),
            view_for(
                root,
                Some(&bot),
                None,
                "file",
                &json!({"path": "reference"}),
            )
            .unwrap_err(),
            page_for(root, Some(&bot), None, &json!({"path": "a.txt"})).unwrap_err(),
            page_for(root, Some(&bot), None, &json!({"path": "gone.html"})).unwrap_err(),
            show(root, Some(&bot), None, &json!({"path": "a.txt"}), true).unwrap_err(),
            show(root, Some(&bot), None, &json!({"path": "a.txt"}), false).unwrap_err(),
        ]
    };
    let english = errors(&root);
    assert_eq!(
        english,
        [
            "This code view isn't supported.",
            "Choose a project.",
            "This chat can't be found.",
            "This chat's project has changed.",
            "Choose a file.",
            "The file was deleted.",
            "Only files can be opened.",
            "Only HTML files can be shown as a page.",
            "The file was deleted.",
            "Only HTML files open in the browser.",
            "An isolated profile doesn't open Finder.",
        ]
    );
    root.write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    let korean = errors(&root);
    assert_eq!(
        korean,
        [
            "지원하지 않는 코드 조회입니다.",
            "프로젝트를 선택해 주세요.",
            "대화를 찾을 수 없어요.",
            "대화의 프로젝트가 변경됐어요.",
            "파일을 선택해 주세요.",
            "파일이 지워졌어요.",
            "파일만 열 수 있어요.",
            "HTML 파일만 화면으로 볼 수 있어요.",
            "파일이 지워졌어요.",
            "HTML 파일만 브라우저에서 열 수 있어요.",
            "격리된 프로필에서는 Finder를 열지 않아요.",
        ]
    );
}

#[test]
fn a_folder_that_is_not_a_repository_says_so_in_the_display_language() {
    let (_dir, root, _project, _bot, _today) = plain_profile();
    let status = |root: &ProfileRoot| serde_json::to_value(diff_for(root, "p").unwrap()).unwrap();
    assert_eq!(status(&root)["status"], "Not a Git repository.");
    root.write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    assert_eq!(status(&root)["status"], "Git 저장소가 아닙니다.");
}
