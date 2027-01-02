use super::Result;
use crate::err as error;
use rusqlite::{Connection, Transaction, TransactionBehavior};

pub(crate) const ANALYSIS: &str = "
CREATE TABLE IF NOT EXISTS inbox_analysis(
 notice INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
 due INTEGER NOT NULL DEFAULT 0, result TEXT);
CREATE INDEX IF NOT EXISTS inbox_analysis_pending ON inbox_analysis(due) WHERE result IS NULL AND attempts<3;";

pub(crate) const WATCHES: &str = "CREATE TABLE IF NOT EXISTS inbox_watches(
 id INTEGER PRIMARY KEY,bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,source TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,
 sender TEXT NOT NULL,subject TEXT NOT NULL,priority INTEGER NOT NULL,since INTEGER NOT NULL,UNIQUE(bot,source,sender,subject));
 CREATE TABLE IF NOT EXISTS inbox_watch_sync(bot TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS inbox_watch_claims(bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,notice INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,token TEXT NOT NULL,due INTEGER NOT NULL,attempts INTEGER NOT NULL,PRIMARY KEY(bot,notice));
 CREATE TABLE IF NOT EXISTS inbox_alert_messages(message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS inbox_handoffs(
 bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,notice INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
 thread TEXT REFERENCES threads(id) ON DELETE SET NULL,PRIMARY KEY(bot,notice));";

pub(crate) fn calendar(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS inbox_calendar_snapshot(
            notice INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE,
            day TEXT NOT NULL,
            starts INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS inbox_calendar_runs(
            source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE,
            day TEXT NOT NULL,
            ok INTEGER NOT NULL
        );",
    )?;
    let has_start = |db: &Connection| -> rusqlite::Result<bool> {
        db.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('inbox_calendar_snapshot') WHERE name='starts')",[],|r|r.get(0))
    };
    if !has_start(db)? {
        let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate)?;
        if !has_start(&tx)? {
            tx.execute_batch(
                "ALTER TABLE inbox_calendar_snapshot ADD COLUMN starts INTEGER NOT NULL DEFAULT 0",
            )?;
        }
        tx.commit()?;
    }
    Ok(())
}

pub(crate) fn setup(db: &Connection) -> Result<()> {
    calendar(db).map_err(error)?;
    db.execute_batch(WATCHES).map_err(error)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS inbox_sources(id TEXT PRIMARY KEY,org TEXT NOT NULL,name TEXT NOT NULL,config TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS inbox_sources_by_org ON inbox_sources(org,id);
 CREATE TABLE IF NOT EXISTS inbox_partial(source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS notices(id INTEGER PRIMARY KEY,source TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,external TEXT NOT NULL,sender TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,place TEXT NOT NULL,reply_target TEXT NOT NULL,attention INTEGER NOT NULL,important INTEGER NOT NULL,unread INTEGER NOT NULL DEFAULT 1,level INTEGER,reacted INTEGER,todo INTEGER REFERENCES journal(id) ON DELETE SET NULL,UNIQUE(source,external));
 CREATE TABLE IF NOT EXISTS inbox_todo_sources(
    todo INTEGER PRIMARY KEY REFERENCES journal(id) ON DELETE CASCADE,
    source_ref TEXT NOT NULL,place TEXT NOT NULL,sender TEXT NOT NULL,at INTEGER);
 CREATE TABLE IF NOT EXISTS inbox_archived(notice INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS inbox_paused(source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE);
 CREATE INDEX IF NOT EXISTS inbox_feedback ON notices(source,place,sender,reacted);
 CREATE TABLE IF NOT EXISTS inbox_rules(id INTEGER PRIMARY KEY,org TEXT NOT NULL,field TEXT NOT NULL,term TEXT NOT NULL,label TEXT NOT NULL,UNIQUE(org,field,term));
 CREATE TABLE IF NOT EXISTS inbox_error_members(source TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,peer TEXT NOT NULL,message INTEGER NOT NULL,group_id TEXT NOT NULL,PRIMARY KEY(source,peer,message));
 CREATE INDEX IF NOT EXISTS inbox_errors_group ON inbox_error_members(source,group_id);
 CREATE TABLE IF NOT EXISTS inbox_background(org TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS inbox_poll(source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE,attempted INTEGER NOT NULL,next_attempt INTEGER NOT NULL,failures INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS inbox_replies(ticket TEXT PRIMARY KEY,notice INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,body TEXT NOT NULL,phase TEXT NOT NULL,source_config TEXT NOT NULL,reviewed_target TEXT NOT NULL,UNIQUE(notice,body));").map_err(error)?;
    db.execute_batch(ANALYSIS).map_err(error)?;
    for (column, kind) in [("at", "INTEGER"), ("url", "TEXT")] {
        let present: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info('notices') WHERE name=?)",
                [column],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !present {
            match db.execute_batch(&format!("ALTER TABLE notices ADD COLUMN {column} {kind}")) {
                Err(e) if !e.to_string().contains("duplicate column") => return Err(error(e)),
                _ => (),
            }
        }
    }
    Ok(())
}
