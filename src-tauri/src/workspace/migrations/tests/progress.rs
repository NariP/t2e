use super::*;
use crate::workspace::migrations::progress::{watch, Event, Stage};
use std::{cell::RefCell, rc::Rc};

fn heard(run: impl FnOnce()) -> Vec<Event> {
    let events = Rc::new(RefCell::new(Vec::new()));
    let seen = events.clone();
    let watching = watch(move |event| seen.borrow_mut().push(event));
    run();
    drop(watching);
    let events = events.borrow().clone();
    events
}

#[test]
fn an_old_workspace_reports_its_upgrade_steps_in_order() {
    let root = tempdir().unwrap();
    drop(old(&root));
    let events = heard(|| {
        let db = model::database(root.path()).unwrap();
        assert_eq!(version(&db).unwrap(), LATEST);
    });
    assert_eq!(
        events,
        [
            Event::Plan(vec![Stage::Backup, Stage::Workspace, Stage::Attachments]),
            Event::Begin(Stage::Backup),
            Event::Begin(Stage::Workspace),
            Event::Begin(Stage::Attachments),
        ]
    );
}

#[test]
fn a_new_profile_and_a_current_workspace_report_nothing() {
    let root = tempdir().unwrap();
    let events = heard(|| {
        drop(model::database(root.path()).unwrap());
        drop(model::database(root.path()).unwrap());
    });
    assert_eq!(events, []);
}

#[test]
fn a_step_that_does_not_apply_is_left_out_of_the_plan() {
    let root = tempdir().unwrap();
    let mut db = Connection::open(file(&root)).unwrap();
    db.execute_batch("CREATE TABLE kept(id INTEGER PRIMARY KEY)")
        .unwrap();
    db.pragma_update(None, "user_version", 1).unwrap();
    fn noop(_: &Transaction) -> Result<()> {
        Ok(())
    }
    let list = [MIGRATIONS[0], add(2, Up::Run(noop))];
    let events = heard(|| apply(&mut db, root.path(), &list).unwrap());
    assert_eq!(
        events,
        [
            Event::Plan(vec![Stage::Workspace]),
            Event::Begin(Stage::Workspace),
        ]
    );
}

#[test]
fn an_upgrade_finishes_the_same_way_when_nothing_is_watching() {
    let watched = tempdir().unwrap();
    drop(old(&watched));
    let mut expected = Vec::new();
    heard(|| expected = shape(&model::database(watched.path()).unwrap()));
    let alone = tempdir().unwrap();
    drop(old(&alone));
    assert_same(&shape(&model::database(alone.path()).unwrap()), &expected);
}

#[test]
fn only_the_thread_that_asked_hears_an_upgrade() {
    let root = tempdir().unwrap();
    drop(old(&root));
    let path = root.path().to_owned();
    let events = heard(|| {
        std::thread::spawn(move || drop(model::database(&path).unwrap()))
            .join()
            .unwrap();
    });
    assert_eq!(events, []);
}
