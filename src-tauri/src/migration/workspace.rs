use super::attachments;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};
use tempfile::TempDir;

type Counts = BTreeMap<String, u64>;
type Result<T> = std::result::Result<T, String>;
fn reason(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub ticket: String,
    pub counts: Counts,
    pub organizations: Vec<String>,
    pub deferred: Vec<String>,
    pub attached_messages: u64,
    pub preferences: BTreeMap<String, String>,
    pub accounts: Vec<super::accounts::Metadata>,
}

pub struct Staged {
    _directory: TempDir,
    file: PathBuf,
    attachments: attachments::Attachments,
    generated: Vec<super::generated::Output>,
    bots: Vec<(String, String)>,
    journal: Vec<(String, String)>,
    routines: Vec<(String, String)>,
    links: super::links::Links,
    pub preview: Preview,
}

impl Staged {
    pub(super) fn preview_connections(&mut self, db: &Connection) -> Result<()> {
        let source = read_only(&self.file)?;
        self.preview.deferred.extend(
            super::links::projects(&source, db)?
                .iter()
                .map(|p| p.notice()),
        );
        Ok(())
    }
}

fn read_only(path: &Path) -> Result<Connection> {
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(reason)?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")
        .map_err(reason)?;
    Ok(db)
}

fn require_closed_source(dir: &Path) -> Result<()> {
    for file in ["workspace.sqlite-wal", "workspace.sqlite-journal"] {
        match fs::symlink_metadata(dir.join(file)) {
            Ok(meta) if meta.len() != 0 || !meta.is_file() => {
                return Err(
                    "Select a closed, checkpointed backup. A transaction journal is still present."
                        .into(),
                )
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(reason(e)),
            _ => {}
        }
    }
    Ok(())
}

fn json_file<T: serde::de::DeserializeOwned>(source: &Path, name: &str) -> Result<Option<T>> {
    let path = source.join(name);
    let file = match fs::OpenOptions::new()
        .read(true)
        .custom_flags((rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK).bits() as i32)
        .open(path)
    {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    let meta = file.metadata().map_err(reason)?;
    if !meta.is_file() || meta.len() > 2097152 {
        return Err("This file exceeds the supported backup format.".into());
    }
    serde_json::from_reader(file.take(2097153))
        .map(Some)
        .map_err(reason)
}
fn sidecar(source: &Path, name: &str) -> Result<Vec<(String, String)>> {
    let values: Vec<Value> = json_file(source, name)?.unwrap_or_default();
    values
        .into_iter()
        .map(|body| Ok((field(&body, "id")?.to_owned(), body.to_string())))
        .collect()
}

pub fn prepare(source: &Path) -> Result<Staged> {
    require_closed_source(source)?;
    let mut input = fs::OpenOptions::new()
        .read(true)
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
        .open(source.join("workspace.sqlite"))
        .map_err(|_| "Select a backup folder containing a regular workspace.sqlite file.")?;
    let initial = input.metadata().map_err(reason)?;
    if !initial.is_file() || initial.len() == 0 {
        return Err("Invalid workspace backup.".into());
    }
    let directory = tempfile::Builder::new()
        .prefix("t2e-import-")
        .tempdir()
        .map_err(reason)?;
    let file = directory.path().join("workspace.sqlite");
    let mut output = fs::File::create_new(&file).map_err(reason)?;
    let copied = std::io::copy(&mut input, &mut output).map_err(reason)?;
    drop(output);
    if copied != initial.len()
        || input
            .metadata()
            .and_then(|m| m.modified())
            .map_err(reason)?
            != initial.modified().map_err(reason)?
    {
        return Err("The backup changed during preview. Select a completed backup.".into());
    }
    require_closed_source(source)?;
    let db = read_only(&file)?;
    let valid: String = db
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(reason)?;
    if valid != "ok" {
        return Err("The backup failed its SQLite consistency check.".into());
    }
    let table: Option<String> = db
        .query_row(
            "SELECT type FROM sqlite_schema WHERE name='workspace_entities'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(reason)?;
    if table.as_deref() != Some("table") {
        return Err("This backup does not contain the supported workspace entity table.".into());
    }
    let mut stmt = db
        .prepare("SELECT kind,count(*) FROM workspace_entities GROUP BY kind ORDER BY kind")
        .map_err(reason)?;
    let mut counts: Counts = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get::<_, i64>(1)? as u64)))
        .map_err(reason)?
        .collect::<rusqlite::Result<_>>()
        .map_err(reason)?;
    let mut stmt=db.prepare("SELECT DISTINCT json_extract(body,'$.org') FROM workspace_entities WHERE kind='project' ORDER BY 1").map_err(reason)?;
    let mut organizations: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .map_err(reason)?
        .collect::<rusqlite::Result<_>>()
        .map_err(reason)?;
    let (accounts, deferred_accounts) = super::accounts::preview(source)?;
    if !accounts.is_empty() {
        counts.insert("account".into(), accounts.len() as u64);
        organizations.extend(
            accounts
                .iter()
                .filter(|a| a.source_org != "shared")
                .map(|a| a.source_org.clone()),
        );
        organizations.sort();
        organizations.dedup();
    }
    let jobs = json_file(source, "app-api-jobs.json")?.unwrap_or_default();
    let task_refs = if !Vec::is_empty(&jobs) {
        json_file(source, "app-task-queue.json")?.unwrap_or_default()
    } else {
        vec![]
    };
    let (generated, deferred_jobs) =
        super::generated::stage(source, directory.path(), jobs, task_refs)?;
    if !generated.is_empty() {
        counts.insert("generated".into(), generated.len() as u64);
        organizations.extend(generated.iter().map(|f| f.org().to_owned()));
    }
    let routines = sidecar(source, "routines.json")?;
    if !routines.is_empty() {
        counts.insert("routine".into(), routines.len() as u64);
    }
    let bots = sidecar(source, "app-agent-bots.json")?;
    let journal = sidecar(source, "app-journal.json")?;
    for (_, raw) in &journal {
        let value: Value = serde_json::from_str(raw).map_err(reason)?;
        organizations.push(field(&value, "org")?.to_owned());
    }
    organizations.sort();
    organizations.dedup();
    if !journal.is_empty() {
        counts.insert("journal".into(), journal.len() as u64);
    }
    if !bots.is_empty() {
        counts.insert("bot".into(), bots.len() as u64);
    }
    let (preferences, omitted_preferences) =
        super::preferences::preview(json_file(source, "app-preferences.json")?)?;
    let attachment_files = attachments::prepare(source, directory.path(), &db)?;
    let attached_messages = attachment_files.len() as u64;
    let mut deferred: Vec<_> = counts
        .keys()
        .filter(|k| {
            ![
                "project", "bot", "memory", "session", "message", "account", "journal",
                "routine","generated",
            ]
            .contains(&k.as_str())
        })
        .map(|kind| format!("{kind} records have no destination. Keep the source backup and export these records separately."))
        .collect();
    for entry in fs::read_dir(source).map_err(reason)? {
        let name = entry
            .map_err(reason)?
            .file_name()
            .to_string_lossy()
            .into_owned();
        if ![
            "workspace.sqlite",
            "workspace.sqlite-wal",
            "workspace.sqlite-shm",
            "workspace.sqlite-journal",
            "vault.sqlite",
            "vault.sqlite-wal",
            "vault.sqlite-shm",
            "vault.sqlite-journal",
            "attachments",
            "app-journal.json",
            "app-api-jobs.json",
            "app-agent-bots.json",
            "app-preferences.json",
            "routines.json",
        ]
        .contains(&name.as_str())
        {
            let recovery = match name.as_str() {
                "generated" => "Only the local files referenced by the generation history are imported. Keep other files in the source backup.",
                "app-task-queue.json" => "Only generation-to-conversation links are imported. Review pending work in the source backup before rescheduling it.",
                _ => "This file has no automatic import. Keep the source backup and copy the records you need separately.",
            };
            deferred.push(format!("{name} — {recovery}"));
        }
    }
    let attachment_refs = attachment_files
        .values()
        .map(|files| files.len() as u64)
        .sum();
    if attachment_refs > 0 {
        counts.insert("attachmentReference".into(), attachment_refs);
    }
    if !preferences.is_empty() {
        counts.insert("preference".into(), preferences.len() as u64);
    }
    if omitted_preferences > 0 {
        deferred.push(format!("{omitted_preferences} preferences have unsupported values or no destination. Review settings after import."));
    }
    if !bots.is_empty() {
        deferred.push("Review imported bot permissions, cross-organization projects and autonomy before resuming automation.".into());
    }
    if deferred_jobs > 0 {
        deferred.push(format!("{deferred_jobs} generation jobs have no local copy. Recover completed results from their original provider before switching."));
    }
    deferred.extend(deferred_accounts);
    deferred.extend(
        preferences.keys().map(|key| {
            format!("Preference {key} — reapply this setting in the destination profile.")
        }),
    );
    let links = super::links::collect(&db, &journal, &routines, &mut deferred)?;
    super::sessions::preview(&db, &mut deferred)?;
    deferred.sort();
    Ok(Staged {
        _directory: directory,
        file,
        attachments: attachment_files,
        generated,
        bots,
        journal,
        routines,
        links,
        preview: Preview {
            ticket: uuid::Uuid::new_v4().to_string(),
            counts,
            organizations,
            deferred,
            attached_messages,
            preferences,
            accounts,
        },
    })
}

