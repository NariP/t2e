use super::{approval, error, number, page, word, Context, Result, Scope};
use crate::storage::{
    outputs::{self, checked_path, Output},
    project_host::project_folder,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let isolated = crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some();
    call_with_policy(ctx, scope, args, isolated, &mut |path| {
        trash::delete(path).map_err(error)
    })
}

pub(super) fn call_with_policy(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    isolated: bool,
    trash_fn: &mut dyn FnMut(&Path) -> Result<()>,
) -> Result<Value> {
    if !scope.project {
        return Err("Project outputs belong to a project conversation.".into());
    }
    let raw = word(args, "action");
    let action = if raw.is_empty() { "list" } else { raw.as_str() };
    let folder = project_folder(ctx.root, &scope.space)?;
    match action {
        "list" => list(&folder, scope, args),
        "review" => review(ctx, &folder, scope, args),
        "trash" => trash_output(ctx, &folder, scope, args, isolated, trash_fn),
        _ => Err("project_outputs action is list, review, or trash.".into()),
    }
}

fn list(folder: &Path, scope: &Scope, args: &Value) -> Result<Value> {
    let items = outputs::outputs(folder)?;
    let total = items.len() as i64;
    let offset = number(args, "offset", 0, i64::MAX) as usize;
    let limit = number(args, "limit", 100, 200).max(1) as usize;
    let shown: Vec<Output> = items.into_iter().skip(offset).take(limit).collect();
    let count = shown.len();
    Ok(json!({
        "projectId": scope.space,
        "outputs": shown,
        "total": total,
        "nextOffset": page(offset as i64, count, total),
    }))
}

fn resolve_output(folder: &Path, args: &Value) -> Result<(Output, PathBuf)> {
    let item: Output = if let Some(raw) = args.get("output").filter(|v| !v.is_null()) {
        serde_json::from_value(raw.clone())
            .map_err(|_| "Specify output as {name, kind, bytes, version}.".to_owned())?
    } else if let Some(name) = args["name"]
        .as_str()
        .or_else(|| args["path"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let items = outputs::outputs(folder)?;
        let found = items
            .into_iter()
            .find(|o| o.name == name)
            .ok_or_else(|| "Output not found in this project.".to_owned())?;
        if let Some(version) = args["version"].as_str() {
            if version != found.version {
                return Err("Result changed. Refresh the project results.".into());
            }
        }
        found
    } else {
        return Err("Specify the project output (name or output object).".into());
    };
    let listed = outputs::outputs(folder)?;
    if !listed.iter().any(|o| o == &item) {
        return Err("Output not found or changed. Refresh the project results.".into());
    }
    let path = checked_path(folder, &item)?;
    Ok((item, path))
}

fn review(ctx: &Context, folder: &Path, scope: &Scope, args: &Value) -> Result<Value> {
    let (item, _) = resolve_output(folder, args)?;
    Ok(json!({
        "projectId": scope.space,
        "output": item,
        "summary": format!("{} ({}, {} bytes)", item.name, item.kind, item.bytes),
        "trashable": !ctx.read_only,
    }))
}

fn trash_output(
    ctx: &Context,
    folder: &Path,
    scope: &Scope,
    args: &Value,
    isolated: bool,
    trash_fn: &mut dyn FnMut(&Path) -> Result<()>,
) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot move outputs to Trash.".into());
    }
    if isolated {
        return Err("Finder Trash is disabled in isolated profiles.".into());
    }
    let (item, _) = resolve_output(folder, args)?;
    let call_key = json!({
        "project": scope.space,
        "name": item.name,
        "kind": item.kind,
        "bytes": item.bytes,
        "version": item.version,
    })
    .to_string();
    if let Some(token) = args["confirmToken"].as_str() {
        approval::check(ctx, "deliverables", token, &call_key)?;
        let path = checked_path(folder, &item)?;
        trash_fn(&path)?;
        return Ok(json!({ "trashed": item }));
    }
    let language = crate::language::Language::read(ctx.root);
    let (project, name, kind, bytes, version) = (
        &scope.name,
        &item.name,
        &item.kind,
        item.bytes,
        &item.version,
    );
    approval::ask(
        ctx,
        approval::Ask {
            tool: "deliverables",
            call: &call_key,
            title: language.text(
                format!("Move project output to the Trash · {name}"),
                format!("프로젝트 산출물 휴지통으로 이동 · {name}"),
            ),
            details: language.text(
                format!("Project: {project}\nFile: {name}\nKind: {kind}\nSize: {bytes} bytes\nVersion: {version}"),
                format!("프로젝트: {project}\n파일: {name}\n종류: {kind}\n크기: {bytes} bytes\n버전: {version}"),
            ),
            operation: "delete",
        },
        None,
    )
}

#[cfg(test)]
#[path = "deliverables_tests.rs"]
mod tests;
