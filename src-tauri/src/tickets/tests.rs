use super::*;
use crate::test_support::{conversation, folders, profile_database, project as create_project};
use crate::workspace::model::{self, database};
use crate::workspace::tools::{self, Context};
use serde_json::json;

struct Fixture {
    profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    thread: String,
    sibling: String,
    third: String,
    foreign: String,
}

fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

fn speak(f: &Fixture, language: &str) {
    ProfileRoot(f.profile.path().to_path_buf())
        .write("onboarding", &json!({ "language": language }))
        .unwrap();
}

fn fixture() -> Fixture {
    let (profile, mut db) = profile_database();
    ProfileRoot(profile.path().to_path_buf())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    let folders = folders(2);
    let project = create_project(&mut db, folders[0].path(), "personal");
    let other = create_project(&mut db, folders[1].path(), "personal");
    let mut new = |space: &str, title: &str| conversation(&mut db, space, title);
    let thread = new(&project, "Release plan");
    let sibling = new(&project, "Old draft");
    let third = new(&project, "Scratch");
    let foreign = new(&other, "Elsewhere");
    Fixture {
        profile,
        _folders: folders,
        db,
        thread,
        sibling,
        third,
        foreign,
    }
}

fn call(f: &Fixture, thread: &str, action: &str, args: Value) -> Value {
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    tools::call(
        &Context {
            db: &f.db,
            root: f.profile.path(),
            thread,
            options: &options,
            notify: &|_| {},
            read_only: true,
        },
        action,
        &args,
    )
}

fn archived(f: &Fixture, thread: &str) -> Option<bool> {
    f.db.query_row("SELECT archived FROM threads WHERE id=?", [thread], |r| {
        r.get(0)
    })
    .optional()
    .unwrap()
}

fn prepare(f: &Fixture, action: &str, ids: &[&String]) -> String {
    let made = call(
        f,
        &f.thread,
        "session_manage",
        json!({"action":action,"ids":ids}),
    );
    let ticket = made["ticket"].as_str().unwrap_or_else(|| panic!("{made}"));
    assert_eq!(
        made["show"],
        format!("```t2e-confirm\n{}\n```", json!({"ticket":ticket}))
    );
    assert!(made["instruction"].as_str().unwrap().contains("exactly"));
    ticket.to_owned()
}

#[test]
fn archiving_from_the_conversation_waits_for_the_card_and_runs_once() {
    let f = fixture();
    let root = f.profile.path();
    let ticket = prepare(&f, "archive", &[&f.sibling]);
    assert_eq!(
        archived(&f, &f.sibling),
        Some(false),
        "a ticket changes nothing"
    );
    let card = review(root, &ticket).unwrap();
    assert_eq!(card["ticket"], ticket);
    assert_eq!(card["kind"], "session.archive");
    assert_eq!(card["state"], "pending");
    assert_eq!(card["danger"], false);
    assert_eq!(card["confirmLabel"], "보관");
    assert!(card["title"].as_str().unwrap().contains("보관"));
    assert_eq!(card["rows"][0]["value"], "Old draft", "{card}");
    let created: i64 =
        f.db.query_row(
            "SELECT created_at FROM tickets WHERE ticket=?",
            [&ticket],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(card["expires"], created + 86_400);
    let done = commit(root, &ticket).unwrap();
    assert_eq!(done["state"], "done", "{done}");
    assert!(done["message"].as_str().unwrap().contains("보관했어요"));
    assert_eq!(archived(&f, &f.sibling), Some(true));
    act(
        &mut database(root).unwrap(),
        json!({"kind":"archiveThread","id":f.sibling,"archived":false}),
    );
    assert_eq!(commit(root, &ticket).unwrap(), done);
    assert_eq!(archived(&f, &f.sibling), Some(false), "a ticket runs once");
    let outcome = call(&f, &f.thread, "ticket", json!({"ticket":ticket}));
    assert_eq!(outcome["state"], "done");
    assert_eq!(outcome["result"]["ids"], json!([f.sibling]));
    assert!(call(&f, &f.sibling, "ticket", json!({"ticket":ticket}))["error"].is_string());
    assert!(review(root, "missing").is_err());
}

#[test]
fn deleting_takes_only_archived_conversations_of_the_same_project_and_is_dangerous() {
    let mut f = fixture();
    let root = f.profile.path().to_owned();
    for (action, target, why) in [
        ("archive", &f.thread, "itself"),
        ("archive", &f.foreign, "another project"),
        ("delete", &f.foreign, "another project"),
        ("delete", &f.sibling, "not archived"),
        ("rename", &f.sibling, "unknown action"),
    ] {
        let refused = call(
            &f,
            &f.thread,
            "session_manage",
            json!({"action":action,"ids":[target]}),
        );
        assert!(refused["error"].is_string(), "{why}: {refused}");
    }
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.sibling,"archived":true}),
    );
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.third,"archived":true}),
    );
    let ticket = prepare(&f, "delete", &[&f.sibling]);
    let card = review(&root, &ticket).unwrap();
    assert_eq!(card["danger"], true);
    assert_eq!(card["kind"], "session.delete");
    assert!(!card["warnings"].as_array().unwrap().is_empty());
    assert_eq!(commit(&root, &ticket).unwrap()["state"], "done");
    assert_eq!(archived(&f, &f.sibling), None);
    let changed = prepare(&f, "delete", &[&f.third]);
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.third,"archived":false}),
    );
    let error = commit(&root, &changed).unwrap_err();
    assert!(error.ends_with("다시 확인해 주세요."), "{error}");
    assert_eq!(archived(&f, &f.third), Some(false));
    assert_eq!(review(&root, &changed).unwrap()["state"], "pending");
}

