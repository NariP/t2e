use super::{error, organization, word, Context, Result, Scope};
use crate::storage::{outputs, project_host};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;

const PREVIEW_SCHEMA: &str = "CREATE TABLE IF NOT EXISTS chat_previews(id TEXT PRIMARY KEY,org TEXT NOT NULL,project TEXT,source TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,bytes INTEGER NOT NULL DEFAULT 0,content TEXT,url TEXT,expires INTEGER,created INTEGER NOT NULL DEFAULT(unixepoch()));CREATE TABLE IF NOT EXISTS preview_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,call TEXT NOT NULL,expires INTEGER NOT NULL);DELETE FROM preview_approvals WHERE expires<unixepoch()";
const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_INLINE_BYTES: usize = 256 * 1024;

#[derive(Clone, Debug)]
pub(super) struct PreviewRow {
    pub id: String,
    pub org: String,
    pub project: Option<String>,
    pub source: String,
    pub name: String,
    pub kind: String,
    pub bytes: i64,
    pub content: Option<String>,
    pub url: Option<String>,
    pub expires: Option<i64>,
    pub created: i64,
}

impl PreviewRow {
    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "org": self.org,
            "projectId": self.project,
            "source": self.source,
            "name": self.name,
            "kind": self.kind,
            "bytes": self.bytes,
            "content": self.content,
            "url": self.url,
            "expires": self.expires,
            "created": self.created,
        })
    }
}

pub(super) trait Host {
    fn share(
        &self,
        ctx: &Context,
        org: &str,
        preview: &PreviewRow,
        minutes: u16,
    ) -> Result<(String, i64)>;
    fn revoke(&self, ctx: &Context, id: &str) -> Result<()>;
}

struct TailscaleHost;

impl Host for TailscaleHost {
    fn share(
        &self,
        ctx: &Context,
        org: &str,
        preview: &PreviewRow,
        minutes: u16,
    ) -> Result<(String, i64)> {
        if !crate::remote::is_enabled() {
            return Err("Turn on private remote access first.".into());
        }
        let (bytes, mime) = if let Some(text) = &preview.content {
            (text.as_bytes().to_vec(), "text/plain; charset=utf-8")
        } else {
            let pid = preview
                .project
                .as_deref()
                .ok_or("Preview file source requires a connected project.")?;
            let folder = project_host::project_folder(ctx.root, pid)?;
            let item = outputs::describe(&folder, Path::new(&preview.source))?;
            let file = outputs::checked_path(&folder, &item)?;
            let payload = crate::remote::previews::Payload::file(&file)?;
            (payload.bytes.to_vec(), payload.mime)
        };
        let (_id, url, expires) = crate::remote::share_preview(org, bytes, mime, minutes)?;
        Ok((url, expires))
    }

    fn revoke(&self, ctx: &Context, id: &str) -> Result<()> {
        let existing: Option<Option<String>> = ctx
            .db
            .query_row("SELECT url FROM chat_previews WHERE id=?", [id], |r| {
                r.get(0)
            })
            .optional()
            .map_err(error)?;
        if let Some(Some(url)) = existing {
            if let Some(parsed) = url
                .rsplit('/')
                .next()
                .and_then(|seg| uuid::Uuid::parse_str(seg).ok())
            {
                crate::remote::revoke_preview(parsed);
            }
        }
        Ok(())
    }
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    call_with(ctx, scope, args, &TailscaleHost)
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    host: &dyn Host,
) -> Result<Value> {
    ctx.db.execute_batch(PREVIEW_SCHEMA).map_err(error)?;
    let org = organization(ctx.root, scope, args)?;
    let raw = word(args, "action");
    let action = if raw.is_empty() { "list" } else { raw.as_str() };
    match action {
        "list" => list(ctx, scope, &org),
        "create" => create(ctx, scope, &org, args),
        "open" => open(ctx, scope, &org, args),
        "share" => share(ctx, scope, &org, args, host),
        "remove" => remove(ctx, scope, &org, args, host),
        _ => Err("preview_share action is list, create, open, remove, or share.".into()),
    }
}

fn is_secret_path(rel: &Path) -> bool {
    for part in rel.components() {
        let std::path::Component::Normal(seg) = part else {
            return true;
        };
        let Some(name) = seg.to_str() else {
            return true;
        };
        let lower = name.to_ascii_lowercase();
        if lower.starts_with('.')
            || lower == ".env"
            || lower.starts_with(".env.")
            || lower.ends_with(".env")
            || lower.contains("secret")
            || lower.contains("credential")
            || lower.contains("password")
            || lower.contains("private_key")
            || lower.starts_with("id_rsa")
            || lower.starts_with("id_ed25519")
        {
            return true;
        }
        if let Some(ext) = Path::new(&lower).extension().and_then(|e| e.to_str()) {
            if matches!(ext, "pem" | "key" | "p12" | "pfx" | "kdbx") {
                return true;
            }
        }
    }
    false
}

