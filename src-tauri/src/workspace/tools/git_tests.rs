use super::*;
use crate::workspace::model::{self, database};
use serde_json::json;
use std::process::Command;

struct Fixture {
    profile: tempfile::TempDir,
    repo: tempfile::TempDir,
    db: rusqlite::Connection,
    thread: String,
}

fn git(dir: &std::path::Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .args([
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
        ])
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

fn fixture() -> Fixture {
    let profile = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    git(repo.path(), &["init", "-q", "-b", "main"]);
    std::fs::write(repo.path().join("notes.txt"), "first\n").unwrap();
    git(repo.path(), &["add", "notes.txt"]);
    git(repo.path(), &["commit", "-q", "-m", "First"]);
    let mut db = database(profile.path()).unwrap();
    let mut act =
        |data: Value| model::mutate(&mut db, serde_json::from_value(data).unwrap()).unwrap();
    let project = act(json!({"kind":"connectProject","path":repo.path(),"org":"personal"}));
    let thread = act(json!({"kind":"newThread","space":project["id"],"title":"Code"}))["id"]
        .as_str()
        .unwrap()
        .to_owned();
    Fixture {
        profile,
        repo,
        db,
        thread,
    }
}

fn run(f: &Fixture, args: Value, read_only: bool) -> Value {
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    super::super::call(
        &Context {
            db: &f.db,
            root: f.profile.path(),
            thread: &f.thread,
            options: &options,
            notify: &|_| {},
            read_only,
        },
        "git",
        &args,
    )
}

#[test]
fn git_reads_state_and_changes_directly() {
    let f = fixture();
    std::fs::write(f.repo.path().join("notes.txt"), "first\nsecond\n").unwrap();
    let state = run(&f, json!({"operation":"state"}), true);
    assert_eq!(state["branch"], "main", "{state}");
    assert_eq!(state["changed"], 1);
    let diff = run(&f, json!({"operation":"diff"}), true);
    assert!(diff["diff"].as_str().unwrap().contains("+second"), "{diff}");
    assert!(diff["status"].as_str().unwrap().contains("notes.txt"));
}

#[test]
fn a_changing_git_step_runs_only_after_approval_with_its_reviewed_plan() {
    let f = fixture();
    let before = git(f.repo.path(), &["rev-parse", "HEAD"]);
    let asked = run(
        &f,
        json!({"operation":"amend","message":"First, reworded"}),
        false,
    );
    let approval = &asked["approvalRequired"];
    assert_eq!(approval["title"], "Git · amend", "{asked}");
    assert_eq!(approval["operation"], "update");
    assert!(approval["details"]
        .as_str()
        .unwrap()
        .contains("First, reworded"));
    assert_eq!(git(f.repo.path(), &["rev-parse", "HEAD"]), before);
    let token = approval["token"].as_str().unwrap();
    let done = run(
        &f,
        json!({"operation":"amend","message":"First, reworded","confirmToken":token}),
        false,
    );
    let show = done["show"].as_str().unwrap();
    assert!(show.starts_with("```t2e-git\n"), "{done}");
    let card: Value = serde_json::from_str(
        show.trim_start_matches("```t2e-git\n")
            .trim_end_matches("\n```"),
    )
    .unwrap();
    assert_eq!(card["op"], "amend");
    assert_eq!(card["result"], "done");
    assert_eq!(card["before"], before.as_str());
    assert_eq!(card["state"]["branch"], "main");
    assert_eq!(
        git(f.repo.path(), &["log", "-1", "--format=%s"]),
        "First, reworded"
    );
    let again = run(
        &f,
        json!({"operation":"amend","message":"First, reworded","confirmToken":token}),
        false,
    );
    assert!(again["error"].is_string());
}

#[test]
fn a_read_only_conversation_cannot_change_the_repository() {
    let f = fixture();
    let refused = run(&f, json!({"operation":"amend","message":"No"}), true);
    assert!(
        refused["error"].as_str().unwrap().contains("read-only"),
        "{refused}"
    );
    let unknown = run(&f, json!({"operation":"force"}), false);
    assert!(unknown["error"].is_string());
}
