use super::project_git;
use crate::workspace::{migrations, model, transitions::immediate};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
};
use uuid::Uuid;
type Result<T> = std::result::Result<T, String>;
use crate::err;
pub(crate) fn directory(root: &Path, thread: &str) -> Result<(PathBuf, String)> {
    let db = model::database(root)?;
    let (path,org):(String,String)=db.query_row("SELECT s.path,s.org FROM spaces s JOIN threads t ON t.space_id=s.id WHERE t.id=?1 AND s.kind='project' AND s.connected=1 AND t.archived=0",[thread],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"Choose an active conversation in a connected project.")?;
    Ok((
        PathBuf::from(
            project_git::run_directory(&db, thread, Some(path))?.ok_or("Project unavailable.")?,
        )
        .canonicalize()
        .map_err(err)?,
        org,
    ))
}
fn open(root: &Path) -> Result<Connection> {
    model::database(root)
}
fn recipes(cwd: &Path) -> Result<BTreeMap<String, String>> {
    let p = cwd.join("package.json");
    if !p.try_exists().map_err(err)? {
        return Ok(BTreeMap::new());
    }
    if p.canonicalize().map_err(err)? != p
        || !p
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 1024 * 1024)
    {
        return Err("Invalid project package metadata.".into());
    }
    let value: Value = serde_json::from_reader(fs::File::open(p).map_err(err)?)
        .map_err(|_| "Invalid package.json.")?;
    Ok(value["scripts"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(n, v)| {
            let s = v.as_str()?.trim();
            (n.len() <= 100
                && n.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
                && !s.is_empty()
                && s.len() <= 8192)
                .then(|| (n.clone(), s.to_owned()))
        })
        .take(256)
        .collect())
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    List,
    Submit {
        id: Uuid,
        recipe: String,
        expected: String,
    },
    Stop {
        id: Uuid,
    },
}
const LIMIT_SECONDS: i64 = 2 * 60 * 60;
pub(crate) fn is_alive(pid: i32) -> bool {
    rustix::process::Pid::from_raw(pid).is_some_and(|id| {
        !rustix::process::test_kill_process(id).is_err_and(|e| e == rustix::io::Errno::SRCH)
    })
}
pub(crate) fn is_worker(pid: i32, id: &str) -> bool {
    if !is_alive(pid) {
        return false;
    }
    Command::new("/bin/ps")
        .args(["-ww", "-o", "args=", "-p", &pid.to_string()])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .is_none_or(|out| {
            let args = String::from_utf8_lossy(&out.stdout);
            args.contains("--t2e-project-job") && args.contains(id)
        })
}
fn kill_group(pid: Option<i32>) {
    if let Some(group) = pid.and_then(rustix::process::Pid::from_raw) {
        let _ = rustix::process::kill_process_group(group, rustix::process::Signal::TERM);
    }
}

enum Change<'a> {
    Queue {
        id: &'a str,
        thread: &'a str,
        recipe: &'a str,
        script: &'a str,
        cwd: &'a str,
    },
    Claim,
    Start {
        id: &'a str,
        pid: u32,
    },
    CancelQueued {
        id: &'a str,
    },
    Finish {
        id: &'a str,
        state: &'a str,
        code: Option<i32>,
        output: &'a str,
    },
}

struct CommandRow {
    id: String,
    thread: String,
    cwd: String,
    recipe: String,
    script: String,
}

