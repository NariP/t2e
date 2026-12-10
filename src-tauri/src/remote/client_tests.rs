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
    assert_eq!(
        call(&mut db, &one, request.clone()).unwrap()["state"],
        "pending"
    );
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
            "SELECT count(*) FROM messages WHERE thread=?",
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
