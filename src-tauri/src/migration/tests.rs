use super::workspace::*;
use rusqlite::{params, Connection};
use serde_json::json;
use std::{collections::BTreeMap, fs, path::Path};

fn backup(dir: &Path) -> Connection {
    let db = Connection::open(dir.join("workspace.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE workspace_entities(kind TEXT,id TEXT,body TEXT,PRIMARY KEY(kind,id));",
    )
    .unwrap();
    let text = json!({"id":"p1","org":"hobby","name":"Sample","path":"/synthetic/work"});
    for (kind, id, body) in [
        ("project", "p1", text),
        (
            "session",
            "s1",
            json!({"id":"s1","projectId":"p1","title":"Draft","archived":false}),
        ),
        (
            "message",
            "s1/0000000000",
            json!({"id":"m1","role":"user","text":"Local note"}),
        ),
        (
            "message",
            "s1/0000000001",
            json!({"id":"m2","role":"assistant","text":"Fixture answer"}),
        ),
    ] {
        db.execute(
            "INSERT INTO workspace_entities VALUES(?,?,?)",
            params![kind, id, body.to_string()],
        )
        .unwrap();
    }
    db
}
#[test]
fn preview_never_writes_to_source_and_retry_preserves_identity_and_message_order() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    let original = fs::read(source.path().join("workspace.sqlite")).unwrap();
    let staged = prepare(source.path()).unwrap();
    assert_eq!(staged.preview.counts["message"], 2);
    assert_eq!(staged.preview.organizations, ["hobby"]);
    assert!(!target.path().join("workspace.sqlite3").exists());
    let map = BTreeMap::from([("hobby".into(), "personal".into())]);
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    let imported = apply(&staged, &mut db, &map).unwrap();
    assert_eq!(imported["project"], 1);
    assert_eq!(imported["session"], 1);
    assert_eq!(imported["message"], 2);
    let again = apply(&staged, &mut db, &map).unwrap();
    assert_eq!(again.values().sum::<u64>(), 0);
    let report: String = db
        .query_row(
            "SELECT report FROM migration_last_report WHERE singleton=1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let report: serde_json::Value = serde_json::from_str(&report).unwrap();
    assert_eq!(report["counts"]["message"], 2);
    assert_eq!(report["existing"]["message"], 2);
    assert!(report["added"]["message"].is_null());
    let first = super::report::page(&db, "message", None, 1).unwrap();
    assert_eq!(first.rows[0].0, "s1/0000000000");
    let second = super::report::page(&db, "message", first.next.as_deref(), 1).unwrap();
    assert_eq!(second.rows[0].0, "s1/0000000001");
    assert_ne!(first.rows[0].1, second.rows[0].1);
    assert!(second.next.is_none());
    let messages = crate::workspace::model::query(
        &db,
        crate::workspace::model::Query::Messages {
            id: target_id("session", "s1"),
            before: None,
        },
    )
    .unwrap();
    assert_eq!(messages[0]["text"], "Local note");
    assert_eq!(messages[1]["text"], "Fixture answer");
    assert_eq!(
        db.query_row("SELECT org FROM spaces WHERE name='Sample'", [], |r| r
            .get::<_, String>(
            0
        ))
        .unwrap(),
        "personal"
    );
    assert_eq!(
        original,
        fs::read(source.path().join("workspace.sqlite")).unwrap()
    );
}

#[test]
fn broken_relationship_rolls_back_and_incomplete_backups_cannot_be_selected() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let db = backup(source.path());
    db.execute("UPDATE workspace_entities SET body=json_set(body,'$.projectId','missing') WHERE kind='session'",[]).unwrap();
    drop(db);
    let staged = prepare(source.path()).unwrap();
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    assert!(apply(
        &staged,
        &mut db,
        &BTreeMap::from([("hobby".into(), "personal".into())])
    )
    .is_err());
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM spaces WHERE kind='project'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    fs::write(
        source.path().join("workspace.sqlite-wal"),
        b"uncheckpointed",
    )
    .unwrap();
    assert!(prepare(source.path()).is_err());
}

