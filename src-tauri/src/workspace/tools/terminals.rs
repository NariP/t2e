#[path = "../build_lock.rs"]
mod build_lock;
use super::{panels, Context, Result, Scope};
use crate::organizations::terminal_keys::{self, Selection};
use crate::renderer::terminals::Terminals;
use serde_json::{json, Value};
use std::path::Path;

const READ_BYTES: usize = 16 * 1024;

type Open<'a> = dyn Fn(&Terminals, &Path, &str, &[Selection]) -> Result<String> + 'a;

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    call_with(
        ctx,
        scope,
        args,
        Terminals::shared(),
        &|terminals, root, project, keys| terminals.open_project_shell(root, project, keys),
    )
}

fn text(args: &Value, key: &str) -> Result<String> {
    args[key]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| format!("Add {key}."))
}

fn page(read: &Value) -> Value {
    let bytes: Vec<u8> = read["bytes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|n| n.as_u64().and_then(|n| u8::try_from(n).ok()))
        .collect();
    let mut cut = bytes.len().min(READ_BYTES);
    while cut < bytes.len() && cut > 0 && bytes[cut] & 0xC0 == 0x80 {
        cut -= 1;
    }
    let next = read["next"].as_u64().unwrap_or(0) - (bytes.len() - cut) as u64;
    json!({
        "text": String::from_utf8_lossy(&bytes[..cut]),
        "next": next,
        "more": cut < bytes.len(),
        "running": read["running"],
        "reset": read["reset"],
    })
}

const RUN_WAIT: u64 = 120;
const RUN_WAIT_MAX: u64 = 600;
const RUN_TAIL: usize = 8 * 1024;
const STILL_RUNNING: &str =
    "The command is still running. Read from next for more output; do not resend it.";

pub(super) fn wait_seconds(args: &Value) -> u64 {
    args["timeoutSeconds"]
        .as_f64()
        .map_or(RUN_WAIT, |s| (s.max(1.0) as u64).min(RUN_WAIT_MAX))
}

fn tail(bytes: &[u8]) -> String {
    let mut cut = bytes.len().saturating_sub(RUN_TAIL);
    while cut < bytes.len() && bytes[cut] & 0xC0 == 0x80 {
        cut += 1;
    }
    String::from_utf8_lossy(&bytes[cut..]).into_owned()
}

fn finished(output: &[u8], marker: &[u8]) -> Option<(usize, Option<i32>)> {
    let start = output.windows(marker.len()).position(|w| w == marker)?;
    let rest = &output[start + marker.len()..];
    let end = rest.iter().position(|&b| b == 0x1f)?;
    let code = std::str::from_utf8(&rest[..end]).ok()?.trim().parse().ok();
    Some((start, code))
}

fn run(
    ctx: &Context,
    project: &str,
    terminals: &Terminals,
    id: &str,
    args: &Value,
) -> Result<Value> {
    let input = text(args, "text")?;
    let command = input.trim_end();
    if command.trim().is_empty() {
        return Err("Add the command to run as text.".into());
    }
    let wait = std::time::Duration::from_secs(wait_seconds(args));
    let mut next = terminals.read(id, u64::MAX)?["next"].as_u64().unwrap_or(0);
    let token = uuid::Uuid::new_v4();
    let queued = match build_lock::heavy(command) {
        Some(heavy) => {
            let root = crate::storage::project_host::project_folder(ctx.root, project)?;
            let line = format!("{command}\n");
            build_lock::write_marked(ctx.db, &root, ctx.thread, id, &line, &heavy, token)?
        }
        None => {
            terminals.write(id, &build_lock::marked(command, token))?;
            Value::Null
        }
    };
    let marker = format!("\x1e{token} ").into_bytes();
    let deadline = std::time::Instant::now() + wait;
    let mut output = Vec::new();
    loop {
        let page = terminals.read(id, next)?;
        if page["reset"] == true {
            output.clear();
        }
        output.extend(
            page["bytes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|n| n.as_u64().and_then(|n| u8::try_from(n).ok())),
        );
        next = page["next"].as_u64().unwrap_or(next);
        if let Some((end, code)) = finished(&output, &marker) {
            return Ok(
                json!({"done":true,"timedOut":false,"exitCode":code,"tail":tail(&output[..end]),"next":next}),
            );
        }
        if page["running"] != true {
            return Ok(
                json!({"done":false,"running":false,"timedOut":false,"exitCode":null,"tail":tail(&output),"next":next,
                "note":"The shell ended before the command finished."}),
            );
        }
        if std::time::Instant::now() >= deadline {
            let mut result = json!({"done":false,"running":true,"timedOut":true,"exitCode":null,"tail":tail(&output),"next":next,"note":STILL_RUNNING});
            if queued["queued"] == true {
                result["queued"] = json!(true);
                result["lock"] = queued["lock"].clone();
            }
            return Ok(result);
        }
        if output.len() > 4 * RUN_TAIL {
            output.drain(..output.len() - 2 * RUN_TAIL);
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    terminals: &Terminals,
    open: &Open,
) -> Result<Value> {
    if !scope.project {
        return Err("Terminals belong to a project conversation.".into());
    }
    let action = super::word(args, "action");
    if ctx.read_only && ["open", "write", "run", "close"].contains(&action.as_str()) {
        return Err("This conversation is read-only; it can list and read terminals only.".into());
    }
    let project = scope.space.as_str();
    match action.as_str() {
        "lock" => {
            let root = crate::storage::project_host::project_folder(ctx.root, project)?;
            Ok(json!({"lock":build_lock::status(ctx.db,&root)?}))
        }
        "list" => Ok(json!({"projectId": project, "terminals": terminals.list(project)?})),
        "keys" => Ok(json!({"keys": terminal_keys::metadata(ctx.root, &scope.org)?})),
        "open" => {
            let keys: Vec<Selection> = match args.get("envSecrets").filter(|v| !v.is_null()) {
                Some(v) => serde_json::from_value(v.clone()).map_err(|_| {
                    "envSecrets is a list of {name, accountId}; take ids from terminal:{action:\"keys\"}."
                })?,
                None => vec![],
            };
            let id = open(terminals, ctx.root, project, &keys)?;
            terminals.bind_thread(&id, ctx.thread)?;
            let ui = json!({"projectId": project, "id": id});
            let mut result = panels::opened(scope, args, "terminal", ui);
            result["id"] = json!(id);
            result["projectId"] = json!(project);
            Ok(result)
        }
        "read" | "write" | "run" | "show" | "close" => {
            let id = text(args, "id")?;
            let ui = panels::terminal_ui(scope, terminals, &id)?;
            match action.as_str() {
                "read" => Ok(page(
                    &terminals.read(&id, args["since"].as_u64().unwrap_or(0))?,
                )),
                "write" => {
                    let input = text(args, "text")?;
                    if let Some(command) = build_lock::heavy(&input) {
                        let root = crate::storage::project_host::project_folder(ctx.root, project)?;
                        return build_lock::write(ctx.db, &root, ctx.thread, &id, &input, &command);
                    }
                    terminals.write(&id, &input)?;
                    Ok(json!({"written": true}))
                }
                "run" => run(ctx, project, terminals, &id, args),
                "close" => {
                    terminals.close(&id)?;
                    Ok(json!({"closed": true}))
                }
                _ => Ok(panels::opened(scope, args, "terminal", ui)),
            }
        }
        _ => Err("Choose action list, lock, keys, open, read, write, run, show or close.".into()),
    }
}

#[cfg(test)]
#[path = "terminals_tests.rs"]
mod tests;
