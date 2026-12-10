use super::{model, validate_connector, Result};
use crate::{artifacts, organizations::connector, profile::ProfileRoot};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;
pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS inquiry_candidates(notice INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE);CREATE TABLE IF NOT EXISTS inquiry_rules(addon TEXT NOT NULL,org TEXT NOT NULL,source TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,config TEXT NOT NULL,since INTEGER NOT NULL,PRIMARY KEY(addon,org),UNIQUE(org,source));CREATE TABLE IF NOT EXISTS inquiry_runs(addon TEXT NOT NULL,org TEXT NOT NULL,notice INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,state TEXT NOT NULL,detail TEXT NOT NULL,PRIMARY KEY(addon,org,notice));";
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Enable {
        organization: String,
        addon: String,
        source: String,
        lookup: String,
        account: String,
    },
    Disable {
        organization: String,
        addon: String,
    },
    Status {
        organization: String,
        addon: String,
    },
}
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn entry(root: &ProfileRoot, org: &str, id: &str) -> Result<Value> {
    artifacts::handle(
        &root.0,
        json!({"op":"get","id":id,"context":{"organization":org}}),
    )
}
fn definition(root: &ProfileRoot, org: &str, addon: &str) -> Result<Value> {
    let a = entry(root, org, addon)?;
    if !a["origin"].is_string() {
        return Err("Install the add-on before enabling an inbox automation.".into());
    }
    let m = &a["bundle"]["manifest"];
    let mut rules = m["scripts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str())
        .map(|path| &a["bundle"]["files"][path])
        .filter(|s| s["type"] == "inboxLookup");
    let script = rules.next().ok_or("This add-on has no inquiry handler.")?;
    if rules.next().is_some() {
        return Err("Choose a package with one inquiry handler.".into());
    }
    Ok(json!({"prefix":script["prefix"],"field":script["field"],"revision":a["revision"]}))
}
fn authorize(
    root: &ProfileRoot,
    org: &str,
    id: &str,
    manifest: &Value,
    account: &str,
) -> Result<()> {
    let url = url::Url::parse(
        manifest["baseUrl"]
            .as_str()
            .ok_or("Connector endpoint required.")?,
    )
    .map_err(error)?;
    let settings = root
        .read("organizations")
        .map_err(error)?
        .unwrap_or(Value::Null);
    connector::authorize_reference(&settings, org, id, &url, Some(account), true)?
        .ok_or("Connect the account in this organization.")?;
    Ok(())
}
fn binding(
    root: &ProfileRoot,
    db: &Connection,
    org: &str,
    addon: &str,
    source: &str,
    lookup: &str,
    account: &str,
) -> Result<Value> {
    let rule = definition(root, org, addon)?;
    let source = model::source(db, org, source)?;
    let slack = validate_connector(&root.0, org, &source)?;
    if slack["provider"] != "slack" || source.reply_action.is_none() || source.target.is_empty() {
        return Err("Select a specific Slack channel that can reply.".into());
    }
    authorize(
        root,
        org,
        &source.connector,
        &slack,
        source.account.as_deref().ok_or("Select a Slack account.")?,
    )?;
    let data = entry(root, org, lookup)?;
    let manifest = &data["bundle"]["manifest"];
    if manifest["provider"] != "recordLookup" {
        return Err("Select a read-only record lookup connector.".into());
    }
    authorize(root, org, lookup, manifest, account)?;
    Ok(
        json!({"rule":rule,"slack":source,"lookup":lookup,"account":account,"revision":data["revision"]}),
    )
}
pub fn act(root: &ProfileRoot, r: Request) -> Result<Value> {
    let db = super::database(&root.0)?;
    match r {
        Request::Enable {
            organization,
            addon,
            source,
            lookup,
            account,
        } => {
            let config = binding(root, &db, &organization, &addon, &source, &lookup, &account)?;
            db.execute("INSERT INTO inquiry_rules(addon,org,source,config,since) VALUES(?1,?2,?3,?4,(SELECT coalesce(max(id),0) FROM notices)) ON CONFLICT(addon,org) DO UPDATE SET source=excluded.source,config=excluded.config,since=CASE WHEN inquiry_rules.config=excluded.config AND inquiry_rules.source=excluded.source THEN inquiry_rules.since ELSE excluded.since END",
          params![addon,organization,source,config.to_string()]).map_err(error)?;
            Ok(Value::Null)
        }
        Request::Disable {
            organization,
            addon,
        } => {
            db.execute(
                "DELETE FROM inquiry_rules WHERE org=? AND addon=?",
                params![organization, addon],
            )
            .map_err(error)?;
            Ok(Value::Null)
        }
        Request::Status {
            organization,
            addon,
        } => {
            let active: Option<(String,String,String)> = db
                .query_row(
                    "SELECT source,json_extract(config,'$.lookup'),json_extract(config,'$.account') FROM inquiry_rules WHERE org=? AND addon=?",
                    params![organization, addon],
                    |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
                )
                .optional()
                .map_err(error)?;
            let mut stmt=db.prepare("SELECT notice,state,detail FROM inquiry_runs WHERE org=? AND addon=? ORDER BY notice DESC LIMIT 50").map_err(error)?;
            let rows=stmt.query_map(params![organization,addon],|r|Ok(json!({"notice":r.get::<_,i64>(0)?,"state":r.get::<_,String>(1)?,"detail":r.get::<_,String>(2)?}))).map_err(error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?;
            Ok(
                json!({"source":active.as_ref().map(|v|&v.0),"lookup":active.as_ref().map(|v|&v.1),"account":active.as_ref().map(|v|&v.2),"runs":rows}),
            )
        }
    }
}
fn reference<'a>(body: &'a str, prefix: &str) -> Option<&'a str> {
    body.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_')))
        .find(|v| v.starts_with(prefix) && v.len() > prefix.len() && v.len() <= 120)
}
fn check(
    root: &ProfileRoot,
    db: &Connection,
    org: &str,
    source: &str,
    addon: &str,
    config: &Value,
) -> Result<()> {
    let active: Option<String> = db
        .query_row(
            "SELECT config FROM inquiry_rules WHERE addon=? AND org=? AND source=?",
            params![addon, org, source],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    if active.as_deref() != Some(&config.to_string()) {
        return Err("Inquiry automation settings changed.".into());
    }
    let live = binding(
        root,
        db,
        org,
        addon,
        source,
        config["lookup"].as_str().ok_or("Invalid connector.")?,
        config["account"].as_str().ok_or("Invalid account.")?,
    )?;
    if live != *config {
        return Err("Add-on, source or lookup connector changed. Reconnect it.".into());
    }
    Ok(())
}
pub fn process(
    root: &ProfileRoot,
    db: &mut Connection,
    org: &str,
    source: &str,
    response: &Value,
    mut send: impl FnMut(Value) -> Result<Value>,
) -> Result<()> {
    let Some((addon, raw, since)) = db
        .query_row(
            "SELECT addon,config,since FROM inquiry_rules WHERE org=? AND source=?",
            params![org, source],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            },
        )
        .optional()
        .map_err(error)?
    else {
        return Ok(());
    };
    let conf: Value = serde_json::from_str(&raw).map_err(error)?;
    for msg in response["messages"].as_array().into_iter().flatten() {
        if !msg["user"].as_str().is_some_and(|s| !s.is_empty())
            || !msg["bot_id"].is_null()
            || !msg["subtype"].is_null()
        {
            continue;
        }
        if let Some(ts) = msg["ts"].as_str() {
            db.execute("INSERT OR IGNORE INTO inquiry_candidates SELECT id FROM notices WHERE source=? AND external=? AND id>?",params![source,ts,since]).map_err(error)?;
        }
    }
    let items = {
        let mut stmt=db.prepare("SELECT id,body FROM notices n WHERE source=?1 AND id>?2 AND reply_target!='' AND EXISTS(SELECT 1 FROM inquiry_candidates c WHERE c.notice=n.id) AND NOT EXISTS (SELECT 1 FROM inquiry_runs WHERE addon=?3 AND org=?4 AND notice=n.id) ORDER BY id LIMIT 1000").map_err(error)?;
        let list = stmt
            .query_map(params![source, since, addon, org], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(error)?;
        list
    };
    for (id, body) in items {
        let key = reference(
            &body,
            conf["rule"]["prefix"].as_str().ok_or("Invalid prefix.")?,
        );
        if db
            .execute(
                "INSERT OR IGNORE INTO inquiry_runs VALUES(?,?,?,?,'')",
                params![
                    addon,
                    org,
                    id,
                    if key.is_some() {
                        "attempted"
                    } else {
                        "unmatched"
                    }
                ],
            )
            .map_err(error)?
            == 0
        {
            continue;
        }
        let Some(key) = key else {
            continue;
        };
        let outcome = (|| -> Result<()> {
            check(root, db, org, source, &addon, &conf)?;
            let answer = send(
                json!({"id":conf["lookup"],"revision":conf["revision"],"action":"lookup","account":conf["account"],"requestId":Uuid::new_v4(),"context":{"organization":org},"mode":"risky","confirmed":false,"body":{"reference":key}}),
            )?;
            let reply = answer
                .get(
                    conf["rule"]["field"]
                        .as_str()
                        .ok_or("Missing reply field.")?,
                )
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty() && s.len() <= 16000)
                .ok_or("The lookup did not return an approved text field.")?;
            check(root, db, org, source, &addon, &conf)?;
            let ticket = model::dispatch(
                db,
                model::Action::DraftReply {
                    organization: org.into(),
                    id,
                    text: reply.into(),
                },
            )?;
            model::submit_reply(
                db,
                org,
                ticket["ticket"]
                    .as_str()
                    .ok_or("Reply draft unavailable.")?,
                &mut send,
            )
        })();
        let (state, detail) = match outcome {
            Ok(()) => ("sent", String::new()),
            Err(e) => ("blocked", e),
        };
        db.execute(
            "UPDATE inquiry_runs SET state=?,detail=? WHERE addon=? AND org=? AND notice=?",
            params![state, detail, addon, org, id],
        )
        .map_err(error)?;
    }
    Ok(())
}
#[tauri::command(async)]
pub fn inbox_automation(root: tauri::State<ProfileRoot>, request: Request) -> Result<Value> {
    act(&root, request)
}
