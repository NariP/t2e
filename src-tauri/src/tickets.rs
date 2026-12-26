use crate::language::Language;
use crate::profile::ProfileRoot;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::{path::Path, sync::OnceLock};
use tauri::State;
mod generate;
pub(crate) use generate::review as review_generation;
mod sessions;
mod share;
#[cfg(test)]
mod tests;
type Result<T> = std::result::Result<T, String>;
const LIFETIME: i64 = 86_400;
const KEEP: i64 = 30 * 86_400;

use crate::err as error;

pub(crate) struct Origin {
    pub thread: String,
    pub org: String,
    pub space: String,
    pub project: bool,
}

pub(crate) struct Draft {
    pub title: String,
    pub summary: Option<String>,
    pub rows: Vec<(String, String)>,
    pub warnings: Vec<String>,
    pub confirm: String,
    pub danger: bool,
    pub payload: Value,
}

pub(crate) struct Env<'a> {
    pub root: &'a Path,
}

pub(crate) struct Kind {
    pub name: &'static str,
    pub prepare: fn(&Path, &Connection, &Origin, &Value) -> Result<Draft>,
    pub check: fn(&Env, &Connection, &Origin, &Value) -> Result<()>,
    pub commit: fn(&Env, &mut Connection, &Value) -> Result<(String, Value)>,
}

const KINDS: [Kind; 5] = [
    sessions::ARCHIVE,
    sessions::RESTORE,
    sessions::DELETE,
    share::SHARE,
    generate::GENERATE,
];

fn kind(name: &str) -> Result<&'static Kind> {
    KINDS
        .iter()
        .find(|k| k.name == name)
        .ok_or_else(|| format!("Unknown confirmation kind {name}."))
}

fn boot() -> &'static str {
    static BOOT: OnceLock<String> = OnceLock::new();
    BOOT.get_or_init(|| uuid::Uuid::new_v4().to_string())
}

fn open(root: &Path) -> Result<Connection> {
    crate::workspace::model::database(root)
}

pub(crate) fn prepare(
    root: &Path,
    db: &Connection,
    origin: &Origin,
    name: &str,
    args: &Value,
) -> Result<Value> {
    let kind = kind(name)?;
    let draft = (kind.prepare)(root, db, origin, args)?;
    db.execute("DELETE FROM tickets WHERE created_at<unixepoch()-?", [KEEP])
        .map_err(error)?;
    let ticket = uuid::Uuid::new_v4().to_string();
    let rows: Vec<Value> = draft
        .rows
        .iter()
        .map(|(label, value)| json!({"label":label,"value":value}))
        .collect();
    let mut card = json!({
        "title": draft.title,
        "rows": rows,
        "confirmLabel": draft.confirm,
        "danger": draft.danger,
    });
    if let Some(summary) = draft.summary {
        card["summary"] = json!(summary);
    }
    if !draft.warnings.is_empty() {
        card["warnings"] = json!(draft.warnings);
    }
    db.execute(
        "INSERT INTO tickets(ticket,thread_id,org,space_id,is_project,kind,payload,card,expires,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,unixepoch()+?9,unixepoch())",
        params![
            ticket,
            origin.thread,
            origin.org,
            origin.space,
            origin.project,
            kind.name,
            draft.payload.to_string(),
            card.to_string(),
            LIFETIME
        ],
    )
    .map_err(error)?;
    Ok(json!({
        "ticket": ticket,
        "show": format!("```t2e-confirm\n{}\n```", json!({"ticket": ticket})),
        "instruction": "Put the show block in your reply exactly as given. Nothing changes until the user confirms on that card; afterwards read the outcome with ticket:{ticket}.",
    }))
}

fn settle(db: &Connection, ticket: &str) -> Result<()> {
    db.execute(
        "UPDATE tickets SET state='expired' WHERE ticket=?1 AND state='pending' AND expires<unixepoch()",
        [ticket],
    )
    .map_err(error)?;
    db.execute(
        "UPDATE tickets SET state='failed',error=?2 WHERE ticket=?1 AND state='running' AND coalesce(boot,'')<>?3",
        params![
            ticket,
            Language::for_database(db).text(
                "Unconfirmed run: the app closed during the run, so the result couldn't be checked. Check the target's state yourself.",
                "확인되지 않은 실행: 실행 도중 앱이 꺼져 결과를 확인하지 못했어요. 대상의 상태를 직접 확인해 주세요.",
            ),
            boot()
        ],
    )
    .map_err(error)?;
    Ok(())
}

