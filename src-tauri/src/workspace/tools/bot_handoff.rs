use super::{bot_calls, error, Context, Effect, Result, Scope};
use crate::workspace::model::{followups, new_thread};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};

pub(super) fn user_message(db: &Connection, thread: &str) -> Result<(i64, String)> {
    let root =
        bot_calls::current_request(db, thread)?.ok_or("A direct user request is required.")?;
    let client = followups::client_request(db, thread, &root)?;
    db.query_row("SELECT m.id,m.body FROM messages m
        WHERE m.thread=?1 AND m.internal=0 AND m.role='user' AND m.request=?3
        AND NOT EXISTS(SELECT 1 FROM bot_auto WHERE id=?2)
        AND NOT EXISTS(SELECT 1 FROM routine_runs WHERE id=?2)
        AND NOT EXISTS(SELECT 1 FROM conversation_mail WHERE queue_request=?2)
        AND NOT EXISTS(SELECT 1 FROM followups f WHERE f.request=?2 AND f.thread=?1
          AND NOT EXISTS(SELECT 1 FROM renderer_queue_submissions q WHERE q.row_id=f.id AND q.thread=f.thread)
          AND NOT EXISTS(SELECT 1 FROM bot_handoffs h WHERE h.request=f.request AND h.thread=f.thread))
        ORDER BY m.id DESC LIMIT 1",params![thread,root,client],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(error)?
        .ok_or_else(||"Only a direct user request can start this work.".to_owned())
}

pub(super) fn handoff(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only
        || (!scope.project && !(scope.space == "today" || scope.space.starts_with("today:")))
    {
        return Err("Only a writable Today or project conversation can hand off a request.".into());
    }
    let bot = args["id"].as_str().ok_or("Choose a bot id.")?;
    let visible_org: String = ctx
        .db
        .query_row(
            "SELECT org FROM spaces WHERE id=? AND kind='bot' AND connected=1",
            [bot],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?
        .ok_or("Choose an active bot in scope.")?;
    if crate::today::dialogue::privacy(ctx.root, &visible_org)?
        .iter()
        .any(|id| id == bot)
    {
        return Err("Choose a visible bot.".into());
    }
    let tx = rusqlite::Transaction::new_unchecked(ctx.db, TransactionBehavior::Immediate)
        .map_err(error)?;
    bot_calls::writable(&tx, ctx.thread)?;
    let (message, text) = user_message(&tx, ctx.thread)?;
    let request = format!("handoff-{message}");
    let (name,org,runner):(String,String,Option<String>)=tx.query_row(
        "SELECT s.name,s.org,json_extract(c.definition,'$.runner') FROM spaces s
         LEFT JOIN bot_config c ON c.bot=s.id
         JOIN spaces src ON src.id=?2 AND src.kind IN ('today','project')
         WHERE s.id=?1 AND s.kind='bot' AND s.connected=1 AND (src.org=s.org OR (src.id='today' AND src.org=''))
         AND NOT EXISTS(SELECT 1 FROM bot_renderer_settings WHERE bot=s.id AND paused=1)",
        params![bot,scope.space],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(error)?.ok_or("Choose an active bot in scope.")?;
    if org != visible_org {
        return Err("Choose a visible bot.".into());
    }
    if scope.project && !crate::today::bots::covers(&tx, bot, &visible_org, &scope.space)? {
        return Err("This project is outside the bot’s approved scope.".into());
    }
    let queued_text = if scope.project {
        let project_name: String = tx
            .query_row("SELECT name FROM spaces WHERE id=?", [&scope.space], |r| {
                r.get(0)
            })
            .map_err(error)?;
        let branch = crate::organizations::project_git::active_branch(&tx, ctx.thread)
            .ok()
            .flatten();
        let packet = json!({
            "t2ePacket": "project_handoff/v1",
            "projectId": scope.space,
            "projectName": project_name,
            "sourceThread": ctx.thread,
            "branch": branch,
            "instruction": text,
        });
        format!("Project handoff context (JSON): {packet}\nUser instruction:\n{text}")
    } else {
        text.clone()
    };
    let prior: Option<(String, String)> = tx
        .query_row(
            "SELECT bot,thread FROM bot_handoffs WHERE source=? AND request=?",
            params![ctx.thread, request],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    let duplicate = prior.is_some();
    let target = if let Some((owner, id)) = prior {
        if owner != bot {
            return Err("This message was already handed off.".into());
        }
        id
    } else {
        let target = match tx
            .query_row(
                "SELECT id FROM threads WHERE space=? AND archived=0 ORDER BY rowid DESC LIMIT 1",
                [bot],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(error)?
        {
            Some(id) => id,
            None => new_thread(&tx, bot, &name)?,
        };
        let mut options = ctx.options.fresh();
        if let Some(value) = runner {
            options.runner = serde_json::from_value(json!(value)).map_err(error)?;
        }
        let row = followups::add(&tx, &target, &queued_text, options)?;
        tx.execute(
            "UPDATE followups SET request=? WHERE id=?",
            params![request, row["id"].as_i64()],
        )
        .map_err(error)?;
        tx.execute(
            "INSERT INTO bot_handoffs(request,source,bot,thread,prompt) VALUES(?,?,?,?,?)",
            params![request, ctx.thread, bot, target, text],
        )
        .map_err(error)?;
        target
    };
    tx.commit().map_err(error)?;
    if !duplicate {
        (ctx.notify)(Effect::Drain(&target));
    }
    Ok(
        json!({"handedOff":true,"botId":bot,"bot":name,"sessionId":target,"duplicate":duplicate,
        "show":format!("```t2e-handoff\n{}\n```",json!({"botId":bot})),
        "note":"Include the returned show block and end the turn. The bot will do the work."}),
    )
}
