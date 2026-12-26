use super::*;
use crate::test_support::{conversation, profile_database, project as create_project};
use rusqlite::Connection;
use std::{cell::RefCell, process::Command};

struct Fixture {
    profile: tempfile::TempDir,
    repo: tempfile::TempDir,
    db: Connection,
    thread: String,
    other_thread: String,
    today: String,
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
    std::fs::write(repo.path().join("app.txt"), "v1\n").unwrap();
    git(repo.path(), &["add", "app.txt"]);
    git(repo.path(), &["commit", "-q", "-m", "Init"]);
    let project = create_project(&mut db, repo.path(), "personal");
    let thread = conversation(&mut db, &project, "Review");
    let other_thread = conversation(&mut db, &project, "Sibling");
    let today = conversation(&mut db, "today", "Today");
    Fixture {
        profile,
        repo,
        db,
        thread,
        other_thread,
        today,
    }
}

fn run_tool(
    f: &Fixture,
    thread: &str,
    read_only: bool,
    args: Value,
    calls: &RefCell<Vec<(RunnerId, String)>>,
) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread,
        options: &options,
        notify: &|_| {},
        read_only,
    };
    let scope = super::super::scope(&f.db, thread)?;
    call_with(&ctx, &scope, &args, &mut |turn, run_ctx, runner| {
        calls.borrow_mut().push((runner, turn.request));
        assert!(run_ctx.prompt.contains("Selected changes:"));
        Ok(format!("{runner:?} ok"))
    })
}

#[test]
fn requires_project_and_reads_changes_in_read_only() {
    let f = fixture();
    let calls = RefCell::new(vec![]);
    assert_eq!(
        run_tool(&f, &f.today, true, json!({}), &calls).unwrap_err(),
        "Mutual review belongs to a project conversation."
    );
    std::fs::write(f.repo.path().join("app.txt"), "v1\nv2\n").unwrap();
    let listed = run_tool(&f, &f.thread, true, json!({"action":"changes"}), &calls).unwrap();
    let changes = listed["changes"].as_array().unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0]["path"], "app.txt");
    assert!(calls.borrow().is_empty());
}

#[test]
fn start_validates_inputs_and_refuses_read_only() {
    let f = fixture();
    let calls = RefCell::new(vec![]);
    assert!(run_tool(
        &f,
        &f.thread,
        true,
        json!({"action":"start","paths":["app.txt"]}),
        &calls
    )
    .unwrap_err()
    .contains("read-only"));

    assert!(run_tool(
        &f,
        &f.thread,
        false,
        json!({"action":"start","paths":[]}),
        &calls
    )
    .is_err());

    let too_many: Vec<String> = (0..33).map(|i| format!("f{i}.txt")).collect();
    assert!(run_tool(
        &f,
        &f.thread,
        false,
        json!({"action":"start","paths":too_many}),
        &calls
    )
    .is_err());

    assert!(run_tool(
        &f,
        &f.thread,
        false,
        json!({"action":"start","paths":[""]}),
        &calls
    )
    .is_err());

    assert!(run_tool(
        &f,
        &f.thread,
        false,
        json!({"action":"start","paths":["app.txt"],"instruction":"x".repeat(8001)}),
        &calls
    )
    .is_err());

    assert!(run_tool(
        &f,
        &f.thread,
        false,
        json!({"action":"start","paths":["app.txt"],"first":"gemini","second":"gemini"}),
        &calls
    )
    .is_err());
    assert!(calls.borrow().is_empty());
}

#[test]
fn start_supports_gemini_as_second_reviewer() {
    let f = fixture();
    std::fs::write(f.repo.path().join("app.txt"), "v1\nv2\n").unwrap();
    let calls = RefCell::new(vec![]);
    let args = json!({
        "action": "start",
        "paths": ["app.txt"],
        "instruction": "Check with Gemini",
        "second": "gemini",
        "claudeModel": "claude-opus-4-6",
        "geminiModel": "gemini-2.5-pro"
    });
    let asked = run_tool(&f, &f.thread, false, args.clone(), &calls).unwrap();
    assert_eq!(asked["approvalRequired"]["operation"], "create");
    assert_eq!(
        asked["approvalRequired"]["title"],
        "Start cross-review · 1 file"
    );
    assert_eq!(
        asked["approvalRequired"]["details"],
        "Files: app.txt\nFirst reviewer: claude\nSecond reviewer: gemini\nInstructions: Check with Gemini"
    );
    crate::language::pretend_system_language(crate::language::Language::Korean);
    let korean = run_tool(&f, &f.thread, false, args.clone(), &calls).unwrap();
    assert_eq!(
        korean["approvalRequired"]["title"],
        "상호 리뷰 시작 · 1개 파일"
    );
    assert_eq!(
        korean["approvalRequired"]["details"],
        "대상 파일: app.txt\n첫 리뷰어: claude\n두 번째 리뷰어: gemini\n지시사항: Check with Gemini"
    );
    crate::language::pretend_system_language(crate::language::Language::English);
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut approved = args;
    approved["confirmToken"] = json!(token);
    let done = run_tool(&f, &f.thread, false, approved, &calls).unwrap();
    assert_eq!(done["stage"], "complete");
    let recorded = calls.borrow();
    assert_eq!(recorded.len(), 2);
    assert_eq!(recorded[0].0, RunnerId::Claude);
    assert_eq!(recorded[1].0, RunnerId::Gemini);
}

