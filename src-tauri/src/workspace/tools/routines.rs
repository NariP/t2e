use super::{error, Context, Effect, Result, Scope};
use crate::routines::{control, Action};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
pub(super) fn list(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let org = super::organization(ctx.root, scope, args)?;
    let listed = control(ctx.root, &org, Action::List)?;
    if scope.project {
        let filtered: Vec<Value> = listed
            .as_array()
            .into_iter()
            .flatten()
            .filter(|row| row["spec"]["spaceId"].as_str() == Some(scope.space.as_str()))
            .cloned()
            .collect();
        return Ok(json!({"routines": filtered}));
    }
    Ok(json!({"routines": listed}))
}
pub(super) fn set_timezone(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot change schedule time zones.".into());
    }
    let tz = args["tz"]
        .as_str()
        .ok_or("Choose an IANA time zone.")?
        .to_owned();
    let org = super::organization(ctx.root, scope, args)?;
    let changed = control(
        ctx.root,
        &org,
        Action::SetTimezone {
            tz,
            correct_migration: args["correctMigration"].as_bool().unwrap_or(false),
        },
    )?;
    (ctx.notify)(Effect::Routines);
    Ok(changed)
}

fn schedule(args: &Value, kept: Option<&Value>) -> Result<Value> {
    if let Some(parent) = args["afterRoutine"].as_str().filter(|id| !id.is_empty()) {
        return Ok(json!({
            "kind":"after",
            "on":args["afterStatus"].as_str().unwrap_or("success"),
            "parent":parent,
        }));
    }
    if let Some(expr) = args["cron"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Ok(json!({
            "kind":"cron",
            "expr":expr,
            "tz":args["tz"].as_str().filter(|s| !s.is_empty()),
        }));
    }
    let next = args["nextRun"]
        .as_str()
        .and_then(|text| chrono::DateTime::parse_from_rfc3339(text).ok())
        .map(|dt| dt.timestamp());
    if let Some(minutes) = args["intervalMinutes"].as_u64() {
        let anchor =
            next.unwrap_or_else(|| crate::clock::moment().timestamp() + (minutes as i64) * 60);
        return Ok(json!({"kind":"interval","minutes":minutes,"anchor":anchor}));
    }
    let clock = kept.filter(|trigger| trigger["kind"] == "clock");
    let repeat = args["repeat"]
        .as_str()
        .or_else(|| clock.and_then(|trigger| trigger["repeat"].as_str()))
        .unwrap_or("once");
    if let Some(at) = next {
        return Ok(json!({"at":at,"kind":"clock","repeat":repeat,"tz":args["tz"].as_str()}));
    }
    let unchanged = kept.filter(|_| args["nextRun"].is_null());
    let Some(saved) = unchanged else {
        return Err("nextRun must be an ISO 8601 time with an offset.".into());
    };
    let mut trigger = saved.clone();
    if clock.is_some() {
        trigger["repeat"] = json!(repeat);
        if let Some(tz) = args["tz"].as_str().filter(|s| !s.is_empty()) {
            trigger["tz"] = json!(tz);
        }
    }
    Ok(trigger)
}
fn given<'a>(args: &'a Value, kept: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    args.get(key).or_else(|| kept.map(|spec| &spec[key]))
}
fn home(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    stored: Option<&Value>,
    org: String,
) -> Result<Scope> {
    let wanted = args["projectId"]
        .as_str()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let saved = stored.and_then(|row| row["spec"]["spaceId"].as_str());
    let space = match (scope.project, saved.or(wanted)) {
        (true, _) => scope.space.clone(),
        (false, Some(id)) => id.to_owned(),
        (false, None) => "today".to_owned(),
    };
    if [saved, wanted].into_iter().flatten().any(|id| id != space) {
        return Err("Choose a routine belonging to this project.".into());
    }
    let found: Option<(String, bool)> = ctx
        .db
        .query_row(
            "SELECT name,kind='project' FROM spaces WHERE id=?1 AND ((id='today' AND kind='today' AND org='') OR (org=?2 AND kind IN ('project','today') AND connected=1))",
            [&space, &org],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    let (name, project) = found.ok_or("Choose a project in this organization.")?;
    Ok(Scope {
        space,
        name,
        org,
        project,
    })
}
pub(super) fn save(ctx: &Context, here: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot save routines.".into());
    }
    let in_today: bool = ctx
        .db
        .query_row(
            "SELECT kind='today' FROM spaces WHERE id=?",
            [&here.space],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !here.project && !in_today {
        return Err("Routines are saved from a project or Today conversation.".into());
    }
    let id = args["id"].as_str().filter(|id| !id.is_empty());
    let default_owner = here.org.is_empty()
        && args["org"].is_null()
        && args["projectId"]
            .as_str()
            .is_none_or(|id| id.trim().is_empty());
    let org = if default_owner {
        super::validate_org(ctx.root, "personal")?;
        "personal".to_owned()
    } else {
        super::organization(ctx.root, here, args)?
    };
    let before = control(ctx.root, &org, Action::List)?;
    let stored = id.and_then(|id| {
        before
            .as_array()
            .into_iter()
            .flatten()
            .find(|row| row["id"] == id)
    });
    let scope = &home(ctx, here, args, stored, org)?;
    let kept = stored.map(|row| &row["spec"]);
    let trigger = schedule(args, kept.map(|spec| &spec["trigger"]))?;
    let saved_options = kept.map(|spec| &spec["options"]);
    let runner = match (args["provider"].as_str(), saved_options) {
        (Some(name), _) => json!(name),
        (None, Some(options)) => options["runner"].clone(),
        (None, None) => serde_json::to_value(ctx.options.runner).map_err(error)?,
    };
    let (model, effort) = match saved_options.filter(|options| options["runner"] == runner) {
        Some(options) => (options["model"].clone(), options["effort"].clone()),
        None => (json!(""), Value::Null),
    };
    let workflow = match (args.get("workflowId"), kept) {
        (None, Some(spec)) => spec["artifactRef"].clone(),
        (None | Some(Value::Null), _) => Value::Null,
        (Some(_), _) => super::workflows::routine_reference(ctx, scope, args)?,
    };
    let current_session = args.get("sessionId");
    let legacy_session = args.get("targetSessionId");
    if matches!((current_session, legacy_session), (Some(new), Some(old)) if new != old) {
        return Err("Choose one target session for the routine.".into());
    }
    let session = current_session
        .or(legacy_session)
        .or_else(|| kept.map(|spec| &spec["sessionId"]))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty());
    let text = |key: &str| {
        given(args, kept, key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned()
    };
    let enabled = args["enabled"]
        .as_bool()
        .or_else(|| stored.and_then(|row| row["enabled"].as_bool()))
        .unwrap_or(true);
    let action: Action = serde_json::from_value(json!({
        "enabled":enabled,
        "id":id,
        "kind":"save",
        "spec":{
            "artifactRef":workflow,
            "name":text("name"),
            "options":{"effort":effort,"model":model,"runner":runner},
            "spaceId":scope.space,
            "prompt":text("prompt"),
            "purpose":given(args, kept, "purpose").and_then(Value::as_str).filter(|p| !p.is_empty()),
            "precheck":given(args, kept, "precheck").cloned().unwrap_or(Value::Null),
            "sessionId":session,
            "trigger":trigger,
            "whenBusy":given(args, kept, "whenBusy").filter(|busy| !busy.is_null()).cloned().unwrap_or(json!("queue")),
        },
    }))
    .map_err(|_| "The routine has a field t2e does not accept.".to_owned())?;
    let after = control(ctx.root, &scope.org, action)?;
    (ctx.notify)(Effect::Routines);
    let known = |list: &Value| -> Vec<String> {
        list.as_array()
            .into_iter()
            .flatten()
            .filter_map(|row| row["id"].as_str().map(str::to_owned))
            .collect()
    };
    let earlier = known(&before);
    let saved = match id {
        Some(id) => id.to_owned(),
        None => known(&after)
            .into_iter()
            .find(|id| !earlier.contains(id))
            .ok_or("The routine was not saved.")?,
    };
    Ok(json!({"id":saved,"saved":true}))
}
pub(super) fn manage(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot change routines.".into());
    }
    let org = super::organization(ctx.root, scope, args)?;
    let id = args["id"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify the routine id.")?;
    let action = args["action"].as_str().map(str::trim).unwrap_or("");
    let operation = match action {
        "pause" => Action::Toggle {
            id: id.to_owned(),
            enabled: false,
        },
        "resume" => Action::Toggle {
            id: id.to_owned(),
            enabled: true,
        },
        "delete" => Action::Remove { id: id.to_owned() },
        _ => return Err("action must be pause, resume or delete.".into()),
    };
    let listed = control(ctx.root, &org, Action::List)?;
    let found = listed
        .as_array()
        .into_iter()
        .flatten()
        .find(|row| row["id"] == id)
        .ok_or("No such routine in this organization.")?;
    if scope.project && found["spec"]["spaceId"] != scope.space {
        return Err("Choose a routine belonging to this project.".into());
    }
    control(ctx.root, &org, operation)?;
    (ctx.notify)(Effect::Routines);
    Ok(json!({"id": id, "action": action, "ok": true}))
}
