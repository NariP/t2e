pub mod account;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

pub mod addon;
pub mod compose;
pub mod storage;

type Result<T> = std::result::Result<T, String>;
fn error(e: impl ToString) -> String {
    e.to_string()
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Operation {
    Record { text: String },
    GithubAccount,
    BrowserSite { profile: String },
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum When {
    Once,
    Routine { at: i64, every_seconds: i64 },
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Input {
    Addon {
        organization: String,
        request: addon::Action,
    },
    ComposePreview {
        organization: String,
        recipe: String,
    },
    ComposeCommit {
        organization: String,
        recipe: String,
        ticket: String,
    },
    ComposeStatus {
        organization: String,
        recipe: String,
    },
    ComposeRecipes {
        organization: String,
    },
    Describe {
        organization: String,
    },
    State {
        organization: String,
    },
    Submit {
        organization: String,
        id: String,
        operation: Operation,
        when: When,
    },
    Cancel {
        organization: String,
        id: String,
    },
    Enable {
        organization: String,
        id: String,
    },
    Disable {
        organization: String,
        id: String,
    },
    Event {
        organization: String,
        subscription: String,
        id: String,
        text: String,
    },
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Capabilities {
    pub journal: bool,
    pub browser: bool,
    pub github: bool,
}
pub trait Service {
    fn compose(
        &self,
        _organization: &str,
        _recipe: &str,
        _revision: Option<&str>,
    ) -> Result<Value> {
        Err("Compose deployment requires a registered server recipe".into())
    }
    fn capabilities(&self, organization: &str) -> Capabilities;
    fn github(&self, organization: &str) -> Result<String>;
    fn browser(&self, organization: &str, profile: &str) -> Result<String>;
}
pub fn validate_id(value: &str) -> Result<()> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|v| v.is_ascii_alphanumeric() || matches!(v, b'.' | b'_' | b'-'))
    {
        return Err("Invalid worker identifier".into());
    }
    Ok(())
}
fn text(value: &str) -> Result<()> {
    if value.trim().is_empty() || value.len() > 16384 {
        return Err("Provide a record of at most 16 KiB".into());
    }
    Ok(())
}
impl Operation {
    fn permitted(&self, c: &Capabilities) -> Result<()> {
        match self {
            Self::Record { text: value } if c.journal => text(value),
            Self::GithubAccount if c.github => Ok(()),
            Self::GithubAccount => Err("Connect a GitHub account on this worker".into()),
            Self::BrowserSite { profile }
                if c.browser
                    && !profile.trim().is_empty()
                    && profile.len() <= 128
                    && !profile.chars().any(char::is_control) =>
            {
                Ok(())
            }
            _ => Err("The selected worker cannot access the requested capability".into()),
        }
    }
}
pub fn open(dir: &Path) -> Result<Connection> {
    std::fs::create_dir_all(dir).map_err(error)?;
    let db = storage::connect(&dir.join("worker.sqlite3"), false)?;
    storage::upgrade_to_v1(&db, |tx| {
        tx.execute_batch("      CREATE TABLE IF NOT EXISTS work(org TEXT NOT NULL,id TEXT NOT NULL,definition TEXT NOT NULL,op TEXT NOT NULL,due INTEGER,interval INTEGER NOT NULL,lease INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(org,id));
      CREATE INDEX IF NOT EXISTS due_work ON work(due) WHERE due IS NOT NULL;
      CREATE TABLE IF NOT EXISTS subscriptions(org TEXT NOT NULL,id TEXT NOT NULL,enabled INTEGER NOT NULL,PRIMARY KEY(org,id));
      CREATE TABLE IF NOT EXISTS records(seq INTEGER PRIMARY KEY,org TEXT NOT NULL,source TEXT NOT NULL,id TEXT NOT NULL,occurrence TEXT NOT NULL,at INTEGER NOT NULL,ok INTEGER NOT NULL,body TEXT NOT NULL,UNIQUE(org,source,id,occurrence));
      CREATE INDEX IF NOT EXISTS org_records ON records(org,seq DESC);").map_err(error)?;
        addon::prepare(tx)?;
        compose::prepare(tx)
    })?;
    storage::enable_wal(&db)?;
    Ok(db)
}

pub fn read_workspace(dir: &Path) -> Result<Connection> {
    let db = storage::connect(&dir.join("worker.sqlite3"), true)?;
    storage::configure_reader(&db)?;
    Ok(db)
}
impl Input {
    pub fn organization(&self) -> &str {
        match self {
            Self::Addon { organization, .. }
            | Self::ComposePreview { organization, .. }
            | Self::ComposeCommit { organization, .. }
            | Self::ComposeStatus { organization, .. }
            | Self::ComposeRecipes { organization }
            | Self::Describe { organization }
            | Self::State { organization }
            | Self::Submit { organization, .. }
            | Self::Cancel { organization, .. }
            | Self::Enable { organization, .. }
            | Self::Disable { organization, .. }
            | Self::Event { organization, .. } => organization,
        }
    }
}
pub fn command(
    db: &mut Connection,
    service: &dyn Service,
    now: i64,
    input: Input,
) -> Result<Value> {
    let organization = input.organization().to_owned();
    validate_id(&organization)?;
    match &input {
        Input::ComposePreview { recipe, .. } => {
            return compose::preview(db, service, now, &organization, recipe)
        }
        Input::ComposeCommit { recipe, ticket, .. } => {
            return compose::commit(db, now, &organization, recipe, ticket)
        }
        Input::ComposeStatus { recipe, .. } => return compose::latest(db, &organization, recipe),
        Input::ComposeRecipes { .. } => return compose::list(db, &organization),
        _ => (),
    }
    let caps = service.capabilities(&organization);
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let output = match input {
        Input::Addon { request, .. } => addon::run(&tx, &organization, now, request)?,
        Input::ComposePreview { .. }
        | Input::ComposeCommit { .. }
        | Input::ComposeStatus { .. }
        | Input::ComposeRecipes { .. } => unreachable!(),
        Input::Describe { .. } => json!({"version":1,"capabilities":caps}),
        Input::State { .. } => {
            let mut st=tx.prepare("SELECT source,id,at,ok,body FROM records WHERE org=? ORDER BY seq DESC LIMIT 100").map_err(error)?;
            let results=st.query_map([&organization],|r|Ok(json!({"source":r.get::<_,String>(0)?,"id":r.get::<_,String>(1)?,"at":r.get::<_,i64>(2)?,"ok":r.get::<_,bool>(3)?,"value":r.get::<_,String>(4)?}))).map_err(error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?;
            let mut tasks=tx.prepare("SELECT id,due,interval FROM work WHERE org=? AND due IS NOT NULL ORDER BY due LIMIT 100").map_err(error)?;
            let jobs=tasks.query_map([&organization],|r|Ok(json!({"id":r.get::<_,String>(0)?,"due":r.get::<_,i64>(1)?,"interval":r.get::<_,i64>(2)?}))).map_err(error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?;
            let mut subs = tx
                .prepare(
                    "SELECT id FROM subscriptions WHERE org=? AND enabled=1 ORDER BY id LIMIT 100",
                )
                .map_err(error)?;
            let subscriptions = subs
                .query_map([&organization], |r| r.get::<_, String>(0))
                .map_err(error)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(error)?;
            json!({"capabilities":caps,"results":results,"jobs":jobs,"subscriptions":subscriptions,"addons":addon::list(&tx,&organization)?})
        }
        Input::Submit {
            id,
            operation,
            when,
            ..
        } => {
            validate_id(&id)?;
            let definition = serde_json::to_string(&(&operation, &when)).map_err(error)?;
            let existing: Option<String> = tx
                .query_row(
                    "SELECT definition FROM work WHERE org=? AND id=?",
                    params![organization, id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(error)?;
            if let Some(old) = existing {
                if old != definition {
                    return Err("Request ID already has a different operation".into());
                }
            } else {
                operation.permitted(&caps)?;
                let (due, interval) = match when {
                    When::Once => (now, 0),
                    When::Routine { at, every_seconds }
                        if at >= 0 && (60..=31_536_000).contains(&every_seconds) =>
                    {
                        (at, every_seconds)
                    }
                    _ => {
                        return Err(
                            "Choose a routine interval between one minute and one year".into()
                        )
                    }
                };
                tx.execute(
                    "INSERT INTO work(org,id,definition,op,due,interval) VALUES(?,?,?,?,?,?)",
                    params![
                        organization,
                        id,
                        definition,
                        serde_json::to_string(&operation).map_err(error)?,
                        due,
                        interval
                    ],
                )
                .map_err(error)?;
            }
            json!({"id":id})
        }
        Input::Cancel { id, .. } => {
            validate_id(&id)?;
            tx.execute(
                "UPDATE work SET due=NULL,lease=0 WHERE org=? AND id=?",
                params![organization, id],
            )
            .map_err(error)?;
            json!({"cancelled":true})
        }
        Input::Enable { id, .. } => {
            validate_id(&id)?;
            if !caps.journal {
                return Err("Worker does not support journal events".into());
            }
            tx.execute("INSERT INTO subscriptions VALUES(?,?,1) ON CONFLICT(org,id) DO UPDATE SET enabled=1",params![organization,id]).map_err(error)?;
            json!({"enabled":true})
        }
        Input::Disable { id, .. } => {
            validate_id(&id)?;
            tx.execute(
                "UPDATE subscriptions SET enabled=0 WHERE org=? AND id=?",
                params![organization, id],
            )
            .map_err(error)?;
            json!({"enabled":false})
        }
        Input::Event {
            subscription,
            id,
            text: body,
            ..
        } => {
            validate_id(&subscription)?;
            validate_id(&id)?;
            text(&body)?;
            let enabled: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM subscriptions WHERE org=? AND id=? AND enabled=1)",
                    params![organization, subscription],
                    |r| r.get(0),
                )
                .map_err(error)?;
            if !enabled {
                return Err("Event subscription is disabled".into());
            }
            let prior:Option<String>=tx.query_row("SELECT body FROM records WHERE org=? AND source='event' AND id=? AND occurrence=?",params![organization,subscription,id],|r|r.get(0)).optional().map_err(error)?;
            if prior.as_ref().is_some_and(|text| text != &body) {
                return Err("Event ID conflict".into());
            }
            tx.execute("INSERT OR IGNORE INTO records(org,source,id,occurrence,at,ok,body) VALUES(?,'event',?,?,?,1,?)",params![organization,subscription,id,now,body]).map_err(error)?;
            json!({"received":true})
        }
    };
    tx.commit().map_err(error)?;
    Ok(output)
}
pub fn tick(db: &mut Connection, service: &dyn Service, now: i64) -> Result<usize> {
    let mut count = 0;
    for _ in 0..20 {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(error)?;
        let entry=tx.query_row("SELECT org,id,op,due,interval FROM work WHERE due<=?1 AND lease<=?1 ORDER BY due,rowid LIMIT 1",[now],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?,r.get::<_,i64>(4)?))).optional().map_err(error)?;
        let Some((org, id, op, due, interval)) = entry else {
            break;
        };
        let lease = now + 60;
        tx.execute(
            "UPDATE work SET lease=? WHERE org=? AND id=?",
            params![lease, org, id],
        )
        .map_err(error)?;
        tx.commit().map_err(error)?;
        let operation: Operation = serde_json::from_str(&op).map_err(error)?;
        let result =
            operation
                .permitted(&service.capabilities(&org))
                .and_then(|_| match operation {
                    Operation::Record { text } => Ok(text),
                    Operation::GithubAccount => service.github(&org),
                    Operation::BrowserSite { profile } => service.browser(&org, &profile),
                });
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(error)?;
        let next = (interval > 0).then(|| now + interval - (now - due) % interval);
        let changed = tx
            .execute(
                "UPDATE work SET lease=0,due=? WHERE org=? AND id=? AND due=? AND lease=?",
                params![next, org, id, due, lease],
            )
            .map_err(error)?;
        if changed != 0 {
            let ok = result.is_ok();
            let body = result.unwrap_or_else(|e| e);
            tx.execute("INSERT OR IGNORE INTO records(org,source,id,occurrence,at,ok,body) VALUES(?,'job',?,?,?,?,?)",params![org,id,due.to_string(),now,ok,body]).map_err(error)?;
            count += 1;
        }
        tx.commit().map_err(error)?;
    }
    Ok(count + compose::tick(db, service)?)
}
