use super::{apply, backup, prepare, target_id};
use crate::{
    migration::report,
    routines::{dispatch_due, model as routines},
    storage::{media, outputs, project_host::project_folder},
    workspace::{model, tools},
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::Path};

const PROJECT: &str = "0881d75c-090c-45b1-8a4f-765e1e1599d0";
const ATTACHMENT: &str = "16c79b5e-9275-46ad-9d8d-8e0bad5add8d";
const JOB: &str = "164a0b63-b7e3-4a05-8a51-77dd85656789";
const NOTE: &[u8] = b"saved note";
const OUTPUT: &[u8] = b"generated fixture";
const URL: &str = "https://fixture.invalid/output";

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn seed_files(source: &Path, old: &Path) {
    let db = backup(source);
    db.execute("UPDATE workspace_entities SET id=?1,body=json_set(body,'$.id',?1,'$.path',?2) WHERE kind='project'",params![PROJECT,old.to_str().unwrap()]).unwrap();
    db.execute(
        "UPDATE workspace_entities SET body=json_set(body,'$.projectId',?) WHERE kind='session'",
        [PROJECT],
    )
    .unwrap();
    let references =
        json!([{"id":ATTACHMENT,"name":"note.txt","size":NOTE.len(),"mime":"text/plain"}]);
    db.execute("UPDATE workspace_entities SET body=json_set(body,'$.attachments',json(?)) WHERE id='s1/0000000000'",[references.to_string()]).unwrap();
    let dir = source.join("attachments").join(PROJECT).join(ATTACHMENT);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("note.txt"), NOTE).unwrap();
    let filename = format!("{}.png", digest(URL.as_bytes()));
    let generated = source.join("generated/hobby").join(JOB);
    fs::create_dir_all(&generated).unwrap();
    fs::write(generated.join(&filename), OUTPUT).unwrap();
    fs::write(old.join(&filename), b"wrong original").unwrap();
    let file = json!({"url":URL,"path":old.join(filename),"sha256":digest(OUTPUT),"size":OUTPUT.len(),"mime":"image/png"});
    fs::write(
        source.join("app-api-jobs.json"),
        json!([{"id":JOB,"org":"hobby","localOutputs":[file]}]).to_string(),
    )
    .unwrap();
    fs::write(
        source.join("app-task-queue.json"),
        json!([{"id":JOB,"scope":"s1","kind":"media_generation"}]).to_string(),
    )
    .unwrap();
}

fn reconnect(db: &mut Connection, root: &Path, project: &str, new: &Path) {
    let today = model::mutate(
        db,
        serde_json::from_value(json!({"kind":"newThread","space":"today","title":"Reconnect"}))
            .unwrap(),
    )
    .unwrap();
    let options = serde_json::from_value(json!({"runner":"claude","model":""})).unwrap();
    let ctx = tools::Context {
        db,
        root,
        thread: today["id"].as_str().unwrap(),
        options: &options,
        notify: &|_| {},
        read_only: false,
    };
    let call = |args: &Value| tools::call(&ctx, "project_reconnect", args);
    let mut args = json!({"id":project,"path":new});
    let card = call(&args);
    assert_eq!(card["approvalRequired"]["operation"], "update");
    assert_eq!(
        project_folder(root, project).unwrap_err(),
        "Project is not connected"
    );
    assert!(model::query(db, model::Query::Projects)
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty());
    args["confirmToken"] = card["approvalRequired"]["token"].clone();
    let accepted = call(&args);
    assert_eq!(accepted["reconnected"]["id"], project);
    let folder = project_folder(root, project).unwrap();
    assert_eq!(folder, new.canonicalize().unwrap());
    let files = outputs::outputs(&folder).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(
        outputs::read_chunk(&folder, &files[0], 0).unwrap(),
        b"new folder"
    );
    assert!(call(&args)["error"].is_string());
}

#[test]
fn migration_reconnect_approval_preserves_message_attachment_and_generated_digests() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let old = tempfile::tempdir().unwrap();
    let new = tempfile::tempdir().unwrap();
    fs::write(old.path().join("folder.png"), b"old folder").unwrap();
    fs::write(new.path().join("folder.png"), b"new folder").unwrap();
    seed_files(source.path(), old.path());
    let mut db = model::database(target.path()).unwrap();
    let orgs = BTreeMap::from([("hobby".into(), "personal".into())]);
    apply(&prepare(source.path()).unwrap(), &mut db, &orgs).unwrap();
    source.close().unwrap();
    let project = target_id("project", PROJECT);
    let thread = target_id("session", "s1");
    assert!(project_folder(target.path(), &project).is_err());
    reconnect(&mut db, target.path(), &project, new.path());
    drop(db);
    let db = model::database(target.path()).unwrap();
    let messages = model::query(
        &db,
        serde_json::from_value(json!({"kind":"messageFeed","id":thread})).unwrap(),
    )
    .unwrap();
    let first = &messages["messages"][0];
    assert_eq!(first["text"], "Local note");
    assert_eq!(first["attachments"][0]["name"], "note.txt");
    assert_eq!(first["attachments"][0]["id"], digest(NOTE));
    for (kind, key, bytes) in [
        (
            "attachmentReference",
            format!("s1/0000000000/0/{ATTACHMENT}"),
            NOTE,
        ),
        (
            "generated",
            format!("hobby/{JOB}/{}.png", digest(URL.as_bytes())),
            OUTPUT,
        ),
    ] {
        let rows = report::page(&db, kind, None, 10).unwrap().rows;
        let hash = digest(bytes);
        assert_eq!(rows, [(key, format!("{thread}/{hash}"))]);
        assert_eq!(media::read_chunk(&db, &thread, &hash, 0).unwrap(), bytes);
        assert!(media::read_chunk(&db, "other", &hash, 0).is_err());
    }
}

