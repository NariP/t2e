use super::{approval, error, Context, Result, Scope};
use crate::profile::ProfileRoot;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;

fn org_hidden(root: &Path, org: &str) -> Result<bool> {
    let preferences = ProfileRoot(root.to_path_buf())
        .read("preferences")
        .map_err(error)?;
    let privacy = preferences.as_ref().map(|p| &p["privacy"]);
    Ok(privacy.is_some_and(|p| {
        p["enabled"] == true
            && p["organizations"]
                .as_array()
                .is_some_and(|rows| rows.iter().any(|row| row == org))
    }))
}

fn list(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let filter_org = if !scope.org.is_empty() {
        if let Some(requested) = args["org"]
            .as_str()
            .map(str::trim)
            .filter(|o| !o.is_empty())
        {
            if requested != scope.org {
                return Err("Choose the account tag (org) of this conversation.".into());
            }
        }
        Some(scope.org.clone())
    } else if let Some(requested) = args["org"]
        .as_str()
        .map(str::trim)
        .filter(|o| !o.is_empty())
    {
        crate::today::dialogue::privacy(ctx.root, requested)?;
        Some(requested.to_owned())
    } else {
        None
    };
    let mut stmt = ctx
        .db
        .prepare(
            "SELECT s.id,s.name,s.org,coalesce(s.path,'') FROM spaces s JOIN imported_project_folders f ON f.project_id=s.id WHERE f.approved=0 AND s.kind='project' ORDER BY s.name,s.id",
        )
        .map_err(error)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    let mut projects = Vec::new();
    for (id, name, org, saved_path) in rows {
        if let Some(target) = &filter_org {
            if &org != target {
                continue;
            }
        } else if org_hidden(ctx.root, &org)? {
            continue;
        }
        projects.push(json!({
            "id": id,
            "name": name,
            "org": org,
            "savedPath": saved_path,
        }));
    }
    Ok(json!({ "projects": projects }))
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let id = args["id"].as_str().map(str::trim).filter(|s| !s.is_empty());
    let path = args["path"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if id.is_none() && path.is_none() {
        return list(ctx, scope, args);
    }
    let id = id.ok_or("Specify the imported project id to reconnect.")?;
    let path = path.ok_or("Specify an existing folder path to reconnect.")?;
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot reconnect projects.".into());
    }
    let (name, org, saved_path): (String, String, Option<String>) = ctx
        .db
        .query_row(
            "SELECT s.name,s.org,s.path FROM spaces s JOIN imported_project_folders f ON f.project_id=s.id WHERE s.id=?1 AND s.kind='project' AND f.approved=0",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(error)?
        .ok_or("This imported project is unavailable or already connected.")?;
    if !scope.org.is_empty() && org != scope.org {
        return Err(
            "Choose an imported project belonging to this conversation's organization.".into(),
        );
    }
    crate::today::dialogue::privacy(ctx.root, &org)?;
    let folder =
        std::fs::canonicalize(Path::new(path)).map_err(|_| "Choose an existing folder.")?;
    if !folder.is_dir() {
        return Err("Choose a folder.".into());
    }
    let canonical = folder.to_str().ok_or("Unsupported folder name.")?;
    let other_org: bool = ctx
        .db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM spaces WHERE path=?1 AND org<>?2 AND id<>?3)",
            params![canonical, org, id],
            |r| r.get(0),
        )
        .map_err(error)?;
    if other_org {
        return Err("Folder already belongs to another organization.".into());
    }
    let call_key = json!({
        "id": id,
        "org": org,
        "path": canonical,
    })
    .to_string();
    if let Some(token) = args["confirmToken"].as_str() {
        approval::check(ctx, "reconnect", token, &call_key)?;
        crate::workspace::model::imported_folders::connect(ctx.db, &org, canonical, Some(id))?;
        return Ok(json!({
            "reconnected": {
                "id": id,
                "name": name,
                "org": org,
                "path": canonical,
            }
        }));
    }
    let language = crate::language::Language::read(ctx.root);
    let previous = saved_path.as_deref().unwrap_or("");
    approval::ask(
        ctx,
        approval::Ask {
            tool: "reconnect",
            call: &call_key,
            title: language.text(
                format!("Reconnect imported project · {name}"),
                format!("이관 프로젝트 다시 연결 · {name}"),
            ),
            details: language.text(
                format!("Organization: {org}\nPrevious path: {previous}\nNew folder: {canonical}"),
                format!("조직: {org}\n이전 경로: {previous}\n새 폴더: {canonical}"),
            ),
            operation: "update",
        },
        None,
    )
}

#[cfg(test)]
#[path = "reconnect_tests.rs"]
mod tests;
