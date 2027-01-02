use super::Result;
use crate::err;
use rusqlite::{Connection, OptionalExtension};

pub(crate) const ADDON_DRAFTS: &str = "CREATE TABLE IF NOT EXISTS addon_drafts(id TEXT PRIMARY KEY,thread TEXT NOT NULL,org TEXT NOT NULL,project TEXT,bundle TEXT NOT NULL,base TEXT,base_revision INTEGER,base_name TEXT,state TEXT NOT NULL DEFAULT 'draft',artifact TEXT,created INTEGER NOT NULL DEFAULT(unixepoch()))";

pub(crate) const CONNECTOR_DRAFTS: &str = "CREATE TABLE IF NOT EXISTS connector_draft_targets(draft TEXT PRIMARY KEY,connector TEXT NOT NULL,revision INTEGER NOT NULL);CREATE TABLE IF NOT EXISTS connector_drafts(id TEXT PRIMARY KEY,thread TEXT NOT NULL,org TEXT NOT NULL,project TEXT,bundle TEXT NOT NULL,template TEXT,region TEXT,hint TEXT,state TEXT NOT NULL DEFAULT 'draft',artifact TEXT,created INTEGER NOT NULL DEFAULT(unixepoch()))";

pub(crate) const CHAT_PREVIEWS: &str = "CREATE TABLE IF NOT EXISTS chat_previews(id TEXT PRIMARY KEY,org TEXT NOT NULL,project TEXT,source TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,bytes INTEGER NOT NULL DEFAULT 0,content TEXT,url TEXT,expires INTEGER,created INTEGER NOT NULL DEFAULT(unixepoch()));";

pub(crate) const SCRIPTS: &str = "CREATE TABLE IF NOT EXISTS scripts(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))),org TEXT NOT NULL,scope TEXT NOT NULL,name TEXT NOT NULL,description TEXT NOT NULL,inputs TEXT NOT NULL,steps TEXT NOT NULL,version INTEGER NOT NULL,runs INTEGER NOT NULL DEFAULT 0,failures INTEGER NOT NULL DEFAULT 0,avg_ms INTEGER NOT NULL DEFAULT 0,last_at INTEGER,UNIQUE(org,scope,name))";

pub(crate) const REPORT_SUMMARIES: &str = "CREATE TABLE IF NOT EXISTS bot_report_summaries(message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,bot TEXT NOT NULL,name TEXT NOT NULL,language TEXT NOT NULL,packet TEXT NOT NULL,tries INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL DEFAULT 'pending')";

pub(crate) const WORKTREE_LOCKS: &str = "CREATE TABLE IF NOT EXISTS worktree_locks(
    ticket INTEGER PRIMARY KEY,process TEXT NOT NULL,root BLOB NOT NULL,owner_thread TEXT NOT NULL,
    command TEXT NOT NULL,acquired_at INTEGER);
    CREATE INDEX IF NOT EXISTS worktree_queue ON worktree_locks(process,root,ticket)";

pub(crate) fn remote(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS remote_codes(digest TEXT PRIMARY KEY,org TEXT NOT NULL,writable INTEGER NOT NULL,expires INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS remote_devices(id TEXT PRIMARY KEY,digest TEXT NOT NULL UNIQUE,name TEXT NOT NULL,org TEXT NOT NULL,writable INTEGER NOT NULL,expires INTEGER NOT NULL);").map_err(err)?;
    let migrated: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('remote_codes') WHERE name='attempts')",
            [],
            |row| row.get(0),
        )
        .map_err(err)?;
    if !migrated {
        db.execute(
            "ALTER TABLE remote_codes ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0",
            [],
        )
        .map_err(err)?;
    }
    Ok(())
}

pub(crate) fn client_requests(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS client_requests(id TEXT PRIMARY KEY, org TEXT NOT NULL, device TEXT NOT NULL, thread TEXT, prompt TEXT NOT NULL, state TEXT NOT NULL, response TEXT, expires INTEGER NOT NULL);
       CREATE INDEX IF NOT EXISTS client_request_device ON client_requests(device,expires);
       CREATE INDEX IF NOT EXISTS client_request_org ON client_requests(org,expires);
       CREATE TRIGGER IF NOT EXISTS forget_client_requests AFTER DELETE ON remote_devices BEGIN DELETE FROM client_requests WHERE device=OLD.id; END;").map_err(err)
}

pub(crate) fn remote_preference(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS remote_preference(id INTEGER PRIMARY KEY CHECK(id=1),restore INTEGER NOT NULL,error TEXT,local_port INTEGER,external_port INTEGER)").map_err(err)?;
    for column in ["local_port", "external_port"] {
        let present = db
            .query_row(
                "SELECT 1 FROM pragma_table_info('remote_preference') WHERE name=?",
                [column],
                |_| Ok(()),
            )
            .optional()
            .map_err(err)?
            .is_some();
        if !present {
            db.execute_batch(&format!(
                "ALTER TABLE remote_preference ADD COLUMN {column} INTEGER"
            ))
            .map_err(err)?;
        }
    }
    Ok(())
}

