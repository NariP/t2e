use crate::{profile::ProfileRoot, workspace::model};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};
mod parse;
pub mod skills;
#[cfg(test)]
mod tests;
type Result<T> = std::result::Result<T, String>;

pub(crate) const SCHEMA:&str="CREATE TABLE IF NOT EXISTS external_logs(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE, project TEXT NOT NULL,runner TEXT NOT NULL,remote_id TEXT NOT NULL,path TEXT NOT NULL,stamp TEXT NOT NULL DEFAULT '',error TEXT NOT NULL DEFAULT '',UNIQUE(runner,remote_id));
    CREATE TABLE IF NOT EXISTS external_items(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,source_key TEXT NOT NULL,message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,PRIMARY KEY(thread,source_key));";
fn open(root: &Path) -> Result<Connection> {
    model::database(root)
}
fn store(
    root: &Path,
    project: &str,
    path: &Path,
    log: parse::Log,
    expected: Option<&str>,
) -> Result<String> {
    let mut db = open(root)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let repo: String = tx
        .query_row(
            "SELECT path FROM spaces WHERE id=? AND kind='project' AND connected=1",
            [project],
            |r| r.get(0),
        )
        .map_err(|_| "Choose a connected project.")?;
    if std::fs::canonicalize(repo).map_err(|e| e.to_string())? != log.repo {
        return Err("The conversation belongs to a different repository.".into());
    }
    let old: Option<(String, String)> = tx
        .query_row(
            "SELECT thread,project FROM external_logs WHERE runner=? AND remote_id=?",
            params![log.runner, log.session],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if expected.is_some_and(|id| old.as_ref().is_none_or(|(existing, _)| existing != id)) {
        return Err("The source file no longer contains the linked conversation.".into());
    }
    let id = if let Some((id, owner)) = old {
        if owner != project {
            return Err("This conversation is linked to another project.".into());
        }
        id
    } else {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let title = log
            .entries
            .iter()
            .find(|e| e.role == "user")
            .map(|e| e.text.chars().take(90).collect::<String>())
            .unwrap_or_else(|| format!("{} conversation", log.runner));
        tx.execute(
            "INSERT INTO threads(id,space,title) VALUES(?,?,?)",
            params![id, project, title],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO external_logs(thread,project,runner,remote_id,path) VALUES(?,?,?,?,?)",
            params![id, project, log.runner, log.session, path.to_string_lossy()],
        )
        .map_err(|e| e.to_string())?;
        id
    };
    for entry in log.entries {
        let msg: Option<i64> = tx
            .query_row(
                "SELECT message FROM external_items WHERE thread=? AND source_key=?",
                params![id, entry.key],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(message) = msg {
            tx.execute(
                "UPDATE messages SET body=? WHERE id=? AND body<>?",
                params![entry.text, message, entry.text],
            )
            .map_err(|e| e.to_string())?;
        } else {
            tx.execute(
                "INSERT INTO messages(thread,role,body) VALUES(?,?,?)",
                params![id, entry.role, entry.text],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "INSERT INTO external_items(thread,source_key,message) VALUES(?,?,?)",
                params![id, entry.key, tx.last_insert_rowid()],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    tx.execute(
        "UPDATE external_logs SET path=?,stamp=?,error='' WHERE thread=?",
        params![path.to_string_lossy(), log.stamp, id],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id)
}
pub fn attach(root: &Path, project: &str, path: &Path) -> Result<String> {
    if std::fs::symlink_metadata(path)
        .map_err(|e| e.to_string())?
        .file_type()
        .is_symlink()
    {
        return Err("Choose the conversation file directly.".into());
    }
    let path = path.canonicalize().map_err(|e| e.to_string())?;
    let log = parse::read(&path)?;
    store(root, project, &path, log, None)
}
pub fn stop(root: &Path, project: &str, id: &str) -> Result<()> {
    open(root)?
        .execute(
            "DELETE FROM external_logs WHERE project=? AND thread=?",
            params![project, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}
pub fn list(root: &Path, project: &str) -> Result<Vec<Value>> {
    let db = open(root)?;
    let mut stm = db
        .prepare(
            "SELECT thread,runner,path,error FROM external_logs WHERE project=? ORDER BY thread",
        )
        .map_err(|e| e.to_string())?;
    let rows=stm.query_map([project],|r|Ok(json!({"thread":r.get::<_,String>(0)?,"runner":r.get::<_,String>(1)?,"file":Path::new(&r.get::<_,String>(2)?).file_name().and_then(|v|v.to_str()),"error":r.get::<_,String>(3)?}))).map_err(|e|e.to_string())?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(|e| e.to_string())
}
pub fn sync_all(root: &Path) -> Result<(usize, bool)> {
    let db = open(root)?;
    let mut st = db
        .prepare("SELECT thread,project,path,stamp,error FROM external_logs")
        .map_err(|e| e.to_string())?;
    let sources = st
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                PathBuf::from(r.get::<_, String>(2)?),
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    let count = sources.len();
    let mut changed = false;
    for (id, project, path, last, previous_error) in sources {
        if parse::stamp(&path).is_ok_and(|v| v == last) && previous_error.is_empty() {
            continue;
        }
        match parse::read(&path).and_then(|v| store(root, &project, &path, v, Some(&id))) {
            Ok(_) => changed = true,
            Err(error) if error != previous_error => {
                db.execute(
                    "UPDATE external_logs SET error=? WHERE thread=?",
                    params![error, id],
                )
                .map_err(|e| e.to_string())?;
                changed = true;
            }
            Err(_) => {}
        }
    }
    Ok((count, changed))
}
#[derive(Default)]
pub struct Monitor(tokio::sync::Notify);
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let path = app.state::<ProfileRoot>().0.clone();
        let signal = app.state::<Monitor>();
        loop {
            let root = path.clone();
            let (count, changed) = tauri::async_runtime::spawn_blocking(move || {
                if root.join("workspace.sqlite3").is_file() {
                    sync_all(&root)
                } else {
                    Ok((0, false))
                }
            })
            .await
            .ok()
            .and_then(|v| v.ok())
            .unwrap_or((1, false));
            if changed {
                let _ = app.emit("external-log-changed", ());
            }
            if count == 0 {
                signal.0.notified().await;
            } else {
                let _ =
                    tokio::time::timeout(std::time::Duration::from_secs(5), signal.0.notified())
                        .await;
            }
        }
    });
}
#[tauri::command]
pub async fn external_choose(
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    project: String,
) -> Result<Option<String>> {
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title("Link a Claude or Codex conversation")
        .add_filter("Conversation", &["jsonl"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    let root = root.0.clone();
    let path = file.path().to_owned();
    let id = tauri::async_runtime::spawn_blocking(move || attach(&root, &project, &path))
        .await
        .map_err(|e| e.to_string())??;
    app.state::<Monitor>().0.notify_one();
    Ok(Some(id))
}
#[tauri::command(async)]
pub fn external_sources(root: State<'_, ProfileRoot>, project: String) -> Result<Vec<Value>> {
    list(&root.0, &project)
}
#[tauri::command(async)]
pub fn external_stop(root: State<'_, ProfileRoot>, project: String, thread: String) -> Result<()> {
    stop(&root.0, &project, &thread)
}

pub fn search(
    root: &Path,
    project_id: &str,
    provider: &str,
    search: &str,
    cursor: Option<&str>,
) -> Result<Value> {
    let db = open(root)?;
    let offset = cursor
        .map(|v| v.parse::<u32>())
        .transpose()
        .map_err(|_| "Invalid page")?
        .unwrap_or(0);
    let mut stmt = db.prepare("SELECT t.id,t.title,s.path,(SELECT updated FROM thread_activity WHERE thread=t.id) FROM external_logs e JOIN threads t ON t.id=e.thread JOIN spaces s ON s.id=e.project WHERE s.connected=1 AND s.id=?1 AND e.runner=?2 AND instr(lower(t.title),lower(?3))>0 ORDER BY 4 DESC,t.id LIMIT 51 OFFSET ?4").map_err(|e|e.to_string())?;
    let mut rows = stmt.query_map(params![project_id,provider,search.trim(),offset], |r| Ok(json!({"id":r.get::<_,String>(0)?,"provider":provider,"title":r.get::<_,String>(1)?,"cwd":r.get::<_,String>(2)?,"updatedAt":r.get::<_,Option<String>>(3)?}))).map_err(|e|e.to_string())?.collect::<rusqlite::Result<Vec<_>>>().map_err(|e|e.to_string())?;
    let more = rows.len() > 50;
    rows.truncate(50);
    Ok(json!({"sessions":rows,"cursor":more.then(||(u64::from(offset)+50).to_string())}))
}

#[tauri::command(async)]
pub fn search_external_sessions(
    root: State<ProfileRoot>,
    project_id: String,
    provider: String,
    search: String,
    cursor: Option<String>,
) -> Result<Value> {
    self::search(&root.0, &project_id, &provider, &search, cursor.as_deref())
}

pub fn sync_one(root: &Path, session_id: &str) -> Result<Value> {
    let db = open(root)?;
    let (project,path,last):(String,String,String)=db.query_row("SELECT e.project,e.path,e.stamp FROM external_logs e JOIN spaces s ON s.id=e.project WHERE e.thread=? AND s.connected=1",[session_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"Choose a linked conversation.")?;
    let path = Path::new(&path);
    if parse::stamp(path)? == last {
        return Ok(json!({"status":"current"}));
    }
    store(root, &project, path, parse::read(path)?, Some(session_id))?;
    Ok(json!({"status":"updated"}))
}

#[tauri::command(async)]
pub fn sync_external_session(root: State<ProfileRoot>, session_id: String) -> Result<Value> {
    sync_one(&root.0, &session_id)
}
