use serde_json::{json, Value};
use std::{fs, path::Path, process::Command};
use t2e::{
    organizations::git_actions::{Cards, RemoteTransfer},
    workspace::model,
};
fn git(p: &Path, a: &[&str]) -> String {
    let r = Command::new("/usr/bin/git")
        .env_clear()
        .env("PATH", "/bin:/usr/bin")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .current_dir(p)
        .args(a)
        .output()
        .unwrap();
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    String::from_utf8_lossy(&r.stdout).trim().into()
}
#[test]
fn reviewed_git_cards_bind_revision_scope_and_remote_and_use_saved_undo_point() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("p");
    let root = tmp.path().join("profile");
    let dest = tmp.path().join("remote.git");
    fs::create_dir(&repo).unwrap();
    fs::create_dir(&dest).unwrap();
    git(&dest, &["init", "--bare", "-q", "-b", "main"]);
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["config", "user.name", "Dev"]);
    git(&repo, &["config", "user.email", "dev@example.invalid"]);
    fs::write(repo.join("demo"), "alpha").unwrap();
    git(&repo, &["add", "demo"]);
    git(&repo, &["commit", "-qm", "base"]);
    git(&repo, &["branch", "topic"]);
    git(
        &repo,
        &[
            "remote",
            "add",
            "origin",
            "https://github.com/demo/example.git",
        ],
    );
    let db = model::database(&root).unwrap();
    let id = "0123456789abcdef0123456789abcdef";
    db.execute(
        "INSERT INTO spaces(id,name,kind,org,path) VALUES('p','P','project','personal',?1)",
        [repo.to_str().unwrap()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES(?1,'p','T')",
        [id],
    )
    .unwrap();
    let cards = Cards::default();
    let calls = std::cell::Cell::new(0);
    let call = |a: Value| {
        cards.handle(
            &root,
            id,
            serde_json::from_value(a).unwrap(),
            |r: RemoteTransfer| {
                calls.set(calls.get() + 1);
                assert_eq!(r.url.as_str(), "https://github.com/demo/example.git");
                let mut cmd = Command::new("/usr/bin/git");
                cmd.env_clear()
                    .env("GIT_CONFIG_NOSYSTEM", "1")
                    .env("GIT_CONFIG_GLOBAL", "/dev/null")
                    .env("PATH", "/bin:/usr/bin")
                    .args(["-c", "core.hooksPath=/dev/null"])
                    .current_dir(r.stage);
                let result = if r.push {
                    cmd.args(["push", "--"]).arg(&dest).arg(r.spec)
                } else {
                    cmd.args(["fetch", "--no-tags", "--"])
                        .arg(&dest)
                        .arg(r.spec)
                }
                .status()
                .unwrap();
                if result.success() {
                    Ok(())
                } else {
                    Err("Transfer failed".into())
                }
            },
        )
    };
    let preview = |op: &str, target: &str, message: &str| {
        call(json!({"kind":"preview","operation":op,"target":target,"message":message})).unwrap()
    };
    let apply = |card: &Value| call(json!({"kind":"apply","token":card["token"]}));
    let old = git(&repo, &["rev-parse", "HEAD"]);
    let amend = preview("amend", "", "edited");
    assert_eq!(git(&repo, &["log", "-1", "--format=%s"]), "base");
    fs::write(repo.join("demo"), "changed").unwrap();
    git(&repo, &["add", "demo"]);
    assert!(apply(&amend).is_err());
    let amended = preview("amend", "", "edited");
    apply(&amended).unwrap();
    assert!(apply(&amended).is_err());
    assert_eq!(git(&repo, &["log", "-1", "--format=%s"]), "edited");
    let reset = preview("reset", "", "");
    apply(&reset).unwrap();
    assert_eq!(git(&repo, &["rev-parse", "HEAD"]), old);
    let push = preview("push", "", "");
    assert_eq!(calls.get(), 0);
    apply(&push).unwrap();
    assert_eq!(calls.get(), 1);
    assert_eq!(git(&dest, &["rev-parse", "refs/heads/main"]), old);
    let pull = preview("pull", "", "");
    apply(&pull).unwrap();
    assert_eq!(calls.get(), 2);
    git(&repo, &["checkout", "-q", "topic"]);
    fs::write(repo.join("demo"), "topic").unwrap();
    git(&repo, &["commit", "-qam", "topic"]);
    git(&repo, &["checkout", "-q", "main"]);
    fs::write(repo.join("demo"), "main").unwrap();
    git(&repo, &["commit", "-qam", "main"]);
    let rebase = preview("rebase", "topic", "");
    assert!(apply(&rebase).unwrap()["conflict"] == true);
    let abort = preview("abort", "", "");
    apply(&abort).unwrap();
    assert_eq!(git(&repo, &["branch", "--show-current"]), "main");
    let rebase = preview("rebase", "topic", "");
    apply(&rebase).unwrap();
    fs::write(repo.join("demo"), "resolved").unwrap();
    git(&repo, &["add", "demo"]);
    let next = preview("continue", "", "");
    apply(&next).unwrap();
    assert_eq!(git(&repo, &["show", "HEAD:demo"]), "resolved");
}
