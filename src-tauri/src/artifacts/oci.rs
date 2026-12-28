use super::{services, store::deployment::atom, HttpAction};
use serde::Deserialize;
use serde_json::Value;
use std::{
    io::Read,
    path::Path,
    process::{Command, Stdio},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RegionalCli {
    program: String,
    label: String,
    read: Vec<String>,
    write: Option<RegionalWrite>,
    options: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RegionalWrite {
    args: Vec<String>,
    target_field: String,
}

pub fn invoke_with(
    program: &Path,
    home: &Path,
    r: &HttpAction,
    credential: &[u8],
) -> Result<Value, String> {
    let (cli, region, target) =
        services::regional_cli(&r.url).ok_or("Unknown regional deployment resource.")?;
    let label = &cli.label;
    let profile = std::str::from_utf8(credential)
        .ok()
        .map(str::trim)
        .filter(|s| atom(s))
        .ok_or_else(|| format!("Enter a local {label} CLI profile name."))?;
    let args = match (r.method, &cli.write) {
        ("GET", _) => &cli.read,
        ("POST", Some(write))
            if r.body
                .as_ref()
                .is_some_and(|b| b[&write.target_field] == target) =>
        {
            &write.args
        }
        _ => return Err(format!("Unknown {label} deployment action.")),
    };
    let args = args
        .iter()
        .chain(&cli.options)
        .map(|arg| match arg.as_str() {
            "{{target}}" => target,
            "{{profile}}" => profile,
            "{{region}}" => region,
            _ => arg,
        });
    let mut cmd = Command::new(program);
    let safe_path = std::env::var_os("PATH")
        .unwrap_or_else(|| "/bin:/usr/bin:/usr/local/bin:/opt/homebrew/bin".into());
    let mut child = cmd
        .env_clear()
        .env("HOME", home)
        .env("PATH", safe_path)
        .env("LANG", "en_US.UTF-8")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| format!("Install the {label} CLI to use this connection."))?;
    let mut out = Vec::new();
    let read = child
        .stdout
        .take()
        .ok_or("Missing CLI output.")?
        .take(1048577)
        .read_to_end(&mut out);
    if read.is_err() || out.len() > 1048576 {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if !status.success() || read.is_err() || out.len() > 1048576 {
        return Err(format!("{label} CLI could not complete this request. Check the selected profile, region and resource."));
    }
    serde_json::from_slice(&out).map_err(|_| format!("{label} CLI did not return JSON."))
}

pub fn invoke(r: &HttpAction, credential: &[u8]) -> Result<Value, String> {
    let (cli, ..) =
        services::regional_cli(&r.url).ok_or("Unknown regional deployment resource.")?;
    let program = crate::onboarding::find_program(&cli.program, &[])?;
    let home = std::env::var_os("HOME").ok_or("CLI home unavailable.")?;
    invoke_with(&program, Path::new(&home), r, credential)
}
