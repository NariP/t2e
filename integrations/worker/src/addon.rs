use super::{error, text, validate_id, Result};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Bind {
        addon: String,
        revision: u64,
        topic: String,
        prefix: String,
    },
    Disable {
        addon: String,
    },
    Event {
        addon: String,
        id: String,
        topic: String,
        text: String,
    },
}
pub(super) fn prepare(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS event_addons(org TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,topic TEXT NOT NULL,prefix TEXT NOT NULL,enabled INTEGER NOT NULL,PRIMARY KEY(org,id)); CREATE TABLE IF NOT EXISTS addon_events(org TEXT NOT NULL,addon TEXT NOT NULL,id TEXT NOT NULL,topic TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(org,addon,id));").map_err(error)
}
pub(super) fn list(db: &Connection, org: &str) -> Result<Vec<Value>> {
    let mut st = db
        .prepare("SELECT id,revision,topic,enabled FROM event_addons WHERE org=? ORDER BY id")
        .map_err(error)?;
    let rows=st.query_map([org],|r|Ok(json!({"id":r.get::<_,String>(0)?,"revision":r.get::<_,i64>(1)?,"topic":r.get::<_,String>(2)?,"enabled":r.get::<_,bool>(3)?}))).map_err(error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)
}
pub(super) fn run(tx: &Transaction, org: &str, now: i64, action: Action) -> Result<Value> {
    match action {
        Action::Bind {
            addon,
            revision,
            topic,
            prefix,
        } => {
            validate_id(&addon)?;
            validate_id(&topic)?;
            if revision == 0
                || revision > i64::MAX as u64
                || prefix.len() > 128
                || prefix.chars().any(char::is_control)
            {
                return Err("Invalid event add-on revision or label".into());
            }
            let applied=tx.execute("INSERT INTO event_addons VALUES(?,?,?,?,?,1) ON CONFLICT(org,id) DO UPDATE SET revision=excluded.revision,topic=excluded.topic,prefix=excluded.prefix,enabled=1 WHERE excluded.revision>event_addons.revision OR (excluded.revision=event_addons.revision AND excluded.topic=event_addons.topic AND excluded.prefix=event_addons.prefix)",params![org,addon,revision as i64,topic,prefix]).map_err(error)?;
            if applied != 1 {
                return Err("The installed add-on revision changed".into());
            }
            Ok(json!({"enabled":true}))
        }
        Action::Disable { addon } => {
            validate_id(&addon)?;
            tx.execute(
                "UPDATE event_addons SET enabled=0 WHERE org=? AND id=?",
                params![org, addon],
            )
            .map_err(error)?;
            Ok(json!({"enabled":false}))
        }
        Action::Event {
            addon,
            id,
            topic,
            text: body,
        } => {
            validate_id(&addon)?;
            validate_id(&id)?;
            validate_id(&topic)?;
            text(&body)?;
            let prefix:String=tx.query_row("SELECT prefix FROM event_addons WHERE org=? AND id=? AND topic=? AND enabled=1",params![org,addon,topic],|row|row.get(0)).optional().map_err(error)?.ok_or("The add-on is inactive or the event does not match")?;
            let created = tx
                .execute(
                    "INSERT OR IGNORE INTO addon_events VALUES(?,?,?,?,?)",
                    params![org, addon, id, topic, body],
                )
                .map_err(error)?;
            if created == 0 {
                let same:bool=tx.query_row("SELECT topic=?4 AND body=?5 FROM addon_events WHERE org=?1 AND addon=?2 AND id=?3",params![org,addon,id,topic,body],|r|r.get(0)).map_err(error)?;
                if !same {
                    return Err("Event ID conflict".into());
                }
            } else {
                tx.execute("INSERT INTO records(org,source,id,occurrence,at,ok,body) VALUES(?,'addon',?,?,?,1,?)",params![org,addon,id,now,format!("{prefix}{body}")]).map_err(error)?;
            }
            Ok(json!({"received":true,"replayed":created==0}))
        }
    }
}
