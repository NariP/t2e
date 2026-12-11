use super::model::*;
use crate::workspace::model::database;
use chrono::{Local, TimeZone};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

fn setup() -> (tempfile::TempDir, Connection) {
    let root = tempfile::tempdir().unwrap();
    let db = database(root.path()).unwrap();
    install(&db).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Project','org'),('other','project','Other','other'); INSERT INTO threads(id,space,title) VALUES('thread','p','Continue');").unwrap();
    (root, db)
}
fn spec(name: &str, trigger: Value) -> Definition {
    serde_json::from_value(json!({"name":name,"project":"p","options":{"runner":"codex","model":""},"prompt":"make report","thread":"thread","trigger":trigger})).unwrap()
}
fn clock(at: i64) -> Value {
    json!({"kind":"clock","at":at,"repeat":"once"})
}
fn after(parent: &str, on: &str) -> Value {
    json!({"kind":"after","parent":parent,"on":on})
}

#[test]
fn one_occurrence_keeps_thread_and_waits_for_real_terminal_receipt() {
    let (root, mut db) = setup();
    let parent = save(&mut db, "org", None, spec("Parent", clock(100)), true).unwrap();
    let child = save(
        &mut db,
        "org",
        None,
        spec("Then", after(&parent, "success")),
        true,
    )
    .unwrap();
    save(
        &mut db,
        "org",
        None,
        spec("If failed", after(&parent, "failure")),
        true,
    )
    .unwrap();
    assert!(claim(&mut db, 99).unwrap().is_none());
    let first = claim(&mut db, 100).unwrap().unwrap();
    assert_eq!(first.turn.id, "thread");
    assert_eq!(first.turn.text, "make report");
    assert!(claim(&mut db, 101).unwrap().is_none());
    db.execute_batch("CREATE TABLE run_jobs(id TEXT PRIMARY KEY,record TEXT);")
        .unwrap();
    db.execute(
        "INSERT INTO run_jobs VALUES(?,?)",
        params![first.turn.request, json!({"state":"waiting"}).to_string()],
    )
    .unwrap();
    reconcile(&mut db, 101, false).unwrap();
    assert!(claim(&mut db, 200).unwrap().is_none());
    drop(db);
    let mut reopened = database(root.path()).unwrap();
    reopened
        .execute(
            "UPDATE run_jobs SET record=?",
            [json!({"state":"succeeded"}).to_string()],
        )
        .unwrap();
    reconcile(&mut reopened, 230, true).unwrap();
    let follow = claim(&mut reopened, 230).unwrap().unwrap();
    assert_eq!(follow.routine, child);
    reconcile(&mut reopened, 230, false).unwrap();
    assert!(claim(&mut reopened, 230).unwrap().is_none());
}
#[test]
fn failure_routes_once_and_scope_cycles_and_toggle_are_enforced() {
    let (_root, mut db) = setup();
    let parent = save(&mut db, "org", None, spec("P", clock(100)), true).unwrap();
    let child = save(
        &mut db,
        "org",
        None,
        spec("F", after(&parent, "failure")),
        true,
    )
    .unwrap();
    let always = save(
        &mut db,
        "org",
        None,
        spec("A", after(&parent, "always")),
        true,
    )
    .unwrap();
    assert!(save(
        &mut db,
        "org",
        Some(&parent),
        spec("P", after(&child, "success")),
        true
    )
    .is_err());
    assert!(toggle(&mut db, "other", &always, false).is_err());
    toggle(&mut db, "org", &always, false).unwrap();
    let run = claim(&mut db, 100).unwrap().unwrap();
    finish(&mut db, &run.turn.request, "failed", "Denied", 102).unwrap();
    finish(&mut db, &run.turn.request, "failed", "Denied", 102).unwrap();
    assert_eq!(claim(&mut db, 102).unwrap().unwrap().routine, child);
    assert!(claim(&mut db, 104).unwrap().is_none());
}
#[test]
fn recurring_calendar_skips_weekend_at_local_hour_and_missed_occurrences() {
    let stamp = |day| {
        Local
            .with_ymd_and_hms(2026, 12, day, 14, 30, 0)
            .single()
            .unwrap()
            .timestamp()
    };
    assert_eq!(
        advance(stamp(4), Repeat::Weekdays, stamp(5)).unwrap(),
        Some(stamp(7))
    );
    assert_eq!(
        advance(stamp(4), Repeat::Weekly, stamp(18)).unwrap(),
        Some(stamp(25))
    );
    assert_eq!(
        advance(stamp(4), Repeat::Daily, stamp(5)).unwrap(),
        Some(stamp(6))
    );
    assert_eq!(advance(stamp(4), Repeat::Once, stamp(4)).unwrap(), None);
}

