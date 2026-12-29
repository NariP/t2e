use super::{
    runtime,
    state::{Outcome, Result},
};
use crate::{
    artifacts::workflow_definition::{Language, Source},
    err,
    language::Language as DisplayLanguage,
    process_guard::ChildGuard,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};
use uuid::Uuid;

const LOG: u64 = 64 * 1024 * 1024;
const RESULT: u64 = 4 * 1024 * 1024;
const TAIL: u64 = 4000;
const NODE: &str = r#"import { readFileSync, writeFileSync } from "node:fs";
const { module, input } = JSON.parse(readFileSync(0, "utf8"));
const { default: run } = await import(module);
if (typeof run !== "function") throw new Error("The code must export a default function.");
const value = await run(input);
writeFileSync(process.argv[2], JSON.stringify(value ?? null));
process.exit(0);
"#;
const PYTHON: &str = r#"import json, runpy, sys
given = json.load(sys.stdin)
run = runpy.run_path(given["module"]).get("main")
if not callable(run):
    raise TypeError("The code must define main(input).")
value = run(given["input"])
with open(sys.argv[1], "w", encoding="utf-8") as out:
    json.dump(value, out, ensure_ascii=False, allow_nan=False)
"#;

pub struct Job {
    pub run: Uuid,
    pub source: Source,
    pub input: Value,
    pub minutes: u64,
    pub folder: PathBuf,
    pub scratch: PathBuf,
    pub process_home: PathBuf,
    pub home: Option<PathBuf>,
    pub test: bool,
    pub display: DisplayLanguage,
}

enum Entry {
    Running { run: Uuid, cancel: Arc<AtomicBool> },
    Finished { run: Uuid, outcome: Outcome },
}

static JOBS: LazyLock<Mutex<HashMap<Uuid, Entry>>> = LazyLock::new(Mutex::default);
static LIVE: AtomicBool = AtomicBool::new(true);

fn jobs() -> MutexGuard<'static, HashMap<Uuid, Entry>> {
    JOBS.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub enum Progress {
    Running,
    Finished(Outcome),
    Lost,
}

pub fn progress(id: Uuid) -> Progress {
    let mut jobs = jobs();
    match jobs.remove(&id) {
        Some(Entry::Finished { outcome, .. }) => Progress::Finished(outcome),
        Some(running) => {
            jobs.insert(id, running);
            Progress::Running
        }
        None => Progress::Lost,
    }
}

pub fn stop(run: Uuid) {
    jobs().retain(|_, entry| match entry {
        Entry::Running { run: owner, cancel } => {
            if *owner == run {
                cancel.store(true, Ordering::Relaxed);
            }
            true
        }
        Entry::Finished { run: owner, .. } => *owner != run,
    });
}

pub fn shutdown() {
    LIVE.store(false, Ordering::Relaxed);
    for entry in jobs().values() {
        if let Entry::Running { cancel, .. } = entry {
            cancel.store(true, Ordering::Relaxed);
        }
    }
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline
        && jobs()
            .values()
            .any(|entry| matches!(entry, Entry::Running { .. }))
    {
        std::thread::sleep(Duration::from_millis(50));
    }
}

pub fn start(id: Uuid, job: Job) {
    let cancel = Arc::new(AtomicBool::new(false));
    let run = job.run;
    jobs().insert(
        id,
        Entry::Running {
            run,
            cancel: cancel.clone(),
        },
    );
    std::thread::spawn(move || {
        let outcome = match execute(&job, &cancel) {
            Ok(value) => Outcome::Done(value),
            Err(reason) => Outcome::Failed(reason),
        };
        let mut jobs = jobs();
        if cancel.load(Ordering::Relaxed) {
            jobs.remove(&id);
        } else {
            jobs.insert(id, Entry::Finished { run, outcome });
        }
    });
}

pub fn file_hash(folder: &Path, file: &str) -> Result<(PathBuf, String, String)> {
    located(folder, file, DisplayLanguage::English)
}

