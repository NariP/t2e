use super::*;
use crate::workspace::model::{self, database, query, Query};

fn orgs() -> BTreeMap<String, String> {
    BTreeMap::from([
        ("hobby".into(), "personal".into()),
        ("all".into(), "personal".into()),
        ("work".into(), "company".into()),
    ])
}

fn project(db: &Connection, org: &str) {
    db.execute("INSERT INTO spaces(id,kind,name,org,path) VALUES('live','project','Current',?,'/synthetic/work')",[org]).unwrap();
}

#[test]
fn already_connected_project_is_reused_only_in_its_organization() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    let mut staged = prepare(source.path()).unwrap();
    let mut db = database(target.path()).unwrap();
    project(&db, "company");
    staged.preview_connections(&db).unwrap();
    assert!(staged
        .preview
        .deferred
        .iter()
        .any(|note| note.contains("company") && note.contains("Sample")));
    let err = apply(&staged, &mut db, &orgs()).unwrap_err();
    assert!(err.contains("organization"), "{err}");
    assert_eq!(
        db.query_row("SELECT count(*) FROM threads", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    db.execute("UPDATE spaces SET org='personal' WHERE id='live'", [])
        .unwrap();
    let added = apply(&staged, &mut db, &orgs()).unwrap();
    assert!(!added.contains_key("project"));
    let view = query(&db, Query::RendererIndex).unwrap();
    assert_eq!(view["sessions"][0]["projectId"], "live");
    assert_eq!(view["projects"][0]["name"], "Current");
    assert!(apply(&staged, &mut db, &orgs()).unwrap().is_empty());
}

#[test]
fn a_folder_disconnected_in_the_app_does_not_stop_the_import() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    let staged = prepare(source.path()).unwrap();
    let mut db = database(target.path()).unwrap();
    project(&db, "personal");
    db.execute("UPDATE spaces SET connected=0 WHERE id='live'", [])
        .unwrap();
    let added = apply(&staged, &mut db, &orgs()).unwrap();
    assert!(!added.contains_key("project"));
    let moved: i64 = db
        .query_row("SELECT count(*) FROM threads WHERE space='live'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(moved > 0);
    assert!(apply(&staged, &mut db, &orgs()).unwrap().is_empty());
}

fn routine(path: &Path, id: &str) {
    fs::write(path.join("routines.json"),json!([{"id":"r1","projectId":"p1","name":"Report","provider":"codex","prompt":"Draft","nextRun":"2026-12-09T12:00:00Z","repeat":"daily","enabled":true,"targetSessionId":id}]).to_string()).unwrap();
}

#[test]
fn missing_routine_target_is_reported_and_stays_disabled() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    routine(source.path(), "gone");
    let staged = prepare(source.path()).unwrap();
    let mut db = database(target.path()).unwrap();
    apply(&staged, &mut db, &orgs()).unwrap();
    let rows = crate::routines::model::list(&db, "personal").unwrap();
    assert_eq!(rows[0]["enabled"], false);
    assert!(rows[0]["spec"]["thread"].is_null());
    assert!(staged
        .preview
        .deferred
        .iter()
        .any(|m| m.contains("r1") && m.contains("gone")));
}

