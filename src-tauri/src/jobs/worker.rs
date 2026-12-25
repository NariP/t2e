use crate::{profile::ProfileRoot, workspace::model::database};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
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
use crate::err;
fn known_alias(alias: &str) -> Result<()> {
    t2e_worker::validate_id(alias)?;
    if !alias.as_bytes()[0].is_ascii_alphanumeric() {
        return Err("Choose a configured SSH host alias".into());
    }
    Ok(())
}
fn source_id(value: Option<&str>) -> Result<Option<&str>> {
    let Some(id) = value.filter(|s| !s.trim_matches(' ').is_empty()) else {
        return Ok(None);
    };
    if id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
    {
        return Err("Invalid worker source identifier".into());
    }
    Ok(Some(id))
}

fn parse_ssh_config_hosts(contents: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut hosts = Vec::new();
    for line in contents.lines() {
        let Some((key, values)) = line.trim_start().split_once([' ', '\t', '=']) else {
            continue;
        };
        if !key.eq_ignore_ascii_case("host") {
            continue;
        }
        let values = values.trim_start();
        let values = values.strip_prefix('=').unwrap_or(values);
        let mut quoted = false;
        let tokens = values.split(|ch: char| {
            if ch == '"' {
                quoted = !quoted;
            }
            !quoted && ch.is_ascii_whitespace()
        });
        for token in tokens.take_while(|s| !s.starts_with('#')) {
            let alias = token
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .unwrap_or(token);
            if known_alias(alias).is_ok() && seen.insert(alias.to_ascii_lowercase()) {
                hosts.push(alias.to_owned());
            }
        }
    }
    hosts
}

fn discover_hosts() -> Value {
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return json!({"hosts":[]});
    }
    let contents = std::env::var_os("HOME")
        .filter(|home| !home.is_empty())
        .and_then(|home| std::fs::read_to_string(Path::new(&home).join(".ssh/config")).ok())
        .unwrap_or_default();
    let hosts: Vec<_> = parse_ssh_config_hosts(&contents)
        .into_iter()
        .map(|alias| json!({"alias":alias,"label":alias}))
        .collect();
    json!({"hosts":hosts})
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
#[cfg(test)]
pub(super) fn connect_with(
    root: &Path,
    org: &str,
    name: &str,
    alias: &str,
    transport: &Transport<'_>,
) -> Result<String> {
    connect_with_source(root, org, name, alias, None, None, transport)
}

fn validate_org_account(
    root: &Path,
    org: &str,
    connector_id: Option<&str>,
    account_id: Option<&str>,
) -> Result<()> {
    let Some(account_id) = account_id else {
        return Ok(());
    };
    let Some(connector_id) = connector_id else {
        return Err("Choose a cloud connector before selecting an account".into());
    };
    #[derive(Deserialize)]
    struct OrgSettings {
        #[serde(default)]
        accounts: Vec<OrgAccount>,
    }
    #[derive(Deserialize)]
    struct OrgAccount {
        id: String,
        #[serde(default)]
        owner: Option<String>,
        #[serde(default)]
        scope: Vec<String>,
        service: String,
        #[serde(default)]
        archived: bool,
        #[serde(default, rename = "needsReconnect")]
        needs_reconnect: bool,
    }
    let path = root.join("settings/organizations.json");
    let text = std::fs::read_to_string(&path)
        .map_err(|_| "Choose an account saved in this organization's vault".to_owned())?;
    let settings: OrgSettings =
        serde_json::from_str(&text).map_err(|_| "Invalid organization account settings.")?;
    let valid = settings.accounts.iter().any(|account| {
        account.id == account_id
            && !account.archived
            && !account.needs_reconnect
            && account.service == connector_id
            && (account.owner.as_deref() == Some(org) || account.scope.iter().any(|s| s == org))
    });
    if !valid {
        return Err("Choose an active account for this connector in the organization".into());
    }
    Ok(())
}