#[test]
fn backup_cannot_follow_workspace_symlinks_or_mutate_after_preview() {
    let real = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    drop(backup(real.path()));
    std::os::unix::fs::symlink(
        real.path().join("workspace.sqlite"),
        source.path().join("workspace.sqlite"),
    )
    .unwrap();
    assert!(prepare(source.path()).is_err());
    let staged = prepare(real.path()).unwrap();
    fs::remove_file(real.path().join("workspace.sqlite")).unwrap();
    let target = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    assert_eq!(
        apply(
            &staged,
            &mut db,
            &BTreeMap::from([("hobby".into(), "personal".into())])
        )
        .unwrap()["message"],
        2
    );
}

#[test]
fn imported_shared_files_open_in_their_conversation_and_missing_files_block_import() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let project = "0881d75c-090c-45b1-8a4f-765e1e1599d0";
    let attachment = "16c79b5e-9275-46ad-9d8d-8e0bad5add8d";
    let db = backup(source.path());
    db.execute(
        "UPDATE workspace_entities SET id=?1,body=json_set(body,'$.id',?1) WHERE kind='project'",
        [project],
    )
    .unwrap();
    db.execute("UPDATE workspace_entities SET body=json_set(body,'$.projectId',?1,'$.archived',json('true')) WHERE kind='session'",[project]).unwrap();
    let metadata =
        json!([{"id":attachment,"name":"note.txt","size":4,"mime":"text/plain"}]).to_string();
    db.execute("UPDATE workspace_entities SET body=json_set(body,'$.attachments',json(?)) WHERE kind='message'",[metadata]).unwrap();
    drop(db);
    let files = source
        .path()
        .join("attachments")
        .join(project)
        .join(attachment);
    fs::create_dir_all(&files).unwrap();
    assert!(prepare(source.path()).is_err());
    fs::write(files.join("note.txt"), b"note").unwrap();
    let staged = prepare(source.path()).unwrap();
    fs::remove_dir_all(source.path().join("attachments")).unwrap();
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    apply(
        &staged,
        &mut db,
        &BTreeMap::from([("hobby".into(), "personal".into())]),
    )
    .unwrap();
    let thread = target_id("session", "s1");
    let items = crate::storage::media::list(&db, &thread).unwrap();
    assert_eq!(items.len(), 1);
    let attached: i64 = db
        .query_row("SELECT count(*) FROM message_attachments", [], |r| r.get(0))
        .unwrap();
    assert_eq!(attached, 2);
    let feed = crate::workspace::model::query(
        &db,
        serde_json::from_value(json!({"kind":"messageFeed","id":thread})).unwrap(),
    )
    .unwrap();
    let messages = feed["messages"].as_array().unwrap();
    assert!(messages
        .iter()
        .all(|m| m["attachments"][0]["name"] == "note.txt"));
    assert_eq!(staged.preview.counts.get("attachmentReference"), Some(&2));
    let links = super::report::page(&db, "attachmentReference", None, 50).unwrap();
    assert_eq!(links.rows.len(), 2);
    assert!(links.rows[0].0.contains(attachment));
    assert_eq!(links.rows[0].1, format!("{thread}/{}", items[0].digest));
    let again = apply(
        &staged,
        &mut db,
        &BTreeMap::from([("hobby".into(), "personal".into())]),
    )
    .unwrap();
    assert_eq!(again.values().sum::<u64>(), 0);
    assert_eq!(
        super::report::last(target.path()).unwrap().unwrap()["existing"]["attachmentReference"],
        2
    );

    assert_eq!(
        crate::storage::media::read_chunk(&db, &thread, &items[0].digest, 0).unwrap(),
        b"note"
    );
}

