use super::{error, Context, Result, Scope};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS scripts(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))),org TEXT NOT NULL,scope TEXT NOT NULL,name TEXT NOT NULL,description TEXT NOT NULL,inputs TEXT NOT NULL,steps TEXT NOT NULL,version INTEGER NOT NULL,runs INTEGER NOT NULL DEFAULT 0,failures INTEGER NOT NULL DEFAULT 0,avg_ms INTEGER NOT NULL DEFAULT 0,last_at INTEGER,UNIQUE(org,scope,name))";
const NOT_STEPS: [&str; 4] = ["script_list", "script_run", "script_save", "wait_for"];
const MAX_STEPS: usize = 30;
const MAX_INPUTS: usize = 20;

fn setup(db: &Connection) -> Result<()> {
    db.execute_batch(SCHEMA).map_err(error)
}
fn usable(scope: &Scope) -> (&str, &str) {
    (&scope.org, &scope.space)
}
fn row(r: &rusqlite::Row) -> rusqlite::Result<Value> {
    let parse = |i: usize| -> rusqlite::Result<Value> {
        let text: String = r.get(i)?;
        Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
    };
    let scope: String = r.get(1)?;
    Ok(json!({
        "id": r.get::<_, String>(0)?,
        "scope": if scope == "global" { "global" } else { "project" },
        "name": r.get::<_, String>(2)?,
        "description": r.get::<_, String>(3)?,
        "inputs": parse(4)?,
        "steps": parse(5)?,
        "version": r.get::<_, i64>(6)?,
        "stats": {"runs": r.get::<_, i64>(7)?, "failures": r.get::<_, i64>(8)?, "avgMs": r.get::<_, i64>(9)?, "lastAt": r.get::<_, Option<i64>>(10)?},
    }))
}
const COLUMNS: &str = "id,scope,name,description,inputs,steps,version,runs,failures,avg_ms,last_at";
pub(super) fn list(db: &Connection, scope: &Scope) -> Result<Value> {
    setup(db)?;
    let (org, space) = usable(scope);
    let mut stmt = db
        .prepare(&format!(
            "SELECT {COLUMNS} FROM scripts WHERE org=? AND scope IN ('global',?) ORDER BY name"
        ))
        .map_err(error)?;
    let rows = stmt
        .query_map(params![org, space], row)
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    Ok(json!({"scripts": rows}))
}
pub(super) fn context(db: &Connection, scope: &Scope) -> Result<String> {
    let listed = list(db, scope)?;
    let lines: Vec<String> = listed["scripts"]
        .as_array()
        .into_iter()
        .flatten()
        .take(20)
        .map(|r| {
            let inputs = r["inputs"]
                .as_object()
                .map(|o| o.keys().cloned().collect::<Vec<_>>().join(", "))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "none".into());
            format!(
                "- {}: {} (inputs: {inputs})",
                r["name"].as_str().unwrap_or(""),
                r["description"].as_str().unwrap_or("")
            )
        })
        .collect();
    if lines.is_empty() {
        return Ok(String::new());
    }
    Ok(format!(
        "Saved scripts you can use here. Before calling the same tools one by one, run a matching script at once with script_run:\n{}",
        lines.join("\n")
    ))
}
fn find(db: &Connection, scope: &Scope, key: &str) -> Result<Value> {
    let (org, space) = usable(scope);
    db.query_row(
        &format!("SELECT {COLUMNS} FROM scripts WHERE org=? AND scope IN ('global',?) AND (name=? OR id=?) ORDER BY scope='global' LIMIT 1"),
        params![org, space, key, key],
        row,
    )
    .optional()
    .map_err(error)?
    .ok_or_else(|| "No saved script by that name here. Check script_list.".into())
}
pub(super) fn chosen(db: &Connection, scope: &Scope, args: &Value) -> Result<Value> {
    setup(db)?;
    let key = args["name"]
        .as_str()
        .or(args["id"].as_str())
        .ok_or("name is required.")?;
    find(db, scope, key)
}
fn placeholders(text: &str) -> Vec<String> {
    let mut out = vec![];
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else { break };
        out.push(after[..end].trim().to_owned());
        rest = &after[end + 2..];
    }
    out
}
fn lookup<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    let mut cur = root;
    for part in path.split('.').filter(|p| !p.is_empty()) {
        cur = match part.parse::<usize>() {
            Ok(i) if cur.is_array() => cur.get(i)?,
            _ => cur.get(part)?,
        };
    }
    Some(cur)
}
pub(super) fn render(value: &Value, env: &Value, preview: bool) -> Result<Value> {
    Ok(match value {
        Value::String(s) => {
            let mut out = String::new();
            let mut rest = s.as_str();
            while let Some(start) = rest.find("{{") {
                let after = &rest[start + 2..];
                let Some(end) = after.find("}}") else { break };
                let path = after[..end].trim();
                let raw = &rest[start..start + end + 4];
                out.push_str(&rest[..start]);
                if let Some(found) = lookup(env, path) {
                    if s.trim() == raw {
                        return Ok(found.clone());
                    }
                    match found.as_str() {
                        Some(text) => out.push_str(text),
                        None => out.push_str(&found.to_string()),
                    }
                } else if preview {
                    out.push_str(raw);
                } else {
                    return Err(format!("No value for {path}"));
                }
                rest = &after[end + 2..];
            }
            out.push_str(rest);
            Value::String(out)
        }
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|v| render(v, env, preview))
                .collect::<Result<_>>()?,
        ),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| Ok((k.clone(), render(v, env, preview)?)))
                .collect::<Result<_>>()?,
        ),
        other => other.clone(),
    })
}
fn check_steps(steps: &[Value], inputs: &Map<String, Value>) -> Result<()> {
    if steps.is_empty() || steps.len() > MAX_STEPS {
        return Err(format!("A script has 1 to {MAX_STEPS} steps."));
    }
    for (i, step) in steps.iter().enumerate() {
        let n = i + 1;
        let action = step["action"]
            .as_str()
            .ok_or_else(|| format!("Step {n} has no action."))?;
        if NOT_STEPS.contains(&action) || !super::is_available(action) {
            return Err(format!(
                "Step {n} uses {action}, which a script cannot run."
            ));
        }
        if !step["input"].is_object() {
            return Err(format!("Step {n} input must be an object."));
        }
        for cap in placeholders(&step["input"].to_string()) {
            if let Some(name) = cap.strip_prefix("inputs.") {
                if !inputs.contains_key(name.split('.').next().unwrap_or("")) {
                    return Err(format!("Step {n} uses the undeclared input {name}."));
                }
            } else if let Some(rest) = cap.strip_prefix("steps.") {
                let earlier: usize = rest
                    .split('.')
                    .next()
                    .and_then(|v| v.parse().ok())
                    .ok_or("Write a step reference as {{steps.N.path}}.")?;
                if earlier >= i {
                    return Err(format!("Step {n} can only use results of earlier steps."));
                }
            } else {
                return Err(format!("Unknown placeholder {{{{{cap}}}}}."));
            }
        }
    }
    Ok(())
}
pub(super) fn save(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot save scripts.".into());
    }
    if scope.org.is_empty() {
        return Err("Scripts must belong to an organization.".into());
    }
    let db = ctx.db;
    setup(db)?;
    let name = args["name"].as_str().unwrap_or("").trim();
    if name.is_empty() || name.chars().count() > 60 || name.contains('\n') {
        return Err("A script name has 1 to 60 characters on one line.".into());
    }
    let description: String = args["description"]
        .as_str()
        .unwrap_or("")
        .chars()
        .take(300)
        .collect();
    let target = match args["scope"].as_str() {
        Some("global") => "global".to_owned(),
        _ if scope.project => scope.space.clone(),
        _ => return Err("Save it with scope global outside a project.".into()),
    };
    let inputs = args["inputs"].as_object().cloned().unwrap_or_default();
    if inputs.len() > MAX_INPUTS
        || inputs.keys().any(|k| {
            k.is_empty()
                || k.len() > 40
                || !k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        })
    {
        return Err(format!(
            "Input names use letters, digits and underscores, at most {MAX_INPUTS}."
        ));
    }
    let steps = args["steps"].as_array().ok_or("steps is required.")?;
    check_steps(steps, &inputs)?;
    let version: i64 = db
        .query_row(
            "INSERT INTO scripts(org,scope,name,description,inputs,steps,version) VALUES(?,?,?,?,?,?,1)
             ON CONFLICT(org,scope,name) DO UPDATE SET description=excluded.description,inputs=excluded.inputs,steps=excluded.steps,version=version+1
             RETURNING version",
            params![
                scope.org,
                target,
                name,
                description,
                Value::Object(inputs).to_string(),
                Value::Array(steps.clone()).to_string()
            ],
            |r| r.get(0),
        )
        .map_err(error)?;
    Ok(
        json!({"name": name, "scope": if target == "global" { "global" } else { "project" }, "version": version}),
    )
}
pub(super) fn run(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    run_with(ctx, scope, args, |action, input| {
        Ok(super::call(ctx, action, input))
    })
}