#[test]
fn journal_missing_source_is_preserved_without_dangling_links() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    fs::write(source.path().join("app-journal.json"),json!([{"id":"j1","kind":"todo","org":"hobby","projectId":"p1","date":"2026-01-15","title":"Review","content":"Check","source":{"sessionId":"gone","messageId":"m2"}}]).to_string()).unwrap();
    let staged = prepare(source.path()).unwrap();
    let mut db = database(target.path()).unwrap();
    apply(&staged, &mut db, &orgs()).unwrap();
    assert!(db
        .query_row(
            "SELECT source IS NULL FROM journal WHERE body='Check'",
            [],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
    assert!(staged
        .preview
        .deferred
        .iter()
        .any(|m| m.contains("j1") && m.contains("gone")));
}

fn bots(path: &Path) {
    let db = backup(path);
    db.execute("UPDATE workspace_entities SET body=json_set(body,'$.botId','b1','$.kind','bot-chat') WHERE kind='session'",[]).unwrap();
    fs::write(path.join("app-agent-bots.json"),json!([{"id":"b1","projectId":"p1","status":"paused","name":"One"},{"id":"b2","projectId":"p1","status":"active","name":"Two","scope":{"kind":"orgs","orgs":["work"]}}]).to_string()).unwrap();
}

#[test]
fn paused_and_parked_bots_remain_visible_and_legacy_import_is_recoverable() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    bots(source.path());
    let staged = prepare(source.path()).unwrap();
    let mut db = database(target.path()).unwrap();
    for _ in 0..2 {
        apply(&staged, &mut db, &orgs()).unwrap();
        let view = query(&db, Query::RendererIndex).unwrap();
        assert_eq!(view["bots"].as_array().unwrap().len(), 2);
        assert!(view["bots"]
            .as_array()
            .unwrap()
            .iter()
            .all(|b| b["paused"] == true));
        assert_eq!(view["sessions"][0]["projectId"], target_id("bot", "b1"));
        db.execute_batch("UPDATE spaces SET connected=0 WHERE kind='bot'; UPDATE bot_renderer_settings SET paused=0").unwrap();
    }
}

#[test]
fn routine_continues_in_a_bot_chat_only_in_its_own_organization() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    bots(source.path());
    routine(source.path(), "s1");
    let staged = prepare(source.path()).unwrap();
    let mut db = database(target.path()).unwrap();
    apply(&staged, &mut db, &orgs()).unwrap();
    let rows = crate::routines::model::list(&db, "personal").unwrap();
    assert_eq!(rows[0]["spec"]["thread"], target_id("session", "s1"));
    let spec = serde_json::from_value(rows[0]["spec"].clone()).unwrap();
    assert!(crate::routines::model::check(&db, "r", "company", &spec).is_err());
}

#[test]
fn account_and_preferences_get_recovery_steps_without_secrets() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    let vault = Connection::open(source.path().join("vault.sqlite")).unwrap();
    vault
        .execute_batch("CREATE TABLE accounts(id TEXT PRIMARY KEY,body TEXT,secret_ref TEXT);")
        .unwrap();
    vault.execute("INSERT INTO accounts VALUES('k',?,'OMIT')",[json!({"org":"shared","kind":"password","service":"mail","label":"Inbox","identity":"OMIT"}).to_string()]).unwrap();
    drop(vault);
    fs::write(
        source.path().join("app-preferences.json"),
        json!({"my-agent.theme":"dark","private.token":"OMIT"}).to_string(),
    )
    .unwrap();
    let staged = prepare(source.path()).unwrap();
    let mut db = database(target.path()).unwrap();
    apply(&staged, &mut db, &orgs()).unwrap();
    let report = super::super::report::last(target.path()).unwrap().unwrap();
    let steps = report["deferred"].to_string();
    assert!(
        steps.contains("Inbox") && steps.contains("ui.theme"),
        "{steps}"
    );
    assert!(!report.to_string().contains("OMIT"));
    assert!(!serde_json::to_string(&staged.preview)
        .unwrap()
        .contains("OMIT"));
}

