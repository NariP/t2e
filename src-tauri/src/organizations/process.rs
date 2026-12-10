use super::{
    git_routing::{self, Routing},
    project_git,
    terminal_keys::{self, Selection},
    vault::{self, WrappingKey},
};
use crate::{profile::ProfileRoot, workspace::model};
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use rustix::process::{kill_process_group, waitid, Pid, Signal, WaitId, WaitIdOptions};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, VecDeque},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
};
use zeroize::Zeroizing;

type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
const LOG_LIMIT: usize = 32768;

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Slot {
    Terminal,
    Dev,
    Start,
}
impl Slot {
    fn name(self) -> &'static str {
        match self {
            Self::Terminal => "terminal",
            Self::Dev => "dev",
            Self::Start => "start",
        }
    }
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Status,
    Keys,
    Start {
        slot: Slot,
        expected: Option<String>,
        #[serde(default)]
        keys: Vec<Selection>,
    },
    Input {
        text: String,
    },
    Stop {
        slot: Slot,
    },
    Remove {
        slot: Slot,
    },
}

struct Process {
    child: Box<dyn Child + Send + Sync>,
    master: Box<dyn MasterPty + Send>,
    input: Box<dyn Write + Send>,
    output: Arc<Mutex<VecDeque<u8>>>,
    cwd: PathBuf,
    ended: Option<u32>,
    _git: Option<Routing>,
}
impl Process {
    fn record(&mut self, slot: Slot) -> Result<Value> {
        if self.ended.is_none() {
            let pid = self.pid()?;
            if waitid(
                WaitId::Pid(pid),
                WaitIdOptions::EXITED | WaitIdOptions::NOWAIT | WaitIdOptions::NOHANG,
            )
            .map_err(|e| format!("Inspect process: {e}"))?
            .is_some()
            {
                let _ = kill_process_group(pid, Signal::KILL);
                self.ended = Some(self.child.wait().map_err(err)?.exit_code());
            }
        }
        let log = self.output.lock().map_err(err)?;
        let (a, b) = log.as_slices();
        Ok(
            json!({"slot":slot,"running":self.ended.is_none(),"exitCode":self.ended,"cwd":self.cwd,"output":String::from_utf8_lossy(&[a,b].concat())}),
        )
    }
    fn pid(&self) -> Result<Pid> {
        self.child
            .process_id()
            .and_then(|p| i32::try_from(p).ok())
            .and_then(Pid::from_raw)
            .ok_or_else(|| "Project process has no local PID.".into())
    }
    fn stop(&mut self) -> Result<()> {
        if self.ended.is_some() {
            return Ok(());
        }
        let pid = self.pid()?;
        if let Some(fg) = self.master.process_group_leader().and_then(Pid::from_raw) {
            if fg != pid && rustix::process::getsid(Some(fg)).ok() == Some(pid) {
                let _ = kill_process_group(fg, Signal::KILL);
            }
        }
        match kill_process_group(pid, Signal::KILL) {
            Ok(()) | Err(rustix::io::Errno::SRCH) => (),
            Err(e) => return Err(format!("Stop process group: {e}")),
        }
        self.ended = Some(self.child.wait().map_err(err)?.exit_code());
        Ok(())
    }
}
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}
#[derive(Default)]
pub struct Processes {
    records: Mutex<BTreeMap<(String, Slot), Process>>,
}

