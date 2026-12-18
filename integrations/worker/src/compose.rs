use crate::{error, validate_id, Result, Service};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

pub(crate) fn prepare(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS compose_recipes(org TEXT NOT NULL,recipe TEXT NOT NULL,path TEXT NOT NULL,PRIMARY KEY(org,recipe));
      CREATE TABLE IF NOT EXISTS compose_jobs(ticket TEXT PRIMARY KEY,org TEXT NOT NULL,recipe TEXT NOT NULL,state TEXT NOT NULL,expires INTEGER NOT NULL,revision TEXT NOT NULL,services TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS compose_active ON compose_jobs(org,recipe) WHERE state IN('running','queued');").map_err(error)
}
fn fixed(recipe: &str) -> Result<()> {
    validate_id(recipe).map_err(|_| "Use a recipe name of letters, digits, '.', '_' or '-'".into())
}
fn registered(db: &Connection, org: &str, recipe: &str) -> Result<()> {
    db.query_row(
        "SELECT 1 FROM compose_recipes WHERE org=? AND recipe=?",
        params![org, recipe],
        |_| Ok(()),
    )
    .optional()
    .map_err(error)?
    .ok_or_else(|| "Register this Compose recipe on the server".into())
}
pub(crate) fn list(db: &Connection, org: &str) -> Result<Value> {
    let mut rows = db
        .prepare("SELECT recipe FROM compose_recipes WHERE org=? ORDER BY recipe")
        .map_err(error)?;
    let recipes = rows
        .query_map([org], |r| r.get::<_, String>(0))
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    Ok(json!({ "recipes": recipes }))
}
fn checked_path(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute()
        || !path.symlink_metadata().is_ok_and(|m| m.is_file())
        || path
            .components()
            .any(|e| matches!(e, std::path::Component::ParentDir))
    {
        return Err("Register an absolute path to a regular Compose file".into());
    }
    path.canonicalize()
        .map_err(|_| "Registered Compose file is unavailable".into())
}
pub fn register(db: &Connection, org: &str, recipe: &str, path: &Path) -> Result<Value> {
    validate_id(org)?;
    fixed(recipe)?;
    let path = checked_path(path)?;
    db.execute("INSERT INTO compose_recipes VALUES(?,?,?) ON CONFLICT(org,recipe) DO UPDATE SET path=excluded.path", params![org,recipe,path.to_str().ok_or("Invalid file path")?]).map_err(error)?;
    Ok(json!({"registered":recipe}))
}
pub fn unregister(db: &Connection, org: &str, recipe: &str) -> Result<Value> {
    validate_id(org)?;
    fixed(recipe)?;
    db.execute(
        "DELETE FROM compose_recipes WHERE org=? AND recipe=?",
        params![org, recipe],
    )
    .map_err(error)?;
    Ok(json!({"removed":recipe}))
}
pub(crate) fn preview(
    db: &Connection,
    service: &dyn Service,
    now: i64,
    org: &str,
    recipe: &str,
) -> Result<Value> {
    fixed(recipe)?;
    registered(db, org, recipe)?;
    let manifest = service.compose(org, recipe, None)?;
    let rev = manifest["revision"]
        .as_str()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("Invalid recipe revision")?;
    let services = manifest["services"]
        .as_array()
        .filter(|arr| {
            !arr.is_empty()
                && arr.len() <= 256
                && arr
                    .iter()
                    .all(|v| v.as_str().is_some_and(|s| validate_id(s).is_ok()))
        })
        .ok_or("Invalid recipe services")?;
    db.execute(
        "DELETE FROM compose_jobs WHERE state='preview' AND expires<?",
        [now],
    )
    .map_err(error)?;
    let ticket:String=db.query_row("INSERT INTO compose_jobs VALUES(lower(hex(randomblob(16))),?,?,'preview',?,?,?) RETURNING ticket",params![org,recipe,now+300,rev,json!(services).to_string()],|r|r.get(0)).map_err(error)?;
    Ok(json!({"ticket":ticket,"state":"preview","revision":rev,"services":services}))
}
fn receipt(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(
        json!({"state":row.get::<_,String>(0)?,"ticket":row.get::<_,String>(1)?,"revision":row.get::<_,String>(2)?,"services":serde_json::from_str::<Value>(&row.get::<_,String>(3)?).unwrap_or(Value::Null)}),
    )
}
pub(crate) fn latest(db: &Connection, org: &str, recipe: &str) -> Result<Value> {
    fixed(recipe)?;
    db.query_row("SELECT state,ticket,revision,services FROM compose_jobs WHERE org=? AND recipe=? AND state!='preview' ORDER BY rowid DESC LIMIT 1",params![org,recipe],receipt).optional().map_err(error).map(|v|v.unwrap_or(json!({"state":"none"})))
}
pub(crate) fn commit(
    db: &mut Connection,
    now: i64,
    org: &str,
    recipe: &str,
    ticket: &str,
) -> Result<Value> {
    fixed(recipe)?;
    validate_id(ticket)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let changed=tx.execute("UPDATE compose_jobs SET state='queued' WHERE ticket=? AND org=? AND recipe=? AND state='preview' AND expires>=?",params![ticket,org,recipe,now]).map_err(|_|"A deployment for this recipe is already active")?;
    let result=tx.query_row("SELECT state,ticket,revision,services FROM compose_jobs WHERE ticket=? AND org=? AND recipe=?", params![ticket,org,recipe],receipt).optional().map_err(error)?.ok_or("Unknown deployment review")?;
    if changed == 0 && result["state"] == "preview" {
        return Err("Deployment review expired".into());
    }
    tx.commit().map_err(error)?;
    Ok(result)
}
pub(crate) fn tick(db: &Connection, service: &dyn Service) -> Result<usize> {
    let job=db.query_row("UPDATE compose_jobs SET state='running' WHERE ticket=(SELECT ticket FROM compose_jobs WHERE state='queued' ORDER BY rowid LIMIT 1) RETURNING ticket,org,recipe,revision",[],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?))).optional().map_err(error)?;
    let Some((ticket, org, recipe, revision)) = job else {
        return Ok(0);
    };
    let result = match service.compose(&org, &recipe, Some(&revision)) {
        Ok(_) => "complete",
        Err(_) => "failed",
    };
    db.execute(
        "UPDATE compose_jobs SET state=? WHERE ticket=?",
        params![result, ticket],
    )
    .map_err(error)?;
    Ok(1)
}
fn literal_dollars(value: &mut Value) {
    match value {
        Value::String(s) => *s = s.replace('$', "$$"),
        Value::Array(a) => a.iter_mut().for_each(literal_dollars),
        Value::Object(o) => o.values_mut().for_each(literal_dollars),
        _ => (),
    }
}
pub fn execute_with(
    db: &Connection,
    org: &str,
    recipe: &str,
    expected: Option<&str>,
    runner: &mut impl FnMut(&Path, Option<&[u8]>) -> Result<Vec<u8>>,
) -> Result<Value> {
    fixed(recipe)?;
    validate_id(org)?;
    let path: String = db
        .query_row(
            "SELECT path FROM compose_recipes WHERE org=? AND recipe=?",
            params![org, recipe],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?
        .ok_or("Register this Compose recipe on the server")?;
    let file = checked_path(Path::new(&path))?;
    if file != Path::new(&path) {
        return Err("Registered recipe path changed".into());
    }
    let raw = runner(&file, None)?;
    if raw.len() > 4 * 1024 * 1024 {
        return Err("Compose model exceeds 4 MiB".into());
    }
    let mut config: Value = serde_json::from_slice(&raw).map_err(|_| "Invalid Compose model")?;
    let services = config["services"]
        .as_object()
        .filter(|o| !o.is_empty() && o.len() <= 256 && o.keys().all(|s| validate_id(s).is_ok()))
        .ok_or("Invalid Compose services")?
        .keys()
        .cloned()
        .collect::<Vec<_>>();
    let mut hash = Sha256::new();
    hash.update(path.as_bytes());
    hash.update([0]);
    hash.update(serde_json::to_vec(&config).map_err(error)?);
    let revision = format!("{:x}", hash.finalize());
    if let Some(v) = expected {
        if v != revision {
            return Err("Compose configuration changed; review it again".into());
        }
        literal_dollars(&mut config);
        runner(&file, Some(&serde_json::to_vec(&config).map_err(error)?))?;
    }
    Ok(json!({"revision":revision,"services":services}))
}
pub fn docker_path(configured: Option<PathBuf>, system: &[&Path]) -> Result<PathBuf> {
    match configured {
        Some(path) if path.is_file() => Ok(path),
        Some(_) => Err("The configured Docker executable is missing".into()),
        None => system
            .iter()
            .find(|p| p.is_file())
            .map(|p| p.to_path_buf())
            .ok_or_else(|| "Install Docker with Compose v2 on the server".into()),
    }
}
pub fn docker(file: &Path, config: Option<&[u8]>) -> Result<Vec<u8>> {
    let executable = docker_path(
        std::env::var_os("T2E_WORKER_DOCKER").map(PathBuf::from),
        &[
            Path::new("/usr/bin/docker"),
            Path::new("/usr/local/bin/docker"),
        ],
    )?;
    docker_with(&executable, file, config)
}
pub fn docker_with(executable: &Path, file: &Path, config: Option<&[u8]>) -> Result<Vec<u8>> {
    let dir = file.parent().ok_or("Invalid recipe path")?;
    let mut cmd = Command::new(executable);
    cmd.current_dir(dir)
        .arg("compose")
        .arg("--project-directory")
        .arg(dir)
        .arg("-f")
        .stderr(Stdio::null());
    if let Some(config) = config {
        let mut child = cmd
            .args(["-", "up", "--detach"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .map_err(|_| "Cannot start Docker Compose")?;
        let write = child
            .stdin
            .take()
            .ok_or("Docker stdin unavailable")?
            .write_all(config);
        if write.is_err() {
            let _ = child.kill();
        }
        let status = child.wait().map_err(|_| "Docker Compose unavailable")?;
        if !status.success() || write.is_err() {
            return Err("Docker Compose deployment failed".into());
        }
        return Ok(Vec::new());
    }
    let mut child = cmd
        .arg(file)
        .args(["config", "--format", "json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "Cannot read Compose configuration")?;
    let mut data = Vec::new();
    let read = child
        .stdout
        .take()
        .ok_or("Docker stdout unavailable")?
        .take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut data);
    if read.is_err() || data.len() > 4 * 1024 * 1024 {
        let _ = child.kill();
    }
    if !child
        .wait()
        .map_err(|_| "Docker Compose unavailable")?
        .success()
        || read.is_err()
        || data.len() > 4 * 1024 * 1024
    {
        return Err("Cannot read Compose configuration".into());
    }
    Ok(data)
}