fn sanitize_inline_name(raw: Option<&str>, kind: &str) -> Result<String> {
    let default_name = if kind == "html" {
        "preview.html"
    } else {
        "preview.txt"
    };
    let Some(name) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(default_name.to_owned());
    };
    if name.len() > 120
        || name.starts_with('.')
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || name.chars().any(char::is_control)
    {
        return Err("Choose a simple preview filename without path separators.".into());
    }
    Ok(name.to_owned())
}

fn validate_project_file(
    ctx: &Context,
    project_id: &str,
    rel_path: &str,
) -> Result<(outputs::Output, Option<String>)> {
    let rel = Path::new(rel_path);
    if rel_path.trim().is_empty() || is_secret_path(rel) {
        return Err("Choose a non-secret relative file inside the connected project.".into());
    }
    let folder = project_host::project_folder(ctx.root, project_id)?
        .canonicalize()
        .map_err(error)?;
    let item = outputs::describe(&folder, rel)?;
    let file = outputs::checked_path(&folder, &item)?;
    if item.bytes > MAX_FILE_BYTES {
        return Err("Choose a file of at most 8 MiB.".into());
    }
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let inline = if matches!(ext.as_str(), "txt" | "md" | "csv" | "html" | "htm")
        && item.bytes <= MAX_INLINE_BYTES as u64
    {
        let bytes = std::fs::read(&file).map_err(error)?;
        if bytes.contains(&0) {
            return Err("Selected text file contains binary data.".into());
        }
        Some(
            String::from_utf8(bytes)
                .map_err(|_| "Selected text file is not valid UTF-8.".to_owned())?,
        )
    } else {
        None
    };
    Ok((item, inline))
}

fn load_preview(ctx: &Context, scope: &Scope, org: &str, id: &str) -> Result<PreviewRow> {
    let project_filter = scope.project.then_some(scope.space.as_str());
    ctx.db
        .query_row(
            "SELECT id,org,project,source,name,kind,bytes,content,url,expires,created FROM chat_previews WHERE id=?1 AND org=?2 AND (?3 IS NULL OR project=?3)",
            params![id, org, project_filter],
            |r| {
                Ok(PreviewRow {
                    id: r.get(0)?,
                    org: r.get(1)?,
                    project: r.get(2)?,
                    source: r.get(3)?,
                    name: r.get(4)?,
                    kind: r.get(5)?,
                    bytes: r.get(6)?,
                    content: r.get(7)?,
                    url: r.get(8)?,
                    expires: r.get(9)?,
                    created: r.get(10)?,
                })
            },
        )
        .optional()
        .map_err(error)?
        .ok_or_else(|| "Preview not found in this scope.".into())
}

fn list(ctx: &Context, scope: &Scope, org: &str) -> Result<Value> {
    let project_filter = scope.project.then_some(scope.space.as_str());
    let mut stmt = ctx
        .db
        .prepare("SELECT id,org,project,source,name,kind,bytes,content,url,expires,created FROM chat_previews WHERE org=?1 AND (?2 IS NULL OR project=?2) ORDER BY created DESC,rowid DESC")
        .map_err(error)?;
    let rows = stmt
        .query_map(params![org, project_filter], |r| {
            Ok(PreviewRow {
                id: r.get(0)?,
                org: r.get(1)?,
                project: r.get(2)?,
                source: r.get(3)?,
                name: r.get(4)?,
                kind: r.get(5)?,
                bytes: r.get(6)?,
                content: r.get(7)?,
                url: r.get(8)?,
                expires: r.get(9)?,
                created: r.get(10)?,
            })
        })
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    let previews: Vec<Value> = rows.iter().map(PreviewRow::to_json).collect();
    Ok(json!({ "org": org, "previews": previews }))
}

fn create(ctx: &Context, scope: &Scope, org: &str, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot create previews.".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let project = scope.project.then(|| scope.space.clone());
    let (source, name, kind, bytes, content) = if let Some(path) = args["path"].as_str() {
        if !scope.project {
            return Err("Creating a file preview requires a project conversation.".into());
        }
        let trimmed = path.trim();
        let (item, text) = validate_project_file(ctx, &scope.space, trimmed)?;
        let file_name = Path::new(&item.name)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&item.name)
            .to_owned();
        (item.name, file_name, item.kind, item.bytes as i64, text)
    } else if let Some(raw_content) = args["content"]
        .as_str()
        .or_else(|| args["html"].as_str())
        .or_else(|| args["text"].as_str())
    {
        if raw_content.trim().is_empty() || raw_content.len() > MAX_INLINE_BYTES {
            return Err("Preview content must be 1 to 262144 bytes.".into());
        }
        let raw_kind = word(args, "kind");
        let kind = if raw_kind.is_empty() {
            if args["html"].is_string() {
                "html"
            } else {
                "text"
            }
        } else if raw_kind == "text" || raw_kind == "html" {
            raw_kind.as_str()
        } else {
            return Err("Inline preview kind must be text or html.".into());
        };
        let name = sanitize_inline_name(args["name"].as_str(), kind)?;
        (
            "inline".to_owned(),
            name,
            kind.to_owned(),
            raw_content.len() as i64,
            Some(raw_content.to_owned()),
        )
    } else {
        return Err("Provide a project-relative path or inline content to preview.".into());
    };
    ctx.db
        .execute(
            "INSERT INTO chat_previews(id,org,project,source,name,kind,bytes,content) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![id, org, project, source, name, kind, bytes, content],
        )
        .map_err(error)?;
    let row = load_preview(ctx, scope, org, &id)?;
    Ok(json!({ "preview": row.to_json() }))
}

