use super::*;
use crate::test_support::{conversation, profile_database, project as create_project};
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
    let (profile, mut db) = profile_database();
    let repo = tempfile::tempdir().unwrap();
    git(repo.path(), &["init", "-q", "-b", "main"]);
    std::fs::write(repo.path().join("notes.txt"), "first\n").unwrap();
    git(repo.path(), &["add", "notes.txt"]);
    git(repo.path(), &["commit", "-q", "-m", "First"]);
    let project = create_project(&mut db, repo.path(), "personal");
    let thread = conversation(&mut db, &project, "Code");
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

#[test]
fn bot_chat_can_read_scoped_git_branches_and_log_but_cannot_mutate() {
    let mut f = fixture();
    git(f.repo.path(), &["checkout", "-q", "-b", "blog-preview"]);
    std::fs::write(f.repo.path().join("notes.txt"), "blog\n").unwrap();
    git(f.repo.path(), &["add", "notes.txt"]);
    git(f.repo.path(), &["commit", "-q", "-m", "Add blog preview"]);
    let project_id: String =
        f.db.query_row(
            "SELECT space_id AS space FROM threads WHERE id=?",
            [&f.thread],
            |r| r.get(0),
        )
        .unwrap();
    let other_repo = tempfile::tempdir().unwrap();
    git(other_repo.path(), &["init", "-q", "-b", "main"]);
    std::fs::write(other_repo.path().join("a.txt"), "a\n").unwrap();
    git(other_repo.path(), &["add", "a.txt"]);
    git(other_repo.path(), &["commit", "-q", "-m", "Other"]);
    let outside_id = create_project(&mut f.db, other_repo.path(), "personal");
    let def =
        json!({"name":"DevBot","duty":"Read","skills":[],"projects":[project_id],"runner":null});
    f.db.execute_batch(&format!(
        "INSERT INTO spaces(id,kind,name,org) VALUES('bot1','bot','DevBot','personal');
         INSERT INTO bot_config(bot_id,definition,revision) VALUES('bot1','{def}',1);
         INSERT INTO threads(id,space_id,title) VALUES('bot-chat','bot1','Bot Chat');"
    ))
    .unwrap();
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let bot_call = |args: Value| {
        super::super::call(
            &Context {
                db: &f.db,
                root: f.profile.path(),
                thread: "bot-chat",
                options: &options,
                notify: &|_| {},
                read_only: false,
            },
            "git",
            &args,
        )
    };
    let branches = bot_call(json!({"operation":"branches","projectId":project_id,"query":"blog"}));
    assert_eq!(
        branches["branches"][0]["name"], "blog-preview",
        "{branches}"
    );
    assert_eq!(branches["branches"][0]["author"], "Fixture");
    let commits = bot_call(
        json!({"operation":"log","projectId":project_id,"target":"blog-preview","limit":1}),
    );
    assert_eq!(
        commits["commits"][0]["subject"], "Add blog preview",
        "{commits}"
    );
    let out_scope = bot_call(json!({"operation":"branches","projectId":outside_id}));
    assert!(
        out_scope["error"].as_str().unwrap().contains("scope"),
        "{out_scope}"
    );
    let flag_inject =
        bot_call(json!({"operation":"log","projectId":project_id,"target":"--exec=evil"}));
    assert!(flag_inject["error"].is_string(), "{flag_inject}");
    let mutate = bot_call(json!({"operation":"push"}));
    assert!(
        mutate["error"].as_str().unwrap().contains("bot_run"),
        "{mutate}"
    );
}

#[test]
fn git_features_respect_read_only_and_keep_private_commits() {
    let f = fixture();
    let git =
        crate::organizations::project_git::isolate_for_task(f.profile.path(), &f.db, &f.thread)
            .unwrap()
            .unwrap();
    let listing = run(&f, json!({"operation":"listFeatures"}), true);
    assert_eq!(listing["features"][0]["branch"], git.branch, "{listing}");
    let close = json!({"operation":"closeFeature","featureId":f.thread});
    assert!(run(&f, close.clone(), true)["error"].is_string());
    assert!(run(
        &f,
        json!({"operation":"closeFeature","featureId":f.thread,"projectId":"wrong"}),
        false
    )["error"]
        .is_string());
    assert!(std::path::Path::new(&git.path).exists());
    let result = run(&f, close, false);
    assert_eq!(
        result["keptUnpushedBranches"],
        json!([git.branch]),
        "{result}"
    );
}
