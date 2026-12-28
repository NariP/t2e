use super::execution::HttpAction;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::{Read, Seek},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Resources {
    pub cli: Option<Cli>,
    #[serde(default)]
    scope: ScopeRule,
    #[serde(default)]
    query: Vec<(String, String)>,
    each: String,
    #[serde(default)]
    or_root: bool,
    row: Option<Row>,
    metrics: Option<Metrics>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cli {
    pub method: String,
    program: String,
    args: Vec<String>,
    identity: Option<Identity>,
    token: Option<Token>,
    #[serde(default)]
    queued: bool,
    empty_output: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Identity {
    args: Vec<String>,
    error: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Token {
    env: String,
    with: BTreeMap<String, String>,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct ScopeRule {
    keep: Option<Keep>,
    prefixes: Vec<String>,
    path: Option<String>,
    error: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Keep {
    Exact,
    Owner,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    id: String,
    name: String,
    status: Status,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields, rename_all_fields = "camelCase")]
enum Status {
    At(String),
    Flag {
        at: String,
        when_true: String,
        otherwise: String,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Metrics {
    name: String,
    items: String,
}

const MAX_ITEMS: usize = 50;
const MAX_METRICS: usize = 200;

fn token(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 180
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_@.+".contains(&c))
}
fn text(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.chars().take(300).collect(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

impl Status {
    fn read(&self, item: &Value) -> String {
        match self {
            Self::At(at) => text(item.pointer(at)),
            Self::Flag {
                at,
                when_true,
                otherwise,
            } => if item.pointer(at) == Some(&Value::Bool(true)) {
                when_true
            } else {
                otherwise
            }
            .clone(),
        }
    }
}

impl Metrics {
    fn read(&self, item: &Value, rows: &mut Vec<Value>) {
        let metric = text(item.pointer(&self.name));
        let list = item.pointer(&self.items).and_then(Value::as_array);
        for (i, info) in list.into_iter().flatten().take(20).enumerate() {
            for (field, v) in info.as_object().into_iter().flatten() {
                let finite = v.is_number()
                    || v.as_str()
                        .is_some_and(|s| s.parse::<f64>().is_ok_and(f64::is_finite));
                if finite && rows.len() < MAX_METRICS {
                    rows.push(json!({"id":format!("{metric}/{i}/{field}"),"name":format!("{metric} · {field}"),"status":text(Some(v))}));
                }
            }
        }
    }
}

impl ScopeRule {
    fn check(&self, scope: &str) -> Result<(), String> {
        if !scope.is_empty() && !token(scope) {
            return Err("Invalid resource scope.".into());
        }
        let prefixed =
            self.prefixes.is_empty() || self.prefixes.iter().any(|p| scope.starts_with(p));
        let slug = !scope.is_empty()
            && scope
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if !prefixed || (self.path.is_some() && !slug) {
            return Err(self.error.clone());
        }
        Ok(())
    }

    fn keeps(&self, scope: &str, row: &Value) -> bool {
        let id = row["id"].as_str().unwrap_or_default();
        match &self.keep {
            Some(Keep::Exact) if !scope.is_empty() => id == scope,
            Some(Keep::Owner) if !scope.is_empty() => id
                .split('/')
                .next()
                .is_some_and(|owner| owner.eq_ignore_ascii_case(scope)),
            _ => true,
        }
    }
}

impl Resources {
    pub fn validate(&self) -> Result<(), String> {
        let method = self
            .cli
            .as_ref()
            .is_none_or(|cli| cli.method.starts_with("CLI-"));
        if self.row.is_some() == self.metrics.is_some() || !method {
            return Err("Invalid resource declaration".into());
        }
        Ok(())
    }

    fn rows(&self, data: &Value) -> Result<Vec<Value>, String> {
        let list = data
            .pointer(&self.each)
            .or(self.or_root.then_some(data))
            .and_then(Value::as_array)
            .ok_or("Unexpected resource list from this service.")?;
        let mut rows = Vec::new();
        for item in list.iter().take(MAX_ITEMS) {
            if let Some(metrics) = &self.metrics {
                metrics.read(item, &mut rows);
            }
            if let Some(row) = &self.row {
                let (id, name) = (text(item.pointer(&row.id)), text(item.pointer(&row.name)));
                if !id.is_empty() && !name.is_empty() {
                    rows.push(json!({"id":id,"name":name,"status":row.status.read(item)}));
                }
            }
        }
        Ok(rows)
    }

    pub fn run(
        &'static self,
        mut call: HttpAction,
        send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
    ) -> Result<Value, String> {
        let args = call.body.take().unwrap_or(Value::Null);
        let scope = args
            .get("scope")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        self.scope.check(scope)?;
        if let Some(path) = &self.scope.path {
            call.url.set_path(&path.replace("{{scope}}", scope));
        }
        if !self.query.is_empty() {
            call.url.query_pairs_mut().extend_pairs(&self.query);
        }
        if let Some(cli) = &self.cli {
            call.method = &cli.method;
            call.body = Some(json!({"scope":scope}));
        }
        let mut items = self.rows(&send(&call)?)?;
        items.retain(|row| self.scope.keeps(scope, row));
        Ok(json!({"rows":items}))
    }
}
fn invoke(cli: &Cli, args: &[&str], secret: Option<&str>) -> Result<String, String> {
    let exe = crate::onboarding::find_program(&cli.program, &[])?;
    let temp = tempfile::tempdir().map_err(|_| "Cannot prepare CLI working folder.")?;
    let mut output = tempfile::tempfile().map_err(|_| "Cannot prepare CLI output.")?;
    let mut cmd = Command::new(exe);
    cmd.current_dir(temp.path())
        .env_clear()
        .env(
            "HOME",
            std::env::var_os("HOME").ok_or("CLI home unavailable.")?,
        )
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("NO_COLOR", "1")
        .env("CLOUDSDK_CORE_DISABLE_PROMPTS", "1")
        .env("CI", "1")
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(output.try_clone().map_err(|e| e.to_string())?);
    if let Some((token, value)) = cli.token.as_ref().zip(secret) {
        cmd.env(&token.env, value).envs(&token.with);
    }
    if cli.queued {
        return crate::git_pool::query(&mut cmd);
    }
    let mut child = cmd
        .spawn()
        .map_err(|_| "Cannot start the installed service CLI.")?;
    let until = Instant::now() + Duration::from_secs(25);
    loop {
        if output.metadata().map_err(|e| e.to_string())?.len() > 1_000_000
            || Instant::now() >= until
        {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Resource list exceeded its size or time limit.".into());
        }
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            if !status.success() {
                return Err(
                    "Resource query failed. Check the bound account, installed CLI and access."
                        .into(),
                );
            }
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    output.rewind().map_err(|e| e.to_string())?;
    let mut text = String::new();
    output
        .take(1_000_001)
        .read_to_string(&mut text)
        .map_err(|_| "Invalid resource response.")?;
    if text.len() > 1_000_000 {
        return Err("Resource response is too large.".into());
    }
    Ok(text)
}
pub fn cli(r: &HttpAction, credential: &[u8]) -> Result<Value, String> {
    let cli = crate::artifacts::services::resource_cli(r.method)
        .ok_or("Unknown local resource query.")?;
    cli_with(cli, r, credential, invoke)
}
fn cli_with(
    cli: &Cli,
    r: &HttpAction,
    credential: &[u8],
    mut exec: impl FnMut(&Cli, &[&str], Option<&str>) -> Result<String, String>,
) -> Result<Value, String> {
    let key = std::str::from_utf8(credential)
        .map_err(|_| "Invalid resource account.")?
        .trim();
    let scope = r
        .body
        .as_ref()
        .and_then(|v| v["scope"].as_str())
        .unwrap_or("");
    if key.is_empty()
        || key.len() > 2048
        || key.chars().any(char::is_control)
        || cli.token.is_none() && !token(key)
    {
        return Err("Choose a valid local CLI account or profile.".into());
    }
    if let Some(identity) = &cli.identity {
        let args: Vec<&str> = identity.args.iter().map(String::as_str).collect();
        if exec(cli, &args, None)?.trim() != key {
            return Err(identity.error.clone());
        }
    }
    let args: Vec<&str> = cli
        .args
        .iter()
        .map(|arg| match arg.as_str() {
            "{{account}}" => key,
            "{{scope}}" => scope,
            "{{scopeOrAccount}}" if scope.is_empty() => key,
            "{{scopeOrAccount}}" => scope,
            _ => arg,
        })
        .collect();
    let result = exec(cli, &args, cli.token.is_some().then_some(key))?;
    if let Some(empty) = cli
        .empty_output
        .as_ref()
        .filter(|_| result.trim().is_empty())
    {
        return Ok(empty.clone());
    }
    serde_json::from_str(&result).map_err(|_| "Service CLI did not return valid JSON.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_cli_reads_use_the_bound_account_and_normalize_public_fields() {
        for (method, service, credential, scope, result, expected) in [
            (
                "CLI-GITHUB",
                "github",
                "fixture-token",
                "octo",
                r#"[{"full_name":"octo/repo","private":true,"other":"not forwarded"}]"#,
                "octo/repo",
            ),
            (
                "CLI-GCP",
                "gcp",
                "dev@example.invalid",
                "project-1",
                r#"[{"projectId":"project-1","name":"GCP project"}]"#,
                "GCP project",
            ),
            (
                "CLI-VERCEL",
                "vercel",
                "dev",
                "team-one",
                r#"{"projects":[{"id":"p1","name":"Vercel site"}]}"#,
                "Vercel site",
            ),
            (
                "CLI-ORACLE",
                "oracle",
                "DEV",
                "ocid1.tenancy.oc1..test",
                r#"{"data":[{"id":"c1","name":"Oracle compartment"}]}"#,
                "Oracle compartment",
            ),
        ] {
            let declared =
                crate::artifacts::services::by_id(&format!("{service}-resources")).unwrap();
            let host = match service {
                "github" => "https://api.github.com",
                "gcp" => "https://cloudresourcemanager.googleapis.com",
                "vercel" => "https://api.vercel.com",
                _ => "https://cloud.oracle.com",
            };
            let path = declared.path(service).unwrap();
            let cli = crate::artifacts::services::resource_cli(method).unwrap();
            let call = HttpAction {
                auth: Default::default(),
                response: Default::default(),
                own_server: false,
                oracle_cli: false,
                public_no_credentials: false,
                url: url::Url::parse(host).unwrap().join(path).unwrap(),
                organization: "work".into(),
                connector_id: "connector".into(),
                account: Some("key".into()),
                requires_auth: true,
                method,
                etag: None,
                headers: vec![],
                body: Some(json!({"scope":scope})),
            };
            let raw = cli_with(cli, &call, credential.as_bytes(), |cli, args, secret| {
                let program = cli.program.as_str();
                if program == "vercel" && args == ["whoami"] {
                    return Ok("dev\n".into());
                }
                match program {
                    "gh" => {
                        assert_eq!(secret, Some(credential));
                        assert_eq!(
                            args,
                            [
                                "api",
                                "--hostname",
                                "github.com",
                                "user/repos?per_page=50&sort=updated"
                            ]
                        );
                        assert!(!args.contains(&credential));
                    }
                    "vercel" => assert_eq!(args, ["project", "ls", "--json", "--scope", scope]),
                    "gcloud" => assert_eq!(
                        args,
                        [
                            "projects",
                            "list",
                            "--account",
                            credential,
                            "--limit=50",
                            "--format=json(projectId,name,lifecycleState)"
                        ]
                    ),
                    "oci" => assert_eq!(
                        args,
                        [
                            "iam",
                            "compartment",
                            "list",
                            "--profile",
                            credential,
                            "--compartment-id",
                            scope,
                            "--limit",
                            "50",
                            "--output",
                            "json"
                        ]
                    ),
                    _ => panic!("unknown program"),
                };
                Ok(result.into())
            })
            .unwrap();
            let answer = crate::artifacts::services::run(
                std::path::Path::new("."),
                uuid::Uuid::nil(),
                declared,
                call.clone(),
                service,
                |sent| {
                    assert_eq!((sent.method, &sent.body), (method, &call.body));
                    Ok(raw.clone())
                },
            )
            .unwrap();
            let projected = &answer["rows"];
            assert_eq!(projected[0]["name"], expected);
            assert_eq!(projected[0].as_object().unwrap().len(), 3);
            if method == "CLI-VERCEL" {
                let mut count = 0;
                assert!(cli_with(cli, &call, b"other", |_, _, _| {
                    count += 1;
                    Ok("dev".into())
                })
                .is_err());
                assert_eq!(count, 1);
            }
            let empty = cli_with(cli, &call, credential.as_bytes(), |_, args, _| {
                Ok(if args == ["whoami"] { "dev" } else { " " }.into())
            });
            assert_eq!(
                empty.ok(),
                (method == "CLI-ORACLE").then(|| json!({"data":[]}))
            );
            for bad in [&b""[..], b"a\nb", b"\xff"] {
                assert!(
                    cli_with(cli, &call, bad, |_, _, _| panic!("ran with a bad account")).is_err()
                );
            }
            assert_eq!(
                cli_with(cli, &call, b"--flag", |_, _, _| Ok("[]".into())).is_ok(),
                method == "CLI-GITHUB"
            );
        }
    }
}
