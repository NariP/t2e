use crate::err;
use rusqlite::Connection;

type Result<T> = std::result::Result<T, String>;

pub(crate) fn run(db: &Connection) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO spaces(id,kind,name,org) VALUES('today','today','Today','')",
        [],
    )
    .map_err(err)?;
    unify_today_spaces(db)?;
    db.execute(
        "UPDATE spaces SET name=?1 WHERE id='overlay' AND kind='overlay' AND name<>?1",
        [super::model::OVERLAY_NAME],
    )
    .map_err(err)?;
    db.execute(
        "DELETE FROM restart_resumes WHERE created_at < unixepoch()-30*86400",
        [],
    )
    .map_err(err)?;
    crate::onboarding::profiles::ensure_defaults(db)?;
    let retention = crate::organizations::run_records::pending_retention(db)?;
    crate::organizations::run_records::prune_due(db, retention)?;
    crate::jobs::start(db)?;
    crate::inbox::model::watches::migrate(db)?;
    crate::remote::preference::start(db)
}

fn unify_today_spaces(db: &Connection) -> Result<()> {
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let needed: bool = tx.query_row(
        "SELECT EXISTS(SELECT id FROM spaces WHERE kind='today' AND id LIKE 'today:%' AND org IS NOT NULL)
             OR EXISTS(SELECT 1 FROM routines WHERE org IS NOT NULL AND json_extract(definition,'$.spaceId') LIKE 'today:%')",
        [], |row| row.get(0),
    ).map_err(err)?;
    if !needed {
        return Ok(());
    }
    tx.execute("UPDATE threads SET space_id='today' WHERE space_id IN (SELECT id FROM spaces WHERE kind='today' AND id LIKE 'today:%' AND org IS NOT NULL)", []).map_err(err)?;
    tx.execute("UPDATE memories SET space_id='today' WHERE org IS NOT NULL AND space_id IN (SELECT id FROM spaces WHERE kind='today' AND id LIKE 'today:%' AND org IS NOT NULL)", []).map_err(err)?;
    tx.execute("UPDATE memory_proposals SET space_id='today' WHERE space_id IN (SELECT id FROM spaces WHERE kind='today' AND id LIKE 'today:%' AND org IS NOT NULL)", []).map_err(err)?;
    tx.execute("UPDATE tickets SET space_id='today' WHERE org IS NOT NULL AND space_id IN (SELECT id FROM spaces WHERE kind='today' AND id LIKE 'today:%' AND org IS NOT NULL)", []).map_err(err)?;
    tx.execute("UPDATE OR IGNORE run_lessons SET space_id='today' WHERE org IS NOT NULL AND space_id IN (SELECT id FROM spaces WHERE kind='today' AND id LIKE 'today:%' AND org IS NOT NULL)", []).map_err(err)?;
    tx.execute("DELETE FROM run_lessons WHERE org IS NOT NULL AND space_id IN (SELECT id FROM spaces WHERE kind='today' AND id LIKE 'today:%' AND org IS NOT NULL)", []).map_err(err)?;
    tx.execute("UPDATE prompt_observations SET space_id='today' WHERE org IS NOT NULL AND space_id IN (SELECT id FROM spaces WHERE kind='today' AND id LIKE 'today:%' AND org IS NOT NULL)", []).map_err(err)?;
    tx.execute("UPDATE OR IGNORE improvement_proposals SET space_id='today' WHERE org IS NOT NULL AND space_id IN (SELECT id FROM spaces WHERE kind='today' AND id LIKE 'today:%' AND org IS NOT NULL)", []).map_err(err)?;
    tx.execute("DELETE FROM improvement_proposals WHERE org IS NOT NULL AND space_id IN (SELECT id FROM spaces WHERE kind='today' AND id LIKE 'today:%' AND org IS NOT NULL)", []).map_err(err)?;
    tx.execute("DELETE FROM weekly_memory_candidates WHERE org_scope IS NOT NULL AND project_id IN (SELECT id FROM spaces WHERE kind='today' AND id LIKE 'today:%' AND org IS NOT NULL)", []).map_err(err)?;
    tx.execute(
        "UPDATE proposal_data SET spaces=(
          SELECT json_group_array(CASE WHEN value LIKE 'today:%' THEN 'today' ELSE value END)
          FROM json_each(proposal_data.spaces))
        WHERE org IS NOT NULL AND instr(spaces,'today:')>0 AND json_valid(spaces)
          AND EXISTS(SELECT 1 FROM json_each(proposal_data.spaces) WHERE value LIKE 'today:%')",
        [],
    )
    .map_err(err)?;
    tx.execute("UPDATE routines SET definition=json_set(definition,'$.spaceId','today') WHERE org IS NOT NULL AND json_extract(definition,'$.spaceId') LIKE 'today:%'", []).map_err(err)?;
    tx.execute(
        "DELETE FROM spaces WHERE kind='today' AND id LIKE 'today:%' AND org IS NOT NULL",
        [],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
}