#[test]
fn migrated_bot_chat_and_project_memory_are_visible_in_their_original_context() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let source_db = backup(source.path());
    source_db.execute("UPDATE workspace_entities SET body=json_set(body,'$.botId','b1','$.kind','bot-chat') WHERE kind='session'",[]).unwrap();
    source_db.execute("INSERT INTO workspace_entities VALUES('memory','n1',?)",[json!({"id":"n1","projectId":"p1","title":"Review","kind":"decision","content":"Keep the draft."}).to_string()]).unwrap();
    drop(source_db);
    fs::write(source.path().join("app-agent-bots.json"),json!([{"id":"b1","projectId":"p1","memory":"Use short replies.","status":"active","name":"Helper"}]).to_string()).unwrap();
    let staged = prepare(source.path()).unwrap();
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    let orgs = BTreeMap::from([("hobby".into(), "personal".into())]);
    let report = apply(&staged, &mut db, &orgs).unwrap();
    assert_eq!(report.get("bot"), Some(&1));
    assert_eq!(report.get("memory"), Some(&1));
    let bot = crate::workspace::model::query(&db, crate::workspace::model::Query::Bots).unwrap();
    assert_eq!(bot[0]["org"], "personal");
    assert_eq!(bot[0]["memory"], "Use short replies.");
    let chats = crate::workspace::model::query(
        &db,
        crate::workspace::model::Query::Threads {
            space: target_id("bot", "b1"),
            search: String::new(),
            archived: false,
        },
    )
    .unwrap();
    assert_eq!(chats[0]["title"], "Draft");
    let mem = crate::workspace::model::query(
        &db,
        crate::workspace::model::Query::Memories {
            space: target_id("project", "p1"),
        },
    )
    .unwrap();
    assert_eq!(mem[0]["category"], "decision");
    assert_eq!(mem[0]["text"], "Review\nKeep the draft.");
    assert!(apply(&staged, &mut db, &orgs).unwrap().is_empty());
}

#[test]
fn account_preview_reads_only_metadata_and_keeps_shared_account_as_one_record() {
    let source = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    let db = Connection::open(source.path().join("vault.sqlite")).unwrap();
    db.execute_batch("CREATE TABLE accounts (id TEXT PRIMARY KEY,body TEXT,secret_ref TEXT);")
        .unwrap();
    for (id, org, kind) in [("k1", "shared", "api-key"), ("k2", "studio", "oauth")] {
        db.execute("INSERT INTO accounts VALUES(?,?,?)",params![id,json!({"id":id,"org":org,"service":"mail","label":"Inbox","identity":"omit-me","scope":"omit-scope","kind":kind,"hasSecret":true,"archived":false}).to_string(),"omit-ref"]).unwrap();
    }
    drop(db);
    let staged = prepare(source.path()).unwrap();
    let json = serde_json::to_value(staged.preview).unwrap();
    assert_eq!(json["accounts"].as_array().unwrap().len(), 2);
    assert_eq!(json["accounts"][0]["sourceOrg"], "shared");
    assert!(json["organizations"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v == "studio"));
    assert!(!json.to_string().contains("omit"));
    assert!(!json.to_string().contains("hasSecret"));
}

#[test]
fn journal_entries_keep_the_original_message_project_date_and_completion_evidence() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    fs::write(source.path().join("app-journal.json"),json!([{"id":"j1","kind":"todo","org":"hobby","projectId":"p1","date":"2026-01-15","title":"Review","topic":"release","content":"Check build","done":true,"completion":{"evidence":"Green build"},"source":{"sessionId":"s1","messageId":"m2"}}]).to_string()).unwrap();
    let staged = prepare(source.path()).unwrap();
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    let orgs = BTreeMap::from([("hobby".into(), "personal".into())]);
    assert_eq!(
        apply(&staged, &mut db, &orgs).unwrap().get("journal"),
        Some(&1)
    );
    let entries=crate::workspace::model::query(&db,serde_json::from_value(json!({"kind":"entries","org":"personal","project":target_id("project","p1"),"tag":"release","start":"2026-01-15","end":"2026-01-15"})).unwrap()).unwrap();
    assert_eq!(entries[0]["title"], "Review");
    assert_eq!(entries[0]["evidence"], "Green build");
    assert_eq!(entries[0]["sourceThread"], target_id("session", "s1"));
}