#[test]
fn pausing_a_dependency_cancels_a_ready_occurrence_and_cancelled_parent_uses_failure_branch() {
    let (_root, mut db) = setup();
    let p = save(&mut db, "org", None, spec("P", clock(10)), true).unwrap();
    let dep = save(&mut db, "org", None, spec("D", after(&p, "failure")), true).unwrap();
    let r = claim(&mut db, 10).unwrap().unwrap();
    finish(&mut db, &r.turn.request, "cancelled", "cancelled", 11).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM routine_runs WHERE status='ready'",
            [],
            |r| r.get::<_, u32>(0)
        )
        .unwrap(),
        1
    );
    toggle(&mut db, "org", &dep, false).unwrap();
    assert!(claim(&mut db, 12).unwrap().is_none());
}
#[test]
fn only_the_first_scheduler_of_a_profile_treats_unfinished_runs_as_interrupted() {
    let home = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    assert!(super::opening(home.path()));
    assert!(!super::opening(home.path()));
    assert!(super::opening(other.path()));
}
#[test]
fn a_following_routine_waits_for_the_run_that_resumes_after_a_wait() {
    let (_root, mut db) = setup();
    let parent = save(&mut db, "org", None, spec("Parent", clock(100)), true).unwrap();
    let then = save(
        &mut db,
        "org",
        None,
        spec("Then", after(&parent, "success")),
        true,
    )
    .unwrap();
    let otherwise = save(
        &mut db,
        "org",
        None,
        spec("If failed", after(&parent, "failure")),
        true,
    )
    .unwrap();
    let first = claim(&mut db, 100).unwrap().unwrap();
    db.execute_batch("CREATE TABLE run_jobs(id TEXT PRIMARY KEY,record TEXT);CREATE TABLE wait_resumes(job TEXT PRIMARY KEY,options TEXT NOT NULL,followup INTEGER UNIQUE,lease INTEGER NOT NULL DEFAULT 0);")
        .unwrap();
    db.execute(
        "INSERT INTO run_jobs VALUES(?,?)",
        params![first.turn.request, json!({"state":"succeeded"}).to_string()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO followups(id,thread,text,options,rank) VALUES(7,'thread','Continue','{}',0)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO wait_resumes(job,options,followup) VALUES(?,'{}',7)",
        [&first.turn.request],
    )
    .unwrap();
    reconcile(&mut db, 150, false).unwrap();
    assert!(claim(&mut db, 150).unwrap().is_none());
    db.execute("UPDATE followups SET state='running' WHERE id=7", [])
        .unwrap();
    reconcile(&mut db, 160, false).unwrap();
    assert!(claim(&mut db, 160).unwrap().is_none());
    db.execute("UPDATE followups SET state='failed' WHERE id=7", [])
        .unwrap();
    reconcile(&mut db, 170, false).unwrap();
    let follow = claim(&mut db, 170).unwrap().unwrap();
    assert_eq!(follow.routine, otherwise);
    assert_ne!(follow.routine, then);
}
#[test]
fn listing_an_organization_routines_uses_the_organization_index() {
    let (_root, db) = setup();
    let plan: Vec<String> = db
        .prepare(&format!("EXPLAIN QUERY PLAN {LIST}"))
        .unwrap()
        .query_map(["org"], |r| r.get(3))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert!(plan
        .iter()
        .any(|s| s.contains("USING INDEX routines_by_org")));
}