#[test]
fn expired_tickets_and_archived_origins_ask_to_check_again() {
    let mut f = fixture();
    let root = f.profile.path().to_owned();
    let ticket = prepare(&f, "archive", &[&f.sibling]);
    f.db.execute(
        "UPDATE tickets SET expires=unixepoch()-1 WHERE ticket=?",
        [&ticket],
    )
    .unwrap();
    let error = commit(&root, &ticket).unwrap_err();
    assert!(error.ends_with("다시 확인해 주세요."), "{error}");
    assert_eq!(review(&root, &ticket).unwrap()["state"], "expired");
    let ticket = prepare(&f, "archive", &[&f.sibling]);
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.thread,"archived":true}),
    );
    let error = commit(&root, &ticket).unwrap_err();
    assert!(error.ends_with("다시 확인해 주세요."), "{error}");
    assert_eq!(archived(&f, &f.sibling), Some(false));
}

#[test]
fn cancelled_tickets_never_run_and_interrupted_runs_become_unconfirmed_failures() {
    let f = fixture();
    let root = f.profile.path();
    let ticket = prepare(&f, "archive", &[&f.sibling]);
    assert_eq!(cancel(root, &ticket).unwrap(), json!({"state":"cancelled"}));
    assert_eq!(commit(root, &ticket).unwrap()["state"], "cancelled");
    assert_eq!(archived(&f, &f.sibling), Some(false));
    let other = prepare(&f, "archive", &[&f.sibling]);
    f.db.execute(
        "UPDATE tickets SET state='running',boot='an earlier launch' WHERE ticket=?",
        [&other],
    )
    .unwrap();
    let card = review(root, &other).unwrap();
    assert_eq!(card["state"], "failed");
    assert!(card["error"]
        .as_str()
        .unwrap()
        .contains("확인되지 않은 실행"));
    assert!(cancel(root, &other).is_err());
}

#[test]
fn a_replying_conversation_is_warned_about_and_kept_until_it_finishes() {
    let f = fixture();
    let root = f.profile.path();
    let lock = crate::file_lock::FileLock::try_exclusive(
        crate::workspace::thread_lock(root, &f.sibling).unwrap(),
    )
    .unwrap();
    let ticket = prepare(&f, "archive", &[&f.sibling, &f.third]);
    let card = review(root, &ticket).unwrap();
    assert!(
        card["warnings"][0].as_str().unwrap().contains("Old draft"),
        "{card}"
    );
    let error = commit(root, &ticket).unwrap_err();
    assert!(error.ends_with("다시 확인해 주세요."), "{error}");
    assert_eq!(archived(&f, &f.third), Some(false));
    assert_eq!(review(root, &ticket).unwrap()["state"], "pending");
    drop(lock);
    assert_eq!(commit(root, &ticket).unwrap()["state"], "done");
    assert_eq!(archived(&f, &f.sibling), Some(true));
    assert_eq!(archived(&f, &f.third), Some(true));
}

