use super::Result;
use crate::{err, workspace::model::table_exists};
use rusqlite::{params, Connection, TransactionBehavior};

pub(crate) fn runs(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS run_jobs(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,record TEXT NOT NULL,started INTEGER NOT NULL DEFAULT 0,short_count INTEGER NOT NULL DEFAULT 0,short_seconds INTEGER NOT NULL DEFAULT 0,subject TEXT,deadline INTEGER,result TEXT);
        CREATE TABLE IF NOT EXISTS run_origins(job TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,state TEXT NOT NULL,at INTEGER NOT NULL);
        CREATE TRIGGER IF NOT EXISTS run_first_state AFTER INSERT ON run_jobs BEGIN
        INSERT INTO run_origins(job,state,at) VALUES(NEW.id,json_extract(NEW.record,'$.state'),json_extract(NEW.record,'$.nextAt'));END;
        CREATE INDEX IF NOT EXISTS run_jobs_state ON run_jobs(json_extract(record,'$.state'),started);
        CREATE INDEX IF NOT EXISTS run_jobs_wait ON run_jobs(subject) WHERE subject IS NOT NULL;
        CREATE TABLE IF NOT EXISTS run_policy(id INTEGER PRIMARY KEY CHECK(id=1),stall INTEGER NOT NULL);
        DROP TABLE IF EXISTS interrupted_notices_ack;").map_err(err)?;
    waits(db)
}