fn connect_with_source(
    root: &Path,
    org: &str,
    name: &str,
    alias: &str,
    connector_id: Option<&str>,
    account_id: Option<&str>,
    transport: &Transport<'_>,
) -> Result<String> {
    t2e_worker::validate_id(org)?;
    let connector_id = source_id(connector_id)?;
    let account_id = source_id(account_id)?;
    validate_org_account(root, org, connector_id, account_id)?;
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
    let mut db = database(root)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let sql = "INSERT INTO worker_hosts(id,org,name,alias,capabilities,connector_id,account_id)
               VALUES(?,?,?,?,?,?,?)
               ON CONFLICT(org,alias) DO UPDATE SET name=excluded.name,
               capabilities=excluded.capabilities, connector_id=excluded.connector_id,
               account_id=excluded.account_id RETURNING id";
    let id: String = tx
        .query_row(
            sql,
            params![
                Uuid::new_v4().to_string(),
                org,
                name.trim(),
                alias,
                serde_json::to_string(&caps).map_err(err)?,
                connector_id,
                account_id
            ],
            |r| r.get(0),
        )
        .map_err(err)?;
    tx.execute("UPDATE worker_hosts SET disabled=0 WHERE id=?", [&id])
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(id)
}
pub fn locations(root: &Path, org: &str) -> Result<Value> {
    t2e_worker::validate_id(org)?;
    let db = database(root)?;
    let mut st = db
        .prepare("SELECT id,name,capabilities,connector_id,account_id FROM worker_hosts WHERE org=? AND disabled=0 ORDER BY name,id")
        .map_err(err)?;
    let mut result = vec![
        json!({"id":"mac","name":"This Mac","capabilities":LocalService::new(root).capabilities(org)}),
    ];
    let mut rows = st.query([org]).map_err(err)?;
    while let Some(r) = rows.next().map_err(err)? {
        result.push(json!({
            "id": r.get::<_,String>(0).map_err(err)?,
            "name": r.get::<_,String>(1).map_err(err)?,
            "capabilities": serde_json::from_str::<Value>(&r.get::<_,String>(2).map_err(err)?).map_err(err)?,
            "connectorId": r.get::<_,Option<String>>(3).map_err(err)?,
            "accountId": r.get::<_,Option<String>>(4).map_err(err)?
        }));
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
    let db = database(root)?;
    let alias: String = db
        .query_row(
            "SELECT alias FROM worker_hosts WHERE org=? AND id=? AND disabled=0",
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
    let db = t2e_worker::read_workspace(&root.join("worker"))?;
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
    DiscoverHosts {
        organization: String,
    },
    Connect {
        organization: String,
        name: String,
        alias: String,
        #[serde(default, rename = "connectorId")]
        connector_id: Option<String>,
        #[serde(default, rename = "accountId")]
        account_id: Option<String>,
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
        | Action::DiscoverHosts { organization }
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
            let space:Option<(String,String)>=db.query_row("SELECT s.id,s.kind FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=? AND t.archived=0 AND s.org=? AND s.connected=1 AND s.kind IN ('project','bot')",params![thread,organization],|row|Ok((row.get(0)?,row.get(1)?))).optional().map_err(err)?;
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
        Action::DiscoverHosts { .. } => Ok(discover_hosts()),
        Action::Connect {
            organization,
            name,
            alias,
            connector_id,
            account_id,
        } => {
            let id = connect_with_source(
                root,
                &organization,
                &name,
                &alias,
                connector_id.as_deref(),
                account_id.as_deref(),
                transport,
            )?;
            Ok(json!({"id":id}))
        }
        Action::Disconnect {
            organization,
            location,
        } => {
            database(root)?
                .execute(
                    "UPDATE worker_hosts SET disabled=1 WHERE org=? AND id=?",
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

#[cfg(test)]
mod source_tests {
    use super::*;

    fn connect(root: &Path, extra: Value) -> Value {
        let mut request =
            json!({"kind":"connect","organization":"personal","name":"Server","alias":"work"});
        request
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let transport = |alias: &str, input: Input| {
            assert_eq!(alias, "work");
            assert!(
                matches!(input, Input::Describe { organization } if organization == "personal")
            );
            Ok(json!({
                "version": 1,
                "serviceRunning": true,
                "capabilities": {"journal":true, "browser":false, "github":false}
            }))
        };
        let action = serde_json::from_value(request).unwrap();
        run_with(root, action, &transport).unwrap()["id"].clone()
    }

    #[test]
    fn migrates_legacy_hosts_once_without_losing_worker_data() {
        let root = tempfile::tempdir().unwrap();
        crate::test_support::legacy_database(root.path()).execute_batch(
            "DROP TABLE disabled_workers; DROP TABLE worker_hosts;
             CREATE TABLE worker_hosts(id TEXT PRIMARY KEY,org TEXT NOT NULL,name TEXT NOT NULL,alias TEXT NOT NULL,capabilities TEXT NOT NULL,UNIQUE(org,alias));
             INSERT INTO worker_hosts VALUES('old','personal','Old','work','{\"journal\":true}');"
        ).unwrap();
        for _ in 0..2 {
            let db = database(root.path()).unwrap();
            let row: (String, Option<String>, Option<String>) = db
                .query_row(
                    "SELECT alias,connector_id,account_id FROM worker_hosts WHERE id='old'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .unwrap();
            assert_eq!(row, ("work".into(), None, None));
            let reply = locations(root.path(), "personal").unwrap();
            assert_eq!(
                reply[1],
                json!({
                    "id":"old","name":"Old","capabilities":{"journal":true},"connectorId":null,"accountId":null
                })
            );
            let typed = super::super::decode::<Vec<super::super::Location>>(reply.clone()).unwrap();
            assert_eq!(serde_json::to_value(typed).unwrap(), reply);
        }
    }

    fn seed_org_accounts(root: &Path, accounts: Value) {
        let dir = root.join("settings");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("organizations.json"),
            serde_json::to_string(&json!({"accounts": accounts})).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn connector_and_account_round_trip_and_replace_by_organization_and_alias() {
        let root = tempfile::tempdir().unwrap();
        seed_org_accounts(
            root.path(),
            json!([
                {
                    "id": "team:dev-1",
                    "owner": "personal",
                    "scope": ["personal"],
                    "service": "gcp",
                    "archived": false,
                    "needsReconnect": false
                }
            ]),
        );
        let id = connect(
            root.path(),
            json!({"connectorId":"gcp","accountId":"team:dev-1"}),
        );
        let rows = locations(root.path(), "personal").unwrap();
        assert_eq!(rows[1]["id"], id);
        assert_eq!(rows[1]["connectorId"], "gcp");
        assert_eq!(rows[1]["accountId"], "team:dev-1");
        assert_eq!(
            locations(root.path(), "other")
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            connect(root.path(), json!({"connectorId":"oci","accountId":"  "})),
            id
        );
        let rows = locations(root.path(), "personal").unwrap();
        assert_eq!(rows[1]["connectorId"], "oci");
        assert_eq!(rows[1]["accountId"], Value::Null);
        assert_eq!(connect(root.path(), json!({})), id);
        assert_eq!(
            locations(root.path(), "personal").unwrap()[1]["connectorId"],
            Value::Null
        );
    }

    #[test]
    fn rejects_unmatched_or_inactive_organization_accounts_before_transport() {
        let root = tempfile::tempdir().unwrap();
        seed_org_accounts(
            root.path(),
            json!([
                {
                    "id": "acc-ok",
                    "owner": "personal",
                    "scope": ["personal"],
                    "service": "gcp"
                },
                {
                    "id": "acc-other-org",
                    "owner": "work",
                    "scope": ["work"],
                    "service": "gcp"
                },
                {
                    "id": "acc-archived",
                    "owner": "personal",
                    "scope": ["personal"],
                    "service": "gcp",
                    "archived": true
                },
                {
                    "id": "acc-reconnect",
                    "owner": "personal",
                    "scope": ["personal"],
                    "service": "gcp",
                    "needsReconnect": true
                },
                {
                    "id": "acc-oci",
                    "owner": "personal",
                    "scope": ["personal"],
                    "service": "oci"
                }
            ]),
        );
        for extra in [
            json!({"accountId":"acc-ok"}),
            json!({"connectorId":"gcp","accountId":"acc-missing"}),
            json!({"connectorId":"gcp","accountId":"acc-other-org"}),
            json!({"connectorId":"gcp","accountId":"acc-archived"}),
            json!({"connectorId":"gcp","accountId":"acc-reconnect"}),
            json!({"connectorId":"gcp","accountId":"acc-oci"}),
        ] {
            let mut request =
                json!({"kind":"connect","organization":"personal","name":"Server","alias":"work"});
            request
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            let action = serde_json::from_value(request).unwrap();
            assert!(
                run_with(root.path(), action, &|_, _| panic!("unexpected transport")).is_err(),
                "expected rejection for {extra}"
            );
        }
    }

    #[test]
    fn direct_ssh_accepts_missing_or_blank_source_ids() {
        let root = tempfile::tempdir().unwrap();
        for extra in [json!({}), json!({"connectorId":"  ","accountId":" "})] {
            let id = connect(root.path(), extra);
            let rows = locations(root.path(), "personal").unwrap();
            assert_eq!(rows[1]["id"], id);
            assert_eq!(rows[1].get("connectorId"), Some(&Value::Null));
            assert_eq!(rows[1].get("accountId"), Some(&Value::Null));
        }
    }

    #[test]
    fn rejects_invalid_source_ids_before_transport() {
        let root = tempfile::tempdir().unwrap();
        for key in ["connectorId", "accountId"] {
            for bad in [
                "../other",
                "a\\b",
                "bad\n",
                "\n",
                "a\0b",
                "bad id",
                &"x".repeat(129),
            ] {
                let mut request = json!({"kind":"connect","organization":"personal","name":"Server","alias":"work","connectorId":"aws"});
                request[key] = json!(bad);
                let action = serde_json::from_value(request).unwrap();
                assert!(
                    run_with(root.path(), action, &|_, _| panic!("unexpected transport")).is_err()
                );
            }
        }
    }

    #[test]
    fn ssh_config_preserves_concrete_aliases_in_first_seen_order() {
        let input = "  Host dev prod *.net ?db !excluded # local comment\n\
                     HostName ignore\nHost *\nHOST=dev\nhost = \"backup\" prod\n\
                     Match host ignore\nHost -option bad/path ok_2\n";
        assert_eq!(
            parse_ssh_config_hosts(input),
            ["dev", "prod", "backup", "ok_2"]
        );
        assert!(parse_ssh_config_hosts("# Host ignored\nHost !x * ?").is_empty());
        assert_eq!(
            parse_ssh_config_hosts("Host \"invalid alias\" dev DEV"),
            ["dev"]
        );
    }

    #[test]
    fn discovery_uses_only_the_test_home_and_skips_it_for_isolated_profiles() {
        if let Some(dir) = std::env::var_os("T2E_WORKER_DISCOVERY_TEST_DIR") {
            let action =
                serde_json::from_value(json!({"kind":"discoverHosts","organization":"personal"}))
                    .unwrap();
            let hosts = run_with(Path::new(&dir), action, &|_, _| {
                panic!("unexpected transport")
            })
            .unwrap();
            if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
                assert_eq!(hosts, json!({"hosts":[]}));
            } else {
                assert_eq!(hosts, json!({"hosts":[{"alias":"dev","label":"dev"}]}));
            }
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join(".ssh")).unwrap();
        std::fs::write(dir.path().join(".ssh/config"), "Host dev\n").unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap());
        child
            .arg(std::thread::current().name().unwrap())
            .arg("--exact")
            .env("T2E_WORKER_DISCOVERY_TEST_DIR", dir.path())
            .env("HOME", dir.path())
            .env_remove("T2E_PROFILE_ROOT");
        assert!(child.status().unwrap().success());
        assert!(child
            .env("T2E_PROFILE_ROOT", dir.path())
            .status()
            .unwrap()
            .success());
    }
}
