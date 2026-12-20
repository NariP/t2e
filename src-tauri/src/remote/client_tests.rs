use super::{clients, store};
use crate::workspace::model::{self, Mutation};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use uuid::Uuid;
#[test]
fn external_requests_require_the_selected_device_and_owner_review_and_do_not_replay() {
    let root = tempfile::tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    let space = model::mutate(
        &mut db,
        Mutation::NewBot {
            name: "Reporter".into(),
            org: "acme".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let thread = model::mutate(
        &mut db,
        Mutation::NewThread {
            space,
            title: "Weekly".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let pair = |db: &mut Connection, org: &str, writer: bool| {
        let (code, _) = store::issue(db, org, writer, 100).unwrap();
        let token = store::pair(db, &code, "Client", 101).unwrap();
        let device: String = db
            .query_row(
                "SELECT id FROM remote_devices WHERE digest=?",
                [store::hash(&token)],
                |r| r.get(0),
            )
            .unwrap();
        (device, token)
    };
    let (device, one) = pair(&mut db, "acme", true);
    let (_, other) = pair(&mut db, "acme", true);
    let (_, org) = pair(&mut db, "personal", true);
    let (_, ro) = pair(&mut db, "acme", false);
    let call = |db: &mut Connection, token: &str, action: Value| {
        store::access(db, token, serde_json::from_value(action).unwrap(), 102)
    };
    let id = Uuid::new_v4();
    let request =
        json!({"kind":"clientRequest","id":id,"thread":thread,"text":"Reviewed question"});
    for token in [&ro, &org] {
        assert!(call(&mut db, token, request.clone()).is_err());
    }
    assert_eq!(
        call(&mut db, &one, request.clone()).unwrap()["state"],
        "pending"
    );
    let canonical = json!({"kind":"clientRequest","requestId":id,"sessionId":thread,"text":"Reviewed question"});
    assert_eq!(call(&mut db, &one, canonical).unwrap()["state"], "pending");
    assert!(call(&mut db, &other, request.clone()).is_err());
    assert_eq!(
        clients::inbox(&db, "acme", 102).unwrap()[0]["prompt"],
        "Reviewed question"
    );
    let result = json!({"kind":"clientResult","id":id});
    assert!(call(&mut db, &other, result.clone()).is_err());
    db.execute(
        "UPDATE threads SET draft='My own note' WHERE id=?",
        [&thread],
    )
    .unwrap();
    for _ in 0..2 {
        clients::accept(&mut db, "acme", id, 103).unwrap();
    }
    assert_eq!(
        db.query_row("SELECT draft FROM threads WHERE id=?", [&thread], |r| {
            r.get::<_, String>(0)
        })
        .unwrap(),
        "My own note\n\nReviewed question"
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM messages WHERE thread_id=?",
            params![thread],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert!(clients::respond(&mut db, "other", id, "answer", 104).is_err());
    clients::respond(&mut db, "acme", id, "answer", 104).unwrap();
    assert_eq!(call(&mut db, &one, result).unwrap()["response"], "answer");
    store::revoke(&mut db, &device).unwrap();
    assert!(call(&mut db, &one, json!({"kind":"clientResult","id":id})).is_err());
}

#[test]
fn multi_org_client_requests_follow_thread_ownership_and_current_device_scope() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = model::database(dir.path()).unwrap();
    let token = super::tests::multi_phone(dir.path(), &mut db);
    let now = store::unix_now();
    for org in ["a", "b", "c"] {
        db.execute(
            "INSERT INTO spaces(id,kind,name,org) VALUES(?1,'project',?1,?1)",
            [org],
        )
        .unwrap();
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES(?1,?1,?1)",
            [org],
        )
        .unwrap();
        let id = Uuid::new_v4();
        let request = store::Command::ClientRequest {
            thread_id: org.into(),
            request_id: id,
            text: "question".into(),
        };
        let sent = store::access(&mut db, &token, request, now);
        if org == "c" {
            assert!(sent.is_err());
            assert!(clients::inbox(&db, org, now)
                .unwrap()
                .as_array()
                .unwrap()
                .is_empty());
            continue;
        }
        assert_eq!(sent.unwrap()["state"], "pending");
        let inbox = clients::inbox(&db, org, now).unwrap();
        assert_eq!(inbox.as_array().unwrap().len(), 1);
        assert_eq!(inbox[0]["id"], id.to_string());
        assert!(clients::accept(&mut db, "c", id, now).is_err());
        clients::accept(&mut db, org, id, now).unwrap();
        clients::respond(&mut db, org, id, org, now).unwrap();
        assert_eq!(
            store::access(
                &mut db,
                &token,
                store::Command::ClientResult { request_id: id },
                now
            )
            .unwrap()["response"],
            org
        );
        if org == "b" {
            db.execute("UPDATE remote_devices SET org_ids=json_array('a')", [])
                .unwrap();
            assert_eq!(clients::inbox(&db, org, now).unwrap(), json!([]));
            assert!(clients::accept(&mut db, org, id, now).is_err());
            assert!(clients::respond(&mut db, org, id, org, now).is_err());
            assert!(store::access(
                &mut db,
                &token,
                store::Command::ClientResult { request_id: id },
                now
            )
            .is_err());
        }
    }
}