fn located(
    folder: &Path,
    file: &str,
    display: DisplayLanguage,
) -> Result<(PathBuf, String, String)> {
    let root = folder.canonicalize().map_err(err)?;
    let path = root.join(file).canonicalize().map_err(|_| {
        display.fill(
            "The code file is missing: {file}",
            "코드 파일이 없어요: {file}",
            &[("file", &file)],
        )
    })?;
    if !path.starts_with(&root) || !path.is_file() {
        return Err(display.fill(
            "Code outside the project is not run: {file}",
            "프로젝트 밖의 코드는 실행하지 않아요: {file}",
            &[("file", &file)],
        ));
    }
    let text = fs::read_to_string(&path).map_err(err)?;
    let hash = crate::sha256_hex(text.as_bytes());
    Ok((path, hash, text))
}

pub fn changed(
    folder: &Path,
    source: &Source,
    display: DisplayLanguage,
) -> Result<Option<(String, String)>> {
    let Some(file) = &source.file else {
        return Ok(None);
    };
    let (_, hash, text) = located(folder, file, display)?;
    Ok((source.hash.as_ref() != Some(&hash)).then_some((hash, text)))
}

fn tail(log: &mut File) -> String {
    let size = log.metadata().map_or(0, |m| m.len());
    let mut bytes = vec![];
    let read = log
        .seek(SeekFrom::Start(size.saturating_sub(TAIL)))
        .and_then(|_| log.read_to_end(&mut bytes));
    if read.is_err() {
        return String::new();
    }
    String::from_utf8_lossy(&bytes).trim().to_owned()
}

fn fenced(folder: &Path, scratch: &Path) -> Result<String> {
    let quote = |path: &Path| -> Result<String> {
        let path = path.canonicalize().map_err(err)?;
        serde_json::to_string(&path.to_string_lossy()).map_err(err)
    };
    Ok(format!(
        "(version 1)(allow default)(deny network*)(deny file-write*)\
         (allow file-write* (subpath {}) (subpath {}) (literal \"/dev/null\"))",
        quote(folder)?,
        quote(scratch)?
    ))
}

fn search_path(folder: &Path) -> Vec<PathBuf> {
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    std::iter::once(folder.join("node_modules/.bin"))
        .chain(std::env::split_paths(&inherited).filter(|p| p.is_absolute()))
        .chain(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from))
        .collect()
}

