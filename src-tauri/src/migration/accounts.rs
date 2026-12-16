use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::{fs, path::Path};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metadata {
    id: String,
    pub source_org: String,
    kind: String,
    service: String,
    label: String,
    archived: bool,
}

pub fn preview(source: &Path) -> Result<(Vec<Metadata>, Vec<String>), String> {
    let path = source
        .canonicalize()
        .map_err(|e| e.to_string())?
        .join("vault.sqlite");
    match fs::symlink_metadata(&path) {
        Ok(m) if m.is_file() => {}
        Ok(_) => return Err("The account metadata database must be a regular file.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((vec![], vec![])),
        Err(e) => return Err(e.to_string()),
    }
    for suffix in ["vault.sqlite-wal", "vault.sqlite-journal"] {
        match fs::symlink_metadata(source.join(suffix)) {
            Ok(m) if !m.is_file() || m.len() > 0 => {
                return Err("Choose a checkpointed backup of the accounts database.".into())
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
    }
    let db = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;")
        .map_err(|e| e.to_string())?;
    let base:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='accounts' AND type='table' AND upper(sql) LIKE 'CREATE TABLE%')",[],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !base {
        return Err("Unrecognized account metadata table.".into());
    }
    let mut st=db.prepare("SELECT id,json_extract(body,'$.org'),json_extract(body,'$.kind'),json_extract(body,'$.service'),json_extract(body,'$.label'),coalesce(json_extract(body,'$.archived'),0) FROM accounts ORDER BY id").map_err(|e|e.to_string())?;
    let mut rows = st.query([]).map_err(|e| e.to_string())?;
    let mut found = Vec::new();
    let mut remaining = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let text = |i| row.get::<_, String>(i).map_err(|e| e.to_string());
        let kind = text(2)?;
        if !["password", "oauth", "api-key"].contains(&kind.as_str()) {
            remaining.push(format!("{} ({kind} connection) — this connection type needs a new account in the destination organization.", text(4)?));
            continue;
        }
        remaining.push(format!("Account {} ({}, {}) — reconnect in the destination organization. Passwords and keys are not imported.",text(4)?,text(3)?,text(1)?));
        found.push(Metadata {
            id: super::workspace::target_id("account", &text(0)?),
            source_org: text(1)?,
            kind,
            service: text(3)?,
            label: text(4)?,
            archived: row.get(5).map_err(|e| e.to_string())?,
        });
    }
    Ok((found, remaining))
}
