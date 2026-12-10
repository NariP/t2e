use super::*;
use chrono::{Days, Local, TimeZone};
fn at(day: u32, hour: u32) -> i64 {
    Local
        .with_ymd_and_hms(2026, 12, day, hour, 0, 0)
        .earliest()
        .unwrap()
        .timestamp()
}
fn seed(db: &Connection, thread: &str, day: u32, hour: u32, words: &str) {
    db.execute(
        "INSERT INTO messages(thread,role,body)VALUES(?,'user',?)",
        params![thread, words],
    )
    .unwrap();
    note(db, db.last_insert_rowid(), at(day, hour)).unwrap();
}
#[test]
fn once_per_local_day_caps_suggestions_and_keeps_selected_card_and_draft_within_organization() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Project','org'),('q','project','Q','org'),('today:org','today','Today','org'),('today:other','today','Today','other');INSERT INTO threads(id,space,title) VALUES('t','p','T'),('u','q','U'),('v','p','V'),('today-a','today:org','A'),('today-b','today:other','B');").unwrap();
    for (i, day) in [1, 2, 3].into_iter().enumerate() {
        for (request, hour, thread) in [
            ("prepare daily finance summary", 9, "t"),
            (
                "review duplicate database invoices",
                8 + i as u32,
                if i == 1 { "u" } else { "t" },
            ),
            ("polish landing page introduction", 13 + i as u32, "v"),
        ] {
            seed(&db, thread, day, hour, request);
        }
        let thread = ["t", "u", "v"][i];
        for action in ["collect", "summarize", "save"] {
            record(&db, "org", thread, "connector", action, at(day, 15)).unwrap();
        }
    }
    tick(&mut db, at(4, 3)).unwrap();
    assert!(pending(&db, "org", &[]).unwrap().is_empty());
    tick(&mut db, at(4, 4)).unwrap();
    assert_eq!(pending(&db, "org", &[]).unwrap().len(), 3);
    tick(&mut db, at(4, 18)).unwrap();
    assert_eq!(pending(&db, "org", &[]).unwrap().len(), 3);
    tick(&mut db, at(5, 6)).unwrap();
    let values = pending(&db, "org", &[]).unwrap();
    assert_eq!(values.len(), 4);
    let kinds = values
        .iter()
        .map(|p| p.kind.as_str())
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(
        kinds,
        ["bot", "routine", "script", "skill"].into_iter().collect()
    );
    assert!(pending(&db, "other", &[]).unwrap().is_empty());
    let id = values[0].id;
    let selector = format!("#{id}");
    assert!(choose(&mut db, "other", "today-b", &selector, &[]).is_err());
    choose(&mut db, "org", "today-a", &selector, &[]).unwrap();
    let first = card(&db, "org", "today-a", &[]).unwrap();
    assert_eq!(first["id"], id);
    let second = values[1].id;
    choose(&mut db, "org", "today-a", &format!("#{second}"), &[]).unwrap();
    assert!(decide(&mut db, "org", "today-a", id, "save", "codex", &[]).is_err());
    decide(&mut db, "org", "today-a", second, "save", "codex", &[]).unwrap();
    decide(&mut db, "org", "today-a", second, "save", "codex", &[]).unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM saved_requests", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    let later = Local
        .timestamp_opt(at(5, 6), 0)
        .unwrap()
        .checked_add_days(Days::new(1))
        .unwrap()
        .timestamp();
    tick(&mut db, later).unwrap();
    assert_eq!(pending(&db, "org", &[]).unwrap().len(), 3);
}

#[test]
fn global_today_can_select_an_org_while_scoped_threads_keep_their_own_identity() {
    let temp = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(temp.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Project','corp'),('today:corp','today','Today','corp');INSERT INTO threads(id,space,title) VALUES('global','today','Today'),('work','p','Project'),('corp-today','today:corp','Today')").unwrap();
    assert!(validate_context(&db, "personal", "global", None).is_ok());
    assert!(validate_context(&db, "personal", "global", Some("p")).is_err());
    assert!(validate_context(&db, "personal", "work", Some("p")).is_err());
    assert!(validate_context(&db, "personal", "corp-today", None).is_err());
    assert!(validate_context(&db, "corp", "work", Some("p")).is_ok());
}