pub fn target_id(kind: &str, source: &str) -> String {
    let digest = Sha256::digest(format!("t2e-import/{kind}/{source}").as_bytes());
    digest[..16].iter().map(|b| format!("{b:02x}")).collect()
}

fn field<'a>(row: &'a Value, name: &str) -> Result<&'a str> {
    row[name]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("The backup is missing field {name}."))
}

fn mapped_id(db: &Connection, kind: &str, source: &str) -> Result<String> {
    db.query_row(
        "SELECT target FROM migration_ids WHERE kind=? AND source=?",
        params![kind, source],
        |row| row.get(0),
    )
    .map_err(|_| format!("The backup refers to a missing {kind}."))
}

pub(super) fn organization_today(db: &Connection, org: &str) -> Result<String> {
    let space = format!("today:{org}");
    db.execute(
        "INSERT OR IGNORE INTO spaces(id,org,kind,name) VALUES(?,?,'today','Today')",
        params![space, org],
    )
    .map_err(reason)?;
    let valid: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM spaces WHERE id=? AND kind='today' AND org=?)",
            params![space, org],
            |r| r.get(0),
        )
        .map_err(reason)?;
    if !valid {
        return Err("The destination Today space belongs to another organization.".into());
    }
    Ok(space)
}

#[cfg(test)]
pub fn apply(
    staged: &Staged,
    db: &mut Connection,
    orgs: &BTreeMap<String, String>,
) -> Result<Counts> {
    let root = db
        .path()
        .and_then(|p| Path::new(p).parent())
        .ok_or("Missing workspace profile.")?;
    let guard = crate::storage::maintenance::exclusive(root)?;
    apply_locked(staged, db, orgs, guard)
}

