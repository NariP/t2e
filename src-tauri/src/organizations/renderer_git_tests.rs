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