#[test]
fn migration_today_routine_dispatches_once_at_the_next_enabled_occurrence_in_its_org() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let old = backup(source.path());
    old.execute("UPDATE workspace_entities SET body=json_set(body,'$.assistant',json('true')) WHERE kind='project'",[]).unwrap();
    drop(old);
    let at = "2030-01-03T09:00:00+09:00";
    let due = chrono::DateTime::parse_from_rfc3339(at)
        .unwrap()
        .timestamp();
    let spec = json!({"id":"daily","name":"Daily","projectId":"p1","nextRun":at,"repeat":"daily","prompt":"Daily review","provider":"codex","enabled":true});
    fs::write(
        source.path().join("routines.json"),
        json!([spec]).to_string(),
    )
    .unwrap();
    let mut db = model::database(target.path()).unwrap();
    apply(
        &prepare(source.path()).unwrap(),
        &mut db,
        &BTreeMap::from([("hobby".into(), "team".into())]),
    )
    .unwrap();
    let id = target_id("routine", "daily");
    let first = &routines::list(&db, "team").unwrap()[0];
    assert_eq!(first["spec"]["project"], "today:team");
    assert_eq!(first["nextAt"], due);
    assert_eq!(first["enabled"], false);
    assert!(routines::claim(&mut db, due).unwrap().is_none());
    assert!(routines::toggle(&mut db, "personal", &id, true).is_err());
    routines::toggle(&mut db, "team", &id, true).unwrap();
    assert!(routines::claim(&mut db, due - 1).unwrap().is_none());
    let mut runs = Vec::new();
    assert!(dispatch_due(
        &mut db,
        target.path(),
        || due,
        |claimed| assert_eq!(claimed, id),
        |turn, options| {
            assert_eq!(options.runner.name(), "codex");
            assert_eq!(turn.text, "Daily review");
            runs.push(turn.id.clone());
            Ok(())
        }
    )
    .unwrap());
    assert_eq!(runs.len(), 1);
    let space: String = db
        .query_row("SELECT space FROM threads WHERE id=?", [&runs[0]], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(space, "today:team");
    assert!(routines::claim(&mut db, due).unwrap().is_none());
    assert!(
        routines::list(&db, "team").unwrap()[0]["nextAt"]
            .as_i64()
            .unwrap()
            > due
    );
}

#[test]
fn migration_journal_filters_dates_and_persists_a_new_capture_with_its_source() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    let days = ["2026-01-14", "2026-01-15", "2026-01-16"];
    let entries=days.map(|day|json!({"id":day,"date":day,"org":"hobby","projectId":"p1","kind":"journal","title":format!("Note {day}"),"content":"Imported","source":{"sessionId":"s1","messageId":"m2"}}));
    fs::write(
        source.path().join("app-journal.json"),
        serde_json::to_vec(&entries).unwrap(),
    )
    .unwrap();
    let mut db = model::database(target.path()).unwrap();
    let orgs = BTreeMap::from([("hobby".into(), "personal".into())]);
    apply(&prepare(source.path()).unwrap(), &mut db, &orgs).unwrap();
    let project = target_id("project", "p1");
    let moved = tempfile::tempdir().unwrap();
    model::mutate(&mut db,serde_json::from_value(json!({"kind":"reconnectImportedProject","org":"personal","id":project,"path":moved.path()})).unwrap()).unwrap();
    let read = |db: &Connection, day: &str| {
        model::query(db,serde_json::from_value(json!({"kind":"entries","org":"personal","project":project,"start":day,"end":day,"tag":""})).unwrap()).unwrap()
    };
    for day in days {
        let rows = read(&db, day);
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["title"], format!("Note {day}"));
        assert_eq!(rows[0]["sourceThread"], target_id("session", "s1"));
    }
    let original = read(&db, days[1])[0].clone();
    let capture = json!({"kind":"idea","org":"personal","project":project,"day":days[1],"title":"Next idea","body":"Fresh","tag":"notes","sourceRef":original["sourceRef"]});
    let saved = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"saveEntry","entry":capture})).unwrap(),
    )
    .unwrap();
    drop(db);
    let db = model::database(target.path()).unwrap();
    let rows = read(&db, days[1]);
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0], original);
    assert_eq!(rows[1]["id"], saved["id"]);
    assert_eq!(rows[1]["kind"], "idea");
    assert_eq!(rows[1]["body"], "Fresh");
    assert_eq!(rows[1]["source"], original["source"]);
    assert_eq!(read(&db, days[2]).as_array().unwrap().len(), 1);
}