struct Row {
    thread: String,
    org: String,
    kind: String,
    payload: String,
    card: String,
    state: String,
    message: Option<String>,
    error: Option<String>,
    result: Option<String>,
    expires: i64,
}

fn read(db: &Connection, ticket: &str) -> Result<Row> {
    settle(db, ticket)?;
    db.query_row(
        "SELECT thread_id AS thread,org,kind,payload,card,state,message,error,result,expires FROM tickets WHERE ticket=?",
        [ticket],
        |r| {
            Ok(Row {
                thread: r.get(0)?,
                org: r.get(1)?,
                kind: r.get(2)?,
                payload: r.get(3)?,
                card: r.get(4)?,
                state: r.get(5)?,
                message: r.get(6)?,
                error: r.get(7)?,
                result: r.get(8)?,
                expires: r.get(9)?,
            })
        },
    )
    .optional()
    .map_err(error)?
    .ok_or_else(|| {
        Language::for_database(db)
            .text(
                "Couldn't find this confirmation card.",
                "이 확인 카드를 찾지 못했어요.",
            )
            .into()
    })
}

fn outcome(row: &Row, result: bool) -> Value {
    let mut out = Map::new();
    out.insert("state".into(), json!(row.state));
    if let Some(message) = &row.message {
        out.insert("message".into(), json!(message));
    }
    if let Some(error) = &row.error {
        out.insert("error".into(), json!(error));
    }
    if result {
        if let Some(value) = row
            .result
            .as_deref()
            .and_then(|r| serde_json::from_str::<Value>(r).ok())
        {
            out.insert("result".into(), value);
        }
    }
    Value::Object(out)
}

pub fn review(root: &Path, ticket: &str) -> Result<Value> {
    let db = open(root)?;
    let row = read(&db, ticket)?;
    let mut card: Value = serde_json::from_str(&row.card).map_err(error)?;
    card["ticket"] = json!(ticket);
    card["kind"] = json!(row.kind);
    card["expires"] = json!(row.expires);
    if let (Value::Object(card), Value::Object(state)) = (&mut card, outcome(&row, false)) {
        card.extend(state);
    }
    if row.kind == "creative.generate" && card["state"] == "pending" {
        let payload: Value = serde_json::from_str(&row.payload).map_err(error)?;
        if !payload["key"].is_null()
            && crate::storage::creative::check_draft(
                &crate::profile::ProfileRoot(root.to_owned()),
                payload["org"].as_str().unwrap_or_default(),
                payload["job"].as_str().unwrap_or_default(),
            )
            .is_err()
        {
            card["generationKey"] = payload["key"].clone();
        }
    }
    Ok(card)
}

pub(crate) fn read_for(db: &Connection, thread: &str, ticket: &str) -> Result<Value> {
    let row = read(db, ticket).ok().filter(|row| row.thread == thread);
    row.map(|row| outcome(&row, true)).ok_or_else(|| {
        "No confirmation card with that ticket was made in this conversation.".into()
    })
}

fn origin(db: &Connection, row: &Row) -> Result<Origin> {
    db.query_row(
        "SELECT s.org,s.id,s.kind='project' FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=? AND t.archived=0 AND s.connected=1",
        [&row.thread],
        |r| {
            Ok(Origin {
                thread: row.thread.clone(),
                org: r.get(0)?,
                space: r.get(1)?,
                project: r.get(2)?,
            })
        },
    )
    .optional()
    .map_err(error)?
    .filter(|o| o.org == row.org)
    .ok_or_else(|| {
        Language::for_database(db)
            .text(
                "The chat that made this card was archived or is gone. Check again.",
                "이 카드를 만든 대화가 보관되었거나 없어졌어요. 다시 확인해 주세요.",
            )
            .into()
    })
}