#[test]
fn legacy_playlists_are_left_in_the_backup_and_named_as_not_imported() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    fs::write(
        source.path().join("app-youtube-playlists-hobby.json"),
        json!([{"id":"music","name":"Focus","tracks":[{"id":"abcdefghijk","title":"Clip"}]}])
            .to_string(),
    )
    .unwrap();
    let staged = prepare(source.path()).unwrap();
    assert!(!staged.preview.counts.contains_key("playlist"));
    assert!(staged
        .preview
        .deferred
        .iter()
        .any(|d| d.starts_with("app-youtube-playlists-hobby.json")));
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    let orgs = BTreeMap::from([("hobby".into(), "personal".into())]);
    let result = apply(&staged, &mut db, &orgs).unwrap();
    assert!(!result.contains_key("playlist"));
}

#[test]
fn routine_import_links_out_of_order_dependencies_and_waits_for_explicit_enable() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    let mut parent = json!({"id":"z","projectId":"p1","name":"Report","provider":"codex","prompt":"Draft","nextRun":"2026-12-09T12:00:00Z","repeat":"daily","enabled":true,"targetSessionId":"s1"});
    let mut child = parent.clone();
    child["id"] = json!("a");
    child["afterRoutine"] = json!("z");
    child["afterStatus"] = json!("always");
    parent["lastStatus"] = json!("sleeping");
    fs::write(
        source.path().join("routines.json"),
        json!([child, parent]).to_string(),
    )
    .unwrap();
    let staged = prepare(source.path()).unwrap();
    assert_eq!(staged.preview.counts.get("routine"), Some(&2));
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    let orgs = BTreeMap::from([("hobby".into(), "personal".into())]);
    assert_eq!(apply(&staged, &mut db, &orgs).unwrap()["routine"], 2);
    assert_eq!(apply(&staged, &mut db, &orgs).unwrap().get("routine"), None);
    let rows = crate::routines::model::list(&db, "personal").unwrap();
    assert!(rows
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["enabled"] == false && r["last"].is_null()));
    let child = rows
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == target_id("routine", "a"))
        .unwrap();
    assert_eq!(
        child["spec"]["trigger"]["parent"],
        target_id("routine", "z")
    );
    assert_eq!(child["spec"]["thread"], target_id("session", "s1"));
    assert!(crate::routines::model::claim(&mut db, i64::MAX / 2)
        .unwrap()
        .is_none());
}

#[test]
fn backup_preferences_preview_includes_only_valid_supported_settings_and_never_values_from_unknown_keys(
) {
    let source = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    fs::write(source.path().join("app-preferences.json"),json!({"my-agent.theme":"dark","my-agent.effort.codex":"high","my-agent.model.codex":"fixture-model","soffy.run-records.days":"42","private.token":"never-in-preview","t2e.review.first":"invalid/private"}).to_string()).unwrap();
    let staged = prepare(source.path()).unwrap();
    let preview = serde_json::to_value(staged.preview).unwrap();
    assert_eq!(preview["preferences"]["ui.theme"], "dark");
    assert_eq!(preview["preferences"]["history.days"], "42");
    assert_eq!(preview["preferences"]["effort.codex"], "high");
    assert!(!preview.to_string().contains("never-in-preview"));
    assert!(!preview.to_string().contains("invalid/private"));
    assert!(preview["deferred"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v.as_str().unwrap().contains("2 preferences")));
}

