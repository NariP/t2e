use super::*;
use serde_json::{json, Value};

const FIXTURE: &str = r#"
    INSERT INTO routines(id,org,definition,enabled) VALUES
        ('schedule','team','{"project":"a","thread":null,"artifactRef":{"organization":"team","project":null,"id":"fixture"},"purpose":"reminder","extension":{"project":"example"}}',1),
        ('current','team','{"spaceId":"a","sessionId":"b","artifactRef":null}',0);
    INSERT INTO bot_flows(id,thread_id,body) VALUES
        ('one','a','{"state":"ready","draft":{"steps":[{"project":"b"}]},"steps":[{"project":"a","state":"ready"},{"project":null},{"step":"skip"}]}');
    INSERT INTO bot_flow_templates(id,bot_id,draft) VALUES
        ('one','a','{"steps":[{"project":"b","instruction":"Fixture"}]}');
    INSERT INTO bot_plans(id,bot_id,body) VALUES
        ('one','a','{"steps":[{"sessionId":"a"}]}');
    INSERT INTO workflow_runs(id,artifact,org,thread_id,body,state) VALUES
        ('one','artifact','team','a','{"org":"team","thread":"a","status":"check","inputs":{"thread":"external","status":"outside"}}','check');
    INSERT INTO journal(id,org,kind,day,tag,title,body) VALUES
        (1000,'team','todo','2026-12-20','','Fixture','');
    INSERT INTO renderer_journal(entry_id,public_id,metadata) VALUES
        (1000,'fixture','{"org":"team","projectId":"a","status":"open","source":{"sessionId":"a","messageId":1}}');
    INSERT INTO creative_jobs(id,thread_id,org,input,state,due,created_at) VALUES
        ('one','a','team','{"organization":"team","thread":"a","input":{"thread":"provider","organization":"external"},"size":9007199254740993}','queued',2,1);
    INSERT INTO bot_memory_sections(bot_id,data) VALUES
        ('a','{"lessons":[{"source":"model","text":"Fixture"},{"source":"user","text":"Second"}],"other":{"source":"Keep"}}');
    INSERT INTO renderer_connectors(id,body) VALUES
        ('one','{"org":"team","template":{"projectId":"external","organization":"provider"}}');
    INSERT INTO tickets(ticket,thread_id,org,space_id,is_project,kind,payload,card,expires,created_at) VALUES
        ('share','a','team','a',0,'artifact.share','{"context":{"organization":"team","project":null},"grants":[{"organization":"team","project":"b"}]}','{}',100,1),
        ('creative','a','team','a',0,'creative.generate','{"org":"team","job":"one","key":{"connectorId":"fixture","organization":"team","origin":"https://example.invalid"}}','{}',100,1),
        ('opaque','a','team','a',0,'fixture','{"organization":"external","thread":"outside","project":"unknown"}','{}',100,1);
"#;

fn one(db: &Connection, sql: &str) -> Value {
    serde_json::from_str(&strings(db, sql)[0]).unwrap()
}

#[test]
fn storage_key_upgrade_preserves_values_in_owned_json() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 25);
    s3b_apply(&mut db, &root, 26);
    db.execute_batch(FIXTURE).unwrap();
    s3b_apply(&mut db, &root, 27);

    for (query, expected) in [
        (
            "SELECT definition FROM routines WHERE id='schedule'",
            json!({"spaceId":"a","sessionId":null,"artifactRef":{"org":"team","projectId":null,"id":"fixture"},"purpose":"reminder","extension":{"project":"example"}}),
        ),
        (
            "SELECT definition FROM routines WHERE id='current'",
            json!({"spaceId":"a","sessionId":"b","artifactRef":null}),
        ),
        (
            "SELECT body FROM bot_flows",
            json!({"state":"ready","draft":{"steps":[{"projectId":"b"}]},"steps":[{"projectId":"a","state":"ready"},{"projectId":null},{"step":"skip"}]}),
        ),
        (
            "SELECT draft FROM bot_flow_templates",
            json!({"steps":[{"projectId":"b","instruction":"Fixture"}]}),
        ),
        (
            "SELECT body FROM bot_plans",
            json!({"steps":[{"sessionId":"a"}]}),
        ),
        (
            "SELECT body FROM workflow_runs",
            json!({"org":"team","sessionId":"a","state":"check","inputs":{"thread":"external","status":"outside"}}),
        ),
        (
            "SELECT metadata FROM renderer_journal",
            json!({"org":"team","projectId":"a","state":"open","source":{"sessionId":"a","messageId":1}}),
        ),
        (
            "SELECT input FROM creative_jobs",
            json!({"org":"team","sessionId":"a","input":{"thread":"provider","organization":"external"},"size":9007199254740993_u64}),
        ),
        (
            "SELECT data FROM bot_memory_sections",
            json!({"lessons":[{"origin":"model","text":"Fixture"},{"origin":"user","text":"Second"}],"other":{"source":"Keep"}}),
        ),
        (
            "SELECT body FROM renderer_connectors",
            json!({"org":"team","template":{"projectId":"external","organization":"provider"}}),
        ),
        (
            "SELECT payload FROM tickets WHERE ticket='share'",
            json!({"context":{"org":"team","projectId":null},"grants":[{"org":"team","projectId":"b"}]}),
        ),
        (
            "SELECT payload FROM tickets WHERE ticket='creative'",
            json!({"org":"team","job":"one","key":{"connectorId":"fixture","org":"team","origin":"https://example.invalid"}}),
        ),
        (
            "SELECT payload FROM tickets WHERE ticket='opaque'",
            json!({"organization":"external","thread":"outside","project":"unknown"}),
        ),
    ] {
        assert_eq!(one(&db, query), expected, "{query}");
    }
    assert!(strings(&db, "PRAGMA foreign_key_check").is_empty());
}

#[test]
fn conflicting_storage_keys_roll_back_the_whole_upgrade() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 25);
    s3b_apply(&mut db, &root, 26);
    db.execute_batch(FIXTURE).unwrap();
    let before = strings(&db, "SELECT definition FROM routines ORDER BY id");
    let steps = fixture_steps();
    let migration = steps.iter().find(|item| item.version == 27).unwrap();
    for conflict in [
        r#"{"organization":"team","org":"other"}"#,
        r#"{"organization":"team","organization":"other"}"#,
    ] {
        db.execute("UPDATE creative_jobs SET input=?1", [conflict])
            .unwrap();
        let error = step(&db, migration).unwrap_err();
        assert!(error.contains("creative_jobs.input"), "{error}");
        assert_eq!(version(&db).unwrap(), 26);
        assert_eq!(
            strings(&db, "SELECT definition FROM routines ORDER BY id"),
            before
        );
        assert_eq!(strings(&db, "SELECT input FROM creative_jobs"), [conflict]);
    }
}
