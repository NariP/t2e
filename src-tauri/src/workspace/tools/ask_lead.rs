use super::{error, Context, Result, Scope};
use crate::jobs::swarm_board::{self, ActorContext};
use crate::today::bots::{self, log as bot_log};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{json, Value};

const ASK_KINDS: [&str; 4] = ["publish", "merge", "send", "delete-outside"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AskLeadInput {
    category: String,
    question: String,
    #[serde(default)]
    options: Vec<String>,
    recommended: Option<String>,
    risk_kind: Option<String>,
    board_id: Option<String>,
    task_id: Option<String>,
}

struct LeadContext {
    lead_thread: String,
    bot_id: Option<String>,
    org_id: String,
    autonomy: String,
}

fn resolve_lead(ctx: &Context, org_fallback: &str, board_id: Option<&str>) -> Result<LeadContext> {
    let from_task = bots::task_bot(ctx.db, ctx.thread)?;
    let (bot_id, org_id, lead_thread) = if let Some((bid, org)) = from_task {
        let parent: String = ctx
            .db
            .query_row(
                "SELECT parent_thread_id AS parent FROM tasks WHERE child_thread_id=?1 LIMIT 1",
                [ctx.thread],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?
            .unwrap_or_else(|| ctx.thread.to_owned());
        (Some(bid), org, parent)
    } else if let Some(bid) = board_id {
        let row: Option<(String, Option<String>, String)> = ctx
            .db
            .query_row(
                "SELECT coalesce(lead_thread_id,''), lead_bot_id, org AS org_id FROM swarm_boards WHERE id=?1",
                [bid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(error)?;
        match row {
            Some((lt, lb, org)) => (lb, org, lt),
            None => (None, org_fallback.to_owned(), ctx.thread.to_owned()),
        }
    } else {
        let bot_here: Option<(String, String)> = ctx
            .db
            .query_row(
                "SELECT s.id, s.org FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=?1 AND s.kind='bot'",
                [ctx.thread],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(error)?;
        match bot_here {
            Some((bid, org)) => (Some(bid), org, ctx.thread.to_owned()),
            None => {
                let via_member: Option<(String, Option<String>, String)> = ctx
                    .db
                    .query_row(
                        "SELECT coalesce(b.lead_thread_id,''), b.lead_bot_id, b.org AS org_id
                         FROM swarm_members m JOIN swarm_boards b ON b.id=m.board_id
                         WHERE m.thread_id=?1 ORDER BY m.created_at DESC LIMIT 1",
                        [ctx.thread],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()
                    .map_err(error)?;
                match via_member {
                    Some((lt, lb, org)) => (lb, org, lt),
                    None => (None, org_fallback.to_owned(), ctx.thread.to_owned()),
                }
            }
        }
    };

    let autonomy = if let Some(bid) = bot_id.as_deref() {
        ctx.db
            .query_row(
                "SELECT coalesce(json_extract(x.meta,'$.autonomy'), CASE WHEN c.autonomous=1 THEN 'auto' ELSE 'suggest' END)
                 FROM bot_config c LEFT JOIN bot_renderer_settings x ON x.bot_id=c.bot_id WHERE c.bot_id=?1",
                [bid],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(error)?
            .unwrap_or_else(|| "suggest".to_owned())
    } else {
        "suggest".to_owned()
    };

    Ok(LeadContext {
        lead_thread,
        bot_id,
        org_id,
        autonomy,
    })
}

fn keyword_terms(question: &str) -> Vec<String> {
    question
        .split(|c: char| !c.is_alphanumeric())
        .map(str::trim)
        .filter(|w| w.chars().count() >= 2)
        .map(str::to_lowercase)
        .take(8)
        .collect()
}

fn fact_lookup(
    ctx: &Context,
    scope: &Scope,
    lead: &LeadContext,
    input: &AskLeadInput,
) -> Result<Value> {
    let terms = keyword_terms(&input.question);
    let mut memory_matches = Vec::new();
    let mut log_matches = Vec::new();

    if let Some(bot_id) = lead.bot_id.as_deref() {
        let memory: String = ctx
            .db
            .query_row("SELECT memory FROM spaces WHERE id=?1", [bot_id], |r| {
                r.get(0)
            })
            .optional()
            .map_err(error)?
            .unwrap_or_default();
        for line in memory.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            let lower = trimmed.to_lowercase();
            if terms.is_empty() || terms.iter().any(|t| lower.contains(t)) {
                memory_matches.push(trimmed.to_owned());
                if memory_matches.len() >= 8 {
                    break;
                }
            }
        }
        if let Some(term) = terms.first() {
            if let Ok(entries) = bot_log::search(ctx.db, &lead.org_id, bot_id, term, Some(4)) {
                for entry in entries {
                    log_matches.push(json!({
                        "key": entry.key,
                        "date": entry.date,
                        "title": entry.title,
                        "body": entry.body,
                    }));
                }
            }
        }
    }

    let mut project_memories = Vec::new();
    if scope.project {
        let mut stmt = ctx
            .db
            .prepare(
                "SELECT category, body FROM memories WHERE space_id=?1 AND category IN ('note','decision','observation') ORDER BY id DESC LIMIT 20",
            )
            .map_err(error)?;
        let rows = stmt
            .query_map([&scope.space], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(error)?;
        for (category, body) in rows {
            let lower = body.to_lowercase();
            if terms.is_empty() || terms.iter().any(|t| lower.contains(t)) {
                project_memories.push(json!({
                    "category": category,
                    "excerpt": body.chars().take(240).collect::<String>(),
                }));
                if project_memories.len() >= 5 {
                    break;
                }
            }
        }
    }

    let board_summary = if let Some(bid) = input.board_id.as_deref() {
        let path: Option<String> = ctx
            .db
            .query_row(
                "SELECT repo_root FROM swarm_boards WHERE id=?1",
                [bid],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?;
        path.and_then(|repo_root| {
            let actor = ActorContext {
                agent_id: ctx.thread.to_owned(),
                org_id: lead.org_id.clone(),
                repo_root,
            };
            swarm_board::board_status(ctx.db, &actor, bid, crate::clock::moment().timestamp()).ok()
        })
        .map(|s| json!({ "state": s.state, "taskCount": s.tasks.len(), "summary": s.summary }))
    } else {
        None
    };

    Ok(json!({
        "t2ePacket": "worker_question/v1",
        "category": "fact",
        "resolution": "answered_by_lead",
        "autonomy": lead.autonomy,
        "taskId": input.task_id,
        "matchedFacts": memory_matches,
        "botLogMatches": log_matches,
        "projectMemories": project_memories,
        "boardSummary": board_summary,
        "instruction": "Lead resolved this fact question from stored knowledge. Continue without stopping for the user unless critical info is still missing.",
    }))
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let input: AskLeadInput =
        serde_json::from_value(args.clone()).map_err(|e| format!("ask_lead: {e}"))?;
    let question = input.question.trim();
    if question.is_empty() || question.chars().count() > 1000 {
        return Err("ask_lead: question must be 1 to 1000 characters.".into());
    }
    let lead = resolve_lead(ctx, &scope.org, input.board_id.as_deref())?;

    match input.category.as_str() {
        "fact" => fact_lookup(ctx, scope, &lead, &input),
        "choice" => {
            let chosen = input
                .recommended
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    input
                        .options
                        .first()
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or("Proceed with lead's recommended approach");
            if lead.autonomy == "auto" {
                if !ctx.read_only {
                    if let Some(bot_id) = lead.bot_id.as_deref() {
                        let now = crate::clock::moment().timestamp();
                        let date = crate::clock::moment().date_naive();
                        let title: String = format!("Lead decision: {chosen}")
                            .chars()
                            .take(bot_log::TITLE_MAX)
                            .collect();
                        let body = format!(
                            "Question: {question}\nOptions: {:?}\nChosen: {chosen}",
                            input.options
                        );
                        let tags = vec!["ask-lead".to_owned(), "decision".to_owned()];
                        let _ = bot_log::add(
                            ctx.db,
                            &lead.org_id,
                            bot_id,
                            bot_log::NewEntry {
                                key: None,
                                title: &title,
                                body: &body,
                                source: ctx.thread,
                                tags: &tags,
                                date,
                            },
                            now,
                        );
                    }
                }
                Ok(json!({
                    "t2ePacket": "worker_question/v1",
                    "category": "choice",
                    "resolution": "decided_by_lead",
                    "autonomy": lead.autonomy,
                    "chosen": chosen,
                    "options": input.options,
                    "taskId": input.task_id,
                    "instruction": "Lead approved this choice in auto mode. Proceed and record the rationale in your final report.",
                }))
            } else {
                let rec = if lead.autonomy == "suggest" {
                    input
                        .recommended
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                } else {
                    None
                };
                Ok(json!({
                    "t2ePacket": "worker_question/v1",
                    "category": "choice",
                    "resolution": "escalate_to_user",
                    "autonomy": lead.autonomy,
                    "recommended": rec,
                    "options": input.options,
                    "taskId": input.task_id,
                    "instruction": "Autonomous choice is disabled for this mode; present this choice to the user and wait.",
                }))
            }
        }
        "risk" => {
            let risk_kind = input
                .risk_kind
                .as_deref()
                .map(str::trim)
                .filter(|k| ASK_KINDS.contains(k))
                .ok_or("ask_lead: riskKind must be publish, merge, send, or delete-outside.")?;
            let worker_alert = crate::inbox::alerts::alert_in_context(ctx.db, ctx.thread)?;
            let granted = !worker_alert
                && lead.autonomy == "auto"
                && bots::may_skip_ask(ctx.db, &lead.lead_thread, risk_kind)?;
            if granted {
                Ok(json!({
                    "t2ePacket": "worker_question/v1",
                    "category": "risk",
                    "resolution": "granted_by_standing_permission",
                    "autonomy": lead.autonomy,
                    "riskKind": risk_kind,
                    "taskId": input.task_id,
                    "instruction": "Lead's standing bot_ask permission covers this risk action without alerts; proceed within scope.",
                }))
            } else {
                Ok(json!({
                    "t2ePacket": "worker_question/v1",
                    "category": "risk",
                    "resolution": "escalate_to_user",
                    "autonomy": lead.autonomy,
                    "riskKind": risk_kind,
                    "taskId": input.task_id,
                    "instruction": "Missing auto mode or standing bot_ask permission (or active alert). Stop and ask the user before executing this risk action.",
                }))
            }
        }
        _ => Err("ask_lead: category must be fact, choice or risk.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::call_noting;
    use crate::workspace::model::database;
    use serde_json::json;

    #[test]
    fn s3c_board_lead_lookups_accept_a_deleted_leads_thread() {
        let home = tempfile::tempdir().unwrap();
        let db = database(home.path()).unwrap();
        db.execute_batch(
            "INSERT INTO spaces(id,kind,name,org) VALUES('swarm-fixture','project','Fixture','team');
             INSERT INTO threads(id,space_id,title) VALUES
               ('lead','swarm-fixture','Lead'), ('member','swarm-fixture','Member');
             INSERT INTO swarm_boards(id,org,repo_root,title,created_at,lead_thread_id)
               VALUES('board','team','fixture','Fixture',1,'lead');
             INSERT INTO swarm_members(board_id,handle,thread_id,created_at,updated_at)
               VALUES('board','member','member',1,1);",
        ).unwrap();
        let options = serde_json::from_value(json!({"runner":"claude","model":""})).unwrap();
        let ctx = super::Context {
            db: &db,
            root: home.path(),
            thread: "member",
            options: &options,
            notify: &|_| {},
            read_only: true,
        };

        for board in [Some("board"), None] {
            let lead = super::resolve_lead(&ctx, "fallback", board).unwrap();
            assert_eq!(lead.lead_thread, "lead");
            assert_eq!(lead.org_id, "team");
        }
        db.execute("DELETE FROM threads WHERE id='lead'", [])
            .unwrap();
        for board in [Some("board"), None] {
            let lead = super::resolve_lead(&ctx, "fallback", board).unwrap();
            assert_eq!(lead.lead_thread, "");
            assert_eq!(lead.org_id, "team");
        }
    }

    #[test]
    fn f03_03_ask_lead_resolves_fact_and_respects_autonomy_and_bot_ask_matrix() {
        let home = tempfile::tempdir().unwrap();
        let db = database(home.path()).unwrap();
        db.execute_batch(
            "INSERT INTO spaces(id,kind,name,org,memory) VALUES
             ('p1','project','App','one',''),
             ('b1','bot','Lead','one','## Curated Facts\n- Deploy port is 8080\n');
             INSERT INTO bot_config(bot_id,definition,revision,autonomous) VALUES
             ('b1','{\"name\":\"Lead\",\"duty\":\"Ship\",\"skills\":[],\"projects\":[\"p1\"],\"runner\":null}',1,1);
             INSERT INTO bot_renderer_settings(bot_id,paused,meta) VALUES('b1',0,'{\"autonomy\":\"auto\"}');
             INSERT INTO bot_ask(bot_id,kind) VALUES('b1','merge');
             INSERT INTO threads(id,space_id,title) VALUES
             ('bot-home','b1','Home'),
             ('worker-1','p1','Worker Task');
             INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt,state) VALUES
             ('r1','bot-home','worker-1','Build endpoint','ready');",
        )
        .unwrap();

        let fact = call_noting(
            &db,
            "worker-1",
            "ask_lead",
            &json!({"category":"fact","question":"Which port do we deploy on?"}),
            &|_| {},
        );
        assert_eq!(fact["resolution"], "answered_by_lead", "{fact}");
        assert!(fact["matchedFacts"][0].as_str().unwrap().contains("8080"));

        let choice_auto = call_noting(
            &db,
            "worker-1",
            "ask_lead",
            &json!({
                "category":"choice",
                "question":"Which cache driver?",
                "options":["sqlite","redis"],
                "recommended":"sqlite"
            }),
            &|_| {},
        );
        assert_eq!(
            choice_auto["resolution"], "decided_by_lead",
            "{choice_auto}"
        );
        assert_eq!(choice_auto["chosen"], "sqlite");

        let risk_merge = call_noting(
            &db,
            "worker-1",
            "ask_lead",
            &json!({"category":"risk","question":"Merge feature branch?","riskKind":"merge"}),
            &|_| {},
        );
        assert_eq!(
            risk_merge["resolution"], "granted_by_standing_permission",
            "{risk_merge}"
        );

        let risk_publish = call_noting(
            &db,
            "worker-1",
            "ask_lead",
            &json!({"category":"risk","question":"Publish package?","riskKind":"publish"}),
            &|_| {},
        );
        assert_eq!(
            risk_publish["resolution"], "escalate_to_user",
            "{risk_publish}"
        );

        db.execute(
            "UPDATE bot_renderer_settings SET meta='{\"autonomy\":\"suggest\"}' WHERE bot_id='b1'",
            [],
        )
        .unwrap();
        let choice_suggest = call_noting(
            &db,
            "worker-1",
            "ask_lead",
            &json!({
                "category":"choice",
                "question":"Which cache driver?",
                "options":["sqlite","redis"],
                "recommended":"sqlite"
            }),
            &|_| {},
        );
        assert_eq!(
            choice_suggest["resolution"], "escalate_to_user",
            "{choice_suggest}"
        );
        assert_eq!(choice_suggest["recommended"], "sqlite");

        let risk_merge_suggest = call_noting(
            &db,
            "worker-1",
            "ask_lead",
            &json!({"category":"risk","question":"Merge branch?","riskKind":"merge"}),
            &|_| {},
        );
        assert_eq!(
            risk_merge_suggest["resolution"], "escalate_to_user",
            "{risk_merge_suggest}"
        );
    }
}