pub fn commit(root: &Path, ticket: &str) -> Result<Value> {
    let mut db = crate::workspace::model::database(root)?;
    let row = read(&db, ticket)?;
    match row.state.as_str() {
        "pending" => {}
        "expired" => {
            return Err(Language::for_database(&db)
                .text(
                    "The time to confirm has passed. Check again.",
                    "확인 기한이 지났어요. 다시 확인해 주세요.",
                )
                .into())
        }
        _ => return Ok(outcome(&row, false)),
    }
    let kind = kind(&row.kind)?;
    let payload: Value = serde_json::from_str(&row.payload).map_err(error)?;
    let env = Env { root };
    let from = origin(&db, &row)?;
    (kind.check)(&env, &db, &from, &payload)?;
    let claimed = db
        .execute(
            "UPDATE tickets SET state='running',boot=?2 WHERE ticket=?1 AND state='pending'",
            params![ticket, boot()],
        )
        .map_err(error)?;
    if claimed == 0 {
        return Ok(outcome(&read(&db, ticket)?, false));
    }
    let (state, message, failure, result) = match (kind.commit)(&env, &mut db, &payload) {
        Ok((message, result)) => ("done", Some(message), None, Some(result.to_string())),
        Err(e) => ("failed", None, Some(e), None),
    };
    db.execute(
        "UPDATE tickets SET state=?2,message=?3,error=?4,result=?5 WHERE ticket=?1",
        params![ticket, state, message, failure, result],
    )
    .map_err(error)?;
    Ok(outcome(&read(&db, ticket)?, false))
}

pub fn cancel(root: &Path, ticket: &str) -> Result<Value> {
    let db = open(root)?;
    let row = read(&db, ticket)?;
    if row.state == "cancelled" {
        return Ok(json!({"state":"cancelled"}));
    }
    let changed = db
        .execute(
            "UPDATE tickets SET state='cancelled' WHERE ticket=? AND state='pending'",
            [ticket],
        )
        .map_err(error)?;
    if changed == 0 {
        return Err(Language::for_database(&db)
            .text(
                "This confirmation was already handled, so it can't be canceled.",
                "이미 처리된 확인이라 취소할 수 없어요.",
            )
            .into());
    }
    Ok(json!({"state":"cancelled"}))
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TicketState {
    Pending,
    Running,
    Done,
    Failed,
    Cancelled,
    Expired,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize, serde::Deserialize)]
struct ReviewRow {
    label: String,
    value: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct GenerationKey {
    connector_id: String,
    #[serde(alias = "organization")]
    org: String,
    origin: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TicketReview {
    ticket: String,
    kind: String,
    expires: i64,
    state: TicketState,
    title: String,
    rows: Vec<ReviewRow>,
    confirm_label: String,
    danger: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    warnings: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    generation_key: Option<GenerationKey>,
    #[serde(flatten)]
    details: std::collections::BTreeMap<String, Value>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TicketOutcome {
    state: TicketState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    error: Option<String>,
}

#[tauri::command(async)]
pub fn ticket_review(root: State<ProfileRoot>, ticket: String) -> Result<TicketReview> {
    serde_json::from_value(review(&root.0, &ticket)?).map_err(error)
}

#[tauri::command(async)]
pub fn ticket_commit(root: State<ProfileRoot>, ticket: String) -> Result<TicketOutcome> {
    serde_json::from_value(commit(&root.0, &ticket)?).map_err(error)
}

#[tauri::command(async)]
pub fn ticket_cancel(root: State<ProfileRoot>, ticket: String) -> Result<TicketOutcome> {
    serde_json::from_value(cancel(&root.0, &ticket)?).map_err(error)
}

#[cfg(test)]
#[test]
fn ticket_command_wire_preserves_review_details_and_optional_outcome_fields() {
    let reviewed = json!({"ticket":"token","kind":"tool","state":"pending","expires":42,
        "title":"Fixture","rows":[{"label":"Name","value":"Example"}],"confirmLabel":"Confirm","danger":false,
        "generationKey":{"connectorId":"fixture","org":"personal","origin":"https://example.invalid"}});
    let confirmed = json!({"state":"done","message":"Completed"});
    let cancelled = json!({"state":"cancelled"});
    assert_eq!(
        serde_json::to_value(serde_json::from_value::<TicketReview>(reviewed.clone()).unwrap())
            .unwrap(),
        reviewed
    );
    for value in [confirmed, cancelled] {
        assert_eq!(
            serde_json::to_value(serde_json::from_value::<TicketOutcome>(value.clone()).unwrap())
                .unwrap(),
            value
        );
    }
}