fn execute(job: &Job, cancel: &AtomicBool) -> Result<Value> {
    let path = search_path(&job.folder);
    let language = job.source.language;
    let display = job.display;
    let runtime = runtime::choose(&job.folder, language, job.home.as_deref(), &path, display)?;
    fs::create_dir_all(&job.scratch).map_err(err)?;
    fs::create_dir_all(&job.process_home).map_err(err)?;
    let work = tempfile::Builder::new()
        .prefix("workflow-")
        .tempdir_in(&job.scratch)
        .map_err(err)?;
    let (name, wrapper) = match language {
        Language::Node => ("main.mjs", NODE),
        Language::Python => ("main.py", PYTHON),
    };
    let module = match (&job.source.source, &job.source.file) {
        (Some(text), _) => {
            let packages = job.folder.join("node_modules");
            if language == Language::Node && packages.is_dir() {
                std::os::unix::fs::symlink(packages, work.path().join("node_modules"))
                    .map_err(err)?;
            }
            let path = work.path().join(name);
            fs::write(&path, text).map_err(err)?;
            path
        }
        (None, Some(file)) => {
            let (path, hash, _) = located(&job.folder, file, display)?;
            if job.source.hash.as_ref() != Some(&hash) {
                return Err(display.fill(
                    "The code changed after it was reviewed: {file}",
                    "확인한 뒤 코드가 바뀌었어요: {file}",
                    &[("file", &file)],
                ));
            }
            path
        }
        (None, None) => {
            return Err(display
                .text("There is no code to run.", "실행할 코드가 없어요.")
                .into())
        }
    };
    let entry = work.path().join(format!("run-{name}"));
    fs::write(&entry, wrapper).map_err(err)?;
    let result = work.path().join("result.json");
    let log_path = work.path().join("log");
    let log = File::create(&log_path).map_err(err)?;
    let mut command = if job.test {
        let mut command = Command::new("/usr/bin/sandbox-exec");
        command
            .arg("-p")
            .arg(fenced(work.path(), &job.scratch)?)
            .arg(&runtime.program);
        command
    } else {
        Command::new(&runtime.program)
    };
    let temp = if job.test { work.path() } else { &job.scratch };
    command
        .arg(&entry)
        .arg(&result)
        .current_dir(&job.folder)
        .env_clear()
        .env("HOME", &job.process_home)
        .env("PATH", std::env::join_paths(&path).map_err(err)?)
        .env("TMPDIR", temp)
        .env("PYTHONPATH", &job.folder)
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("LANG", "en_US.UTF-8")
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(log.try_clone().map_err(err)?)
        .stderr(log);
    let mut child = ChildGuard::new(command.spawn().map_err(err)?);
    let given = json!({"module":module,"input":job.input}).to_string();
    if let Some(mut stdin) = child.stdin.take() {
        std::thread::spawn(move || {
            let _ = stdin.write_all(given.as_bytes());
        });
    }
    let deadline = Instant::now() + Duration::from_secs(job.minutes * 60);
    let status = loop {
        if let Some(status) = child.try_wait().map_err(err)? {
            break status;
        }
        if cancel.load(Ordering::Relaxed) || !LIVE.load(Ordering::Relaxed) {
            cancel.store(true, Ordering::Relaxed);
            return Err(display.text("Stopped.", "멈췄어요.").into());
        }
        if Instant::now() >= deadline {
            let minutes = job.minutes;
            return Err(if minutes == 1 {
                display.fill(
                    "Stopped after {minutes} minute.",
                    "{minutes}분이 지나 멈췄어요.",
                    &[("minutes", &minutes)],
                )
            } else {
                display.fill(
                    "Stopped after {minutes} minutes.",
                    "{minutes}분이 지나 멈췄어요.",
                    &[("minutes", &minutes)],
                )
            });
        }
        if fs::metadata(&log_path).is_ok_and(|m| m.len() > LOG) {
            return Err(display
                .text(
                    "Stopped because the log grew too long.",
                    "로그가 너무 길어 멈췄어요.",
                )
                .into());
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    drop(child);
    if !status.success() {
        let log = File::open(&log_path).map(|mut f| tail(&mut f));
        let log = log.unwrap_or_default();
        let blocked =
            job.test && (log.contains("EPERM") || log.contains("Operation not permitted"));
        let reason = if blocked {
            display.text(
                "A test run blocked an action (internet, or writing outside the temporary folder).",
                "시험이라 막힌 동작이 있어요(인터넷 또는 임시 폴더 밖에 쓰기).",
            )
        } else {
            display.text("The code ended with an error.", "코드가 오류로 끝났어요.")
        };
        return Err(format!("{reason}\n{log}").trim().to_owned());
    }
    let size = fs::metadata(&result)
        .map_err(|_| {
            display
                .text(
                    "The code returned no result.",
                    "코드가 결과를 돌려주지 않았어요.",
                )
                .to_owned()
        })?
        .len();
    if size > RESULT {
        return Err(display
            .text(
                "The result is larger than 4 MB. Save it to a file and return the path.",
                "결과가 4MB보다 커요. 파일로 저장하고 경로를 돌려주세요.",
            )
            .into());
    }
    let value: Value = serde_json::from_slice(&fs::read(&result).map_err(err)?).map_err(|_| {
        display
            .text(
                "The code's result is not JSON.",
                "코드의 결과가 JSON이 아니에요.",
            )
            .to_owned()
    })?;
    let mut value = match value {
        Value::Object(fields) => Value::Object(fields),
        other => json!({"value":other}),
    };
    if let Some(files) = value.get_mut("files").and_then(Value::as_array_mut) {
        for file in files {
            if let Some(path) = file.as_str().map(|path| job.folder.join(path)) {
                *file = json!(path);
            }
        }
    }
    Ok(value)
}

#[cfg(test)]
#[path = "code_tests.rs"]
mod tests;
