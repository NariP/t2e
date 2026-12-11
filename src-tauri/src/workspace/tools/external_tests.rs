use super::*;
use crate::workspace::model::{self, database};
use rusqlite::Connection;
use std::{fs::OpenOptions, io::Write};

struct Fixture {
    profile: tempfile::TempDir,
    repo_a: tempfile::TempDir,
    _repo_b: tempfile::TempDir,
    logs_dir: tempfile::TempDir,
    db: Connection,
    today_thread: String,
    proj_a_thread: String,
    proj_b_id: String,
    proj_b_thread: String,
}

fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

fn write_jsonl(path: &Path, rows: &[Value]) {
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .unwrap();
    for row in rows {
        writeln!(file, "{row}").unwrap();
    }
}

fn fixture() -> Fixture {
    let profile = tempfile::tempdir().unwrap();
    let repo_a = tempfile::tempdir().unwrap();
    let repo_b = tempfile::tempdir().unwrap();
    let logs_dir = tempfile::tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let today_thread = act(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Today"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let proj_a_id = act(
        &mut db,
        json!({"kind":"connectProject","path":repo_a.path(),"org":"personal"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let proj_b_id = act(
        &mut db,
        json!({"kind":"connectProject","path":repo_b.path(),"org":"personal"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let proj_a_thread = act(
        &mut db,
        json!({"kind":"newThread","space":proj_a_id,"title":"Project A"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let proj_b_thread = act(
        &mut db,
        json!({"kind":"newThread","space":proj_b_id,"title":"Project B"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    Fixture {
        profile,
        repo_a,
        _repo_b: repo_b,
        logs_dir,
        db,
        today_thread,
        proj_a_thread,
        proj_b_id,
        proj_b_thread,
    }
}

fn run(f: &Fixture, thread: &str, read_only: bool, args: Value) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let scope = super::super::scope(&f.db, thread)?;
    call(
        &Context {
            db: &f.db,
            root: f.profile.path(),
            thread,
            options: &options,
            notify: &|_| {},
            read_only,
        },
        &scope,
        &args,
    )
}

#[test]
fn requires_project_scope_and_supports_list_and_search_in_read_only() {
    let f = fixture();
    assert!(run(&f, &f.today_thread, true, json!({})).is_err());

    let claude_log = f.logs_dir.path().join("claude-chat.jsonl");
    let session_a = uuid::Uuid::new_v4().to_string();
    write_jsonl(
        &claude_log,
        &[json!({
            "type": "user",
            "sessionId": session_a,
            "cwd": f.repo_a.path(),
            "uuid": "u1",
            "message": {"role": "user", "content": "Refactor billing module"}
        })],
    );
    let codex_log = f.logs_dir.path().join("codex-chat.jsonl");
    let session_b = uuid::Uuid::new_v4().to_string();
    write_jsonl(
        &codex_log,
        &[
            json!({"type": "session_meta", "payload": {"id": session_b, "cwd": f.repo_a.path()}}),
            json!({"type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "Fix login tests"}]}}),
        ],
    );

    for path in [&claude_log, &codex_log] {
        let ask = run(
            &f,
            &f.proj_a_thread,
            false,
            json!({"action": "import", "path": path}),
        )
        .unwrap();
        let token = ask["approvalRequired"]["token"]
            .as_str()
            .unwrap()
            .to_owned();
        run(
            &f,
            &f.proj_a_thread,
            false,
            json!({"action": "import", "path": path, "confirmToken": token}),
        )
        .unwrap();
    }

    let listed = run(&f, &f.proj_a_thread, true, json!({"action": "list"})).unwrap();
    assert_eq!(listed["sessions"].as_array().unwrap().len(), 2);

    let all_search = run(&f, &f.proj_a_thread, true, json!({"action": "search"})).unwrap();
    assert_eq!(all_search["sessions"].as_array().unwrap().len(), 2);

    let limited = run(
        &f,
        &f.proj_a_thread,
        true,
        json!({"action": "search", "limit": 1}),
    )
    .unwrap();
    assert_eq!(limited["sessions"].as_array().unwrap().len(), 1);

    let filtered = run(
        &f,
        &f.proj_a_thread,
        true,
        json!({"action": "search", "provider": "codex", "query": "login"}),
    )
    .unwrap();
    assert_eq!(filtered["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(filtered["sessions"][0]["provider"], "codex");
}

#[test]
fn import_sync_and_stop_enforce_read_only_approval_and_project_scoping() {
    let f = fixture();
    let log = f.logs_dir.path().join("session.jsonl");
    let session_id = uuid::Uuid::new_v4().to_string();
    write_jsonl(
        &log,
        &[json!({
            "type": "user",
            "sessionId": session_id,
            "cwd": f.repo_a.path(),
            "uuid": "m1",
            "message": {"role": "user", "content": "Initial question"}
        })],
    );

    assert!(run(
        &f,
        &f.proj_a_thread,
        true,
        json!({"action": "import", "path": log}),
    )
    .is_err());

    let symlink_path = f.logs_dir.path().join("alias.jsonl");
    std::os::unix::fs::symlink(&log, &symlink_path).unwrap();
    assert!(run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"action": "import", "path": symlink_path}),
    )
    .is_err());

    let inside_profile = f.profile.path().join("internal.jsonl");
    write_jsonl(&inside_profile, &[json!({"type": "user"})]);
    assert!(run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"action": "import", "path": inside_profile}),
    )
    .is_err());

    let asked = run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"action": "import", "path": log}),
    )
    .unwrap();
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(asked["approvalRequired"]["operation"], "create");

    let imported = run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"action": "import", "path": log, "confirmToken": token}),
    )
    .unwrap();
    let linked_thread = imported["thread"].as_str().unwrap().to_owned();
    assert_eq!(imported["imported"], true);

    assert!(run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"action": "import", "path": log, "confirmToken": token}),
    )
    .is_err());

    assert!(run(
        &f,
        &f.proj_b_thread,
        false,
        json!({"action": "sync", "sessionId": linked_thread}),
    )
    .is_err());
    assert!(run(
        &f,
        &f.proj_a_thread,
        true,
        json!({"action": "sync", "sessionId": linked_thread}),
    )
    .is_err());

    let current = run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"action": "sync", "sessionId": linked_thread}),
    )
    .unwrap();
    assert_eq!(current["status"], "current");

    write_jsonl(
        &log,
        &[json!({
            "type": "assistant",
            "sessionId": session_id,
            "cwd": f.repo_a.path(),
            "uuid": "m2",
            "message": {"role": "assistant", "content": [{"type": "text", "text": "Reply"}]}
        })],
    );
    let updated = run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"action": "sync", "sessionId": linked_thread}),
    )
    .unwrap();
    assert_eq!(updated["status"], "updated");

    assert!(run(
        &f,
        &f.proj_b_thread,
        false,
        json!({"action": "stop", "thread": linked_thread}),
    )
    .is_err());
    assert!(run(
        &f,
        &f.proj_a_thread,
        true,
        json!({"action": "stop", "thread": linked_thread}),
    )
    .is_err());

    let stopped = run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"action": "stop", "thread": linked_thread}),
    )
    .unwrap();
    assert_eq!(stopped["stopped"], true);
    assert_eq!(
        crate::external_logs::list(f.profile.path(), &f.proj_b_id)
            .unwrap()
            .len(),
        0
    );
    assert_eq!(
        run(&f, &f.proj_a_thread, true, json!({"action": "list"})).unwrap()["sessions"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
}
