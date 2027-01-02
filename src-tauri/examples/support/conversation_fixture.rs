use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use t2e::workspace::{model, Options};

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub fn scripted(root: &Path, text: &str) -> Option<String> {
    let plan: Value =
        serde_json::from_slice(&std::fs::read(root.join("fixture-replies.json")).ok()?).ok()?;
    plan[text].as_str().map(str::to_owned)
}

pub fn note(root: &Path, command: &str, args: &Value) {
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(root.join("fixture-boundary-calls.jsonl"))
    {
        let _ = writeln!(file, "{}", json!({"command": command, "args": args}));
    }
}

pub fn boundary(root: &Path, command: &str, args: &Value) -> Option<Result<Value, String>> {
    if command == "chrome_open_url" {
        note(root, command, args);
        return Some(Ok(Value::Null));
    }
    let file = match command {
        "workspace_pick_folder" => "fixture-folder.json",
        "model_catalog" => "fixture-models.json",
        "engines_status" => "fixture-engines.json",
        _ => return None,
    };
    let path = root.join(file);
    if !path.is_file() {
        return None;
    }
    Some((|| {
        let value: Value =
            serde_json::from_slice(&std::fs::read(&path).map_err(error)?).map_err(error)?;
        if command == "model_catalog" {
            let provider = args["provider"].as_str().ok_or("Runner required")?;
            return Ok(value[provider].clone());
        }
        Ok(value)
    })())
}

pub fn record(root: &Path, thread: &str, text: &str, ctx: &model::RunContext, options: &Options) {
    if text.starts_with("Fixture context") {
        if let Ok(db) = model::database(root) {
            let meter = t2e::usage::context::Meter {
                used: Some(50_000),
                window: Some(200_000),
                cached: Some(900),
                input: Some(100),
            };
            let _ = meter.save(&db, thread);
        }
    }
    let agent = ctx.agent.as_ref();
    let entry = json!({
        "thread": thread,
        "text": text,
        "options": options,
        "permission": agent.map(|a| a.permission.clone()),
        "memory": agent.map(|a| a.memory.clone()),
        "history": agent.map(|a| a.history.clone()),
        "prompt": ctx.prompt,
    });
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(root.join("fixture-run-calls.jsonl"))
    {
        let _ = writeln!(file, "{entry}");
    }
}

pub fn reply(root: &Path, text: &str) -> Result<String, String> {
    let failed = root.join("fixture-failed-once");
    if text.contains("Fixture fails once") && !failed.is_file() {
        std::fs::write(&failed, b"1").map_err(error)?;
        return Err("Synthetic runner failure".into());
    }
    Ok(format!("Local runner response to: {text}"))
}

fn acknowledge(root: &Path, thread: &str, status: &str) -> Result<Option<String>, String> {
    let db = model::database(root)?;
    match status {
        "received" => {
            let text: Option<String> = db
                .query_row(
                    "DELETE FROM followups WHERE thread_id=? AND state='sending' RETURNING text",
                    [thread],
                    |r| r.get(0),
                )
                .optional()
                .map_err(error)?;
            if let Some(text) = &text {
                db.execute(
                    "INSERT INTO messages(thread_id,role,body) VALUES(?,'user',?)",
                    [thread, text],
                )
                .map_err(error)?;
            }
            Ok(text)
        }
        "defer" => {
            db.execute(
                "UPDATE followups SET state='ready' WHERE thread_id=? AND state='sending'",
                [thread],
            )
            .map_err(error)?;
            Ok(None)
        }
        _ => Err("Unknown fixture steer acknowledgement".into()),
    }
}

#[derive(Default, Clone)]
pub struct Held(Arc<Mutex<HashSet<String>>>);
pub fn held() -> Held {
    static SHARED: OnceLock<Held> = OnceLock::new();
    SHARED.get_or_init(Held::default).clone()
}
pub fn delegated(root: &Path, turn: model::Turn, options: Options) -> Result<(), String> {
    if turn.text.starts_with("Fixture long run") {
        return held().start(root, turn, options);
    }
    if turn.text.starts_with("Fixture cannot start") {
        return model::delegation::abandon(
            &model::database(root)?,
            &turn.id,
            &turn.request,
            "The runner is not installed.",
        );
    }
    Ok(())
}
impl Held {
    pub fn holds(&self, thread: &str) -> bool {
        self.0.lock().is_ok_and(|set| set.contains(thread))
    }
    pub fn steer(&self, db: &rusqlite::Connection, thread: &str, id: i64) -> Result<(), String> {
        if self.holds(thread) {
            db.execute(
                "UPDATE followups SET state='sending' WHERE thread_id=?1 AND id=?2 AND state='ready' AND NOT EXISTS(SELECT 1 FROM followups WHERE thread_id=?1 AND state='sending')",
                rusqlite::params![thread, id],
            )
            .map_err(error)?;
        }
        Ok(())
    }
    pub fn start(&self, root: &Path, turn: model::Turn, options: Options) -> Result<(), String> {
        let profile: PathBuf = root.to_owned();
        let request = turn.request.clone();
        let thread = turn.id.clone();
        self.0.lock().map_err(error)?.insert(thread.clone());
        let held = self.clone();
        std::thread::spawn(move || {
            let release = profile.join("fixture-release");
            if let Ok(mut db) = model::database(&profile) {
                let _ = model::turn_with_options(&mut db, &turn, &options, |ctx| {
                    record(&profile, &turn.id, &turn.text, &ctx, &options);
                    let ack = profile.join("fixture-steer-ack");
                    let mut read = vec![];
                    let watch = model::database(&profile)?;
                    while !release.is_file() {
                        let stopped: bool = watch
                            .query_row(
                                "SELECT EXISTS(SELECT 1 FROM tasks WHERE request=? AND state='cancelled')",
                                [&turn.request],
                                |r| r.get(0),
                            )
                            .map_err(error)?;
                        if stopped {
                            return Err(t2e::workspace::cancel::stopped(
                                t2e::language::Language::for_database(&watch),
                            ));
                        }
                        let status = std::fs::read_to_string(&ack).unwrap_or_default();
                        if !status.trim().is_empty() {
                            let _ = std::fs::remove_file(&ack);
                            if let Some(text) = acknowledge(&profile, &turn.id, status.trim())? {
                                read.push(text);
                            }
                        }
                        std::thread::sleep(Duration::from_millis(20));
                    }
                    Ok(if read.is_empty() {
                        "Long run finished".into()
                    } else {
                        format!("Long run finished after reading: {}", read.join(", "))
                    })
                });
                let _ = model::followups::recover(&db, &thread);
                let _ = model::followups::drain(
                    &mut db,
                    &thread,
                    |db, next, opts| {
                        model::turn_with_options(db, next, &opts, |ctx| {
                            record(&profile, &next.id, &next.text, &ctx, &opts);
                            let gate = profile.join("fixture-release-followup");
                            while next.text.starts_with("Fixture slow follow-up") && !gate.is_file()
                            {
                                std::thread::sleep(Duration::from_millis(20));
                            }
                            reply(&profile, &next.text)
                        })
                    },
                    || {},
                );
            }
            if let Ok(mut set) = held.0.lock() {
                set.remove(&thread);
            }
        });
        let db = model::database(root)?;
        for _ in 0..200 {
            let started: bool = db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM deliveries WHERE request=?)",
                    [&request],
                    |r| r.get(0),
                )
                .map_err(error)?;
            if started {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        Err("The held run did not start".into())
    }
}