fn recipes(cwd: &Path) -> Result<BTreeMap<&'static str, String>> {
    let mut options = BTreeMap::new();
    let path = cwd.join("package.json");
    if !path.try_exists().map_err(err)? {
        return Ok(options);
    }
    if path.canonicalize().map_err(err)? != path {
        return Err("The package file must be inside the project.".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(err)?
        .take(1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() > 1024 * 1024 {
        return Err("Package metadata is too large.".into());
    }
    let package: Value =
        serde_json::from_slice(&bytes).map_err(|_| "Check the project's package.json syntax.")?;
    for name in ["dev", "start"] {
        if let Some(script) = package["scripts"][name]
            .as_str()
            .filter(|s| !s.trim().is_empty() && s.len() <= 16384)
        {
            options.insert(name, script.to_owned());
        }
    }
    Ok(options)
}
pub(super) fn directory(root: &Path, thread: &str) -> Result<(PathBuf, String)> {
    let db = model::database(root)?;
    let (path,org):(String,String)=db.query_row("SELECT s.path,s.org FROM spaces s JOIN threads t ON t.space=s.id WHERE t.id=?1 AND s.kind='project' AND s.connected=1 AND t.archived=0",[thread],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"Choose an active conversation in a connected project.")?;
    Ok((
        PathBuf::from(
            project_git::run_directory(&db, thread, Some(path))?.ok_or("Project unavailable.")?,
        )
        .canonicalize()
        .map_err(err)?,
        org,
    ))
}
fn spawn(
    root: &Path,
    cwd: &Path,
    slot: Slot,
    script: Option<&str>,
    keys: Vec<(String, Zeroizing<Vec<u8>>)>,
    route: impl FnOnce(git_routing::Base) -> Result<Option<Routing>>,
) -> Result<Process> {
    let home = root.join("process-home");
    fs::create_dir_all(&home).map_err(err)?;
    let mut cmd = CommandBuilder::new("/bin/sh");
    if slot == Slot::Terminal {
        cmd.args(["+m", "-i"]);
    } else {
        cmd.args(["-c", script.ok_or("Project script is unavailable.")?]);
    }
    let mut path: Vec<_> = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .filter(|p| p.is_absolute())
        .collect();
    path.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    if slot != Slot::Terminal {
        path.insert(0, cwd.join("node_modules/.bin"));
    }
    cmd.env_clear();
    cmd.env("COREPACK_ENABLE_NETWORK", "0");
    cmd.env("NPM_CONFIG_OFFLINE", "true");
    cmd.env("npm_lifecycle_event", slot.name());
    cmd.env("npm_package_json", cwd.join("package.json"));
    let path = std::env::join_paths(path).map_err(err)?;
    cmd.env("PATH", &path);
    cmd.env("HOME", &home);
    cmd.env("TERM", "dumb");
    cmd.env("LANG", "en_US.UTF-8");
    cmd.env("NPM_CONFIG_USERCONFIG", "/dev/null");
    cmd.env("NPM_CONFIG_AUDIT", "false");
    cmd.env("NPM_CONFIG_UPDATE_NOTIFIER", "false");
    cmd.env("NPM_CONFIG_FUND", "false");
    for (name, value) in &keys {
        cmd.env(
            name,
            std::str::from_utf8(value).map_err(|_| "Invalid terminal key")?,
        );
    }
    let git = if slot == Slot::Terminal {
        route(&|name| match name {
            "HOME" => Some(home.clone().into_os_string()),
            "PATH" => Some(path.clone()),
            _ => None,
        })?
    } else {
        None
    };
    let mut masks: Vec<_> = keys.into_iter().map(|(_, v)| v).collect();
    if let Some(routing) = &git {
        for (name, value) in routing.variables() {
            match value {
                Some(value) => cmd.env(name, value),
                None => cmd.env_remove(name),
            }
        }
        masks.extend(routing.masks());
    }
    let mut mask = terminal_keys::Mask::new(masks);
    cmd.cwd(cwd);
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 32,
            cols: 100,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(err)?;
    let mut reader = pair.master.try_clone_reader().map_err(err)?;
    let input = pair.master.take_writer().map_err(err)?;
    let child = pair.slave.spawn_command(cmd).map_err(err)?;
    drop(pair.slave);
    let output = Arc::new(Mutex::new(VecDeque::new()));
    let target = Arc::clone(&output);
    let process = Process {
        child,
        master: pair.master,
        input,
        output,
        cwd: cwd.to_owned(),
        ended: None,
        _git: git,
    };
    thread::Builder::new()
        .name("t2e-project-output".into())
        .spawn(move || {
            let mut block = [0; 4096];
            while let Ok(n) = reader.read(&mut block) {
                if n == 0 {
                    break;
                }
                if let Ok(mut log) = target.lock() {
                    mask.append(&block[..n], &mut |s| log.extend(s));
                    let excess = log.len().saturating_sub(LOG_LIMIT);
                    log.drain(..excess);
                } else {
                    break;
                }
            }
        })
        .map_err(err)?;
    Ok(process)
}
impl Processes {
    pub fn git(
        &self,
        root: &Path,
        thread: &str,
        action: &str,
        path: Option<&str>,
    ) -> Result<Value> {
        if action != "remove" {
            return project_git::handle(root, thread, action, path);
        }
        let mut records = self.records.lock().map_err(err)?;
        let tree = root
            .canonicalize()
            .map_err(err)?
            .join("worktrees")
            .join(thread);
        for ((_, slot), p) in records.iter_mut() {
            if p.cwd.starts_with(&tree) && p.record(*slot)?["running"] == true {
                return Err("Stop active processes in this worktree before removing it.".into());
            }
        }
        project_git::handle(root, thread, action, path)
    }
    pub fn mutate(&self, db: &mut rusqlite::Connection, request: model::Mutation) -> Result<Value> {
        use model::Mutation;
        let affected = match &request {
            Mutation::ArchiveThread { id, archived: true } | Mutation::DeleteThread { id } => {
                vec![id.clone()]
            }
            Mutation::DisconnectProject { id } => {
                let mut query = db
                    .prepare("SELECT id FROM threads WHERE space=?1")
                    .map_err(err)?;
                let rows = query
                    .query_map([id], |row| row.get::<_, String>(0))
                    .map_err(err)?;
                rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?
            }
            _ => return model::mutate(db, request),
        };
        let mut records = self.records.lock().map_err(err)?;
        let value = model::mutate(db, request)?;
        records.retain(|(thread, _), _| !affected.contains(thread));
        Ok(value)
    }
    pub fn shutdown(&self) {
        if let Ok(mut records) = self.records.lock() {
            records.clear();
        }
    }
    pub fn handle(&self, root: &Path, thread: &str, action: Action) -> Result<Value> {
        self.handle_with(root, thread, action, &vault::Keychain)
    }
    pub fn handle_with(
        &self,
        root: &Path,
        thread: &str,
        action: Action,
        provider: &impl WrappingKey,
    ) -> Result<Value> {
        let key = |slot| (thread.to_owned(), slot);
        let mut all = self.records.lock().map_err(err)?;
        if let Action::Stop { slot } | Action::Remove { slot } = action {
            let p = all
                .get_mut(&key(slot))
                .ok_or("That process belongs to another conversation or has ended.")?;
            if matches!(action, Action::Remove { .. }) {
                if p.record(slot)?["running"] == true {
                    return Err("Stop the process before clearing it.".into());
                }
                all.remove(&key(slot));
            } else {
                p.stop()?;
            }
            return Ok(Value::Null);
        }
        let (cwd, org) = directory(root, thread)?;
        match action {
            Action::Keys => terminal_keys::metadata(root, &org),
            Action::Status => {
                let sessions = all
                    .iter_mut()
                    .filter(|((id, _), _)| id == thread)
                    .map(|((_, slot), p)| p.record(*slot))
                    .collect::<Result<Vec<_>>>()?;
                let (recipes, warning) = match recipes(&cwd) {
                    Ok(v) => (v, None),
                    Err(e) => (BTreeMap::new(), Some(e)),
                };
                Ok(json!({"recipes":recipes,"sessions":sessions,"warning":warning}))
            }
            Action::Start {
                slot,
                expected,
                keys,
            } => {
                if !keys.is_empty() && slot != Slot::Terminal {
                    return Err("Choose keys only when opening a terminal.".into());
                }
                if let Some(p) = all.get_mut(&key(slot)) {
                    if p.record(slot)?["running"] == true {
                        if !keys.is_empty() {
                            return Err("Close the running terminal before choosing keys.".into());
                        }
                        return Ok(Value::Null);
                    }
                }
                if slot != Slot::Terminal {
                    let available = recipes(&cwd)?;
                    let script = available
                        .get(slot.name())
                        .ok_or("No such package script in this project.")?;
                    if Some(script) != expected.as_ref() {
                        return Err(
                            "The project script changed. Review the new command before starting."
                                .into(),
                        );
                    }
                }
                if all.len() >= 64 && !all.contains_key(&key(slot)) {
                    return Err("Clear finished project processes before starting another.".into());
                }
                all.insert(
                    key(slot),
                    spawn(
                        root,
                        &cwd,
                        slot,
                        expected.as_deref(),
                        terminal_keys::resolve(root, &org, &keys, provider)?,
                        |base| {
                            git_routing::prepare(
                                root,
                                thread,
                                &|id| vault::read_secret(root, provider, id),
                                base,
                            )
                        },
                    )?,
                );
                Ok(Value::Null)
            }
            Action::Input { text } => {
                if text.is_empty() || text.len() > 16384 {
                    return Err("Enter up to 16 KiB at a time.".into());
                }
                let p = all
                    .get_mut(&key(Slot::Terminal))
                    .ok_or("Open the terminal in this conversation.")?;
                if p.cwd != cwd || p.record(Slot::Terminal)?["running"] != true {
                    return Err("Reopen the terminal for the current worktree.".into());
                }
                p.input
                    .write_all(text.as_bytes())
                    .and_then(|_| p.input.flush())
                    .map_err(err)?;
                Ok(Value::Null)
            }
            _ => unreachable!(),
        }
    }
}
#[tauri::command]
pub async fn project_process(
    app: tauri::AppHandle,
    root: tauri::State<'_, ProfileRoot>,
    thread: String,
    action: Action,
) -> Result<Value> {
    use tauri::Manager;
    let root = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Processes>().handle(&root, &thread, action)
    })
    .await
    .map_err(err)?
}