pub(crate) fn waits(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS async_results(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,kind TEXT NOT NULL,target TEXT NOT NULL,summary TEXT NOT NULL DEFAULT '',handled INTEGER NOT NULL DEFAULT 0,followup INTEGER UNIQUE REFERENCES followups(id) ON DELETE SET NULL,lease INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(thread,kind,target));
        CREATE INDEX IF NOT EXISTS async_pending ON async_results(handled) WHERE handled=0;
        CREATE TABLE IF NOT EXISTS wait_resumes(job TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,options TEXT NOT NULL,followup INTEGER UNIQUE,lease INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS wait_roots(job TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,root TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS wait_group_items(job TEXT NOT NULL REFERENCES run_jobs(id) ON DELETE CASCADE,idx INTEGER NOT NULL,target TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',outcome TEXT,PRIMARY KEY(job,idx));",
    )
    .map_err(err)?;
    if table_exists(db, "followups")? {
        db.execute_batch(
            "CREATE TRIGGER IF NOT EXISTS wait_resumes_clear_deleted_followup AFTER DELETE ON followups
             BEGIN DELETE FROM wait_resumes WHERE followup=old.id; END;",
        )
        .map_err(err)?;
    }
    Ok(())
}

pub(crate) const SWARM_BOARDS: &str = "
CREATE TABLE IF NOT EXISTS swarm_boards(
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    repo_root TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS swarm_tasks(
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    claimed_by TEXT,
    lease_until INTEGER,
    summary TEXT,
    artifacts_json TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS swarm_messages(
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    mentions_json TEXT NOT NULL DEFAULT '[]',
    artifacts_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS swarm_message_acks(
    board_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    mention_handle TEXT NOT NULL,
    acked_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, message_id, mention_handle)
);
CREATE TABLE IF NOT EXISTS swarm_members(
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    handle TEXT NOT NULL,
    thread_id TEXT,
    role TEXT NOT NULL DEFAULT 'worker',
    bot_id TEXT,
    depth INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL DEFAULT 'idle',
    worktree_branch TEXT,
    worktree_path TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, handle)
);
";

pub(crate) fn ensure_column(
    db: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> Result<()> {
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
            params![table, column],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !exists {
        db.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
            [],
        )
        .map_err(err)?;
    }
    Ok(())
}

pub(crate) fn swarm_boards(db: &Connection) -> Result<()> {
    db.execute_batch(SWARM_BOARDS).map_err(err)?;
    for (col, def) in [
        ("project_id", "TEXT NOT NULL DEFAULT ''"),
        ("lead_thread", "TEXT NOT NULL DEFAULT ''"),
        ("lead_bot", "TEXT"),
        ("staging_branch", "TEXT"),
        ("staging_path", "TEXT"),
        ("state", "TEXT NOT NULL DEFAULT 'active'"),
        ("max_concurrent", "INTEGER NOT NULL DEFAULT 3"),
        ("max_depth", "INTEGER NOT NULL DEFAULT 2"),
        ("summary", "TEXT"),
        ("updated_at", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        ensure_column(db, "swarm_boards", col, def)?;
    }
    for (col, def) in [
        ("detail", "TEXT NOT NULL DEFAULT ''"),
        ("depends_on_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("branch", "TEXT"),
    ] {
        ensure_column(db, "swarm_tasks", col, def)?;
    }
    Ok(())
}

pub(crate) const USAGE_INSIGHTS: &str = "
    CREATE TABLE IF NOT EXISTS usage_details(
        provider TEXT NOT NULL,source TEXT NOT NULL,event TEXT NOT NULL,
        turn INTEGER NOT NULL,from_log INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL,output_tokens INTEGER NOT NULL,
        cache_read_tokens INTEGER NOT NULL,cache_write_tokens INTEGER NOT NULL,
        PRIMARY KEY(provider,source,event),
        FOREIGN KEY(provider,source,event) REFERENCES usage_events(provider,source,event) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS usage_signals(
        provider TEXT NOT NULL,session TEXT NOT NULL,at INTEGER NOT NULL,
        category TEXT NOT NULL,position INTEGER NOT NULL,from_app INTEGER NOT NULL,
        PRIMARY KEY(at,provider,session,category,position)
    );";

pub(crate) fn usage(connection: &mut Connection) -> Result<()> {
    let db = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS usage_events(provider TEXT NOT NULL,source TEXT NOT NULL,event TEXT NOT NULL,session TEXT NOT NULL,model TEXT NOT NULL,at INTEGER NOT NULL,tokens INTEGER NOT NULL,usd REAL,PRIMARY KEY(provider,source,event));CREATE INDEX IF NOT EXISTS usage_period ON usage_events(at);CREATE INDEX IF NOT EXISTS usage_session ON usage_events(provider,session,source);CREATE TABLE IF NOT EXISTS usage_limits(provider TEXT NOT NULL,profile_id TEXT NOT NULL DEFAULT '',bucket TEXT NOT NULL,used REAL NOT NULL,reset INTEGER NOT NULL,seen INTEGER NOT NULL,PRIMARY KEY(provider,profile_id,bucket));DROP TABLE IF EXISTS usage_files;CREATE TABLE IF NOT EXISTS usage_cursors(digest TEXT PRIMARY KEY,stamp TEXT NOT NULL,cursor TEXT NOT NULL);").map_err(err)?;
    let has_profile: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('usage_limits') WHERE name='profile_id')",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !has_profile {
        db.execute_batch(
            "ALTER TABLE usage_limits RENAME TO usage_limits_legacy;
             CREATE TABLE usage_limits(provider TEXT NOT NULL,profile_id TEXT NOT NULL DEFAULT '',bucket TEXT NOT NULL,used REAL NOT NULL,reset INTEGER NOT NULL,seen INTEGER NOT NULL,PRIMARY KEY(provider,profile_id,bucket));
             INSERT INTO usage_limits(provider,profile_id,bucket,used,reset,seen) SELECT provider,'',bucket,used,reset,seen FROM usage_limits_legacy;
             DROP TABLE usage_limits_legacy;",
        )
        .map_err(err)?;
    }
    db.execute_batch(USAGE_INSIGHTS).map_err(err)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS usage_log_meta(
        provider TEXT NOT NULL,source TEXT NOT NULL,event TEXT NOT NULL,
        profile TEXT NOT NULL,hour INTEGER NOT NULL,long_context INTEGER NOT NULL,
        PRIMARY KEY(provider,source,event),
        FOREIGN KEY(provider,source,event) REFERENCES usage_events(provider,source,event) ON DELETE CASCADE
    );").map_err(err)?;
    db.commit().map_err(err)?;
    Ok(())
}

pub(crate) fn routines(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS routines(id TEXT PRIMARY KEY,org TEXT NOT NULL,definition TEXT NOT NULL,enabled INTEGER NOT NULL,next_at INTEGER, parent TEXT REFERENCES routines(id) DEFERRABLE INITIALLY DEFERRED); CREATE INDEX IF NOT EXISTS routines_by_org ON routines(org); CREATE INDEX IF NOT EXISTS routines_due ON routines(next_at) WHERE enabled=1 AND next_at IS NOT NULL; CREATE INDEX IF NOT EXISTS routines_after ON routines(parent) WHERE parent IS NOT NULL; CREATE TABLE IF NOT EXISTS routine_runs(id TEXT PRIMARY KEY,routine TEXT NOT NULL REFERENCES routines(id),cause TEXT NOT NULL,due INTEGER NOT NULL,thread TEXT,status TEXT NOT NULL,detail TEXT,UNIQUE(routine,cause)); CREATE INDEX IF NOT EXISTS routine_pending ON routine_runs(status,due);").map_err(err)
}
