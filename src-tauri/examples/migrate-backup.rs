use serde_json::json;
use std::{
    collections::BTreeMap,
    env,
    path::{Path, PathBuf},
    process::ExitCode,
};

struct Config {
    source: PathBuf,
    target: PathBuf,
    apply: bool,
    map: BTreeMap<String, String>,
}

fn parse_args() -> Result<Config, String> {
    let usage = "Usage: migrate-backup --source DIR --target DIR [--apply] [--map SRC=DST ...]";
    let mut source = None;
    let mut target = None;
    let mut apply = false;
    let mut map = BTreeMap::new();
    let mut args = env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--source" => {
                source = Some(PathBuf::from(args.next().ok_or(usage)?));
            }
            "--target" => {
                target = Some(PathBuf::from(args.next().ok_or(usage)?));
            }
            "--apply" => {
                apply = true;
            }
            "--map" => {
                let pair = args.next().ok_or(usage)?;
                let (src, dst) = pair
                    .split_once('=')
                    .ok_or("Expected --map SOURCE_ORG=TARGET_ORG")?;
                if src.is_empty() || dst.is_empty() {
                    return Err("Expected non-empty --map SOURCE_ORG=TARGET_ORG".into());
                }
                map.insert(src.to_owned(), dst.to_owned());
            }
            _ => return Err(usage.to_owned()),
        }
    }
    Ok(Config {
        source: source.ok_or(usage)?,
        target: target.ok_or(usage)?,
        apply,
        map,
    })
}

fn execute() -> Result<(), String> {
    let cfg = parse_args()?;
    let preview = t2e::migration::preview_selected(Path::new(&cfg.target), Path::new(&cfg.source))?;
    let mut report = json!({
        "preview": {
            "counts": preview.counts,
            "organizations": preview.organizations,
            "deferred": preview.deferred,
            "attachedMessages": preview.attached_messages,
            "accountCount": preview.accounts.len(),
            "preferenceKeys": preview.preferences.keys().collect::<Vec<_>>(),
        }
    });
    if cfg.apply {
        let missing: Vec<_> = preview
            .organizations
            .iter()
            .filter(|org| !cfg.map.contains_key(*org))
            .cloned()
            .collect();
        if !missing.is_empty() {
            return Err(format!(
                "Unmapped source organizations: {}",
                missing.join(", ")
            ));
        }
        let applied = t2e::migration::apply_selected(&cfg.target, &preview.ticket, &cfg.map)?;
        report["applied"] = json!(applied);
    }
    println!(
        "{}",
        serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?
    );
    Ok(())
}

fn main() -> ExitCode {
    match execute() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