#[test]
fn updates_the_existing_overlay_display_name() {
    let (_dir, mut db) = crate::test_support::profile_database();
    let session = crate::test_support::conversation(&mut db, "overlay", "Previous request");
    db.execute("UPDATE spaces SET name='Overlay' WHERE id='overlay'", [])
        .unwrap();

    run(&db).unwrap();

    let space: (String, String, String) = db
        .query_row(
            "SELECT s.id,s.kind,s.name FROM spaces s JOIN threads t ON t.space_id=s.id WHERE t.id=?",
            [&session],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        space,
        ("overlay".into(), "overlay".into(), "Tii Overlay".into())
    );
}

#[test]
fn merges_legacy_today_data_once() {
    let (_dir, db) = crate::test_support::profile_database();
    db.execute_batch(r#"
        INSERT OR IGNORE INTO spaces(id,kind,name,org) VALUES('today','today','Today',''); INSERT INTO spaces(id,kind,name,org) VALUES('today:personal','today','Today','personal'),('today:o','today','Today','o');
        INSERT INTO threads(id,space_id,title) VALUES('a','today:personal','A'),('b','today:o','B');
        INSERT INTO messages(id,thread_id,role,body) VALUES(77,'b','user','Hi');
    "#).unwrap();
    let tx = rusqlite::Transaction::new_unchecked(&db, rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    super::model::decisions::open(
        &tx,
        super::model::decisions::Opening::Card,
        ["d", "b", "src", "root", "note", "Save", "[]", "{}"],
    )
    .unwrap();
    tx.commit().unwrap();
    db.execute_batch(r#"
        INSERT INTO memory_proposals(decision_id,space_id,category,body) VALUES('d','today:o','note','pending');
        INSERT INTO memories(space_id,category,body,org) VALUES('today:o','note','memo','o');
        INSERT INTO tickets(ticket,thread_id,org,space_id,is_project,kind,payload,card,expires,created_at) VALUES('k','b','o','today:o',0,'save','{}','{}',1,0);
        INSERT INTO run_lessons(org,space_id,key,method,state,detail,duration_secs,updated_at) VALUES('o','today:o','k','method','completed','',1,0);
        INSERT INTO prompt_observations(message_id,org,space_id,pattern,correction) VALUES(77,'o','today:o','p',1);
        INSERT INTO improvement_proposals(org,space_id,pattern,target,patch,reason) VALUES('o','today','p','t','keep',''),('o','today:o','p','t','duplicate',''),('o','today:o','q','t','move','');
        INSERT INTO weekly_memory_candidates(org_scope,project_id,scope_kind,kind,pattern,example,promoted_from_ids) VALUES('o','today:o','org','note','p','e','[]');
        INSERT INTO today_proposals(id,org,title,state) VALUES(77,'o','Example','pending');
        INSERT INTO proposal_data(proposal_id,org,kind,fingerprint,spaces,action_names) VALUES(77,'o','k','f','["today:o","p","today:personal"]','[]');
        INSERT INTO routines(id,org,definition,enabled) VALUES('r','o','{"spaceId":"today:o","name":"Brief"}',0);
    "#).unwrap();
    for _ in 0..2 {
        run(&db).unwrap();
        let valid: bool = db.query_row("SELECT
            (SELECT count(*) FROM threads WHERE space_id='today' AND id IN ('a','b'))=2
            AND EXISTS(SELECT 1 FROM memories WHERE org='o' AND space_id='today')
            AND EXISTS(SELECT 1 FROM memory_proposals WHERE decision_id='d' AND space_id='today')
            AND EXISTS(SELECT 1 FROM tickets WHERE org='o' AND space_id='today')
            AND EXISTS(SELECT 1 FROM run_lessons WHERE org='o' AND space_id='today')
            AND EXISTS(SELECT 1 FROM prompt_observations WHERE org='o' AND space_id='today')
            AND (SELECT count(*) FROM improvement_proposals WHERE org='o' AND space_id='today' AND patch IN ('keep','move'))=2
            AND NOT EXISTS(SELECT 1 FROM weekly_memory_candidates WHERE org_scope='o')
            AND EXISTS(SELECT 1 FROM proposal_data WHERE org='o' AND spaces='[\"today\",\"p\",\"today\"]')
            AND EXISTS(SELECT 1 FROM routines WHERE org='o' AND json_extract(definition,'$.spaceId')='today')
            AND NOT EXISTS(SELECT 1 FROM spaces WHERE org IS NOT NULL AND id LIKE 'today:%')",[],|r|r.get(0)).unwrap();
        assert!(valid);
        assert_eq!(
            db.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
    }
}
