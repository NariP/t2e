use super::*;
use std::{fs::OpenOptions, io::Write};
fn line(path: &Path, v: Value) {
    writeln!(
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap(),
        "{}",
        v
    )
    .unwrap();
}
#[test]
fn s3c_external_search_returns_iso_activity_times_in_newest_first_order() {
    let root = tempfile::tempdir().unwrap();
    let db = open(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('fixture','project','Project','personal','/fixture');
         INSERT INTO threads(id,space_id,title) VALUES
           ('old','fixture','Release review'), ('new','fixture','Release notes');
         INSERT INTO external_logs(thread_id,project_id,runner,remote_id,path) VALUES
           ('old','fixture','claude','old','old.jsonl'), ('new','fixture','claude','new','new.jsonl');
         UPDATE thread_activity SET updated_at=unixepoch('2024-01-01T00:00:00Z') WHERE thread_id='old';
         UPDATE thread_activity SET updated_at=unixepoch('2025-01-01T00:00:00Z') WHERE thread_id='new';",
    ).unwrap();
    let result = search(root.path(), "fixture", "claude", "release", None).unwrap();
    assert_eq!(
        result["sessions"],
        json!([
            {"id":"new","provider":"claude","title":"Release notes","cwd":"/fixture","updatedAt":"2025-01-01T00:00:00.000Z"},
            {"id":"old","provider":"claude","title":"Release review","cwd":"/fixture","updatedAt":"2024-01-01T00:00:00.000Z"},
        ])
    );
}

#[test]
fn selected_same_repo_imports_claude_and_codex_continues_once_after_restart_only() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("repo");
    std::fs::create_dir(&repo).unwrap();
    let root = tmp.path().join("profile");
    let db = open(&root).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','repo','personal',?)",
        [repo.to_str().unwrap()],
    )
    .unwrap();
    drop(db);
    let src = tmp.path().join("conversation.jsonl");
    let session = uuid::Uuid::new_v4().to_string();
    let first = json!({"type":"user","sessionId":session,"cwd":repo,"uuid":"one","message":{"role":"user","content":"First message"}});
    line(&src, first.clone());
    let thread = attach(&root, "p", &src).unwrap();
    assert_eq!(attach(&root, "p", &src).unwrap(), thread);
    line(
        &src,
        json!({"type":"assistant","uuid":"two","sessionId":session,"cwd":repo,"message":{"role":"assistant","content":[{"type":"text","text":"Answer"},{"type":"tool_use","input":"private"}]}}),
    );
    sync_all(&root).unwrap();
    sync_all(&root).unwrap();
    let db = open(&root).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT group_concat(body,'|') FROM messages WHERE thread_id=?",
            [&thread],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "First message|Answer"
    );
    let codex = tmp.path().join("codex.jsonl");
    line(
        &codex,
        json!({"type":"session_meta","payload":{"id":uuid::Uuid::new_v4(),"cwd":repo}}),
    );
    line(
        &codex,
        json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Codex question"}]}}),
    );
    let c = attach(&root, "p", &codex).unwrap();
    assert_ne!(c, thread);
    let bad = tmp.path().join("other.jsonl");
    line(
        &bad,
        json!({"type":"session_meta","payload":{"id":uuid::Uuid::new_v4(),"cwd":tmp.path()}}),
    );
    assert!(attach(&root, "p", &bad).is_err());
    std::fs::write(&src, "").unwrap();
    line(
        &src,
        json!({"type":"user","sessionId":uuid::Uuid::new_v4(),"cwd":repo,"uuid":"other","message":{"role":"user","content":"Different conversation"}}),
    );
    assert_eq!(
        sync_one(&root, &thread).unwrap_err(),
        "t2e:external:unlinked"
    );
    sync_all(&root).unwrap();
    assert_eq!(
        list(&root, "p")
            .unwrap()
            .iter()
            .find(|row| row["thread"] == thread)
            .unwrap()["error"],
        "t2e:external:unlinked"
    );
    stop(&root, "p", &thread).unwrap();
    line(
        &src,
        json!({"type":"user","sessionId":session,"cwd":repo,"uuid":"three","message":{"content":"After stop"}}),
    );
    sync_all(&root).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM messages WHERE thread_id=?",
            [thread],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        2
    );
}