pub(super) fn run_with(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    mut invoke: impl FnMut(&str, &Value) -> Result<Value>,
) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot run scripts.".into());
    }
    setup(ctx.db)?;
    let script = chosen(ctx.db, scope, args)?;
    let given = args["inputs"].as_object().cloned().unwrap_or_default();
    let mut inputs = Map::new();
    for (name, spec) in script["inputs"].as_object().into_iter().flatten() {
        let value = given.get(name).cloned().unwrap_or(spec["default"].clone());
        if value.is_null() {
            return Err(format!("Input {name} is required."));
        }
        inputs.insert(name.clone(), value);
    }
    let started = std::time::Instant::now();
    let mut results: Vec<Value> = vec![];
    let mut failure = None;
    let mut approval = None;
    let steps = script["steps"].as_array().cloned().unwrap_or_default();
    for (i, step) in steps.iter().enumerate() {
        let env = json!({"inputs": inputs, "steps": results});
        let outcome = render(&step["input"], &env, false).and_then(|input| {
            let action = step["action"].as_str().unwrap_or("");
            if NOT_STEPS.contains(&action) {
                return Err(format!("{action} cannot run inside a script."));
            }
            let value = invoke(action, &input)?;
            if value["approvalRequired"].is_object() || value["approvalRequired"] == true {
                approval = Some(value["approvalRequired"].clone());
                return Err("Approval required. Wait for confirmation before continuing.".into());
            }
            match value["error"].as_str() {
                Some(message) => Err(message.to_owned()),
                None => Ok(value),
            }
        });
        match outcome {
            Ok(value) => results.push(value),
            Err(message) => {
                failure = Some((i, message));
                break;
            }
        }
    }
    let ms = i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX);
    ctx.db
        .execute(
            "UPDATE scripts SET avg_ms=(avg_ms*runs+?)/(runs+1),runs=runs+1,failures=failures+?,last_at=unixepoch() WHERE id=?",
            params![ms, failure.is_some() as i64, script["id"].as_str()],
        )
        .map_err(error)?;
    let mut report = match failure {
        None => {
            json!({"ok": true, "script": script["name"], "version": script["version"], "elapsedMs": ms, "results": results})
        }
        Some((i, message)) => json!({
            "ok": false,
            "script": script["name"],
            "failedStep": i,
            "failedAction": steps[i]["action"],
            "error": message,
            "completedSteps": results.len(),
            "results": results,
            "next": "Do not repeat the completed steps. Continue from the failed step yourself; if the script is wrong, propose a fixed version with script_save.",
        }),
    };
    if let Some(card) = approval {
        report["approvalRequired"] = card;
        report["next"] =
            json!("Request approval for the stopped step. Do not repeat the completed steps.");
    }
    Ok(report)
}
