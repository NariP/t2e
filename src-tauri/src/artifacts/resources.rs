use super::{
    execution::HttpAction,
    manifest::{Action, Operation},
};
use serde_json::{json, Value};
use std::{
    io::{Read, Seek},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const SERVICES: [(&str, &str, &str); 6] = [
    ("github", "https://api.github.com", "/user/repos"),
    (
        "gcp",
        "https://cloudresourcemanager.googleapis.com",
        "/v1/projects",
    ),
    ("vercel", "https://api.vercel.com", "/v9/projects"),
    ("oracle", "https://cloud.oracle.com", "/compartments"),
    ("sentry", "https://sentry.io", "/api/0/organizations"),
    (
        "clarity",
        "https://www.clarity.ms",
        "/export-data/api/v1/project-live-insights",
    ),
];
pub(super) fn allowed(origin: &str, a: &Action) -> bool {
    a.operation == Operation::Read
        && SERVICES
            .iter()
            .any(|(id, h, path)| a.id == *id && origin == *h && a.path == *path)
}
fn token(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 180
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_@.+".contains(&c))
}
fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.chars().take(300).collect(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}
fn rows(service: &str, data: Value) -> Result<Vec<Value>, String> {
    let list = match service {
        "vercel" => data.get("projects").unwrap_or(&data),
        "oracle" => &data["data"],
        _ => &data,
    }
    .as_array()
    .ok_or("Unexpected resource list from this service.")?;
    let mut rows = Vec::new();
    for r in list.iter().take(50) {
        let (id, name, status) = match service {
            "github" => (
                text(&r["full_name"]),
                text(&r["full_name"]),
                if r["private"] == true {
                    "Private".into()
                } else {
                    "Public".into()
                },
            ),
            "gcp" => (
                text(&r["projectId"]),
                text(&r["name"]),
                text(&r["lifecycleState"]),
            ),
            "vercel" => (text(&r["id"]), text(&r["name"]), text(&r["framework"])),
            "oracle" => (
                text(&r["id"]),
                text(&r["name"]),
                text(&r["lifecycle-state"]),
            ),
            "sentry" => (text(&r["id"]), text(&r["name"]), text(&r["platform"])),
            "clarity" => {
                let metric = text(&r["metricName"]);
                for (i, info) in r["information"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .take(20)
                    .enumerate()
                {
                    for (field, v) in info.as_object().into_iter().flatten() {
                        if (v.is_number()
                            || v.as_str()
                                .is_some_and(|s| s.parse::<f64>().is_ok_and(f64::is_finite)))
                            && rows.len() < 200
                        {
                            rows.push(json!({"id":format!("{metric}/{i}/{field}"),"name":format!("{metric} · {field}"),"status":text(v)}));
                        }
                    }
                }
                continue;
            }
            _ => return Err("Unknown resource provider".into()),
        };
        if !id.is_empty() && !name.is_empty() {
            rows.push(json!({"id":id,"name":name,"status":status}));
        }
    }
    Ok(rows)
}
pub(super) fn run(
    mut call: HttpAction,
    service: &str,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let args = call.body.take().unwrap_or(Value::Null);
    let scope = args
        .get("scope")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if !scope.is_empty() && !token(scope) {
        return Err("Invalid resource scope.".into());
    }
    match service {
        "github" => call.method = "CLI-GITHUB",
        "gcp" => call.method = "CLI-GCP",
        "vercel" => call.method = "CLI-VERCEL",
        "oracle" => {
            if !scope.starts_with("ocid1.tenancy.") && !scope.starts_with("ocid1.compartment.") {
                return Err("Choose a tenancy or compartment OCID.".into());
            }
            call.method = "CLI-ORACLE";
        }
        "sentry" => {
            if scope.is_empty()
                || !scope
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            {
                return Err("Enter the Sentry organization slug as the resource scope.".into());
            }
            call.url
                .set_path(&format!("/api/0/organizations/{scope}/projects/"));
        }
        "clarity" => {
            call.url.query_pairs_mut().append_pair("numOfDays", "1");
        }
        _ => return Err("Unknown resource connector".into()),
    }
    if call.method.starts_with("CLI-") {
        call.body = Some(json!({"scope":scope}));
    }
    let mut items = rows(service, send(&call)?)?;
    if !scope.is_empty() && service == "gcp" {
        items.retain(|r| r["id"] == scope);
    }
    if !scope.is_empty() && service == "github" {
        items.retain(|r| {
            r["id"].as_str().is_some_and(|v| {
                v.split('/')
                    .next()
                    .is_some_and(|org| org.eq_ignore_ascii_case(scope))
            })
        });
    }
    Ok(json!({"rows":items}))
}
fn invoke(program: &str, args: &[&str], gh_token: Option<&str>) -> Result<String, String> {
    let exe = crate::onboarding::find_program(program, &[])?;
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
    if let Some(value) = gh_token {
        cmd.env("GH_TOKEN", value).env("GH_PROMPT_DISABLED", "1");
    }
    if program == "gh" {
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
    cli_with(r, credential, invoke)
}
fn cli_with(
    r: &HttpAction,
    credential: &[u8],
    mut exec: impl FnMut(&str, &[&str], Option<&str>) -> Result<String, String>,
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
        || r.method != "CLI-GITHUB" && !token(key)
    {
        return Err("Choose a valid local CLI account or profile.".into());
    }
    let result = match r.method {
        "CLI-GITHUB" => exec(
            "gh",
            &[
                "api",
                "--hostname",
                "github.com",
                "user/repos?per_page=50&sort=updated",
            ],
            Some(key),
        )?,
        "CLI-GCP" => exec(
            "gcloud",
            &[
                "projects",
                "list",
                "--account",
                key,
                "--limit=50",
                "--format=json(projectId,name,lifecycleState)",
            ],
            None,
        )?,
        "CLI-VERCEL" => {
            let identity = exec("vercel", &["whoami"], None)?;
            if identity.trim() != key {
                return Err("Vercel is signed in with a different account.".into());
            }
            exec(
                "vercel",
                &[
                    "project",
                    "ls",
                    "--json",
                    "--scope",
                    if scope.is_empty() { key } else { scope },
                ],
                None,
            )?
        }
        "CLI-ORACLE" => exec(
            "oci",
            &[
                "iam",
                "compartment",
                "list",
                "--profile",
                key,
                "--compartment-id",
                scope,
                "--limit",
                "50",
                "--output",
                "json",
            ],
            None,
        )?,
        _ => return Err("Unknown local resource query.".into()),
    };
    if r.method == "CLI-ORACLE" && result.trim().is_empty() {
        return Ok(json!({"data":[]}));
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
            let (_, host, path) = SERVICES.iter().find(|(s, ..)| *s == service).unwrap();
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
            let raw = cli_with(&call, credential.as_bytes(), |program, args, secret| {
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
            let projected = rows(service, raw).unwrap();
            assert_eq!(projected[0]["name"], expected);
            assert_eq!(projected[0].as_object().unwrap().len(), 3);
            if method == "CLI-VERCEL" {
                let mut count = 0;
                assert!(cli_with(&call, b"other", |_, _, _| {
                    count += 1;
                    Ok("dev".into())
                })
                .is_err());
                assert_eq!(count, 1);
            }
        }
    }
}