fn open(ctx: &Context, scope: &Scope, org: &str, args: &Value) -> Result<Value> {
    let id = args["id"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify the preview id to open.")?;
    let mut row = load_preview(ctx, scope, org, id)?;
    if row.source != "inline" {
        if let Some(pid) = row.project.as_deref() {
            let (item, text) = validate_project_file(ctx, pid, &row.source)?;
            row.bytes = item.bytes as i64;
            if text.is_some() {
                row.content = text;
            }
        }
    }
    Ok(json!({
        "preview": row.to_json(),
        "url": row.url,
        "expires": row.expires,
    }))
}

fn consume_approval(ctx: &Context, token: &str, call_key: &str) -> Result<()> {
    let used: Option<String> = ctx
        .db
        .query_row(
            "DELETE FROM preview_approvals WHERE token=? AND thread=? AND call=? AND expires>=unixepoch() RETURNING token",
            params![token, ctx.thread, call_key],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    if used.is_none() {
        return Err("This approval expired or does not match the request. Ask again.".into());
    }
    Ok(())
}

fn request_approval(
    ctx: &Context,
    call_key: &str,
    title: String,
    details: String,
    operation: &str,
) -> Result<Value> {
    let token = uuid::Uuid::new_v4().to_string();
    ctx.db
        .execute(
            "INSERT INTO preview_approvals(token,thread,call,expires) VALUES(?,?,?,unixepoch()+600)",
            params![token, ctx.thread, call_key],
        )
        .map_err(error)?;
    Ok(json!({
        "approvalRequired": {
            "title": title,
            "details": details,
            "operation": operation,
            "token": token,
        }
    }))
}

fn share(ctx: &Context, scope: &Scope, org: &str, args: &Value, host: &dyn Host) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot share previews.".into());
    }
    let id = args["id"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify the preview id to share.")?;
    let minutes_raw = args["minutes"].as_i64().unwrap_or(15);
    if !(1..=60).contains(&minutes_raw) {
        return Err("Choose a share duration from 1 to 60 minutes.".into());
    }
    let minutes = minutes_raw as u16;
    let row = load_preview(ctx, scope, org, id)?;
    if row.source != "inline" {
        if let Some(pid) = row.project.as_deref() {
            validate_project_file(ctx, pid, &row.source)?;
        }
    }
    let call_key = json!({
        "action": "share",
        "id": row.id,
        "org": org,
        "project": row.project,
        "minutes": minutes,
    })
    .to_string();
    if let Some(token) = args["confirmToken"].as_str() {
        consume_approval(ctx, token, &call_key)?;
        let (url, expires) = host.share(ctx, org, &row, minutes)?;
        ctx.db
            .execute(
                "UPDATE chat_previews SET url=?1, expires=?2 WHERE id=?3 AND org=?4",
                params![url, expires, row.id, org],
            )
            .map_err(error)?;
        return Ok(json!({
            "shared": {
                "id": row.id,
                "org": org,
                "url": url,
                "expires": expires,
                "minutes": minutes,
            }
        }));
    }
    request_approval(
        ctx,
        &call_key,
        format!("미리보기 공유 · {}", row.name),
        format!("조직: {org}\n대상: {}\n유효 시간: {minutes}분", row.source),
        "create",
    )
}

fn remove(ctx: &Context, scope: &Scope, org: &str, args: &Value, host: &dyn Host) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot remove previews.".into());
    }
    let id = args["id"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify the preview id to remove.")?;
    let row = load_preview(ctx, scope, org, id)?;
    let call_key = json!({
        "action": "remove",
        "id": row.id,
        "org": org,
        "project": row.project,
    })
    .to_string();
    if let Some(token) = args["confirmToken"].as_str() {
        consume_approval(ctx, token, &call_key)?;
        host.revoke(ctx, &row.id)?;
        ctx.db
            .execute(
                "DELETE FROM chat_previews WHERE id=?1 AND org=?2",
                params![row.id, org],
            )
            .map_err(error)?;
        return Ok(json!({ "removed": row.id }));
    }
    request_approval(
        ctx,
        &call_key,
        format!("미리보기 삭제 · {}", row.name),
        format!("조직: {org}\n대상: {}", row.source),
        "delete",
    )
}

#[cfg(test)]
#[path = "previews_tests.rs"]
mod tests;