pub(crate) fn creative(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS creative_seen(job TEXT PRIMARY KEY,state TEXT NOT NULL); CREATE TABLE IF NOT EXISTS creative_jobs(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,org TEXT NOT NULL,input TEXT NOT NULL,state TEXT NOT NULL,due INTEGER NOT NULL,created INTEGER NOT NULL,remote TEXT NOT NULL DEFAULT '',outputs TEXT NOT NULL DEFAULT '[]',error TEXT NOT NULL DEFAULT '',attempts INTEGER NOT NULL DEFAULT 0); CREATE INDEX IF NOT EXISTS creative_jobs_due ON creative_jobs(state,due); CREATE TABLE IF NOT EXISTS creative_outputs(job TEXT NOT NULL,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,digest TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(job,digest,name));
    CREATE TRIGGER IF NOT EXISTS creative_receipt AFTER UPDATE OF state ON creative_jobs
    WHEN new.state<>old.state AND new.state IN ('done','failed','uncertain','blocked')
    AND EXISTS(SELECT 1 FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=new.thread AND s.org=new.org)
    BEGIN
        INSERT INTO async_results(thread,kind,target,summary)
        VALUES(new.thread,'generation',new.id,'Generation '||new.state||': '||substr(CASE WHEN new.state='done' THEN
            coalesce((SELECT group_concat(name,', ') FROM creative_outputs WHERE job=new.id),new.outputs)
            ELSE new.error END,1,2000))
        ON CONFLICT(thread,kind,target) DO UPDATE SET summary=excluded.summary;
        INSERT INTO messages(thread,role,body) SELECT new.thread,'system','Generation '||new.state||': '||new.error WHERE new.state<>'done';
    END;").map_err(err)
}

pub(crate) const BALANCE_SOURCES: &str = "CREATE TABLE IF NOT EXISTS balance_sources(org TEXT NOT NULL,service TEXT NOT NULL,config TEXT NOT NULL,PRIMARY KEY(org,service),FOREIGN KEY(org,service) REFERENCES today_balances(org,service) ON DELETE CASCADE);";
pub(crate) const STORAGE_REVIEWS: &str = "CREATE TABLE IF NOT EXISTS storage_reviews(ticket TEXT PRIMARY KEY,thread TEXT NOT NULL,selected TEXT NOT NULL,items TEXT NOT NULL,expires INTEGER NOT NULL)";
pub(crate) const RENDERER_RECORDS: &str = "CREATE TABLE IF NOT EXISTS renderer_records(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS renderer_journal(entry INTEGER PRIMARY KEY REFERENCES journal(id) ON DELETE CASCADE,public_id TEXT UNIQUE NOT NULL,metadata TEXT NOT NULL);";
pub(crate) const DISABLED_WORKERS: &str = "CREATE TABLE IF NOT EXISTS disabled_workers(id TEXT PRIMARY KEY REFERENCES worker_hosts(id) ON DELETE CASCADE);";
pub(crate) const WEEKLY_CANDIDATES: &str = "CREATE TABLE IF NOT EXISTS weekly_memory_candidates(
        org_scope TEXT NOT NULL,project TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        scope_kind TEXT NOT NULL,kind TEXT NOT NULL,pattern TEXT NOT NULL,example TEXT NOT NULL,
        promoted_from_ids TEXT NOT NULL,PRIMARY KEY(org_scope,project,scope_kind,kind,pattern))";
pub(crate) const DEPLOYMENT_CACHE: &str =
    "CREATE TABLE IF NOT EXISTS deployment_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL)";

fn worker_hosts(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS worker_hosts(id TEXT PRIMARY KEY,org TEXT NOT NULL,name TEXT NOT NULL,alias TEXT NOT NULL,capabilities TEXT NOT NULL,UNIQUE(org,alias))").map_err(err)?;
    let columns = db
        .prepare("PRAGMA table_info(worker_hosts)")
        .map_err(err)?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    for column in ["connector_id", "account_id"] {
        if !columns.iter().any(|name| name == column) {
            db.execute(
                &format!("ALTER TABLE worker_hosts ADD COLUMN {column} TEXT"),
                [],
            )
            .map_err(err)?;
        }
    }
    db.execute_batch(DISABLED_WORKERS).map_err(err)
}

pub(crate) fn setup(db: &Connection) -> Result<()> {
    for schema in [
        ADDON_DRAFTS,
        CONNECTOR_DRAFTS,
        CHAT_PREVIEWS,
        SCRIPTS,
        REPORT_SUMMARIES,
        WORKTREE_LOCKS,
        BALANCE_SOURCES,
        STORAGE_REVIEWS,
        RENDERER_RECORDS,
        WEEKLY_CANDIDATES,
        DEPLOYMENT_CACHE,
    ] {
        db.execute_batch(schema).map_err(err)?;
    }
    remote(db)?;
    client_requests(db)?;
    remote_preference(db)?;
    creative(db)?;
    worker_hosts(db)
}
