use super::*;
use crate::workspace::model::{self, database};
use rusqlite::Connection;
use std::cell::RefCell;

fn setup() -> (tempfile::TempDir, Connection, String) {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let thread = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":"today","title":"Updates"}))
            .unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    (dir, db, thread)
}

fn run_with(
    db: &Connection,
    thread: &str,
    read_only: bool,
    isolated: bool,
    args: Value,
    status: &dyn Fn() -> Result<Option<String>>,
    installer: &dyn Fn(&str) -> Result<()>,
) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    call_with(
        &Context {
            db,
            root: std::path::Path::new("."),
            thread,
            options: &options,
            notify: &|_| {},
            read_only,
        },
        &args,
        isolated,
        status,
        installer,
    )
}

#[test]
fn status_works_in_read_only_and_reports_availability_and_isolation() {
    let (_dir, db, thread) = setup();
    let available = run_with(
        &db,
        &thread,
        true,
        false,
        json!({}),
        &|| Ok(Some("0.2.0".into())),
        &|_| panic!("installer must not run on status"),
    )
    .unwrap();
    assert_eq!(
        available,
        json!({"available": true, "version": "0.2.0", "isolated": false})
    );

    let none = run_with(
        &db,
        &thread,
        true,
        true,
        json!({"action": "status"}),
        &|| Ok(None),
        &|_| panic!("installer must not run on status"),
    )
    .unwrap();
    assert_eq!(
        none,
        json!({"available": false, "version": null, "isolated": true})
    );
}

#[test]
fn install_refuses_read_only_isolated_missing_or_mismatched_version() {
    let (_dir, db, thread) = setup();
    let readonly = run_with(
        &db,
        &thread,
        true,
        false,
        json!({"action": "install", "version": "0.2.0"}),
        &|| Ok(Some("0.2.0".into())),
        &|_| Ok(()),
    );
    assert!(readonly.is_err());

    let isolated = run_with(
        &db,
        &thread,
        false,
        true,
        json!({"action": "install", "version": "0.2.0"}),
        &|| Ok(Some("0.2.0".into())),
        &|_| Ok(()),
    );
    assert!(isolated.is_err());

    let missing = run_with(
        &db,
        &thread,
        false,
        false,
        json!({"action": "install"}),
        &|| Ok(Some("0.2.0".into())),
        &|_| Ok(()),
    );
    assert!(missing.is_err());

    let mismatch = run_with(
        &db,
        &thread,
        false,
        false,
        json!({"action": "install", "version": "0.1.9"}),
        &|| Ok(Some("0.2.0".into())),
        &|_| Ok(()),
    );
    assert!(mismatch.is_err());
}

#[test]
fn install_requires_single_use_approval_bound_to_version_and_thread() {
    let (_dir, mut db, thread) = setup();
    let other_thread = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":"today","title":"Other"}))
            .unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let installed = RefCell::new(Vec::<String>::new());
    let status = || Ok(Some("0.2.0".into()));
    let installer = |v: &str| {
        installed.borrow_mut().push(v.to_owned());
        Ok(())
    };

    let asked = run_with(
        &db,
        &thread,
        false,
        false,
        json!({"action": "install", "version": "0.2.0"}),
        &status,
        &installer,
    )
    .unwrap();
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(asked["approvalRequired"]["operation"], "update");
    assert_eq!(
        asked["approvalRequired"]["title"],
        "Install app update · v0.2.0"
    );
    assert_eq!(
        asked["approvalRequired"]["details"],
        "Version to install: 0.2.0"
    );
    assert!(installed.borrow().is_empty());

    let wrong_thread = run_with(
        &db,
        &other_thread,
        false,
        false,
        json!({"action": "install", "version": "0.2.0", "confirmToken": token}),
        &status,
        &installer,
    );
    assert!(wrong_thread.is_err());
    assert!(installed.borrow().is_empty());

    let wrong_version = run_with(
        &db,
        &thread,
        false,
        false,
        json!({"action": "install", "version": "0.2.1", "confirmToken": token}),
        &|| Ok(Some("0.2.1".into())),
        &installer,
    );
    assert!(wrong_version.is_err());
    assert!(installed.borrow().is_empty());

    let done = run_with(
        &db,
        &thread,
        false,
        false,
        json!({"action": "install", "version": "0.2.0", "confirmToken": token}),
        &status,
        &installer,
    )
    .unwrap();
    assert_eq!(done, json!({"installed": true, "version": "0.2.0"}));
    assert_eq!(*installed.borrow(), vec!["0.2.0".to_owned()]);

    let replay = run_with(
        &db,
        &thread,
        false,
        false,
        json!({"action": "install", "version": "0.2.0", "confirmToken": token}),
        &status,
        &installer,
    );
    assert!(replay.is_err());
    assert_eq!(installed.borrow().len(), 1);
}