#[test]
fn session_keeps_activity_settings_permission_and_internal_messages() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let old = backup(source.path());
    old.execute_batch("UPDATE workspace_entities SET body=json_set(body,'$.updatedAt','2024-04-01T12:00:00.000Z','$.provider','codex','$.model','fixture','$.effort','high','$.permissionMode','ask') WHERE kind='session';
    UPDATE workspace_entities SET body=json_set(body,'$.internal',json('true')) WHERE id='s1/0000000000'").unwrap();
    drop(old);
    let staged = prepare(source.path()).unwrap();
    let mut db = database(target.path()).unwrap();
    project(&db, "personal");
    apply(&staged, &mut db, &orgs()).unwrap();
    let view = query(&db, Query::RendererIndex).unwrap();
    let row = &view["sessions"][0];
    assert_eq!(row["updatedAt"], "2024-04-01T12:00:00.000Z");
    assert_eq!(row["runner"], "codex");
    assert_eq!(row["model"], "fixture");
    assert_eq!(row["effort"], "high");
    assert_eq!(row["permission"], "ask");
    let page = query(
        &db,
        Query::Messages {
            id: target_id("session", "s1"),
            before: None,
        },
    )
    .unwrap();
    assert_eq!(page[0]["internal"], true);
    assert_ne!(page[1]["internal"], true);
}

#[test]
fn unsupported_settings_never_expand_permissions_and_are_reported() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let old = backup(source.path());
    old.execute_batch("UPDATE workspace_entities SET body=json_set(body,'$.updatedAt','invalid','$.provider','unknown','$.model','model','$.permissionMode','read-only') WHERE kind='session'").unwrap();
    drop(old);
    let staged = prepare(source.path()).unwrap();
    let mut db = database(target.path()).unwrap();
    apply(&staged, &mut db, &orgs()).unwrap();
    let list = staged.preview.deferred.join(" ");
    for field in ["updatedAt", "provider", "model", "permissionMode"] {
        assert!(list.contains(field), "{field}: {list}");
    }
    assert_eq!(
        db.query_row(
            "SELECT mode FROM permissions WHERE thread=?",
            [target_id("session", "s1")],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "ask"
    );
}