#[test]
fn restoring_takes_only_archived_conversations() {
    let mut f = fixture();
    let root = f.profile.path().to_owned();
    assert!(call(
        &f,
        &f.thread,
        "session_manage",
        json!({"action":"restore","ids":[&f.sibling]})
    )["error"]
        .is_string());
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.sibling,"archived":true}),
    );
    let ticket = prepare(&f, "restore", &[&f.sibling]);
    assert_eq!(review(&root, &ticket).unwrap()["confirmLabel"], "복원");
    let done = commit(&root, &ticket).unwrap();
    assert_eq!(done["state"], "done", "{done}");
    assert_eq!(archived(&f, &f.sibling), Some(false));
}

#[test]
fn session_cards_and_outcomes_follow_the_display_language() {
    let mut f = fixture();
    let root = f.profile.path().to_owned();
    let card_text = |card: &Value| {
        json!({
            "title": card["title"],
            "summary": card["summary"],
            "confirm": card["confirmLabel"],
            "rows": card["rows"],
            "warnings": card["warnings"],
        })
    };
    speak(&f, "en");
    let english = prepare(&f, "archive", &[&f.sibling, &f.third]);
    assert_eq!(
        card_text(&review(&root, &english).unwrap()),
        json!({
            "title": "Archive 2 chats",
            "summary": "Archived chats can be restored from the archive.",
            "confirm": "Archive",
            "rows": [{"label":"Chat","value":"Old draft"},{"label":"Chat","value":"Scratch"}],
            "warnings": null,
        })
    );
    let done = commit(&root, &english).unwrap();
    assert_eq!(done["message"], "Archived 2 chats.");
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.third,"archived":false}),
    );
    speak(&f, "ko");
    let korean = prepare(&f, "restore", &[&f.sibling]);
    assert_eq!(
        card_text(&review(&root, &korean).unwrap()),
        json!({
            "title": "대화 1개 복원",
            "summary": "보관함의 대화를 대화 목록으로 되돌려요.",
            "confirm": "복원",
            "rows": [{"label":"대화","value":"Old draft"}],
            "warnings": null,
        })
    );
    assert_eq!(
        commit(&root, &korean).unwrap()["message"],
        "대화 1개를 복원했어요."
    );
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.sibling,"archived":true}),
    );
    let deleting = prepare(&f, "delete", &[&f.sibling]);
    let card = review(&root, &deleting).unwrap();
    assert_eq!(card["title"], "대화 1개 삭제");
    assert_eq!(
        card["summary"],
        "보관된 대화와 그 대화에만 쓰인 첨부를 지워요."
    );
    assert_eq!(card["confirmLabel"], "삭제");
    assert_eq!(
        card["warnings"],
        json!(["삭제한 대화와 첨부는 되돌릴 수 없어요."])
    );
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.sibling,"archived":false}),
    );
    assert_eq!(
        commit(&root, &deleting).unwrap_err(),
        "대상 대화가 바뀌었어요. 다시 확인해 주세요."
    );
    speak(&f, "en");
    assert_eq!(
        commit(&root, &deleting).unwrap_err(),
        "The chats have changed. Check again."
    );
    let _lock = crate::file_lock::FileLock::try_exclusive(
        crate::workspace::thread_lock(&root, &f.sibling).unwrap(),
    )
    .unwrap();
    let busy = prepare(&f, "archive", &[&f.sibling]);
    let card = review(&root, &busy).unwrap();
    assert_eq!(card["title"], "Archive 1 chat");
    assert_eq!(
        card["warnings"],
        json!(["‘Old draft’ is replying right now. If it's still replying when you confirm, it won't be archived."])
    );
    assert_eq!(
        commit(&root, &busy).unwrap_err(),
        "‘Old draft’ is replying. Check again after the reply finishes."
    );
    speak(&f, "ko");
    assert_eq!(
        commit(&root, &busy).unwrap_err(),
        "‘Old draft’ 대화가 응답 중이에요. 응답이 끝난 뒤 다시 확인해 주세요."
    );
    let busy = prepare(&f, "archive", &[&f.sibling]);
    assert_eq!(
        review(&root, &busy).unwrap()["warnings"],
        json!(["‘Old draft’ 대화는 지금 응답 중이에요. 확정할 때도 응답 중이면 보관하지 않아요."])
    );
}