fn set_state(tx: &Transaction<'_>, change: Change<'_>) -> Result<Option<CommandRow>> {
    let row = |r: &rusqlite::Row<'_>| {
        Ok(CommandRow {
            id: r.get(0)?,
            thread: r.get(1)?,
            cwd: r.get(2)?,
            recipe: r.get(3)?,
            script: r.get(4)?,
        })
    };
    let updated = match change {
        Change::Queue { id, thread, recipe, script, cwd } => tx.query_row(
            "INSERT INTO background_commands(id,thread_id,recipe,script,cwd,state) VALUES(?1,?2,?3,?4,?5,'queued')
             ON CONFLICT(id) DO UPDATE SET id=excluded.id
             WHERE thread_id=excluded.thread_id AND recipe=excluded.recipe AND script=excluded.script AND cwd=excluded.cwd
             RETURNING id,thread_id,cwd,recipe,script",
            params![id,thread,recipe,script,cwd], row,
        ),
        Change::Claim => tx.query_row(
            "UPDATE background_commands SET state='starting',started=unixepoch()
             WHERE id=(SELECT id FROM background_commands WHERE state='queued' ORDER BY rowid LIMIT 1)
             AND (SELECT count(*) FROM background_commands WHERE state IN('running','starting'))<2
             RETURNING id,thread_id,cwd,recipe,script",
            [], row,
        ),
        Change::Start { id, pid } => tx.query_row(
            "UPDATE background_commands SET state='running',pid=?,started=unixepoch()
             WHERE id=? AND state='starting' RETURNING id,thread_id,cwd,recipe,script",
            params![pid,id], row,
        ),
        Change::CancelQueued { id } => tx.query_row(
            "UPDATE background_commands SET state='cancelled' WHERE id=? AND state='queued'
             RETURNING id,thread_id,cwd,recipe,script",
            [id], row,
        ),
        Change::Finish { id, state, code, output } => {
            let updated = tx.query_row(
                "UPDATE background_commands SET state=?,code=?,output=?
                 WHERE id=? AND state IN ('running','starting') RETURNING id,thread_id,cwd,recipe,script",
                params![state,code,output,id], row,
            ).optional().map_err(err)?;
            if let Some(job) = &updated {
                if matches!(state, "complete" | "failed" | "interrupted") {
                    let output = output.split('\0').next().unwrap_or_default();
                    let start = output.char_indices().rev().nth(1999).map_or(0, |(at, _)| at);
                    let exit = code.map_or_else(String::new, |code| format!(", exit {code}"));
                    let summary = format!("{} · {state}{exit}\n{}", job.recipe, &output[start..]);
                    tx.execute(
                        "INSERT INTO async_results(thread_id,kind,target,summary) VALUES(?,'background',?,?)
                         ON CONFLICT(thread_id,kind,target) DO UPDATE SET summary=excluded.summary",
                        params![job.thread,id,summary],
                    ).map_err(err)?;
                }
            }
            return Ok(updated);
        }
    };
    updated.optional().map_err(err)
}
fn stop(db: &mut Connection, thread: &str, id: &str) -> Result<()> {
    let (state, pid): (String, Option<i32>) = db
        .query_row(
            "SELECT state,pid FROM background_commands WHERE id=? AND thread_id=?",
            params![id, thread],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?
        .ok_or("No such command in this conversation.")?;
    match state.as_str() {
        "queued" => {
            immediate(db, |tx| set_state(tx, Change::CancelQueued { id }))?;
        }
        "starting" | "running" => {
            kill_group(pid);
            finish(db, id, "cancelled", None, "Stopped by request.")?;
        }
        _ => return Err("This command has already finished.".into()),
    }
    Ok(())
}
pub(crate) fn finish(
    db: &mut Connection,
    id: &str,
    state: &str,
    code: Option<i32>,
    output: &str,
) -> Result<()> {
    immediate(db, |tx| {
        if let Some(job) = set_state(
            tx,
            Change::Finish {
                id,
                state,
                code,
                output,
            },
        )? {
            crate::workspace::messages::append_assistant(
                tx,
                &job.thread,
                &format!("{} · {state}", job.recipe),
            )
            .map_err(err)?;
        }
        Ok(())
    })
}
pub(crate) fn next(db: &Connection) -> Result<Option<i64>> {
    if !installed(db)? {
        return Ok(None);
    }
    db.query_row("SELECT min(CASE WHEN state='queued' THEN unixepoch()+2 ELSE min(started+?1,unixepoch()+5) END) FROM background_commands WHERE state IN ('queued','starting','running')",[LIMIT_SECONDS],|r|r.get(0)).map_err(err)
}
pub(crate) fn recover(db: &mut Connection) -> Result<()> {
    if !installed(db)? {
        return Ok(());
    }
    let active: Vec<(String, Option<i32>)> = {
        let mut s=db.prepare("SELECT id,pid FROM background_commands WHERE state IN('running','starting') AND started<unixepoch()-30").map_err(err)?;
        let rows = s
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(err)?
    };
    let late: Vec<(String, Option<i32>)> = {
        let mut s = db
            .prepare("SELECT id,pid FROM background_commands WHERE state IN ('running','starting') AND started<=unixepoch()-?")
            .map_err(err)?;
        let rows = s
            .query_map([LIMIT_SECONDS], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(err)?
    };
    for (id, pid) in late {
        kill_group(pid);
        finish(db, &id, "failed", None, "Stopped after two hours.")?;
    }
    for (id, pid) in active {
        if !pid.is_some_and(is_alive) {
            finish(
                db,
                &id,
                "interrupted",
                None,
                "The worker stopped. Review the project output before retrying.",
            )?
        }
    }
    Ok(())
}
pub(crate) fn refill(root: &Path, db: &Connection, app: &tauri::AppHandle) -> Result<()> {
    if db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM background_commands WHERE state='queued')",
            [],
            |r| r.get::<_, bool>(0),
        )
        .map_err(err)?
    {
        dispatch(root, &std::env::current_exe().map_err(err)?, Some(app))?;
    }
    Ok(())
}
const STARTS: &str = "background-starts.lock";

