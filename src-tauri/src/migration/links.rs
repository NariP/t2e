use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, String>;

pub(super) struct Project {
    id: String,
    name: String,
    source_org: String,
    target: String,
    owner: String,
}

impl Project {
    pub(super) fn notice(&self) -> String {
        format!(
            "{} already has a connected folder. Choose organization {} for {} to merge it.",
            self.name, self.owner, self.source_org
        )
    }

    pub(super) fn resolve(self, orgs: &BTreeMap<String, String>) -> Result<(String, String)> {
        if orgs.get(&self.source_org) != Some(&self.owner) {
            return Err(self.notice());
        }
        Ok((self.id, self.target))
    }
}

pub(super) fn projects(source: &Connection, db: &Connection) -> Result<Vec<Project>> {
    let mut projects=source.prepare("SELECT id,json_extract(body,'$.name'),json_extract(body,'$.org'),json_extract(body,'$.path') FROM workspace_entities WHERE kind='project' AND NOT coalesce(json_extract(body,'$.assistant'),0)").map_err(|e|e.to_string())?;
    let mut lookup = db
        .prepare("SELECT path,id,org FROM spaces WHERE kind='project' AND connected=1 AND path IS NOT NULL")
        .map_err(|e| e.to_string())?;
    let rows = lookup
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut folders = BTreeMap::new();
    for row in rows {
        let (path, id, org) = row.map_err(|e| e.to_string())?;
        folders
            .entry(PathBuf::from(path))
            .and_modify(|folder| *folder = None)
            .or_insert(Some((id, org)));
    }
    let mut result = vec![];
    let rows = projects
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (id, name, source_org, path) = row.map_err(|e| e.to_string())?;
        if let Some(folder) = path
            .as_deref()
            .and_then(|path| folders.get(Path::new(path)))
        {
            let (target,owner)=folder.clone().ok_or("Multiple projects share this folder. Check the destination organization before importing.")?;
            result.push(Project {
                id,
                name,
                source_org,
                target,
                owner,
            });
        }
    }
    Ok(result)
}

#[derive(Default)]
pub(super) struct Links {
    pub(super) journal: BTreeMap<String, String>,
    pub(super) routines: BTreeMap<String, String>,
}

pub(super) fn collect(
    source: &Connection,
    journal: &[(String, String)],
    routines: &[(String, String)],
    deferred: &mut Vec<String>,
) -> Result<Links> {
    let mut links = Links::default();
    let mut origin=source.prepare("SELECT id FROM workspace_entities WHERE kind='message' AND id>=? AND id<? AND json_extract(body,'$.id')=? AND EXISTS(SELECT 1 FROM workspace_entities WHERE kind='session' AND id=?)").map_err(|e|e.to_string())?;
    for (id, raw) in journal {
        let body: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
        let Some(session) = body["source"]["sessionId"]
            .as_str()
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let message = body["source"]["messageId"].as_str().unwrap_or_default();
        let key = origin
            .query_row(
                params![
                    format!("{session}/"),
                    format!("{session}0"),
                    message,
                    session
                ],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(key) = key {
            links.journal.insert(id.clone(), key);
        } else {
            deferred.push(format!("Journal {id} has no source message in conversation {session}. The entry will be imported without a link."));
        }
    }
    let mut session = source
        .prepare("SELECT EXISTS(SELECT 1 FROM workspace_entities WHERE kind='session' AND id=?)")
        .map_err(|e| e.to_string())?;
    for (id, raw) in routines {
        let body: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
        let Some(target) = body["targetSessionId"].as_str().filter(|s| !s.is_empty()) else {
            continue;
        };
        if session
            .query_row([target], |r| r.get::<_, bool>(0))
            .map_err(|e| e.to_string())?
        {
            links.routines.insert(id.clone(), target.into());
        } else {
            deferred.push(format!("Routine {id} is missing conversation {target}. Choose a conversation before enabling it."));
        }
    }
    Ok(links)
}
