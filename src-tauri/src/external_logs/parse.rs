use super::Result;
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::OpenOptions,
    io::{BufRead, BufReader, Read},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};

pub(super) struct Entry {
    pub key: String,
    pub role: String,
    pub text: String,
}
pub(super) struct Log {
    pub runner: &'static str,
    pub session: String,
    pub repo: PathBuf,
    pub entries: Vec<Entry>,
    pub stamp: String,
}
pub(super) fn stamp(path: &Path) -> Result<String> {
    use std::os::unix::fs::MetadataExt;
    let m = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !m.is_file() {
        return Err("Choose a regular JSONL conversation file.".into());
    }
    Ok(format!(
        "{}:{}:{}:{}:{}",
        m.dev(),
        m.ino(),
        m.len(),
        m.mtime(),
        m.mtime_nsec()
    ))
}
fn text(value: &Value) -> String {
    match value {
        Value::String(s) => s.to_owned(),
        Value::Array(parts) => parts
            .iter()
            .filter(|p| {
                matches!(
                    p["type"].as_str(),
                    Some("text" | "input_text" | "output_text")
                )
            })
            .filter_map(|p| p["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}
pub(super) fn read(path: &Path) -> Result<Log> {
    if path.extension().and_then(|v| v.to_str()) != Some("jsonl") {
        return Err("Select a Claude or Codex JSONL conversation.".into());
    }
    let before = stamp(path)?;
    let f = OpenOptions::new()
        .read(true)
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
        .open(path)
        .map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(f);
    let mut identity = None;
    let mut entries = vec![];
    let mut seen = HashMap::new();
    loop {
        let mut line = String::new();
        if (&mut reader)
            .take(8 * 1024 * 1024 + 1)
            .read_line(&mut line)
            .map_err(|e| e.to_string())?
            == 0
        {
            break;
        }
        if line.len() > 8 * 1024 * 1024 {
            return Err("An external message exceeds the import limit.".into());
        }
        if line.trim().is_empty() {
            continue;
        }
        let row: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(_) if !line.ends_with('\n') => break,
            Err(_) => return Err("Invalid JSONL conversation row.".into()),
        };
        let ty = row["type"].as_str().unwrap_or("");
        let (provider, meta, id, cwd) = if ty == "session_meta" {
            (
                crate::onboarding::RunnerId::Codex.name(),
                &row["payload"],
                "id",
                "cwd",
            )
        } else {
            (
                crate::onboarding::RunnerId::Claude.name(),
                &row,
                "sessionId",
                "cwd",
            )
        };
        if let (Some(session), Some(folder)) = (meta[id].as_str(), meta[cwd].as_str()) {
            let session = uuid::Uuid::parse_str(session)
                .map_err(|_| "Invalid external conversation ID.")?
                .to_string();
            let repo = std::fs::canonicalize(folder)
                .map_err(|_| "Cannot identify the source repository.")?;
            let next = (provider, session, repo);
            if identity.as_ref().is_some_and(|v| v != &next) {
                return Err("Mixed external conversations or repositories.".into());
            }
            identity = Some(next);
        }
        let (msg, role, id) = if matches!(ty, "assistant" | "user")
            && row["isCompactSummary"] != true
            && row["isSidechain"] != true
        {
            (&row["message"], Some(ty), row["uuid"].as_str())
        } else if ty == "response_item" && row["payload"]["type"] == "message" {
            (
                &row["payload"],
                row["payload"]["role"].as_str(),
                row["payload"]["id"].as_str(),
            )
        } else {
            continue;
        };
        let Some(role @ ("user" | "assistant")) = role else {
            continue;
        };
        let body = text(&msg["content"]);
        if body.trim().is_empty() {
            continue;
        }
        let key = if let Some(id) = id {
            format!("id:{id}")
        } else {
            use sha2::{Digest, Sha256};
            let digest = format!("{:x}", Sha256::digest(line.trim_end().as_bytes()));
            let n = seen.entry(digest.clone()).or_insert(0);
            *n += 1;
            format!("sha:{digest}:{n}")
        };
        entries.push(Entry {
            key,
            role: role.into(),
            text: body,
        });
    }
    let (runner, session, repo) =
        identity.ok_or("No matching Claude or Codex conversation metadata.")?;
    Ok(Log {
        runner,
        session,
        repo,
        entries,
        stamp: before,
    })
}
