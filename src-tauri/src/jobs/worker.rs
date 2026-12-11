use crate::{profile::ProfileRoot, workspace::model::database};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use t2e_worker::{Capabilities, Input, Service};
use uuid::Uuid;
type Result<T> = std::result::Result<T, String>;
type Transport<'a> = dyn Fn(&str, Input) -> Result<Value> + 'a;
fn err(e: impl ToString) -> String {
    e.to_string()
}
fn known_alias(alias: &str) -> Result<()> {
    t2e_worker::validate_id(alias)?;
    if !alias.as_bytes()[0].is_ascii_alphanumeric() {
        return Err("Choose a configured SSH host alias".into());
    }
    Ok(())
}
pub(super) struct LocalService<'a>(&'a Path);
impl<'a> LocalService<'a> {
    pub(super) fn new(root: &'a Path) -> Self {
        Self(root)
    }
}
impl Service for LocalService<'_> {
    fn capabilities(&self, _: &str) -> Capabilities {
        Capabilities {
            journal: true,
            browser: true,
            github: false,
        }
    }
    fn github(&self, _: &str) -> Result<String> {
        Err("This worker has no GitHub connection".into())
    }
    fn browser(&self, organization: &str, profile: &str) -> Result<String> {
        t2e_chrome_host::last_origin(self.0, organization, profile)?
            .ok_or("Share the current site from a paired Chrome profile first".into())
    }
}
fn config(root: &Path) -> Result<Connection> {
    let db = database(root)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS worker_hosts(id TEXT PRIMARY KEY,org TEXT NOT NULL,name TEXT NOT NULL,alias TEXT NOT NULL,capabilities TEXT NOT NULL,UNIQUE(org,alias))").map_err(err)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS disabled_workers(id TEXT PRIMARY KEY REFERENCES worker_hosts(id) ON DELETE CASCADE);").map_err(err)?;
    Ok(db)
}
fn ssh(alias: &str, input: Input) -> Result<Value> {
    known_alias(alias)?;
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("SSH transport is disabled for isolated profiles".into());
    }
    let mut command = Command::new("/usr/bin/ssh");
    command.args([
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ClearAllForwardings=yes",
        "-o",
        "ForwardAgent=no",
        "-o",
        "PermitLocalCommand=no",
        "-o",
        "ControlMaster=no",
        "-o",
        "ControlPath=none",
        "-o",
        "ConnectTimeout=6",
        "--",
        alias,
        "exec ~/.local/bin/t2e-worker rpc",
    ]);
    exchange(command, &input, Duration::from_secs(18))
}
fn exchange(mut command: Command, input: &Input, limit: Duration) -> Result<Value> {
    use std::os::unix::process::CommandExt;
    let bytes = serde_json::to_vec(input).map_err(err)?;
    if bytes.len() > 65536 {
        return Err("Worker request exceeds limit".into());
    }
    let mut child = crate::process_guard::ChildGuard::new(
        command
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "SSH is unavailable")?,
    );
    let stdin = child.stdin.take().ok_or("Worker input unavailable")?;
    let stdout = child.stdout.take().ok_or("Worker output unavailable")?;
    let writer = thread::spawn(move || {
        let mut stdin = stdin;
        stdin.write_all(&bytes)
    });
    let reader = thread::spawn(move || {
        let mut bytes = vec![];
        stdout
            .take(3 * 1024 * 1024)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let until = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(exit)) => break exit,
            Ok(None) if Instant::now() < until => thread::sleep(Duration::from_millis(40)),
            _ => {
                return Err("Worker timed out. Reconnect to check the same request ID.".into());
            }
        }
    };
    child.disarm();
    writer
        .join()
        .map_err(|_| "Worker input failed")?
        .map_err(|_| "Worker input failed")?;
    let response = reader
        .join()
        .map_err(|_| "Worker output failed")?
        .map_err(|_| "Worker output failed")?;
    let response:Value=serde_json::from_slice(&response).map_err(|_|"Could not connect to the installed worker. Verify SSH host identity, access and worker installation.")?;
    if !status.success() || response["ok"] != true {
        return Err(response["error"]
            .as_str()
            .unwrap_or("Worker request failed")
            .chars()
            .take(300)
            .collect());
    }
    Ok(response["value"].clone())
}
pub(super) fn connect_with(
    root: &Path,
    org: &str,
    name: &str,
    alias: &str,
    transport: &Transport<'_>,
) -> Result<String> {
    t2e_worker::validate_id(org)?;
    known_alias(alias)?;
    if name.trim().is_empty() || name.chars().count() > 80 {
        return Err("Enter a worker name".into());
    }
    let remote = transport(
        alias,
        Input::Describe {
            organization: org.into(),
        },
    )?;
    if remote["version"] != 1 || remote["serviceRunning"] != true {
        return Err("Start the T2E worker service on the server".into());
    }
    let caps: Capabilities = serde_json::from_value(remote["capabilities"].clone())
        .map_err(|_| "Invalid worker capabilities")?;
    let mut db = config(root)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let id:String=tx.query_row("INSERT INTO worker_hosts VALUES(?,?,?,?,?) ON CONFLICT(org,alias) DO UPDATE SET name=excluded.name,capabilities=excluded.capabilities RETURNING id",params![Uuid::new_v4().to_string(),org,name.trim(),alias,serde_json::to_string(&caps).map_err(err)?],|r|r.get(0)).map_err(err)?;
    tx.execute("DELETE FROM disabled_workers WHERE id=?", [&id])
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(id)
}
pub fn locations(root: &Path, org: &str) -> Result<Value> {
    t2e_worker::validate_id(org)?;
    let db = config(root)?;
    let mut st = db
        .prepare("SELECT id,name,capabilities FROM worker_hosts WHERE org=? AND id NOT IN(SELECT id FROM disabled_workers) ORDER BY name,id")
        .map_err(err)?;
    let mut result = vec![
        json!({"id":"mac","name":"This Mac","capabilities":LocalService::new(root).capabilities(org)}),
    ];
    let mut rows = st.query([org]).map_err(err)?;
    while let Some(r) = rows.next().map_err(err)? {
        result.push(json!({"id":r.get::<_,String>(0).map_err(err)?,"name":r.get::<_,String>(1).map_err(err)?,"capabilities":serde_json::from_str::<Value>(&r.get::<_,String>(2).map_err(err)?).map_err(err)?}));
    }
    Ok(Value::Array(result))
}
pub fn send(root: &Path, organization: &str, location: &str, input: Input) -> Result<Value> {
    send_with(root, organization, location, input, &ssh)
}
pub(super) fn send_with(
    root: &Path,
    org: &str,
    location: &str,
    input: Input,
    transport: &Transport<'_>,
) -> Result<Value> {
    t2e_worker::validate_id(org)?;
    if input.organization() != org {
        return Err("Worker action must use the selected organization".into());
    }
    if location == "mac" {
        let mut db = t2e_worker::open(&root.join("worker"))?;
        let local = LocalService::new(root);
        let now = super::core::now();
        let result = t2e_worker::command(&mut db, &local, now, input)?;
        t2e_worker::tick(&mut db, &local, now)?;
        return Ok(result);
    }
    let db = config(root)?;
    let alias: String = db
        .query_row(
            "SELECT alias FROM worker_hosts WHERE org=? AND id=? AND id NOT IN(SELECT id FROM disabled_workers)",
            params![org, location],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
        .ok_or("Worker is outside the selected organization")?;
    if matches!(
        input,
        Input::Submit {
            operation: t2e_worker::Operation::BrowserSite { .. },
            ..
        }
    ) {
        return Err("Browser profile requires this Mac".into());
    }
    let value = transport(&alias, input)?;
    if let Ok(caps) = serde_json::from_value::<Capabilities>(value["capabilities"].clone()) {
        db.execute(
            "UPDATE worker_hosts SET capabilities=? WHERE org=? AND id=?",
            params![serde_json::to_string(&caps).map_err(err)?, org, location],
        )
        .map_err(err)?;
    }
    Ok(value)
}
pub(super) fn next(root: &Path) -> Result<Option<i64>> {
    let path = root.join("worker/worker.sqlite3");
    if !path.is_file() {
        return Ok(None);
    }
    let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(err)?;
    db.query_row(
        "SELECT MIN(MAX(due,lease)) FROM work WHERE due IS NOT NULL",
        [],
        |r| r.get(0),
    )
    .map_err(err)
}
pub(super) fn tick_local(root: &Path, at: i64) -> Result<usize> {
    if next(root)?.is_none_or(|due| due > at) {
        return Ok(0);
    }
    t2e_worker::tick(
        &mut t2e_worker::open(&root.join("worker"))?,
        &LocalService::new(root),
        at,
    )
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Chat {
        organization: String,
        location: String,
        thread: String,
        id: String,
        operation: t2e_worker::Operation,
    },
    BindAddon {
        organization: String,
        location: String,
        addon: String,
        entry: String,
        revision: u64,
    },
    Locations {
        organization: String,
    },
    Connect {
        organization: String,
        name: String,
        alias: String,
    },
    Disconnect {
        organization: String,
        location: String,
    },
    Run {
        organization: String,
        location: String,
        input: Input,
    },
}
pub(super) fn run(root: &Path, action: Action) -> Result<Value> {
    run_with(root, action, &ssh)
}
pub fn run_with(
    root: &Path,
    action: Action,
    transport: &dyn Fn(&str, Input) -> Result<Value>,
) -> Result<Value> {
    let org = match &action {
        Action::Chat { organization, .. }
        | Action::BindAddon { organization, .. }
        | Action::Locations { organization }
        | Action::Connect { organization, .. }
        | Action::Disconnect { organization, .. }
        | Action::Run { organization, .. } => organization,
    };
    let known = ProfileRoot(root.to_owned())
        .read("organizations")
        .map_err(err)?
        .and_then(|d| {
            d["organizations"]
                .as_array()
                .map(|rows| rows.iter().any(|r| r["id"] == *org))
        })
        .unwrap_or(org == "personal");
    if !known {
        return Err("Select an existing organization".into());
    }
    match action {
        Action::Chat {
            organization,
            location,
            thread,
            id,
            operation,
        } => {
            let db = crate::workspace::model::database(root)?;
            let space:Option<(String,String)>=db.query_row("SELECT s.id,s.kind FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=? AND t.archived=0 AND s.org=? AND s.connected=1 AND s.kind IN ('project','bot')",params![thread,organization],|row|Ok((row.get(0)?,row.get(1)?))).optional().map_err(err)?;
            let (space, kind) =
                space.ok_or("Choose a conversation in the selected organization")?;
            let prefs = ProfileRoot(root.into())
                .read("preferences")
                .map_err(err)?
                .unwrap_or(Value::Null);
            let p = &prefs["privacy"];
            if p["enabled"] == true
                && (p["organizations"]
                    .as_array()
                    .is_some_and(|xs| xs.iter().any(|v| v == &organization))
                    || (kind == "bot"
                        && p["bots"]
                            .as_array()
                            .is_some_and(|xs| xs.iter().any(|v| v == &space))))
            {
                return Err("Choose a visible conversation".into());
            }
            send_with(
                root,
                &organization,
                &location,
                Input::Submit {
                    organization: organization.clone(),
                    id,
                    operation,
                    when: t2e_worker::When::Once,
                },
                transport,
            )
        }
        Action::BindAddon {
            organization,
            location,
            addon,
            entry,
            revision,
        } => {
            let item =
                crate::artifacts::handle(root, json!({"op":"get","id":addon,"context":null}))?;
            let m = &item["bundle"]["manifest"];
            if item["origin"].is_null()
                || item["revision"] != revision
                || m["kind"] != "addon"
                || !m["scripts"]
                    .as_array()
                    .is_some_and(|scripts| scripts.iter().any(|p| p == &entry))
            {
                return Err("Select an installed event add-on at its current revision".into());
            }
            let doc = &item["bundle"]["files"][&entry];
            if doc["type"] != "journalEvent" {
                return Err("Choose a worker event handler".into());
            }
            let action = t2e_worker::addon::Action::Bind {
                addon,
                revision,
                topic: doc["topic"].as_str().ok_or("Missing topic")?.into(),
                prefix: doc["prefix"].as_str().ok_or("Missing label")?.into(),
            };
            send_with(
                root,
                &organization,
                &location,
                Input::Addon {
                    organization: organization.clone(),
                    request: action,
                },
                transport,
            )
        }
        Action::Locations { organization } => locations(root, &organization),
        Action::Connect {
            organization,
            name,
            alias,
        } => Ok(json!({"id":connect_with(root,&organization,&name,&alias,transport)?})),
        Action::Disconnect {
            organization,
            location,
        } => {
            config(root)?
                .execute(
                    "INSERT OR IGNORE INTO disabled_workers SELECT id FROM worker_hosts WHERE org=? AND id=?",
                    params![organization, location],
                )
                .map_err(err)?;
            Ok(json!({"disconnected":true}))
        }
        Action::Run {
            organization,
            location,
            input,
        } => {
            if matches!(
                input,
                Input::Addon {
                    request: t2e_worker::addon::Action::Bind { .. },
                    ..
                }
            ) {
                return Err("Select the installed add-on before enabling it.".into());
            }
            send_with(root, &organization, &location, input, transport)
        }
    }
}
#[cfg(test)]
mod guard_tests {
    use super::*;
    use crate::process_guard::tests::{alive, gone_soon, read_pid, FAMILY};

    #[test]
    fn a_timed_out_worker_exchange_stops_the_transport_and_its_grandchild() {
        let temp = tempfile::tempdir().unwrap();
        let mut command = Command::new("/bin/sh");
        command
            .args(["-c", FAMILY])
            .env("T2E_GUARD_DIR", temp.path());
        let input = Input::Describe {
            organization: "org".into(),
        };
        let started = std::thread::spawn({
            let dir = temp.path().to_owned();
            move || read_pid(&dir.join("child"))
        });
        let failed = exchange(command, &input, Duration::from_secs(5));
        assert!(failed.unwrap_err().contains("timed out"));
        let child = started.join().unwrap();
        let grandchild = read_pid(&temp.path().join("grandchild"));
        assert!(!alive(child));
        assert!(gone_soon(grandchild));
    }
}