#[test]
fn start_stores_and_runs_gemini_as_first_reviewer() {
    let f = fixture();
    std::fs::write(f.repo.path().join("app.txt"), "v1\nv2\n").unwrap();
    let calls = RefCell::new(vec![]);
    let mut args = json!({
        "action": "start",
        "paths": ["app.txt"],
        "first": "gemini",
        "second": "codex",
        "geminiModel": "gemini-2.5-pro"
    });
    let asked = run_tool(&f, &f.thread, false, args.clone(), &calls).unwrap();
    args["confirmToken"] = asked["approvalRequired"]["token"].clone();
    let done = run_tool(&f, &f.thread, false, args, &calls).unwrap();
    assert_eq!(done["stage"], "complete");
    let stored: (String, String) =
        f.db.query_row(
            "SELECT first_reviewer,second_reviewer FROM peer_reviews WHERE thread_id=?",
            [&f.thread],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(stored, ("gemini".into(), "codex".into()));
    assert_eq!(
        calls
            .borrow()
            .iter()
            .map(|(runner, _)| *runner)
            .collect::<Vec<_>>(),
        [RunnerId::Gemini, RunnerId::Codex]
    );
}

#[test]
fn start_requires_bound_single_use_approval_and_runs_both_reviewers() {
    let f = fixture();
    std::fs::write(f.repo.path().join("app.txt"), "v1\nv2\n").unwrap();
    let calls = RefCell::new(vec![]);
    let args = json!({
        "action": "start",
        "paths": ["app.txt"],
        "instruction": "Check invariants",
        "first": "codex",
        "claudeModel": "claude-opus-4-6",
        "codexModel": "gpt-5.4"
    });
    let asked = run_tool(&f, &f.thread, false, args.clone(), &calls).unwrap();
    assert_eq!(asked["approvalRequired"]["operation"], "create");
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(calls.borrow().is_empty());

    let mut wrong_inst = args.clone();
    wrong_inst["instruction"] = json!("Different instruction");
    wrong_inst["confirmToken"] = json!(token);
    assert!(run_tool(&f, &f.thread, false, wrong_inst, &calls).is_err());

    let mut wrong_first = args.clone();
    wrong_first["first"] = json!("claude");
    wrong_first["confirmToken"] = json!(token);
    assert!(run_tool(&f, &f.thread, false, wrong_first, &calls).is_err());

    let mut wrong_thread = args.clone();
    wrong_thread["confirmToken"] = json!(token);
    assert!(run_tool(&f, &f.other_thread, false, wrong_thread, &calls).is_err());

    let mut approved = args.clone();
    approved["confirmToken"] = json!(token);
    let done = run_tool(&f, &f.thread, false, approved.clone(), &calls).unwrap();
    assert_eq!(done["stage"], "complete");
    assert_eq!(done["paths"], json!(["app.txt"]));

    let recorded = calls.borrow();
    assert_eq!(recorded.len(), 2);
    assert_eq!(recorded[0].0, RunnerId::Codex);
    assert_eq!(recorded[1].0, RunnerId::Claude);
    drop(recorded);

    let msgs: i64 =
        f.db.query_row(
            "SELECT count(*) FROM messages WHERE thread_id=? AND role='assistant'",
            [&f.thread],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(msgs, 2);

    assert!(run_tool(&f, &f.thread, false, approved, &calls).is_err());
    assert_eq!(calls.borrow().len(), 2);
}

#[test]
fn start_rejects_expired_token() {
    let f = fixture();
    std::fs::write(f.repo.path().join("app.txt"), "v1\nv2\n").unwrap();
    let calls = RefCell::new(vec![]);
    let args = json!({"action":"start","paths":["app.txt"]});
    let asked = run_tool(&f, &f.thread, false, args.clone(), &calls).unwrap();
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    f.db.execute(
        "UPDATE tool_approvals SET expires=unixepoch()-1 WHERE token=?",
        [&token],
    )
    .unwrap();
    let mut approved = args;
    approved["confirmToken"] = json!(token);
    assert!(run_tool(&f, &f.thread, false, approved, &calls).is_err());
    assert!(calls.borrow().is_empty());
}
