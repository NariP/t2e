use super::{error, organization, word, Context, Effect, Result, Scope};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;

pub mod folders;
mod managed;
mod transfer;

pub(crate) const CREATE_PROJECT_PURPOSE: &str = "createProject";

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot start or manage projects.".into());
    }
    let action = word(args, "action");
    let bot = crate::today::bots::calls::this_bot(ctx.db, ctx.thread)?;
    if bot.is_some() && !matches!(action.as_str(), "create" | "folder") {
        return Err("Bot chats can only create projects or set their default folder. Use bot_run to delegate work; connecting or disconnecting folders is unavailable.".into());
    }
    match action.as_str() {
        "folder" => folders::change(ctx, scope, args),
        "create" => managed::create(ctx, scope, args, bot.as_ref().map(|(id, _)| id.as_str())),
        "" | "start" => start(ctx, scope, args),
        "connect" => connect(ctx, scope, args),
        "disconnect" => disconnect(ctx, scope, args),
        _ => Err("Choose action: start, create, folder, connect or disconnect.".into()),
    }
}

fn validate_model(model: &str) -> Result<()> {
    if model.len() <= 150
        && model
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b':' | b'/'))
    {
        Ok(())
    } else {
        Err("Invalid model identifier.".into())
    }
}

fn thread_busy(db: &rusqlite::Connection, thread: &str) -> Result<bool> {
    let running: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM deliveries WHERE thread_id=? AND state='submitted') OR EXISTS(SELECT 1 FROM followups WHERE thread_id=? AND state IN ('running','sending'))",
            params![thread, thread],
            |r| r.get(0),
        )
        .map_err(error)?;
    if running {
        return Ok(true);
    }
    let has_jobs: bool = crate::workspace::model::table_exists(db, "run_jobs")?;
    if has_jobs {
        return db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM run_jobs WHERE thread_id=? AND state='running')",
                [thread],
                |r| r.get(0),
            )
            .map_err(error);
    }
    Ok(false)
}

fn project_busy(db: &rusqlite::Connection, project: &str) -> Result<bool> {
    let running: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM deliveries d JOIN threads t ON t.id=d.thread_id WHERE t.space_id=? AND d.state='submitted') OR EXISTS(SELECT 1 FROM followups f JOIN threads t ON t.id=f.thread_id WHERE t.space_id=? AND f.state IN ('running','sending'))",
            params![project, project],
            |r| r.get(0),
        )
        .map_err(error)?;
    if running {
        return Ok(true);
    }
    let has_jobs: bool = crate::workspace::model::table_exists(db, "run_jobs")?;
    if has_jobs {
        return db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM run_jobs j JOIN threads t ON t.id=j.thread_id WHERE t.space_id=? AND j.state='running')",
                [project],
                |r| r.get(0),
            )
            .map_err(error);
    }
    Ok(false)
}

