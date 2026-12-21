use super::{error, Context, Effect, Result, Scope};
use crate::routines::{control, Action};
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

pub(super) fn save(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot save routines.".into());
    }
    if !scope.project {
        return Err("Routines are saved from a project conversation.".into());
    }
    let trigger = match args["afterRoutine"].as_str().filter(|id| !id.is_empty()) {
        Some(parent) => json!({
            "kind":"after",
            "on":args["afterStatus"].as_str().unwrap_or("success"),
            "parent":parent,
        }),
        None => {
            if let Some(expr) = args["cron"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                json!({
                    "kind":"cron",
                    "expr":expr,
                    "tz":args["tz"].as_str().filter(|s| !s.is_empty()),
                })
            } else if let Some(minutes) = args["intervalMinutes"].as_u64() {
                let anchor = args["nextRun"]
                    .as_str()
                    .and_then(|text| chrono::DateTime::parse_from_rfc3339(text).ok())
                    .map(|dt| dt.timestamp())
                    .unwrap_or_else(|| chrono::Utc::now().timestamp() + (minutes as i64) * 60);
                json!({"kind":"interval","minutes":minutes,"anchor":anchor})
            } else {
                let at = args["nextRun"]
                    .as_str()
                    .and_then(|text| chrono::DateTime::parse_from_rfc3339(text).ok())
                    .ok_or("nextRun must be an ISO 8601 time with an offset.")?
                    .timestamp();
                json!({"at":at,"kind":"clock","repeat":args["repeat"].as_str().unwrap_or("once"),"tz":args["tz"].as_str()})
            }
        }
    };
    let runner = match args["provider"].as_str() {
        Some(name) => json!(name),
        None => serde_json::to_value(ctx.options.runner).map_err(error)?,
    };
    let id = args["id"].as_str().filter(|id| !id.is_empty());
    let workflow = if args["workflowId"].is_null() {
        Value::Null
    } else {
        super::workflows::routine_reference(ctx, scope, args)?
    };
    let current_session = args.get("sessionId");
    let legacy_session = args.get("targetSessionId");
    if matches!((current_session, legacy_session), (Some(new), Some(old)) if new != old) {
        return Err("Choose one target session for the routine.".into());
    }
    let session = current_session
        .or(legacy_session)
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty());
    let action: Action = serde_json::from_value(json!({
        "enabled":args["enabled"].as_bool().unwrap_or(true),
        "id":id,
        "kind":"save",
        "spec":{
            "artifactRef":workflow,
            "name":args["name"].as_str().unwrap_or(""),
            "options":{"effort":null,"model":"","runner":runner},
            "spaceId":scope.space,
            "prompt":args["prompt"].as_str().unwrap_or(""),
            "purpose":args["purpose"].as_str().filter(|p| !p.is_empty()),
            "precheck":args.get("precheck").cloned().unwrap_or(Value::Null),
            "sessionId":session,
            "trigger":trigger,
            "whenBusy":args.get("whenBusy").cloned().unwrap_or(json!("queue")),
        },
    }))
    .map_err(|_| "The routine has a field t2e does not accept.".to_owned())?;
    let before = control(ctx.root, &scope.org, Action::List)?;
    if let Some(existing_id) = id {
        if before
            .as_array()
            .into_iter()
            .flatten()
            .find(|row| row["id"] == existing_id)
            .is_some_and(|row| row["spec"]["spaceId"] != scope.space)
        {
            return Err("Choose a routine belonging to this project.".into());
        }
    }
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