#[test]
fn confirmation_refusals_follow_the_display_language() {
    let mut f = fixture();
    let root = f.profile.path().to_owned();
    let expired = prepare(&f, "archive", &[&f.sibling]);
    f.db.execute(
        "UPDATE tickets SET expires=unixepoch()-1 WHERE ticket=?",
        [&expired],
    )
    .unwrap();
    let crashed = prepare(&f, "archive", &[&f.sibling]);
    f.db.execute(
        "UPDATE tickets SET state='running',boot='an earlier launch' WHERE ticket=?",
        [&crashed],
    )
    .unwrap();
    let orphaned = prepare(&f, "archive", &[&f.sibling]);
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.thread,"archived":true}),
    );
    let said = |root: &Path| {
        (
            review(root, "missing-ticket").unwrap_err(),
            commit(root, &expired).unwrap_err(),
            commit(root, &orphaned).unwrap_err(),
            review(root, &crashed).unwrap()["error"]
                .as_str()
                .unwrap()
                .to_owned(),
            cancel(root, &crashed).unwrap_err(),
        )
    };
    speak(&f, "en");
    let english = said(&root);
    assert_eq!(english.0, "Couldn't find this confirmation card.");
    assert_eq!(english.1, "The time to confirm has passed. Check again.");
    assert_eq!(
        english.2,
        "The chat that made this card was archived or is gone. Check again."
    );
    assert_eq!(
        english.3,
        "Unconfirmed run: the app closed during the run, so the result couldn't be checked. Check the target's state yourself."
    );
    assert_eq!(
        english.4,
        "This confirmation was already handled, so it can't be canceled."
    );
    speak(&f, "ko");
    let korean = said(&root);
    assert_eq!(korean.0, "이 확인 카드를 찾지 못했어요.");
    assert_eq!(korean.1, "확인 기한이 지났어요. 다시 확인해 주세요.");
    assert_eq!(
        korean.2,
        "이 카드를 만든 대화가 보관되었거나 없어졌어요. 다시 확인해 주세요."
    );
    assert_eq!(korean.3, english.3);
    assert_eq!(korean.4, "이미 처리된 확인이라 취소할 수 없어요.");
}

#[test]
fn an_unconfirmed_run_is_recorded_in_the_display_language() {
    let f = fixture();
    let root = f.profile.path();
    let crashed = prepare(&f, "archive", &[&f.sibling]);
    f.db.execute(
        "UPDATE tickets SET state='running',boot='an earlier launch' WHERE ticket=?",
        [&crashed],
    )
    .unwrap();
    assert_eq!(
        review(root, &crashed).unwrap()["error"],
        "확인되지 않은 실행: 실행 도중 앱이 꺼져 결과를 확인하지 못했어요. 대상의 상태를 직접 확인해 주세요."
    );
}

fn deletion_fixture() -> (Fixture, std::path::PathBuf) {
    let f = fixture();
    crate::organizations::project_git::tests::repository(f._folders[0].path());
    crate::organizations::project_git::isolate_for_task(f.profile.path(), &f.db, &f.sibling)
        .unwrap();
    let tree = f.profile.path().join("worktrees").join(&f.sibling);
    f.db.execute("UPDATE threads SET archived=1 WHERE id=?", [&f.sibling])
        .unwrap();
    f.db.execute(
        "UPDATE project_features SET state='closed' WHERE id=?",
        [&f.sibling],
    )
    .unwrap();
    (f, tree)
}

#[test]
fn deleting_a_conversation_leaves_the_folder_of_a_feature_that_is_still_open() {
    let (f, tree) = deletion_fixture();
    f.db.execute(
        "UPDATE project_features SET state='active' WHERE id=?",
        [&f.sibling],
    )
    .unwrap();
    let ticket = prepare(&f, "delete", &[&f.sibling]);
    let result = commit(f.profile.path(), &ticket).unwrap();
    assert_eq!(result["state"], "done", "{result}");
    assert!(tree.exists());
}

