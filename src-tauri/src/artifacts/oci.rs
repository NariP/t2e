use super::HttpAction;
use serde_json::Value;
use std::{
    io::Read,
    path::Path,
    process::{Command, Stdio},
};
fn valid(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 160
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
pub fn invoke_with(
    program: &Path,
    home: &Path,
    r: &HttpAction,
    credential: &[u8],
) -> Result<Value, String> {
    let profile = std::str::from_utf8(credential)
        .map_err(|_| "Enter a local Oracle CLI profile name.")?
        .trim();
    if !valid(profile) {
        return Err("Enter a local Oracle CLI profile name.".into());
    }
    let host = r.url.host_str().ok_or("Unknown Oracle region.")?;
    let parts: Vec<_> = r.url.path().trim_start_matches('/').split('/').collect();
    let (region, args) = match (parts.as_slice(), r.method) {
        (["20160918", "instances", id], "GET") if valid(id) => (
            host.strip_prefix("iaas.")
                .and_then(|v| v.strip_suffix(".oraclecloud.com")),
            vec![
                "compute",
                "instance",
                "list",
                "--compartment-id",
                id,
                "--limit",
                "50",
            ],
        ),
        (["20210630", "deployPipelines", id], "GET") if valid(id) => (
            host.strip_prefix("devops.")
                .and_then(|v| v.strip_suffix(".oci.oraclecloud.com")),
            vec!["devops", "deploy-pipeline", "get", "--pipeline-id", id],
        ),
        (["20210630", "deployPipelines", id], "POST")
            if valid(id) && r.body.as_ref().is_some_and(|b| b["pipelineId"] == *id) =>
        {
            (
                host.strip_prefix("devops.")
                    .and_then(|v| v.strip_suffix(".oci.oraclecloud.com")),
                vec![
                    "devops",
                    "deployment",
                    "create-pipeline-deployment",
                    "--pipeline-id",
                    id,
                ],
            )
        }
        _ => return Err("Unknown Oracle deployment action.".into()),
    };
    let region = region
        .filter(|v| {
            !v.is_empty()
                && v.bytes()
                    .all(|b| b.is_ascii_lowercase() || b == b'-' || b.is_ascii_digit())
        })
        .ok_or("Invalid Oracle service region.")?;
    let mut cmd = Command::new(program);
    let safe_path = std::env::var_os("PATH")
        .unwrap_or_else(|| "/bin:/usr/bin:/usr/local/bin:/opt/homebrew/bin".into());
    let mut child = cmd
        .env_clear()
        .env("HOME", home)
        .env("PATH", safe_path)
        .env("LANG", "en_US.UTF-8")
        .args(args)
        .args([
            "--profile",
            profile,
            "--region",
            region,
            "--output",
            "json",
            "--connection-timeout",
            "10",
            "--read-timeout",
            "30",
            "--no-retry",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Install the Oracle CLI to use this connection.")?;
    let mut out = Vec::new();
    let read = child
        .stdout
        .take()
        .ok_or("Missing Oracle output.")?
        .take(1048577)
        .read_to_end(&mut out);
    if read.is_err() || out.len() > 1048576 {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if !status.success() || read.is_err() || out.len() > 1048576 {
        return Err("Oracle CLI could not complete this request. Check the selected profile, region and resource.".into());
    }
    serde_json::from_slice(&out).map_err(|_| "Oracle CLI did not return JSON.".into())
}
pub fn invoke(r: &HttpAction, credential: &[u8]) -> Result<Value, String> {
    let program = crate::onboarding::find_program("oci", &[])?;
    let home = std::env::var_os("HOME").ok_or("Oracle CLI home unavailable.")?;
    invoke_with(&program, Path::new(&home), r, credential)
}