pub(crate) struct StartsHeld {
    _gate: crate::file_lock::FileLock,
}

pub(crate) fn hold_starts(root: &Path) -> Result<StartsHeld> {
    let gate = migrations::until(root, std::time::Duration::from_secs(5), || {
        migrations::exclusive_file(root, STARTS)
    })?;
    Ok(StartsHeld { _gate: gate })
}

fn dispatch(root: &Path, program: &Path, app: Option<&tauri::AppHandle>) -> Result<()> {
    let mut db = open(root)?;
    recover(&mut db)?;
    loop {
        let Some(_starting) = migrations::share_file(root, STARTS)? else {
            return Ok(());
        };
        let Some(job) = immediate(&db, |tx| set_state(tx, Change::Claim))? else {
            return Ok(());
        };
        let id = job.id;
        let result = Command::new(program)
            .arg("--t2e-project-job")
            .arg(root)
            .arg(&id)
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        match result {
            Ok(mut child) => {
                let pid = child.id();
                db.execute(
                    "UPDATE background_commands SET pid=? WHERE id=? AND state='starting'",
                    params![pid, id],
                )
                .map_err(err)?;
                let wake = app.map(|app| (app.clone(), root.to_owned()));
                thread::spawn(move || {
                    let _ = child.wait();
                    if let Some((app, root)) = wake {
                        crate::jobs::start_wakes(&app, &root);
                    }
                });
            }
            Err(_) => finish(
                &mut db,
                &id,
                "failed",
                None,
                "Cannot start the local job worker.",
            )?,
        }
    }
}
pub fn handle(root: &Path, thread: &str, action: Action, program: &Path) -> Result<Value> {
    handle_with(root, thread, action, program, None)
}
fn handle_with(
    root: &Path,
    thread: &str,
    action: Action,
    program: &Path,
    app: Option<&tauri::AppHandle>,
) -> Result<Value> {
    if let Action::Stop { id } = &action {
        let mut db = open(root)?;
        stop(&mut db, thread, &id.to_string())?;
        dispatch(root, program, app)?;
        return Ok(serde_json::json!({"stopped":true}));
    }
    let guard = if matches!(action, Action::Submit { .. }) {
        Some(super::project_git::lock_for_command(root, thread)?)
    } else {
        None
    };
    let (cwd, _) = directory(root, thread)?;
    let choices = recipes(&cwd)?;
    let db = open(root)?;
    if let Action::Submit {
        id,
        recipe,
        expected,
    } = action
    {
        if choices.get(&recipe) != Some(&expected) {
            return Err("The project command changed. Review it again.".into());
        }
        let cwd = cwd.to_str().ok_or("Invalid project folder")?;
        let saved = immediate(&db, |tx| {
            set_state(
                tx,
                Change::Queue {
                    id: &id.to_string(),
                    thread,
                    recipe: &recipe,
                    script: &expected,
                    cwd,
                },
            )
        })?;
        if saved.is_none() {
            return Err("This job ID belongs to a different reviewed command.".into());
        }
    }
    drop(guard);
    dispatch(root, program, app)?;
    let mut st=db.prepare("SELECT id,recipe,state,output,code FROM background_commands WHERE thread_id=? ORDER BY rowid DESC LIMIT 50").map_err(err)?;
    let jobs=st.query_map([thread],|r|Ok(json!({"id":r.get::<_,String>(0)?,"recipe":r.get::<_,String>(1)?,"state":r.get::<_,String>(2)?,"output":r.get::<_,String>(3)?,"code":r.get::<_,Option<i32>>(4)?}))).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    Ok(json!({"recipes":choices,"jobs":jobs}))
}
fn capture(stream: impl Read) -> String {
    let mut r = std::io::BufReader::new(stream);
    let mut bytes = std::collections::VecDeque::new();
    let mut buf = [0; 4096];
    while let Ok(n) = r.read(&mut buf) {
        if n == 0 {
            break;
        }
        bytes.extend(&buf[..n]);
        let extra = bytes.len().saturating_sub(4096);
        bytes.drain(..extra);
    }
    String::from_utf8_lossy(bytes.make_contiguous()).into_owned()
}
fn execute(
    root: &Path,
    thread: &str,
    cwd: &str,
    recipe: &str,
    script: &str,
) -> Result<(Option<i32>, String)> {
    let (actual, _) = directory(root, thread)?;
    if actual != Path::new(cwd) || recipes(&actual)?.get(recipe).map(String::as_str) != Some(script)
    {
        return Err("Project command changed after review.".into());
    }
    let home = root.join("process-home");
    fs::create_dir_all(&home).map_err(err)?;
    let mut paths = vec![actual.join("node_modules/.bin")];
    paths.extend(
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .filter(|p| p.is_absolute()),
    );
    paths.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    let mut command = Command::new("/bin/sh");
    command
        .args(["-c", script])
        .current_dir(actual)
        .env_clear()
        .env("HOME", home)
        .env("PATH", std::env::join_paths(paths).map_err(err)?);
    crate::heavy_gate::apply(&mut command, root, thread);
    let mut child = command
        .env("NPM_CONFIG_OFFLINE", "true")
        .env("COREPACK_ENABLE_NETWORK", "0")
        .env("LANG", "en_US.UTF-8")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "Cannot start the reviewed command")?;
    let out = child.stdout.take().ok_or("Cannot open command output")?;
    let errors = child.stderr.take().ok_or("Cannot open command output")?;
    let reader = thread::spawn(move || capture(errors));
    let output = capture(out);
    let status = child.wait().map_err(err)?;
    Ok((
        status.code(),
        format!(
            "{}\n{}",
            output.trim_end(),
            reader.join().unwrap_or_default().trim_end()
        )
        .trim()
        .to_owned(),
    ))
}
fn work(root: &Path, id: &str, program: &Path) -> Result<()> {
    Uuid::parse_str(id).map_err(|_| "Invalid job ID")?;
    if !root.is_absolute() || !root.join("workspace.sqlite3").is_file() {
        return Err("Missing job profile".into());
    }
    let mut db = open(root)?;
    let Some(command) = immediate(&db, |tx| {
        set_state(
            tx,
            Change::Start {
                id,
                pid: std::process::id(),
            },
        )
    })?
    else {
        return Ok(());
    };
    let (done, watch) = std::sync::mpsc::channel::<()>();
    let profile = root.to_owned();
    let job = id.to_owned();
    thread::spawn(move || {
        if matches!(
            watch.recv_timeout(std::time::Duration::from_secs(LIMIT_SECONDS as u64)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        ) {
            if let Ok(mut db) = open(&profile) {
                if let Err(error) =
                    finish(&mut db, &job, "failed", None, "Stopped after two hours.")
                {
                    eprintln!("Background timeout: {error}");
                }
            }
            kill_group(i32::try_from(std::process::id()).ok());
        }
    });
    let result = execute(
        root,
        &command.thread,
        &command.cwd,
        &command.recipe,
        &command.script,
    );
    drop(done);
    match result {
        Ok((code, out)) => finish(
            &mut db,
            id,
            if code == Some(0) {
                "complete"
            } else {
                "failed"
            },
            code,
            &out,
        )?,
        Err(e) => finish(&mut db, id, "failed", None, &e)?,
    }
    dispatch(root, program, None)
}
pub fn headless() -> Option<Result<()>> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--t2e-project-job")) {
        return None;
    }
    crate::workspace::migrations::forbid_upgrades();
    Some((|| {
        let path = PathBuf::from(args.next().ok_or("Missing job profile")?);
        let id = args
            .next()
            .and_then(|v| v.into_string().ok())
            .ok_or("Missing job ID")?;
        work(&path, &id, &std::env::current_exe().map_err(err)?)
    })())
}

fn installed(db: &Connection) -> Result<bool> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='background_commands')",[],|r|r.get(0)).map_err(err)
}
pub(super) fn busy_tree(db: &Connection, thread: &str, tree: &Path) -> Result<bool> {
    if !installed(db)? {
        return Ok(false);
    }
    db.query_row("SELECT EXISTS(SELECT 1 FROM background_commands WHERE thread_id=? AND state IN ('queued','starting','running') AND instr(cwd||'/',?||'/')=1)",params![thread,tree.to_str().ok_or("Invalid worktree path")?],|r|r.get(0)).map_err(err)
}
pub fn job_state(db: &Connection, org: &str, id: &str) -> Result<Option<String>> {
    if !installed(db)? {
        return Ok(None);
    }
    db.query_row("SELECT j.state FROM background_commands j JOIN threads t ON j.thread_id=t.id JOIN spaces s ON s.id=t.space_id WHERE j.id=? AND s.org=?",params![id,org],|r|r.get(0)).optional().map_err(err)
}

#[cfg(test)]
#[path = "background_tests.rs"]
mod tests;