fn start(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let project_id = args["projectId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify the projectId to start.")?;
    if scope.project && project_id != scope.space {
        return Err("Choose this conversation's project.".into());
    }
    let provider = word(args, "provider");
    if provider.parse::<crate::onboarding::RunnerId>().is_err() {
        return Err("provider must be claude, codex or gemini.".into());
    }
    let prompt = args["prompt"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify a non-empty prompt.")?;
    if prompt.chars().count() > 64000 {
        return Err("Prompt is limited to 64,000 characters.".into());
    }
    let model = args["model"].as_str().map(str::trim).unwrap_or("");
    validate_model(model)?;
    let effort = match args.get("effort") {
        None | Some(Value::Null) => Value::Null,
        Some(Value::String(s)) if s.trim().is_empty() => Value::Null,
        Some(Value::String(s)) => json!(s.trim().to_lowercase()),
        Some(_) => return Err("Invalid effort value.".into()),
    };
    let options: crate::workspace::Options = serde_json::from_value(json!({
        "runner": provider,
        "model": model,
        "effort": effort,
    }))
    .map_err(|_| "Invalid provider, model, or effort.")?;
    let (project_org, project_name): (String, String) = ctx
        .db
        .query_row(
            "SELECT org,name FROM spaces WHERE id=? AND kind='project' AND connected=1",
            [project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?
        .ok_or("Project is unavailable or disconnected.")?;
    if !scope.org.is_empty() && project_org != scope.org {
        return Err("Choose a project belonging to this conversation's organization.".into());
    }
    crate::today::dialogue::privacy(ctx.root, &project_org)?;
    let thread_id = if args.get("sessionId").is_some_and(|v| !v.is_null()) {
        let sid = args["sessionId"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("Invalid sessionId.")?;
        if sid == ctx.thread {
            return Err("Cannot start project work inside the current conversation.".into());
        }
        let open: bool = ctx
            .db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM threads WHERE id=? AND space_id=? AND archived=0)",
                params![sid, project_id],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !open {
            return Err("That conversation is not an open conversation of this project.".into());
        }
        sid.to_owned()
    } else {
        let first_line = prompt.lines().next().unwrap_or(prompt).trim();
        let title: String = first_line.chars().take(100).collect();
        let title = if title.is_empty() {
            project_name.as_str()
        } else {
            title.as_str()
        };
        crate::workspace::model::new_thread(ctx.db, project_id, title)?
    };
    if thread_busy(ctx.db, &thread_id)? {
        let queued = crate::workspace::model::followups::add(ctx.db, &thread_id, prompt, options)?;
        (ctx.notify)(Effect::Drain(&thread_id));
        return Ok(json!({
            "projectId": project_id,
            "sessionId": thread_id,
            "provider": provider,
            "started": false,
            "queued": true,
            "followUp": queued["id"],
        }));
    }
    let request = uuid::Uuid::new_v4().simple().to_string();
    (ctx.notify)(Effect::Start {
        thread: &thread_id,
        request: &request,
        text: prompt,
        options: Box::new(options),
    });
    Ok(json!({
        "projectId": project_id,
        "sessionId": thread_id,
        "provider": provider,
        "requestId": request,
        "started": true,
        "queued": false,
    }))
}

fn approval(
    ctx: &Context,
    args: &Value,
    call: &str,
    title: String,
    details: String,
    operation: &str,
) -> Result<Option<Value>> {
    let token = args.get("confirmToken").filter(|v| !v.is_null());
    if token.is_some_and(|v| !v.is_string()) {
        return Err("Invalid approval token.".into());
    }
    let tool = "projects";
    super::approval::granted(
        ctx,
        args,
        super::approval::Ask {
            tool,
            call,
            title,
            details,
            operation,
        },
    )
}

fn connect(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let org = organization(ctx.root, scope, args)?;
    let raw_path = args["path"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify an existing folder path to connect.")?;
    let folder =
        std::fs::canonicalize(Path::new(raw_path)).map_err(|_| "Choose an existing folder.")?;
    if !folder.is_dir() {
        return Err("Choose a folder.".into());
    }
    let canonical = folder.to_str().ok_or("Unsupported folder name.")?;
    let default_name = folder
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("Choose a named project folder.")?;
    let custom_name = if args.get("name").is_some_and(|v| !v.is_null()) {
        let name = args["name"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.chars().count() <= 256)
            .ok_or("Enter between 1 and 256 characters for name.")?;
        Some(name.to_owned())
    } else {
        None
    };
    let other_org: bool = ctx
        .db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM spaces WHERE path=?1 AND org<>?2)",
            params![canonical, org],
            |r| r.get(0),
        )
        .map_err(error)?;
    if other_org {
        return Err("Folder already belongs to another organization.".into());
    }
    let call_key = json!({
        "action": "connect",
        "org": org,
        "path": canonical,
        "name": custom_name,
    })
    .to_string();
    let display_name = custom_name.as_deref().unwrap_or(default_name);
    let language = crate::language::Language::read(ctx.root);
    if let Some(card) = approval(
        ctx,
        args,
        &call_key,
        language.fill(
            "Connect project · {display_name}",
            "프로젝트 연결 · {display_name}",
            &[("display_name", &display_name)],
        ),
        language.fill(
            "Organization: {org}\nFolder: {canonical}",
            "조직: {org}\n폴더: {canonical}",
            &[("org", &org), ("canonical", &canonical)],
        ),
        "create",
    )? {
        return Ok(card);
    }
    let connected = crate::workspace::model::project_folders::connect(ctx.db, &org, canonical)?;
    let id = connected["id"]
        .as_str()
        .ok_or("Failed to connect project.")?
        .to_owned();
    if let Some(name) = &custom_name {
        ctx.db
            .execute("UPDATE spaces SET name=? WHERE id=?", params![name, id])
            .map_err(error)?;
    }
    let saved_name: String = ctx
        .db
        .query_row("SELECT name FROM spaces WHERE id=?", [&id], |r| r.get(0))
        .map_err(error)?;
    Ok(json!({
        "connected": {
            "id": id,
            "name": saved_name,
            "org": org,
            "path": canonical,
        }
    }))
}

fn disconnect(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let project_id = args["projectId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify the projectId to disconnect.")?;
    if scope.project {
        return Err(if project_id == scope.space {
            "Cannot disconnect the current project from its own conversation."
        } else {
            "Disconnect another project from Today, not from this project conversation."
        }
        .into());
    }
    let (name, project_org, path): (String, String, String) = ctx
        .db
        .query_row(
            "SELECT name,org,coalesce(path,'') FROM spaces WHERE id=? AND kind='project' AND connected=1",
            [project_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(error)?
        .ok_or("Project is unavailable or already disconnected.")?;
    if !scope.org.is_empty() && project_org != scope.org {
        return Err("Choose a project belonging to this conversation's organization.".into());
    }
    crate::today::dialogue::privacy(ctx.root, &project_org)?;
    if project_busy(ctx.db, project_id)? {
        return Err(
            "This project has an active running conversation. Wait for it to finish before disconnecting."
                .into(),
        );
    }
    let call_key = json!({
        "action": "disconnect",
        "projectId": project_id,
        "org": project_org,
    })
    .to_string();
    let language = crate::language::Language::read(ctx.root);
    if let Some(card) = approval(
        ctx,
        args,
        &call_key,
        language.fill(
            "Disconnect project · {name}",
            "프로젝트 연결 해제 · {name}",
            &[("name", &name)],
        ),
        language.fill(
            "Organization: {project_org}\nFolder: {path}",
            "조직: {project_org}\n폴더: {path}",
            &[("project_org", &project_org), ("path", &path)],
        ),
        "delete",
    )? {
        return Ok(card);
    }
    if project_busy(ctx.db, project_id)? {
        return Err(
            "This project has an active running conversation. Wait for it to finish before disconnecting."
                .into(),
        );
    }
    let changed = ctx
        .db
        .execute(
            "UPDATE spaces SET connected=0 WHERE id=? AND kind='project' AND connected=1",
            [project_id],
        )
        .map_err(error)?;
    if changed != 1 {
        return Err("Project is unavailable or already disconnected.".into());
    }
    Ok(json!({
        "disconnected": {
            "id": project_id,
            "name": name,
            "org": project_org,
        }
    }))
}

#[cfg(test)]
#[path = "projects_tests.rs"]
mod tests;