#[test]
fn legacy_bot_scope_and_owner_project_survive_migration_without_granting_other_projects() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let legacy = backup(source.path());
    legacy
        .execute(
            "INSERT INTO workspace_entities VALUES('project','unrelated',?)",
            [
                json!({"id":"unrelated","org":"hobby","path":"/fixture/unrelated","name":"Other"})
                    .to_string(),
            ],
        )
        .unwrap();
    drop(legacy);
    fs::write(source.path().join("app-agent-bots.json"),json!([{"id":"b","projectId":"p1","status":"active","name":"Writer","provider":"codex","responsibility":"Draft reports","skills":["report","chart"],"dailyReport":{"enabled":false,"time":"17:20"},"autonomy":"auto"}]).to_string()).unwrap();
    let staged = prepare(source.path()).unwrap();
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    let orgs = BTreeMap::from([("hobby".into(), "personal".into())]);
    apply(&staged, &mut db, &orgs).unwrap();
    let id = target_id("bot", "b");
    let detail = crate::today::bots::control(
        &mut db,
        "personal",
        serde_json::from_value(json!({"kind":"details","bot":id})).unwrap(),
        &[],
    )
    .unwrap();
    assert_eq!(detail["definition"]["duty"], "Draft reports");
    assert_eq!(detail["definition"]["skills"], json!(["report", "chart"]));
    assert_eq!(detail["definition"]["runner"], "codex");
    assert_eq!(
        detail["definition"]["projects"],
        json!([target_id("project", "p1")])
    );
    assert_eq!(detail["autonomous"], false);
    assert!(
        !crate::today::bots::covers(&db, &id, "personal", &target_id("project", "unrelated"))
            .unwrap()
    );
    let (hm, on): (String, bool) = db
        .query_row(
            "SELECT hm,enabled FROM bot_report WHERE bot=?",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!((hm, on), ("17:20".into(), false));
}

#[test]
fn imported_project_folder_requires_fresh_selection_and_keeps_history_after_a_move() {
    use crate::workspace::model::{database, mutate, query, Query};
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let moved = tempfile::tempdir().unwrap();
    let original = tempfile::tempdir().unwrap();
    let old = backup(source.path());
    old.execute(
        "UPDATE workspace_entities SET body=json_set(body,'$.path',?) WHERE kind='project'",
        [original.path().to_str().unwrap()],
    )
    .unwrap();
    drop(old);
    let staged = prepare(source.path()).unwrap();
    let mut db = database(target.path()).unwrap();
    let orgs = BTreeMap::from([("hobby".into(), "personal".into())]);
    apply(&staged, &mut db, &orgs).unwrap();
    let id = target_id("project", "p1");
    assert_eq!(query(&db, Query::Projects).unwrap(), json!([]));
    let pending =
        || serde_json::from_value(json!({"kind":"importedProjects","org":"personal"})).unwrap();
    assert_eq!(query(&db, pending()).unwrap()[0]["id"], id);
    let restore = |org: &str| {
        serde_json::from_value(
            json!({"kind":"reconnectImportedProject","id":id,"org":org,"path":moved.path()}),
        )
        .unwrap()
    };
    assert!(mutate(&mut db, restore("another")).is_err());
    assert_eq!(mutate(&mut db, restore("personal")).unwrap()["id"], id);
    drop(db);
    let mut db = database(target.path()).unwrap();
    assert_eq!(
        apply(&staged, &mut db, &orgs)
            .unwrap()
            .values()
            .sum::<u64>(),
        0
    );
    let current = query(&db, Query::Projects).unwrap();
    assert_eq!(
        current[0]["path"],
        moved.path().canonicalize().unwrap().to_str().unwrap()
    );
    assert_eq!(current[0]["id"], id);
    assert_eq!(query(&db, pending()).unwrap(), json!([]));
    assert_eq!(
        query(
            &db,
            Query::Messages {
                id: target_id("session", "s1"),
                before: None
            }
        )
        .unwrap()[1]["text"],
        "Fixture answer"
    );
}

