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
    if ctx.read_only && ["open", "write", "close"].contains(&action.as_str()) {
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
        "read" | "write" | "show" | "close" => {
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
                "close" => {
                    terminals.close(&id)?;
                    Ok(json!({"closed": true}))
                }
                _ => Ok(panels::opened(scope, args, "terminal", ui)),
            }
        }
        _ => Err("Choose action list, lock, keys, open, read, write, show or close.".into()),
    }
}

#[cfg(test)]
#[path = "terminals_tests.rs"]
mod tests;