#[test]
fn running_turn_blocks_import_before_any_copy() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    let staged = prepare(source.path()).unwrap();
    let mut db = database(target.path()).unwrap();
    let id = model::new_thread(&db, "today", "Active").unwrap();
    let turn = model::Turn {
        id,
        request: "migration-race".into(),
        text: "hello".into(),
    };
    crate::jobs::with_slot(
        target.path(),
        &turn,
        crate::onboarding::RunnerId::Codex,
        false,
        || {
            assert!(apply(&staged, &mut db, &orgs()).is_err());
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(apply(&staged, &mut db, &orgs()).unwrap()["message"], 2);
}

#[test]
fn company_generation_from_global_today_stays_in_company_only() {
    use sha2::{Digest, Sha256};
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let old = backup(source.path());
    old.execute_batch("UPDATE workspace_entities SET body=json_set(body,'$.assistant',json('true'),'$.org','all') WHERE kind='project'").unwrap();
    drop(old);
    let id = "164a0b63-b7e3-4a05-8a51-77dd85656789";
    let url = "https://cdn.example.test/synthetic";
    let filename = format!("{:x}.png", Sha256::digest(url.as_bytes()));
    let dir = source.path().join("generated").join("work").join(id);
    fs::create_dir_all(&dir).unwrap();
    let data = b"synthetic original";
    let hash = format!("{:x}", Sha256::digest(data));
    let file = dir.join(&filename);
    fs::write(&file, data).unwrap();
    let item = json!({"url":url,"path":format!("/outside/fixture/{filename}"),"sha256":hash,"size":data.len(),"mime":"image/png"});
    fs::write(source.path().join("app-api-jobs.json"),json!([{"id":id,"org":"work","localOutputs":[item]},{"id":"deferred","org":"work","urls":[url]}]).to_string()).unwrap();
    fs::write(
        source.path().join("app-task-queue.json"),
        json!([{"id":id,"scope":"s1","kind":"media_generation"}]).to_string(),
    )
    .unwrap();
    let staged = prepare(source.path()).unwrap();
    let mut db = database(target.path()).unwrap();
    apply(&staged, &mut db, &orgs()).unwrap();
    let owner: String = db
        .query_row(
            "SELECT t.space FROM creative_outputs o JOIN threads t ON o.thread=t.id",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(owner, "today:company");
    assert!(apply(&staged, &mut db, &orgs()).unwrap().is_empty());
    let old = Connection::open(source.path().join("workspace.sqlite")).unwrap();
    old.execute_batch(
        "UPDATE workspace_entities SET body=json_set(body,'$.org','hobby') WHERE kind='project'",
    )
    .unwrap();
    drop(old);
    let forbidden = prepare(source.path()).unwrap();
    let clean = tempfile::tempdir().unwrap();
    let mut clean_db = database(clean.path()).unwrap();
    assert!(apply(&forbidden, &mut clean_db, &orgs())
        .unwrap_err()
        .contains("organization"));
    assert_eq!(
        clean_db
            .query_row("SELECT count(*) FROM threads", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn running_turn_blocks_archive_cleanup_without_spending_ticket() {
    use tauri::{
        test::{mock_builder, mock_context, noop_assets},
        Manager,
    };
    let target = tempfile::tempdir().unwrap();
    let db = database(target.path()).unwrap();
    let id = model::new_thread(&db, "today", "Active").unwrap();
    let archived = model::new_thread(&db, "today", "Archive").unwrap();
    db.execute("UPDATE threads SET archived=1 WHERE id=?", [&archived])
        .unwrap();
    let app = mock_builder()
        .manage(crate::profile::ProfileRoot(target.path().into()))
        .manage(crate::storage::Maintenance::default())
        .build(mock_context(noop_assets()))
        .unwrap();
    let review =
        crate::storage::media_host::archived_preview(app.state(), app.state(), vec![archived])
            .unwrap();
    let ticket = serde_json::to_value(review).unwrap()["ticket"]
        .as_str()
        .unwrap()
        .to_owned();
    let turn = model::Turn {
        id,
        request: "archive-race".into(),
        text: "hello".into(),
    };
    let clean =
        || crate::storage::media_host::archived_clean(app.state(), app.state(), ticket.clone());
    crate::jobs::with_slot(
        target.path(),
        &turn,
        crate::onboarding::RunnerId::Codex,
        false,
        || {
            assert!(clean().is_err());
            Ok(())
        },
    )
    .unwrap();
    clean().unwrap();
}

#[test]
fn maintenance_holds_new_jobs_until_the_writer_is_done() {
    use std::{sync::mpsc, time::Duration};
    let target = tempfile::tempdir().unwrap();
    let mut db = database(target.path()).unwrap();
    let id = model::new_thread(&db, "today", "Next").unwrap();
    let turn = model::Turn {
        id,
        request: "maintenance-wait".into(),
        text: "hello".into(),
    };
    let guard = fs::File::create(target.path().join("maintenance.lock")).unwrap();
    guard.lock().unwrap();
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    let (tx_event, rx) = mpsc::channel();
    std::thread::scope(|scope| {
        let job = scope.spawn(move || {
            tx_event.send("starting").unwrap();
            let result = crate::jobs::with_slot(
                target.path(),
                &turn,
                crate::onboarding::RunnerId::Codex,
                false,
                || {
                    tx_event.send("executing").unwrap();
                    Ok(())
                },
            );
            tx_event.send("finished").unwrap();
            result
        });
        assert_eq!(rx.recv().unwrap(), "starting");
        let event = rx.recv_timeout(Duration::from_millis(4500));
        tx.commit().unwrap();
        drop(guard);
        job.join().unwrap().unwrap();
        assert!(event.is_err());
        assert_eq!(rx.recv().unwrap(), "executing");
    });
}

#[test]
fn old_database_adds_message_visibility_without_losing_messages() {
    let original = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let db = database(original.path()).unwrap();
    let id = model::new_thread(&db, "today", "Existing").unwrap();
    db.execute(
        "INSERT INTO messages(thread,role,body) VALUES(?,'user','preserved')",
        [id],
    )
    .unwrap();
    if db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('messages') WHERE name='internal')",
            [],
            |r| r.get::<_, bool>(0),
        )
        .unwrap()
    {
        db.execute_batch("ALTER TABLE messages DROP COLUMN internal")
            .unwrap();
    }
    db.execute(
        "VACUUM INTO ?",
        [target.path().join("workspace.sqlite3").to_str().unwrap()],
    )
    .unwrap();
    let reopened = database(target.path()).unwrap();
    assert!(!reopened
        .query_row(
            "SELECT internal FROM messages WHERE body='preserved'",
            [],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
}

#[test]
fn reopening_repairs_only_disconnected_imported_bots_without_the_backup() {
    let source = tempfile::tempdir().unwrap();
    let old = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    bots(source.path());
    let staged = prepare(source.path()).unwrap();
    let mut db = database(old.path()).unwrap();
    apply(&staged, &mut db, &orgs()).unwrap();
    db.execute_batch("UPDATE spaces SET connected=0 WHERE kind='bot'; UPDATE bot_renderer_settings SET paused=0;
        INSERT INTO spaces(id,kind,name,org,connected) VALUES('other','bot','Another','personal',0)").unwrap();
    db.execute(
        "VACUUM INTO ?",
        [target.path().join("workspace.sqlite3").to_str().unwrap()],
    )
    .unwrap();
    let reopened = database(target.path()).unwrap();
    let view = query(&reopened, Query::RendererIndex).unwrap();
    assert_eq!(view["bots"].as_array().unwrap().len(), 2);
    assert!(view["bots"]
        .as_array()
        .unwrap()
        .iter()
        .all(|b| b["paused"] == true && b["id"] != "other"));
}

#[test]
fn equivalent_folder_spelling_does_not_duplicate_or_cross_organizations() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let old = backup(source.path());
    old.execute_batch("UPDATE workspace_entities SET body=json_set(body,'$.path','/synthetic//work/./') WHERE kind='project'").unwrap();
    drop(old);
    let staged = prepare(source.path()).unwrap();
    let mut db = database(target.path()).unwrap();
    project(&db, "company");
    assert!(apply(&staged, &mut db, &orgs())
        .unwrap_err()
        .contains("organization"));
    db.execute("UPDATE spaces SET org='personal' WHERE id='live'", [])
        .unwrap();
    let added = apply(&staged, &mut db, &orgs()).unwrap();
    assert!(!added.contains_key("project"));
    assert_eq!(
        query(&db, Query::RendererIndex).unwrap()["sessions"][0]["projectId"],
        "live"
    );
}

#[test]
fn reopening_does_not_undo_user_bot_settings_or_recreate_deleted_rows() {
    let source = tempfile::tempdir().unwrap();
    let old = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    bots(source.path());
    let staged = prepare(source.path()).unwrap();
    let mut db = database(old.path()).unwrap();
    apply(&staged, &mut db, &orgs()).unwrap();
    let bot = target_id("bot", "b1");
    for (revision, op) in [(0, "activate"), (1, "pause")] {
        crate::today::bots::control(
            &mut db,
            "personal",
            crate::today::bots::Action::RendererSettings {
                bot: bot.clone(),
                op: op.into(),
                revision: Some(revision),
                patch: None,
            },
            &[],
        )
        .unwrap();
    }
    db.execute("DELETE FROM spaces WHERE id=?", [target_id("bot", "b2")])
        .unwrap();
    db.execute(
        "VACUUM INTO ?",
        [target.path().join("workspace.sqlite3").to_str().unwrap()],
    )
    .unwrap();
    let mut reopened = database(target.path()).unwrap();
    apply(&staged, &mut reopened, &orgs()).unwrap();
    let rows = query(&reopened, Query::Bots).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["id"], bot);
    assert_eq!(rows[0]["paused"], true);
    assert_eq!(rows[0]["revision"], 2);
}