#[test]
fn generated_archive_follows_only_verified_backup_copies_and_restores_original_conversation() {
    use sha2::{Digest, Sha256};
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    let id = "164a0b63-b7e3-4a05-8a51-77dd85656789";
    let url = "https://cdn.example.test/synthetic";
    let filename = format!("{:x}.png", Sha256::digest(url.as_bytes()));
    let dir = source.path().join("generated").join("hobby").join(id);
    fs::create_dir_all(&dir).unwrap();
    let data = b"synthetic original";
    let hash = format!("{:x}", Sha256::digest(data));
    let file = dir.join(&filename);
    fs::write(&file, data).unwrap();
    let item = json!({"url":url,"path":format!("/outside/fixture/{filename}"),"sha256":hash,"size":data.len(),"mime":"image/png"});
    fs::write(source.path().join("app-api-jobs.json"),json!([{"id":id,"org":"hobby","localOutputs":[item]},{"id":"deferred","org":"hobby","urls":[url]}]).to_string()).unwrap();
    fs::write(
        source.path().join("app-task-queue.json"),
        json!([{"id":id,"scope":"s1","kind":"media_generation"}]).to_string(),
    )
    .unwrap();
    let staged = prepare(source.path()).unwrap();
    assert_eq!(staged.preview.counts.get("generated"), Some(&1));
    assert!(staged
        .preview
        .deferred
        .iter()
        .any(|v| v.contains("local copy")));
    fs::write(&file, b"broken").unwrap();
    assert!(prepare(source.path()).is_err());
    let orgs = BTreeMap::from([("hobby".into(), "personal".into())]);
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    assert_eq!(apply(&staged, &mut db, &orgs).unwrap()["generated"], 1);
    let thread = target_id("session", "s1");
    let links = super::report::page(&db, "generated", None, 50).unwrap();
    assert_eq!(
        links.rows,
        vec![(format!("hobby/{id}/{filename}"), format!("{thread}/{hash}"))]
    );
    assert_eq!(
        crate::storage::media::read_chunk(&db, &thread, &hash, 0).unwrap(),
        data
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM creative_outputs WHERE thread=? AND digest=?",
            params![thread, hash],
            |r| r.get::<_, u32>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        apply(&staged, &mut db, &orgs)
            .unwrap()
            .values()
            .sum::<u64>(),
        0
    );
    fs::remove_file(&file).unwrap();
    std::os::unix::fs::symlink(target.path().join("workspace.sqlite3"), &file).unwrap();
    assert!(prepare(source.path()).is_err());
}

#[test]
fn organization_today_is_preserved_and_a_repeat_import_repairs_only_its_legacy_global_sessions() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let old = backup(source.path());
    old.execute("UPDATE workspace_entities SET body=json_set(body,'$.assistant',json('true')) WHERE kind='project'",[]).unwrap();
    drop(old);
    let staged = prepare(source.path()).unwrap();
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    let orgs = BTreeMap::from([("hobby".into(), "personal".into())]);
    apply(&staged, &mut db, &orgs).unwrap();
    let thread = target_id("session", "s1");
    let room = |db: &Connection| {
        db.query_row("SELECT space FROM threads WHERE id=?", [&thread], |r| {
            r.get::<_, String>(0)
        })
        .unwrap()
    };
    assert_eq!(room(&db), "today:personal");
    db.execute("UPDATE threads SET space='today' WHERE id=?", [&thread])
        .unwrap();
    db.execute(
        "UPDATE migration_ids SET target='today' WHERE kind='project' AND source='p1'",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads(id,space,title) VALUES('local','today','Other')",
        [],
    )
    .unwrap();
    assert_eq!(
        apply(&staged, &mut db, &orgs)
            .unwrap()
            .values()
            .sum::<u64>(),
        0
    );
    assert_eq!(room(&db), "today:personal");
    assert_eq!(
        db.query_row("SELECT space FROM threads WHERE id='local'", [], |r| r
            .get::<_, String>(
            0
        ))
        .unwrap(),
        "today"
    );
}