pub(super) fn apply_locked(
    staged: &Staged,
    db: &mut Connection,
    orgs: &BTreeMap<String, String>,
    _guard: crate::storage::maintenance::Exclusive,
) -> Result<Counts> {
    if staged
        .preview
        .organizations
        .iter()
        .any(|org| orgs.get(org).is_none_or(|id| id.trim().is_empty()))
    {
        return Err("Choose a destination for each source organization.".into());
    }
    let source = read_only(&staged.file)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(reason)?;
    let mut connected = super::links::projects(&source, &tx)?
        .into_iter()
        .map(|p| p.resolve(orgs))
        .collect::<Result<BTreeMap<_, _>>>()?;
    crate::storage::media::setup(&tx)?;
    crate::routines::model::install(&tx)?;
    crate::today::install(&tx)?;
    let mut routine_specs = Vec::new();
    tx.execute_batch("CREATE TABLE IF NOT EXISTS migration_ids(kind TEXT NOT NULL, source TEXT NOT NULL,target TEXT NOT NULL,digest BLOB NOT NULL,PRIMARY KEY(kind,source));").map_err(reason)?;
    super::bots::recover(&tx)?;
    let mut added = Counts::new();
    let mut existing = Counts::new();
    for kind in [
        "project", "bot", "memory", "session", "message", "journal", "routine",
    ] {
        let mut stmt = source
            .prepare("SELECT id,body FROM workspace_entities WHERE kind=? ORDER BY id")
            .map_err(reason)?;
        let rows: Box<dyn Iterator<Item = Result<(String, String)>> + '_> = if kind == "bot" {
            Box::new(staged.bots.iter().cloned().map(Ok))
        } else if kind == "routine" {
            Box::new(staged.routines.iter().cloned().map(Ok))
        } else if kind == "journal" {
            Box::new(staged.journal.iter().cloned().map(Ok))
        } else {
            Box::new(
                stmt.query_map([kind], |row| Ok((row.get(0)?, row.get(1)?)))
                    .map_err(reason)?
                    .map(|r| r.map_err(reason)),
            )
        };
        for record in rows {
            let (key, raw) = record?;
            let body: Value = serde_json::from_str(&raw).map_err(reason)?;
            let id = field(&body, "id")?;
            if kind != "message" && id != key {
                return Err("Record ID does not match its source key.".into());
            }
            let mut hasher = Sha256::new();
            hasher.update(raw.as_bytes());
            if kind == "project" {
                hasher.update([0]);
                hasher.update(
                    orgs.get(field(&body, "org")?)
                        .ok_or("Unknown organization.")?
                        .as_bytes(),
                );
            }
            let attachments = staged
                .attachments
                .get(&key)
                .filter(|_| kind == "message")
                .map(Vec::as_slice)
                .unwrap_or_default();
            attachments::include_content(&mut hasher, attachments);
            let digest = hasher.finalize().to_vec();
            let prior: Option<Vec<u8>> = tx
                .query_row(
                    "SELECT digest FROM migration_ids WHERE kind=? AND source=?",
                    params![kind, key],
                    |r| r.get(0),
                )
                .optional()
                .map_err(reason)?;
            if !attachments.is_empty() {
                attachments::record(&tx, &key, attachments)?;
                let target_counts = if prior.is_some() {
                    &mut existing
                } else {
                    &mut added
                };
                *target_counts
                    .entry("attachmentReference".into())
                    .or_default() += attachments.len() as u64;
            }
            if let Some(prior) = prior {
                if prior != digest {
                    return Err(format!("An imported {kind} has changed. Review the previous import before continuing."));
                }
                *existing.entry(kind.into()).or_default() += 1;
                if kind == "project" && body["assistant"] == true {
                    let now = organization_today(&tx, &orgs[field(&body, "org")?])?;
                    tx.execute("UPDATE migration_ids SET target=? WHERE kind='project' AND source=? AND target='today'",params![now,key]).map_err(reason)?;
                }
                if kind == "session" && body["kind"] != "bot-chat" {
                    let space = mapped_id(&tx, "project", field(&body, "projectId")?)?;
                    if space.starts_with("today:") {
                        tx.execute("UPDATE threads SET space=? WHERE space='today' AND id=(SELECT target FROM migration_ids WHERE kind='session' AND source=?)",params![space,key]).map_err(reason)?;
                    }
                }
                continue;
            }
            if kind == "project" {
                if let Some(existing_id) = connected.remove(id) {
                    tx.execute(
                        "INSERT INTO migration_ids VALUES(?,?,?,?)",
                        params![kind, key, existing_id, digest],
                    )
                    .map_err(reason)?;
                    *existing.entry(kind.into()).or_default() += 1;
                    continue;
                }
            }
            let mapped = match kind {
                "project" => {
                    let org = &orgs[field(&body, "org")?];
                    if body["assistant"].as_bool() == Some(true) {
                        organization_today(&tx, org)?
                    } else {
                        let target = target_id(kind, id);
                        let path = field(&body, "path")?;
                        if !Path::new(path).is_absolute() {
                            return Err("Project paths must be absolute.".into());
                        }
                        tx.execute("INSERT INTO spaces(id,kind,name,org,path,connected) VALUES(?,'project',?,?,?,0)",params![target,field(&body,"name")?,org,path]).map_err(reason)?;
                        tx.execute(
                            "INSERT INTO imported_project_folders(project) VALUES(?)",
                            [&target],
                        )
                        .map_err(reason)?;
                        target
                    }
                }
                "bot" => {
                    let target = target_id(kind, id);
                    let project = field(&body, "projectId")?;
                    let source_org:String=source.query_row("SELECT json_extract(body,'$.org') FROM workspace_entities WHERE kind='project' AND id=?",[project],|r|r.get(0)).map_err(|_|"A bot refers to a missing project.")?;
                    let owner = orgs
                        .get(&source_org)
                        .ok_or("Choose the bot's destination organization.")?;
                    let memory = body["memory"].as_str().unwrap_or("");
                    tx.execute("INSERT INTO spaces(id,kind,name,org,memory,connected) VALUES(?,'bot',?,?,?,1)",params![target,field(&body,"name")?,owner,memory]).map_err(reason)?;
                    super::bots::restore(
                        &tx,
                        &body,
                        &target,
                        &mapped_id(&tx, "project", project)?,
                        owner,
                        orgs,
                    )?;
                    target
                }
                "memory" => {
                    let parent = mapped_id(&tx, "project", field(&body, "projectId")?)?;
                    let title = body["title"].as_str().unwrap_or("").trim();
                    let content = body["content"]
                        .as_str()
                        .ok_or("Missing project memory content.")?;
                    let text = if title.is_empty() {
                        content.to_owned()
                    } else {
                        format!("{title}\n{content}")
                    };
                    tx.execute(
                        "INSERT INTO memories(space,category,body) VALUES(?,?,?)",
                        params![parent, field(&body, "kind")?, text],
                    )
                    .map_err(reason)?;
                    tx.last_insert_rowid().to_string()
                }
                "session" => {
                    let target = target_id(kind, id);
                    let parent = if body["kind"].as_str() == Some("bot-chat") {
                        match mapped_id(&tx, "bot", field(&body, "botId")?) {
                            Ok(bot_space) => bot_space,
                            Err(_) => mapped_id(&tx, "project", field(&body, "projectId")?)?,
                        }
                    } else {
                        mapped_id(&tx, "project", field(&body, "projectId")?)?
                    };
                    tx.execute(
                        "INSERT INTO threads(id,space,title,archived) VALUES(?,?,?,?)",
                        params![
                            target,
                            parent,
                            field(&body, "title")?,
                            body["archived"].as_bool().unwrap_or(false)
                        ],
                    )
                    .map_err(reason)?;
                    super::sessions::restore(&tx, &target, &body)?;
                    target
                }
                "routine" => {
                    let legacy_project = field(&body, "projectId")?;
                    let mut project = mapped_id(&tx, "project", legacy_project)?;
                    let org:String=source.query_row("SELECT json_extract(body,'$.org') FROM workspace_entities WHERE kind='project' AND id=?",[legacy_project],|row|row.get(0)).map_err(reason)?;
                    let organization = orgs
                        .get(&org)
                        .ok_or("Choose a destination for the routine.")?;
                    let target = target_id(kind, id);
                    let thread = staged
                        .links
                        .routines
                        .get(id)
                        .map(|s| mapped_id(&tx, "session", s))
                        .transpose()?;
                    if let Some(thread) = &thread {
                        if let Some(bot) = tx.query_row("SELECT s.id FROM threads t JOIN spaces s ON t.space=s.id WHERE t.id=? AND s.kind='bot' AND s.org=?", params![thread,organization],|r|r.get::<_,String>(0)).optional().map_err(reason)? {
                            project=bot;
                        }
                    }
                    let trigger = if let Some(parent) =
                        body["afterRoutine"].as_str().filter(|p| !p.is_empty())
                    {
                        serde_json::json!({"kind":"after","parent":target_id("routine",parent),"on":body["afterStatus"].as_str().unwrap_or("success")})
                    } else {
                        let at = chrono::DateTime::parse_from_rfc3339(field(&body, "nextRun")?)
                            .map_err(reason)?
                            .timestamp();
                        serde_json::json!({"kind":"clock","at":at,"repeat":field(&body,"repeat")?})
                    };
                    let spec:crate::routines::model::Definition=serde_json::from_value(serde_json::json!({"name":field(&body,"name")?,"project":project,"thread":thread,"prompt":field(&body,"prompt")?,"trigger":trigger,"options":{"runner":field(&body,"provider")?,"model":body["model"].as_str().unwrap_or(""),"effort":body["effort"]}})).map_err(|e|format!("Unsupported routine configuration: {e}"))?;
                    crate::routines::model::put(&tx, &target, organization, &spec, false)?;
                    routine_specs.push((target.clone(), organization.clone(), spec));
                    target
                }
                "journal" => {
                    let kind = field(&body, "kind")?;
                    let org = orgs
                        .get(field(&body, "org")?)
                        .ok_or("Choose a destination for the journal.")?;
                    let project = body["projectId"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(|p| mapped_id(&tx, "project", p))
                        .transpose()?
                        .filter(|id| id != "today" && !id.starts_with("today:"));
                    let origin = staged
                        .links
                        .journal
                        .get(id)
                        .map(|key| {
                            mapped_id(&tx, "message", key)?
                                .parse::<i64>()
                                .map_err(reason)
                        })
                        .transpose()?;
                    let day = field(&body, "date")?;
                    let valid: bool = tx
                        .query_row(
                            "SELECT length(?1)=10 AND date(?1,'+0 days') IS ?1",
                            [day],
                            |r| r.get(0),
                        )
                        .map_err(reason)?;
                    if !valid {
                        return Err("Invalid date in the journal backup.".into());
                    }
                    let evidence = if body["done"].as_bool() == Some(true) {
                        body["completion"]["evidence"]
                            .as_str()
                            .unwrap_or("Marked complete in the backup; no evidence recorded.")
                    } else {
                        ""
                    };
                    tx.execute("INSERT INTO journal(kind,org,project,day,tag,title,body,source,evidence) VALUES(?,?,?,?,?,?,?,?,?)",
                        params![kind,org,project,day,body["topic"].as_str().unwrap_or(""),field(&body,"title")?,body["content"].as_str().unwrap_or(""),origin,evidence]).map_err(reason)?;
                    tx.last_insert_rowid().to_string()
                }
                _ => {
                    let (thread, _) = key
                        .rsplit_once('/')
                        .ok_or("A message has an invalid conversation key.")?;
                    let target = target_id("session", thread);
                    let text = body["text"]
                        .as_str()
                        .ok_or("A message has no text field.")?;
                    tx.execute(
                        "INSERT INTO messages(thread,role,body,internal) VALUES(?,?,?,?)",
                        params![
                            target,
                            field(&body, "role")?,
                            text,
                            body["internal"].as_bool().unwrap_or(false)
                        ],
                    )
                    .map_err(|_| "A message could not be linked to its conversation.")?;
                    let message = tx.last_insert_rowid();
                    attachments::restore(&tx, &target, message, attachments)?;
                    message.to_string()
                }
            };
            tx.execute(
                "INSERT INTO migration_ids VALUES(?,?,?,?)",
                params![kind, key, mapped, digest],
            )
            .map_err(reason)?;
            *added.entry(kind.into()).or_default() += 1;
        }
    }
    let restored = super::generated::restore(&tx, &source, &staged.generated, orgs)?;
    if restored > 0 {
        added.insert("generated".into(), restored);
    }
    for (id, org, spec) in routine_specs {
        crate::routines::model::check(&tx, &id, &org, &spec)?;
    }
    let retained = staged.generated.len() as u64 - restored;
    if retained > 0 {
        existing.insert("generated".into(), retained);
    }
    tx.execute_batch("CREATE TABLE IF NOT EXISTS migration_last_report(singleton INTEGER PRIMARY KEY CHECK(singleton=1), report TEXT NOT NULL)").map_err(reason)?;
    let report = serde_json::json!({"counts":staged.preview.counts,"added":added,"existing":existing,"deferred":staged.preview.deferred});
    tx.execute("INSERT INTO migration_last_report VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET report=excluded.report",[report.to_string()]).map_err(reason)?;
    tx.commit().map_err(reason)?;
    Ok(added)
}
