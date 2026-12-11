use super::*;
use crate::workspace::model::{self, database};
use rusqlite::Connection;

struct Fixture {
    profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    today_thread: String,
    project_id: String,
    project_thread: String,
    personal_notice: i64,
    company_notice: i64,
}

fn act_ws(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

fn seed_notice(profile: &std::path::Path, org: &str) -> i64 {
    let mut db = database(profile).unwrap();
    crate::inbox::model::setup(&db).unwrap();
    let source = crate::inbox::model::dispatch(
        &mut db,
        serde_json::from_value(json!({
            "kind": "saveSource",
            "organization": org,
            "name": "Team chat",
            "service": "slack",
            "connector": "fd86508a-e822-4106-a473-5dc073f47777",
            "revision": 1,
            "readAction": "history",
            "replyAction": "reply",
            "account": null,
            "target": "channel-id",
            "place": "Support"
        }))
        .unwrap(),
    )
    .unwrap();
    let source_id = source["id"].as_str().unwrap();
    crate::inbox::model::ingest_on(
        &mut db,
        org,
        source_id,
        &json!({
            "messages": [{
                "ts": format!("{org}-1"),
                "user": "Guest",
                "text": format!("{org} action item"),
                "thread_ts": "thread"
            }]
        }),
        chrono::Local::now().date_naive(),
    )
    .unwrap();
    crate::inbox::model::notice_page(&db, org, "", false, true, 0).unwrap()[0]["id"]
        .as_i64()
        .unwrap()
}

fn fixture() -> Fixture {
    let profile = tempfile::tempdir().unwrap();
    let folders = vec![tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    let mut db = database(profile.path()).unwrap();
    let today_thread = act_ws(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Today"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let project_id = act_ws(
        &mut db,
        json!({"kind":"connectProject","path":folders[0].path(),"org":"personal"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let project_thread = act_ws(
        &mut db,
        json!({"kind":"newThread","space":project_id,"title":"Project"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let personal_notice = seed_notice(profile.path(), "personal");
    let company_notice = seed_notice(profile.path(), "company");
    Fixture {
        profile,
        _folders: folders,
        db,
        today_thread,
        project_id,
        project_thread,
        personal_notice,
        company_notice,
    }
}

fn run(f: &Fixture, thread: &str, read_only: bool, action: &str, args: Value) -> Result<Value> {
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
        action,
        &args,
    )
}

fn notice_row(f: &Fixture, org: &str, id: i64) -> Value {
    let list = crate::inbox::act(
        &ProfileRoot(f.profile.path().to_path_buf()),
        serde_json::from_value(json!({
            "kind": "list",
            "organization": org,
            "search": "",
            "unread": false,
            "includeHidden": true,
            "offset": 0
        }))
        .unwrap(),
    )
    .unwrap();
    list.as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .unwrap()
        .clone()
}

#[test]
fn inbox_mark_enforces_read_only_and_org_scope_and_dispatches_all_actions() {
    let f = fixture();
    assert!(run(
        &f,
        &f.project_thread,
        true,
        "inbox_mark",
        json!({"noticeId": f.personal_notice, "action": "read"}),
    )
    .is_err());

    assert!(run(
        &f,
        &f.project_thread,
        false,
        "inbox_mark",
        json!({"noticeId": f.company_notice, "action": "read"}),
    )
    .is_err());

    assert!(run(
        &f,
        &f.today_thread,
        false,
        "inbox_mark",
        json!({"noticeId": f.personal_notice, "action": "read"}),
    )
    .is_err());

    let read = run(
        &f,
        &f.project_thread,
        false,
        "inbox_mark",
        json!({"noticeId": f.personal_notice, "action": "read"}),
    )
    .unwrap();
    assert_eq!(read["updated"], true);
    assert_eq!(
        notice_row(&f, "personal", f.personal_notice)["unread"],
        false
    );

    run(
        &f,
        &f.project_thread,
        false,
        "inbox_mark",
        json!({"noticeId": f.personal_notice, "action": "unread"}),
    )
    .unwrap();
    assert_eq!(
        notice_row(&f, "personal", f.personal_notice)["unread"],
        true
    );

    run(
        &f,
        &f.project_thread,
        false,
        "inbox_mark",
        json!({"noticeId": f.personal_notice, "action": "archive"}),
    )
    .unwrap();
    assert_eq!(
        notice_row(&f, "personal", f.personal_notice)["archived"],
        true
    );

    run(
        &f,
        &f.project_thread,
        false,
        "inbox_mark",
        json!({"noticeId": f.personal_notice, "action": "unarchive"}),
    )
    .unwrap();
    assert_eq!(
        notice_row(&f, "personal", f.personal_notice)["archived"],
        false
    );

    run(
        &f,
        &f.project_thread,
        false,
        "inbox_mark",
        json!({"noticeId": f.personal_notice, "action": "remove"}),
    )
    .unwrap();
    assert_eq!(
        notice_row(&f, "personal", f.personal_notice)["unread"],
        false
    );

    let opened = run(
        &f,
        &f.today_thread,
        false,
        "inbox_mark",
        json!({"org": "company", "noticeId": f.company_notice, "action": "open"}),
    )
    .unwrap();
    assert_eq!(opened["service"], "slack");
    assert!(opened["url"].is_null());

    f.db.execute(
        "UPDATE notices SET url=? WHERE id=?",
        rusqlite::params!["https://notice.example.invalid/item/1", f.company_notice],
    )
    .unwrap();
    let opened_with_url = run(
        &f,
        &f.today_thread,
        false,
        "inbox_mark",
        json!({"org": "company", "noticeId": f.company_notice, "action": "open"}),
    )
    .unwrap();
    assert_eq!(
        opened_with_url["url"],
        "https://notice.example.invalid/item/1"
    );
}

#[test]
fn inbox_todo_creates_todo_and_attaches_project_when_in_project_or_requested() {
    let f = fixture();
    assert!(run(
        &f,
        &f.project_thread,
        true,
        "inbox_todo",
        json!({"noticeId": f.personal_notice}),
    )
    .is_err());

    let from_project = run(
        &f,
        &f.project_thread,
        false,
        "inbox_todo",
        json!({
            "noticeId": f.personal_notice,
            "title": "Follow up with guest",
            "body": "Check Slack thread",
            "date": "2026-12-11"
        }),
    )
    .unwrap();
    let todo_id = from_project["todoId"].as_i64().unwrap();
    assert_eq!(from_project["projectId"], f.project_id);
    assert_eq!(from_project["todo"]["title"], "Follow up with guest");
    assert_eq!(from_project["todo"]["date"], "2026-12-11");
    let attached_project: Option<String> =
        f.db.query_row("SELECT project FROM journal WHERE id=?", [todo_id], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(attached_project.as_deref(), Some(f.project_id.as_str()));
    assert_eq!(
        notice_row(&f, "personal", f.personal_notice)["todo"],
        todo_id
    );

    let from_today = run(
        &f,
        &f.today_thread,
        false,
        "inbox_todo",
        json!({
            "org": "company",
            "noticeId": f.company_notice,
            "date": "2026-12-12"
        }),
    )
    .unwrap();
    assert!(from_today["projectId"].is_null());
    let company_todo_id = from_today["todoId"].as_i64().unwrap();
    let company_project: Option<String> =
        f.db.query_row(
            "SELECT project FROM journal WHERE id=?",
            [company_todo_id],
            |r| r.get(0),
        )
        .unwrap();
    assert!(company_project.is_none());
}
