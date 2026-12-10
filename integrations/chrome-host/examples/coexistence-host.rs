use serde_json::{json, Value};
use std::{
    env, fs,
    io::{self, Write},
    path::PathBuf,
    process::ExitCode,
};
use t2e_chrome_host as host;

fn run() -> Result<(), String> {
    let executable = env::current_exe().map_err(|e| e.to_string())?;
    let root = executable.parent().ok_or("Missing fixture root")?;
    let config: Value = serde_json::from_slice(
        &fs::read(root.join("coexistence.json"))
            .map_err(|_| "Prepare an isolated coexistence profile first.")?,
    )
    .map_err(|e| e.to_string())?;
    let args: Vec<_> = env::args().skip(1).collect();
    if args.first().is_some_and(|a| a == "--serve") {
        host::start_listener(root)?;
        println!(
            "{}",
            host::issue(root, "synthetic", "coexistence", host::now())?
        );
        io::stdout().flush().map_err(|e| e.to_string())?;
        let mut line = String::new();
        io::stdin()
            .read_line(&mut line)
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    if args.first().is_some_and(|a| a == "--revoke") {
        return host::revoke(root, "synthetic", "coexistence");
    }
    if args.first().is_some_and(|a| a == "--status") {
        let count = |s: &str| {
            fs::read_to_string(root.join(s))
                .map(|v| v.lines().count())
                .unwrap_or(0)
        };
        println!(
            "{}",
            json!({"t2e":count("t2e.received"),"legacy":count("legacy.received"),"origin":host::last_origin(root,"synthetic","coexistence")?,"status":host::status(root,"synthetic","coexistence",host::now())?})
        );
        return Ok(());
    }
    let origin = args.first().ok_or("Missing extension origin")?;
    let request = host::read_frame(&mut io::stdin().lock())?;
    let legacy = executable.file_name().is_some_and(|s| s == "legacy-host");
    let receipt = |file: PathBuf| -> Result<(), String> {
        let mut f = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(file)
            .map_err(|e| e.to_string())?;
        writeln!(f, "accepted").map_err(|e| e.to_string())
    };
    if legacy {
        if *origin
            != format!(
                "chrome-extension://{}/",
                config["legacyId"].as_str().ok_or("Missing legacy ID")?
            )
        {
            return Err("Unexpected legacy origin".into());
        }
        if request["action"] == "shareTab" {
            receipt(root.join("legacy.received"))?;
        }
        return host::write_frame(
            &mut io::stdout().lock(),
            &json!({"ok":true,"state":"synthetic-legacy-baseline"}),
        );
    }
    let mut input = Vec::new();
    host::write_frame(&mut input, &request)?;
    if request["action"] != "shareTab" {
        return host::forward_native(
            root,
            origin,
            &mut input.as_slice(),
            &mut io::stdout().lock(),
        );
    }
    let mut output = Vec::new();
    host::forward_native(root, origin, &mut input.as_slice(), &mut output)?;
    let answer = host::read_frame(&mut output.as_slice())?;
    if answer["ok"] == true {
        receipt(root.join("t2e.received"))?;
    }
    host::write_frame(&mut io::stdout().lock(), &answer)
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
