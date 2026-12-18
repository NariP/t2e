use serde_json::{json, Value};
use std::{
    env,
    io::{self, BufRead, Write},
    path::Path,
    process::ExitCode,
    time::Duration,
};
use t2e_chrome_host as host;

fn answer(root: &Path, request: &Value) -> Result<Value, String> {
    let text = |key: &str| request[key].as_str().ok_or("Missing field");
    let org = text("org")?;
    if request["op"] == "issue" {
        return host::issue(root, org, "Work", host::now()).map(|code| json!(code));
    }
    if request["op"] == "revoke" {
        return host::revoke(root, org, "Work").map(|_| Value::Null);
    }
    let group = (text("sid")?, text("title")?);
    let session = host::session_with(
        root,
        org,
        None,
        group,
        Duration::from_secs(5),
        |_, _| Ok(()),
    )?;
    match request["op"].as_str() {
        Some("endpoint") => session.endpoint().map(|url| json!(url)),
        Some(kind) => session.request(kind),
        None => Err("Missing operation".into()),
    }
}

fn run() -> Result<(), String> {
    let executable = env::current_exe().map_err(|e| e.to_string())?;
    let root = executable.parent().ok_or("Missing fixture root")?;
    let first = env::args().nth(1).ok_or("Missing extension origin")?;
    if first != "--serve" {
        return host::forward_native(root, &first, io::stdin(), &mut io::stdout());
    }
    host::start_listener(root)?;
    for line in io::stdin().lock().lines() {
        let request: Value =
            serde_json::from_str(&line.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        let reply = match answer(root, &request) {
            Ok(value) => json!({"id":request["id"],"value":value}),
            Err(error) => json!({"id":request["id"],"error":error}),
        };
        println!("{reply}");
        io::stdout().flush().map_err(|e| e.to_string())?;
    }
    Ok(())
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