#[test]
fn a_work_folder_is_free_again_while_a_child_forked_during_its_use_is_still_starting() {
    use crate::organizations::project_git::{cleanup, lock_for_command};
    use crate::test_support::while_a_forked_child_has_not_started_its_program;
    let (f, _) = deletion_fixture();
    let ids = [f.sibling.clone()];
    let working = lock_for_command(f.profile.path(), &f.sibling).unwrap();
    assert!(cleanup(&f.db, &ids).is_err());
    let after_work = while_a_forked_child_has_not_started_its_program(|| {
        drop(working);
        cleanup(&f.db, &ids).map(drop)
    });
    assert_eq!(after_work, Ok(()));
    let reviewing = cleanup(&f.db, &ids).unwrap();
    assert!(cleanup(&f.db, &ids).is_err());
    let after_review = while_a_forked_child_has_not_started_its_program(|| {
        drop(reviewing);
        cleanup(&f.db, &ids).map(drop)
    });
    assert_eq!(after_review, Ok(()));
}

#[test]
fn deletion_work_clean() {
    let (f, tree) = deletion_fixture();
    let ticket = prepare(&f, "delete", &[&f.sibling]);
    let result = commit(f.profile.path(), &ticket).unwrap();
    assert_eq!(result["state"], "done", "{result}");
    assert!(!tree.exists());
    assert!(!tree.with_extension("kept").exists());
    assert!(f._folders[0].path().join("example").exists());
    assert!(!f._folders[0]
        .path()
        .join(".git/refs/heads/feat")
        .join(format!("task-{}", &f.sibling[..8]))
        .exists());
}

#[test]
fn deletion_work_dirty() {
    let (mut f, tree) = deletion_fixture();
    let before =
        crate::storage::media::plan_sessions(&f.db, std::slice::from_ref(&f.sibling)).unwrap();
    assert!(before.warnings.is_empty());
    std::fs::write(tree.join("example"), "edit").unwrap();
    assert!(crate::storage::media::erase(&mut f.db, &before).is_err());
    assert_eq!(
        std::fs::read_to_string(tree.join("example")).unwrap(),
        "edit"
    );
    assert!(model::mutate(
        &mut f.db,
        serde_json::from_value(json!({"kind":"deleteThread","id":f.sibling})).unwrap()
    )
    .is_err());
    verify_loss(&f, &tree, "uncommitted");
}

fn verify_loss(f: &Fixture, tree: &Path, warning: &str) {
    speak(f, "en");
    let root = f.profile.path();
    let ticket = prepare(f, "delete", &[&f.sibling]);
    assert!(review(root, &ticket).unwrap()["warnings"]
        .to_string()
        .contains(warning));
    cancel(root, &ticket).unwrap();
    assert_eq!(archived(f, &f.sibling), Some(true));
    assert!(tree.exists());
    let next = prepare(f, "delete", &[&f.sibling]);
    assert_eq!(commit(root, &next).unwrap()["state"], "done");
    assert!(!tree.exists());
    assert_eq!(archived(f, &f.sibling), None);
}

#[test]
fn deletion_work_kept() {
    let (f, tree) = deletion_fixture();
    let shelf = tree.with_extension("kept");
    std::fs::create_dir(&shelf).unwrap();
    std::fs::write(shelf.join("local"), "saved").unwrap();
    verify_loss(&f, &shelf, "local");
    assert!(!tree.exists());
}

#[test]
fn deletion_work_commit() {
    let (f, tree) = deletion_fixture();
    assert!(std::process::Command::new("git")
        .current_dir(&tree)
        .args([
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=a@example.invalid",
            "commit",
            "--allow-empty",
            "-m",
            "unique"
        ])
        .status()
        .unwrap()
        .success());
    f.db.execute(
        "UPDATE project_features SET state='active' WHERE id=?",
        [&f.sibling],
    )
    .unwrap();
    crate::organizations::project_git::close_feature(f.profile.path(), &f.db, &f.sibling).unwrap();
    assert!(!tree.exists());
    let branch = f._folders[0]
        .path()
        .join(".git/refs/heads/feat")
        .join(format!("task-{}", &f.sibling[..8]));
    verify_loss(&f, &branch, "only");
    assert!(!branch.exists());
}
