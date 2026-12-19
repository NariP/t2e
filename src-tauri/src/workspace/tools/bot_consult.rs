use super::{error, Context, Effect, Result, Scope};
use crate::today::bots;
use crate::workspace::model::{new_thread, relay};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConsultInput {
    id: Option<String>,
    name: Option<String>,
    question: String,
    request_id: Option<String>,
    #[serde(default)]
    dry_run: bool,
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let input: ConsultInput =
        serde_json::from_value(args.clone()).map_err(|e| format!("bot_consult: {e}"))?;
    let question = input.question.trim();
    if question.is_empty() || question.chars().count() > 4000 {
        return Err("bot_consult: provide a question (1..4000 characters).".into());
    }
    let hidden = crate::today::dialogue::privacy(ctx.root, &scope.org)?;
    let mut stmt = ctx
        .db
        .prepare(
            "SELECT s.id,s.name,s.org,s.memory,coalesce(json_extract(c.definition,'$.duty'),'')
             FROM spaces s LEFT JOIN bot_config c ON c.bot=s.id
             WHERE s.kind='bot' AND s.connected=1 AND s.org=?
             AND NOT EXISTS(SELECT 1 FROM bot_renderer_settings WHERE bot=s.id AND paused=1)
             ORDER BY s.name,s.id",
        )
        .map_err(error)?;
    let rows = stmt
        .query_map([&scope.org], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    drop(stmt);

    let wanted_id = input.id.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let wanted_name = input
        .name
        .as_deref()
        .map(str::trim)
        .map(|s| s.trim_start_matches('@'))
        .filter(|s| !s.is_empty());
    if wanted_id.is_none() && wanted_name.is_none() {
        return Err("bot_consult: pass bot id or name.".into());
    }
    let matched = rows.into_iter().find(|(id, name, _, _, _)| {
        !hidden.iter().any(|h| h == id)
            && wanted_id.map_or(true, |w| w == id)
            && wanted_name.map_or(true, |w| name.eq_ignore_ascii_case(w))
    });
    let Some((bot_id, bot_name, bot_org, bot_memory, bot_duty)) = matched else {
        return Err("bot_consult: no matching active bot in this organization.".into());
    };
    if scope.project && !bots::covers(ctx.db, &bot_id, &bot_org, &scope.space)? {
        return Err("bot_consult: this project is outside the bot's approved scope.".into());
    }

    let memory_preview: String = bot_memory.chars().take(1200).collect();
    if ctx.read_only || input.dry_run {
        return Ok(json!({
            "consulted": true,
            "dryRun": true,
            "botId": bot_id,
            "botName": bot_name,
            "responsibility": bot_duty,
            "memoryPreview": memory_preview,
        }));
    }
    let target_thread: String = match ctx
        .db
        .query_row(
            "SELECT id FROM threads WHERE space=? AND archived=0 ORDER BY rowid DESC LIMIT 1",
            [&bot_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?
    {
        Some(id) => id,
        None => {
            let tx = rusqlite::Transaction::new_unchecked(
                ctx.db,
                rusqlite::TransactionBehavior::Immediate,
            )
            .map_err(error)?;
            let id = new_thread(&tx, &bot_id, &bot_name)?;
            tx.commit().map_err(error)?;
            id
        }
    };

    let branch = if scope.project {
        crate::organizations::project_git::active_branch(ctx.db, ctx.thread)
            .ok()
            .flatten()
    } else {
        None
    };
    let packet = json!({
        "t2ePacket": "project_consult/v1",
        "projectId": if scope.project { Some(&scope.space) } else { None },
        "branch": branch,
        "sourceThread": ctx.thread,
        "question": question,
    });
    let instruction = format!(
        "Read-only consultation request from {}.\nContext packet (JSON): {packet}\nAnswer directly from your responsibility, memory, work log, and read-only project inspection. Do not edit files.",
        if scope.project { "project conversation" } else { "conversation" }
    );
    let request_id = input
        .request_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    let def = bots::definition(ctx.db, &bot_org, &bot_id)?;
    let mut options = ctx.options.fresh();
    if let Some(runner) = def.runner {
        options.runner = runner;
    }
    relay::send_action(
        ctx.db,
        ctx.thread,
        &target_thread,
        "ask",
        &instruction,
        &request_id,
        options,
    )?;
    (ctx.notify)(Effect::Drain(&target_thread));

    Ok(json!({
        "consulted": true,
        "botId": bot_id,
        "botName": bot_name,
        "sessionId": target_thread,
        "requestId": request_id,
        "responsibility": bot_duty,
        "memoryPreview": memory_preview,
        "note": "Consultation sent to the bot thread. Use wait_for { kind: \"session\", target: sessionId } or check replies when the bot responds.",
    }))
}

#[cfg(test)]
mod tests {
    use super::super::tests::{call_as, call_noting};
    use crate::workspace::model::database;
    use serde_json::json;

    #[test]
    fn f02_02_project_can_consult_covered_resident_bot_and_rejects_out_of_scope_bot() {
        let home = tempfile::tempdir().unwrap();
        let db = database(home.path()).unwrap();
        db.execute_batch(
            "INSERT INTO spaces(id,kind,name,org,memory) VALUES
             ('p1','project','Web App','one',''),
             ('p2','project','Mobile App','one',''),
             ('b1','bot','QA Bot','one','Always verify migrations'),
             ('b2','bot','Other Bot','one','Scope restricted');
             INSERT INTO bot_config(bot,definition,revision) VALUES
             ('b1','{\"name\":\"QA Bot\",\"duty\":\"Review quality\",\"skills\":[],\"projects\":[\"p1\"],\"runner\":null}',1),
             ('b2','{\"name\":\"Other Bot\",\"duty\":\"Other only\",\"skills\":[],\"projects\":[\"p2\"],\"runner\":null}',1);
             INSERT INTO threads(id,space,title) VALUES
             ('work-1','p1','Implement feature'),
             ('bot-chat-1','b1','QA Home');",
        )
        .unwrap();

        let drains = std::cell::RefCell::new(Vec::new());
        let notify = |effect: super::Effect| {
            if let super::Effect::Drain(id) = effect {
                drains.borrow_mut().push(id.to_owned());
            }
        };

        let ok = call_noting(
            &db,
            "work-1",
            "bot_consult",
            &json!({"name":"@QA Bot","question":"Should we index the new column?","requestId":"c-1"}),
            &notify,
        );
        assert_eq!(ok["consulted"], true, "{ok}");
        assert_eq!(ok["botId"], "b1");
        assert_eq!(ok["sessionId"], "bot-chat-1");
        assert!(ok["memoryPreview"]
            .as_str()
            .unwrap()
            .contains("Always verify migrations"));
        assert_eq!(*drains.borrow(), vec!["bot-chat-1"]);

        let denied = call_noting(
            &db,
            "work-1",
            "bot_consult",
            &json!({"id":"b2","question":"Check this"}),
            &|_| {},
        );
        assert!(denied["error"].as_str().is_some(), "{denied}");

        let dry = call_as(
            &db,
            "work-1",
            "bot_consult",
            &json!({"id":"b1","question":"Preview check"}),
            &notify,
            true,
        );
        assert_eq!(dry["consulted"], true, "{dry}");
        assert_eq!(dry["dryRun"], true, "{dry}");
        assert_eq!(*drains.borrow(), vec!["bot-chat-1"]);
    }
}
