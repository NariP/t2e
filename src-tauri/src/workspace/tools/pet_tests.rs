use super::*;
use crate::workspace::model::{self, database};
use rusqlite::Connection;

fn setup() -> (tempfile::TempDir, Connection, String) {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let thread = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":"today","title":"Pet"})).unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    (dir, db, thread)
}

fn run(
    db: &Connection,
    root: &std::path::Path,
    thread: &str,
    read_only: bool,
    args: Value,
) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    call(
        &Context {
            db,
            root,
            thread,
            options: &options,
            notify: &|_| {},
            read_only,
        },
        &args,
    )
}

#[test]
fn status_is_allowed_in_read_only_and_reads_desktop_pet_preference() {
    let (dir, db, thread) = setup();
    assert_eq!(
        run(&db, dir.path(), &thread, true, json!({})).unwrap(),
        json!({"enabled": false})
    );
    ProfileRoot(dir.path().to_path_buf())
        .write("desktop-pet", &json!({"enabled": true}))
        .unwrap();
    assert_eq!(
        run(&db, dir.path(), &thread, true, json!({"action": "status"})).unwrap(),
        json!({"enabled": true})
    );
}

#[test]
fn enabling_requires_writable_context_and_installed_addon_then_saves_preference() {
    let (dir, db, thread) = setup();
    let readonly = run(&db, dir.path(), &thread, true, json!({"enabled": true}));
    assert!(readonly.is_err());

    let missing_addon = run(&db, dir.path(), &thread, false, json!({"enabled": true}));
    assert!(missing_addon.is_err());
    assert!(ProfileRoot(dir.path().to_path_buf())
        .read("desktop-pet")
        .unwrap()
        .is_none());

    crate::artifacts::handle(
        dir.path(),
        json!({"op":"install","context":null,"origin":"local:pet-official","bundle":crate::desktop_pet::spec().unwrap()}),
    )
    .unwrap();

    let enabled = run(&db, dir.path(), &thread, false, json!({"enabled": true})).unwrap();
    assert_eq!(enabled["enabled"], true);
    assert_eq!(enabled["updated"], true);
    assert!(enabled["panelHint"].as_str().is_some_and(|s| !s.is_empty()));
    assert_eq!(
        ProfileRoot(dir.path().to_path_buf())
            .read("desktop-pet")
            .unwrap()
            .unwrap()["enabled"],
        true
    );

    let disabled = run(&db, dir.path(), &thread, false, json!({"enabled": false})).unwrap();
    assert_eq!(disabled["enabled"], false);
    assert_eq!(disabled["updated"], true);
    assert_eq!(
        ProfileRoot(dir.path().to_path_buf())
            .read("desktop-pet")
            .unwrap()
            .unwrap()["enabled"],
        false
    );
}

#[test]
fn rejects_non_boolean_enabled_value() {
    let (dir, db, thread) = setup();
    assert!(run(&db, dir.path(), &thread, false, json!({"enabled": "yes"})).is_err());
}