#[test]
fn orphaned_bot_chat_sessions_fall_back_to_their_project_space() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let source_db = backup(source.path());
    source_db
        .execute(
            "UPDATE workspace_entities SET body=json_set(body,'$.botId','deleted-bot','$.kind','bot-chat') WHERE kind='session'",
            [],
        )
        .unwrap();
    drop(source_db);
    let staged = prepare(source.path()).unwrap();
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    let orgs = BTreeMap::from([("hobby".into(), "personal".into())]);
    let report = apply(&staged, &mut db, &orgs).unwrap();
    assert_eq!(report.get("session"), Some(&1));
    assert_eq!(report.get("message"), Some(&2));
    let space: String = db
        .query_row(
            "SELECT space FROM threads WHERE id=?",
            [target_id("session", "s1")],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(space, target_id("project", "p1"));
}

#[test]
fn assistant_today_routines_survive_migration_under_target_today_space() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let source_db = backup(source.path());
    source_db
        .execute(
            "UPDATE workspace_entities SET body=json_set(body,'$.assistant',json('true'),'$.org','all') WHERE kind='project' AND id='p1'",
            [],
        )
        .unwrap();
    drop(source_db);
    fs::write(
        source.path().join("routines.json"),
        json!([
            {
                "id": "r-today",
                "name": "Daily reminder",
                "projectId": "p1",
                "prompt": "Check daily items",
                "nextRun": "2026-12-13T09:00:00+09:00",
                "repeat": "daily",
                "provider": "claude",
                "enabled": true
            }
        ])
        .to_string(),
    )
    .unwrap();
    let staged = prepare(source.path()).unwrap();
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    let orgs = BTreeMap::from([("all".into(), "personal".into())]);
    let report = apply(&staged, &mut db, &orgs).unwrap();
    assert_eq!(report.get("routine"), Some(&1));
    let routines = crate::routines::model::list(&db, "personal").unwrap();
    assert_eq!(routines[0]["spec"]["project"], "today:personal");
}

mod lifecycle;

#[test]
fn migration_preserves_quiet_and_requires_confirmation_for_automatic_bots() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    drop(backup(source.path()));
    let cases = [
        ("auto", "suggest"),
        ("suggest", "suggest"),
        ("quiet", "quiet"),
        ("missing", "suggest"),
    ];
    let bots: Vec<_> = cases
        .iter()
        .map(|&(id, _)| {
            let mut bot = json!({"id":id,"projectId":"p1","name":id,"status":"active"});
            if id != "missing" {
                bot["autonomy"] = json!(id);
            }
            bot
        })
        .collect();
    fs::write(
        source.path().join("app-agent-bots.json"),
        json!(bots).to_string(),
    )
    .unwrap();
    let staged = prepare(source.path()).unwrap();
    let mut db = crate::workspace::model::database(target.path()).unwrap();
    apply(
        &staged,
        &mut db,
        &BTreeMap::from([("hobby".into(), "personal".into())]),
    )
    .unwrap();
    let index =
        crate::workspace::model::query(&db, crate::workspace::model::Query::RendererIndex).unwrap();
    for (id, expected) in cases {
        let bot = target_id("bot", id);
        let detail = crate::today::bots::control(
            &mut db,
            "personal",
            serde_json::from_value(json!({"kind":"details","bot":bot})).unwrap(),
            &[],
        )
        .unwrap();
        assert_eq!(detail["autonomous"], false, "{id}");
        let row = index["bots"]
            .as_array()
            .unwrap()
            .iter()
            .find(|b| b["id"] == bot)
            .unwrap();
        assert_eq!(row["meta"]["autonomy"], expected, "{id}");
        assert_eq!(detail["meta"]["autonomy"], expected, "{id}");
    }
}

mod parity;
