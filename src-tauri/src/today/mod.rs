pub(crate) mod bots;
pub(crate) mod feedback;
pub(crate) mod memory_sections;
pub mod open_threads;
pub mod overview;
pub use bots::autonomy::dispatch as dispatch_bot_task;
pub(crate) mod proposals;
pub use proposals::{tick as scan_proposals, tick_with as scan_proposals_with};
mod reports;
use reports::set_report;
pub use reports::{pending_reports, report_tick, summarize_reports, DAILY_EN, DAILY_KO};
#[cfg(test)]
mod tests;
use crate::{onboarding::RunnerId, profile::ProfileRoot, workspace::model::database};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::State;

type Result<T> = std::result::Result<T, String>;
use crate::err;
pub(crate) fn install(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS today_dialogues(request TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,status TEXT NOT NULL); CREATE TABLE IF NOT EXISTS today_balances(org TEXT NOT NULL,service TEXT NOT NULL,value TEXT NOT NULL,unit TEXT NOT NULL,PRIMARY KEY(org,service)); CREATE TABLE IF NOT EXISTS today_proposals(id INTEGER PRIMARY KEY,org TEXT NOT NULL,title TEXT NOT NULL,state TEXT NOT NULL); CREATE TABLE IF NOT EXISTS saved_requests(id INTEGER PRIMARY KEY,org TEXT NOT NULL,text TEXT NOT NULL,runner TEXT NOT NULL,done INTEGER NOT NULL,created INTEGER NOT NULL DEFAULT(unixepoch())); CREATE INDEX IF NOT EXISTS saved_requests_org ON saved_requests(org,id); CREATE TABLE IF NOT EXISTS bot_report(bot TEXT PRIMARY KEY REFERENCES spaces(id),hm TEXT NOT NULL,enabled INTEGER NOT NULL,language TEXT NOT NULL,last_day TEXT); CREATE TABLE IF NOT EXISTS bot_daily_received(bot TEXT NOT NULL REFERENCES spaces(id),day TEXT NOT NULL,thread TEXT NOT NULL REFERENCES threads(id),PRIMARY KEY(bot,day));").map_err(err)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS today_message_times(
        message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        at INTEGER NOT NULL DEFAULT(unixepoch()));
        CREATE INDEX IF NOT EXISTS today_messages_at ON today_message_times(at);",
    )
    .map_err(err)?;
    db.execute_batch(open_threads::SCHEMA).map_err(err)?;
    db.execute_batch(proposals::SCHEMA).map_err(err)?;
    db.execute_batch(bots::renderer::SCHEMA).map_err(err)?;
    db.execute_batch(bots::SCHEMA).map_err(err)?;
    db.execute_batch(bots::memory::SCHEMA).map_err(err)?;
    db.execute_batch(bots::log::SCHEMA).map_err(err)?;
    db.execute_batch(feedback::SCHEMA).map_err(err)?;
    db.execute_batch(bots::creation::SCHEMA).map_err(err)?;
    db.execute_batch(bots::calls::SCHEMA).map_err(err)?;
    db.execute_batch(bots::plans::SCHEMA).map_err(err)?;
    db.execute_batch(bots::autonomy::SCHEMA).map_err(err)
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Bot {
        operation: Box<bots::Action>,
    },
    SelectSuggestion {
        thread: String,
        selector: String,
    },
    SelectedSuggestion {
        thread: String,
    },
    DecideSuggestion {
        thread: String,
        id: i64,
        decision: String,
        runner: String,
    },
    Drafts,
    SaveDraft {
        id: Option<i64>,
        text: String,
        runner: RunnerId,
        done: bool,
    },
    DeleteDraft {
        id: i64,
    },
    Report {
        bot: String,
    },
    SetReport {
        bot: String,
        time: String,
        enabled: bool,
        language: String,
    },
    OpenThreads,
    ContinueInProject {
        thread: String,
        project: String,
        #[serde(default, rename = "messageIds")]
        message_ids: Vec<i64>,
    },
    SnoozeOpenThread {
        id: String,
        #[serde(rename = "snoozeUntil")]
        snooze_until: Option<i64>,
    },
}
fn drafts(db: &Connection, org: &str) -> Result<Value> {
    let mut q=db.prepare("SELECT json_object('id',id,'text',text,'runner',runner,'done',json(CASE WHEN done THEN 'true' ELSE 'false' END),'created',created) FROM saved_requests WHERE org=? ORDER BY id DESC").map_err(err)?;
    let values = q
        .query_map([org], |r| r.get::<_, String>(0))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    Ok(Value::Array(
        values
            .into_iter()
            .map(|v| serde_json::from_str(&v).map_err(err))
            .collect::<Result<_>>()?,
    ))
}
fn report(db: &Connection, org: &str, bot: &str) -> Result<Value> {
    db.query_row("SELECT coalesce(r.hm,'18:00'),coalesce(r.enabled,0) FROM spaces s LEFT JOIN bot_report r ON r.bot=s.id WHERE s.id=? AND s.org=? AND s.kind='bot'",params![bot,org],|r|Ok(json!({"time":r.get::<_,String>(0)?,"enabled":r.get::<_,bool>(1)?}))).map_err(|_|"Choose a bot in this organization.".into())
}
pub fn dispatch(db: &mut Connection, org: &str, action: Action) -> Result<Value> {
    dispatch_visible(db, org, action, &[])
}
fn dispatch_visible(
    db: &mut Connection,
    org: &str,
    action: Action,
    hidden: &[String],
) -> Result<Value> {
    if org.trim().is_empty() {
        return Err("Choose an organization.".into());
    }
    install(db)?;
    match action {
        Action::Bot { operation } => bots::control(db, org, *operation, hidden),
        Action::SelectSuggestion { thread, selector } => {
            proposals::choose(db, org, &thread, &selector, hidden)
        }
        Action::SelectedSuggestion { thread } => proposals::card(db, org, &thread, hidden),
        Action::DecideSuggestion {
            thread,
            id,
            decision,
            runner,
        } => proposals::decide(db, org, &thread, id, &decision, &runner, hidden),
        Action::Drafts => drafts(db, org),
        Action::SaveDraft {
            id,
            text,
            runner,
            done,
        } => {
            let text = text.trim();
            if text.is_empty() || text.chars().count() > 16000 {
                return Err("Enter a request of at most 16,000 characters.".into());
            }
            let runner = serde_json::to_value(runner).map_err(err)?;
            let runner = runner.as_str().ok_or("Invalid AI runner")?;
            if let Some(id) = id {
                let n = db
                    .execute(
                        "UPDATE saved_requests SET text=?,runner=?,done=? WHERE id=? AND org=?",
                        params![text, runner, done, id, org],
                    )
                    .map_err(err)?;
                if n != 1 {
                    return Err("Saved request unavailable.".into());
                }
            } else {
                db.execute(
                    "INSERT INTO saved_requests(org,text,runner,done) VALUES(?,?,?,?)",
                    params![org, text, runner, done],
                )
                .map_err(err)?;
            }
            drafts(db, org)
        }
        Action::DeleteDraft { id } => {
            if db
                .execute(
                    "DELETE FROM saved_requests WHERE id=? AND org=?",
                    params![id, org],
                )
                .map_err(err)?
                != 1
            {
                return Err("Saved request unavailable.".into());
            }
            drafts(db, org)
        }
        Action::Report { bot } => report(db, org, &bot),
        Action::SetReport {
            bot,
            time,
            enabled,
            language,
        } => {
            set_report(db, org, &bot, &time, enabled, &language)?;
            report(db, org, &bot)
        }
        Action::ContinueInProject {
            thread,
            project,
            message_ids,
        } => serde_json::to_value(dialogue::build_continue_in_project_handoff(
            db,
            org,
            &thread,
            &project,
            &message_ids,
            hidden,
        )?)
        .map_err(err),
        Action::OpenThreads => {
            if org.trim() != org || org.eq_ignore_ascii_case("all") {
                return Err("Choose a single organization.".into());
            }
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(err)?;
            let items =
                open_threads::refresh(&tx, org, &[], hidden, chrono::Utc::now().timestamp())?;
            tx.commit().map_err(err)?;
            serde_json::to_value(items).map_err(err)
        }
        Action::SnoozeOpenThread { id, snooze_until } => {
            open_threads::snooze_open_thread(db, org, &id, snooze_until, hidden)?;
            Ok(json!({"id":id,"snoozeUntil":snooze_until}))
        }
    }
}
pub(crate) fn proposal_org(db: &Connection, org: String, action: &Action) -> Result<String> {
    if let Action::Bot { operation } = action {
        if let bots::Action::CreationCard {
            space, proposal, ..
        } = operation.as_ref()
        {
            if space == "today" {
                let actual=db.query_row("SELECT p.org FROM bot_creation_requests r JOIN bot_proposals p ON p.id=r.proposal JOIN threads t ON t.id=r.thread WHERE t.space='today' AND r.proposal=? AND r.request LIKE 'key:repeat-%'",[proposal],|r|r.get::<_,String>(0)).optional().map_err(err)?;
                return Ok(actual.unwrap_or(org));
            }
        }
    }
    if org != "all" {
        return Ok(org);
    }
    let (thread, id) = match action {
        Action::SelectSuggestion { thread, selector } => (
            thread,
            Some(
                selector
                    .trim_start_matches('#')
                    .parse::<i64>()
                    .map_err(err)?,
            ),
        ),
        Action::SelectedSuggestion { thread } | Action::DecideSuggestion { thread, .. } => {
            (thread, None)
        }
        _ => return Ok(org),
    };
    db.query_row("SELECT p.org FROM threads t JOIN today_proposals p ON p.id=coalesce(?1,(SELECT proposal FROM proposal_card WHERE thread=t.id)) WHERE t.id=?2 AND t.space='today' AND t.archived=0",params![id,thread],|r|r.get(0)).map_err(|_|"Choose a visible suggestion.".into())
}
#[tauri::command(async)]
pub fn today_control(
    root: State<ProfileRoot>,
    app: tauri::AppHandle,
    organization: String,
    action: Action,
) -> Result<Value> {
    let changed = match &action {
        Action::SetReport { .. } => true,
        Action::Bot { operation } if bots::reads_suggestions(operation) => false,
        Action::Bot { operation } => !matches!(
            operation.as_ref(),
            bots::Action::CreationCard { approve: None, .. }
                | bots::Action::DismissedCreations
                | bots::Action::OpenChat { .. }
        ),
        _ => false,
    };
    let mut db = database(&root.0)?;
    let organization = proposal_org(&db, organization, &action)?;
    let hidden = dialogue::privacy(&root.0, &organization)?;
    let out = dispatch_visible(&mut db, &organization, action, &hidden)?;
    if changed {
        crate::routines::start(&app, &root.0)
    }
    Ok(out)
}

pub mod dialogue;

pub mod balance;

#[cfg(test)]
mod proactive_tests;
