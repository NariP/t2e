use crate::language::Language;
use crate::organizations::{
    git_routing::{self, Routing},
    terminal_keys::{self, Mask, Selection},
    vault::{self, WrappingKey},
};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::{
    collections::{HashMap, VecDeque},
    io::{Read, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize)]
pub struct TerminalRead {
    pub reset: bool,
    pub next: u64,
    pub bytes: Vec<u8>,
    pub running: bool,
}

const MAX_BUFFER: usize = 2 * 1024 * 1024;
const TERMINAL_FAULT: &str = "The terminal couldn't be reached.";
const RESIZE_FAULT: &str = "The terminal couldn't be resized.";
#[derive(Default)]
struct Output {
    bytes: VecDeque<u8>,
    offset: u64,
}
#[derive(PartialEq, Eq)]
pub(crate) struct CodeTarget {
    owner: String,
    pub(crate) prompt: String,
    foreground: i32,
    position: u64,
    writes: u64,
}
struct Terminal {
    owner: std::sync::OnceLock<String>,
    writes: std::sync::atomic::AtomicU64,
    mask: Mutex<Mask>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    output: Mutex<Output>,
    done: AtomicBool,
    created: std::time::Instant,
    pid: u32,
    project: String,
    provider: String,
    _routing: Option<Routing>,
}
#[derive(Default)]
pub struct Terminals {
    items: Mutex<HashMap<String, Arc<Terminal>>>,
}
static SHARED: std::sync::LazyLock<Terminals> = std::sync::LazyLock::new(Terminals::default);
impl Terminals {
    pub fn shared() -> &'static Terminals {
        &SHARED
    }
    fn spawn(
        &self,
        cmd: CommandBuilder,
        project: String,
        provider: String,
        routing: Option<Routing>,
        mask: Mask,
        language: Language,
    ) -> Result<String, String> {
        let mut items = self.items.lock().map_err(|_| {
            language.text("The terminal state couldn't be read.", "터미널 상태 오류")
        })?;
        if items.len() >= 20 {
            return Err(language
                .text(
                    "Close an open terminal, then start again.",
                    "열린 터미널을 종료한 뒤 다시 시작해 주세요.",
                )
                .into());
        }
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 28,
                cols: 90,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| {
                language.fill(
                    "The terminal couldn't be created.",
                    "터미널 생성 실패: {e}",
                    &[("e", &e)],
                )
            })?;
        let mut reader = pair.master.try_clone_reader().map_err(|_| {
            language.text(
                "The terminal output couldn't be connected.",
                "출력 연결 실패",
            )
        })?;
        let writer = pair.master.take_writer().map_err(|_| {
            language.text(
                "The terminal input couldn't be connected.",
                "입력 연결 실패",
            )
        })?;
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| {
            language.fill(
                "The terminal couldn't start.",
                "터미널 실행 실패: {e}",
                &[("e", &e)],
            )
        })?;
        drop(pair.slave);
        let terminal = Arc::new(Terminal {
            owner: Default::default(),
            writes: Default::default(),
            mask: Mutex::new(mask),
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            killer: Mutex::new(child.clone_killer()),
            output: Mutex::new(Output::default()),
            done: AtomicBool::new(false),
            created: std::time::Instant::now(),
            pid: child.process_id().unwrap_or(0),
            project,
            provider,
            _routing: routing,
        });
        let output = terminal.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                let (n, eof) = match reader.read(&mut buf) {
                    Ok(0) | Err(_) => (0, true),
                    Ok(n) => (n, false),
                };
                let Ok(mut mask) = output.mask.lock() else {
                    break;
                };
                let mut safe = Vec::with_capacity(n);
                mask.append(&buf[..n], &mut |bytes| safe.extend_from_slice(bytes));
                zeroize::Zeroize::zeroize(&mut buf[..n]);
                if eof {
                    *mask = Mask::new(Vec::new());
                }
                drop(mask);
                if let Ok(mut out) = output.output.lock() {
                    out.bytes.extend(safe);
                    while out.bytes.len() > MAX_BUFFER {
                        out.bytes.pop_front();
                        out.offset += 1;
                    }
                }
                if eof {
                    break;
                }
            }
        });
        let status = terminal.clone();
        std::thread::spawn(move || {
            let _ = child.wait();
            status.done.store(true, Ordering::SeqCst);
        });
        let id = uuid::Uuid::new_v4().to_string();
        items.insert(id.clone(), terminal);
        Ok(id)
    }
    fn get(&self, id: &str) -> Result<Arc<Terminal>, String> {
        self.get_in(id, Language::English)
    }
    fn get_in(&self, id: &str, language: Language) -> Result<Arc<Terminal>, String> {
        self.items
            .lock()
            .map_err(|_| language.text(TERMINAL_FAULT, "터미널 오류"))?
            .get(id)
            .cloned()
            .ok_or_else(|| {
                language
                    .text("The terminal has closed.", "터미널이 종료되었습니다.")
                    .into()
            })
    }
    pub(crate) fn bind_thread(&self, id: &str, thread: &str) -> Result<(), String> {
        self.get(id)?
            .owner
            .set(thread.into())
            .map_err(|_| "Terminal already owned".into())
    }
    pub(crate) fn code_target(
        &self,
        id: &str,
        project: &str,
        thread: &str,
    ) -> Result<CodeTarget, String> {
        use nix::sys::termios::LocalFlags;
        let t = self.get(id)?;
        let fail = "Login prompt unavailable";
        if t.owner.get().map(String::as_str) != Some(thread)
            || t.project != project
            || t.done.load(Ordering::Acquire)
        {
            return Err(fail.into());
        }
        let master = t.master.lock().map_err(|_| fail)?;
        let flags = master.get_termios().ok_or(fail)?.local_flags;
        let foreground = master
            .process_group_leader()
            .filter(|g| *g > 0)
            .ok_or(fail)?;
        if flags.contains(LocalFlags::ECHO) {
            return Err(fail.into());
        }
        let out = t.output.lock().map_err(|_| fail)?;
        let tail = out
            .bytes
            .iter()
            .skip(out.bytes.len().saturating_sub(512))
            .copied()
            .collect::<Vec<_>>();
        let text = String::from_utf8_lossy(&tail);
        let prompt = text.trim_end().lines().last().unwrap_or("");
        if prompt.is_empty() {
            return Err(fail.into());
        }
        Ok(CodeTarget {
            prompt: prompt.to_owned(),
            owner: thread.into(),
            foreground,
            position: out.offset + out.bytes.len() as u64,
            writes: t.writes.load(Ordering::SeqCst),
        })
    }
    #[cfg(test)]
    pub(crate) fn fill_code(&self, id: &str, bound: &CodeTarget, code: &str) -> Result<(), String> {
        self.fill_secret(id, bound, code, true)
    }
    pub(crate) fn fill_secret(
        &self,
        id: &str,
        bound: &CodeTarget,
        code: &str,
        submit: bool,
    ) -> Result<(), String> {
        let t = self.get(id)?;
        let fail = "Login prompt changed";
        let mut writer = t.writer.lock().map_err(|_| fail)?;
        if &self.code_target(id, &t.project, &bound.owner)? != bound {
            return Err(fail.into());
        }
        t.writes.fetch_add(1, Ordering::SeqCst);
        t.mask.lock().map_err(|_| fail)?.protect(code);
        let line = zeroize::Zeroizing::new(format!("{code}{}", if submit { "\n" } else { "" }));
        writer
            .write_all(line.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|_| fail.into())
    }
    pub fn project(&self, id: &str) -> Result<String, String> {
        Ok(self.get(id)?.project.clone())
    }
    pub fn list(&self, project: &str) -> Result<Vec<TerminalStatus>, String> {
        self.list_in(project, Language::English)
    }
    pub fn list_in(
        &self,
        project: &str,
        language: Language,
    ) -> Result<Vec<TerminalStatus>, String> {
        let items = self
            .items
            .lock()
            .map_err(|_| language.text(TERMINAL_FAULT, "터미널 오류"))?;
        let mut rows = items
            .iter()
            .filter(|(_, t)| t.project == project)
            .collect::<Vec<_>>();
        rows.sort_by_key(|(_, t)| t.created);
        Ok(rows
            .into_iter()
            .map(|(id, t)| TerminalStatus {
                id: id.clone(),
                provider: t.provider.clone(),
                running: !t.done.load(Ordering::SeqCst),
            })
            .collect())
    }
    pub fn read(&self, id: &str, since: u64) -> Result<TerminalRead, String> {
        self.read_in(id, since, Language::English)
    }
    pub fn read_in(
        &self,
        id: &str,
        since: u64,
        language: Language,
    ) -> Result<TerminalRead, String> {
        let t = self.get_in(id, language)?;
        let out = t
            .output
            .lock()
            .map_err(|_| language.text("The terminal output couldn't be read.", "출력 오류"))?;
        let start = since
            .max(out.offset)
            .min(out.offset + out.bytes.len() as u64);
        let bytes = out
            .bytes
            .iter()
            .skip((start - out.offset) as usize)
            .take(65536)
            .copied()
            .collect::<Vec<_>>();
        Ok(TerminalRead {
            reset: since < out.offset,
            next: start + bytes.len() as u64,
            bytes,
            running: !t.done.load(Ordering::SeqCst),
        })
    }
    pub fn write(&self, id: &str, text: &str) -> Result<(), String> {
        self.write_in(id, text, Language::English)
    }
    pub fn write_in(&self, id: &str, text: &str, language: Language) -> Result<(), String> {
        if text.len() > 65536 {
            return Err(language
                .text("The input is too long.", "입력이 너무 깁니다.")
                .into());
        }
        let t = self.get_in(id, language)?;
        if t.done.load(Ordering::SeqCst) {
            return Err(language
                .text(
                    "The terminal has finished running.",
                    "터미널 실행이 끝났습니다.",
                )
                .into());
        }
        let mut writer = t
            .writer
            .lock()
            .map_err(|_| language.text("The terminal input couldn't be used.", "입력 오류"))?;
        t.writes.fetch_add(1, Ordering::SeqCst);
        writer
            .write_all(text.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|_| {
                language
                    .text("The input couldn't reach the terminal.", "입력 전달 실패")
                    .into()
            })
    }
    pub fn resize(&self, id: &str, cols: u16, rows: u16, language: Language) -> Result<(), String> {
        if !(10..=500).contains(&cols) || !(3..=300).contains(&rows) {
            return Err(language
                .text("The terminal size is not valid.", "터미널 크기 오류")
                .into());
        }
        let t = self.get_in(id, language)?;
        let result = t
            .master
            .lock()
            .map_err(|_| language.text(RESIZE_FAULT, "크기 조절 오류"))?
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|_| language.text(RESIZE_FAULT, "크기 조절 실패").into());
        result
    }
    pub fn close(&self, id: &str) -> Result<(), String> {
        self.close_in(id, Language::English)
    }
    pub fn close_in(&self, id: &str, language: Language) -> Result<(), String> {
        let t = self
            .items
            .lock()
            .map_err(|_| language.text(TERMINAL_FAULT, "터미널 오류"))?
            .remove(id)
            .ok_or_else(|| language.text("The terminal can't be found.", "터미널이 없습니다."))?;
        if !t.done.load(Ordering::SeqCst) {
            if let Some(pid) = i32::try_from(t.pid)
                .ok()
                .and_then(rustix::process::Pid::from_raw)
            {
                if rustix::process::getpgid(Some(pid)).ok() == Some(pid) {
                    let _ = rustix::process::kill_process_group(pid, rustix::process::Signal::HUP);
                }
            }
            let _ = t
                .killer
                .lock()
                .map_err(|_| language.text("The terminal couldn't be closed.", "종료 오류"))?
                .kill();
        }
        Ok(())
    }
    #[allow(clippy::too_many_arguments)]
    pub fn open_shell(
        &self,
        root: &std::path::Path,
        project: &str,
        shell: &std::path::Path,
        args: &[&str],
        provider: &impl WrappingKey,
        keys: &[Selection],
        language: Language,
    ) -> Result<String, String> {
        let mut cmd = command(root, project, shell)?;
        cmd.args(args);
        let org: String = crate::workspace::model::database(root)?
            .query_row(
                "SELECT org FROM spaces WHERE id=? AND kind='project' AND connected=1",
                [project],
                |r| r.get(0),
            )
            .map_err(|_| "Project is not connected")?;
        let mut masks = Vec::new();
        for (name, value) in terminal_keys::resolve(root, &org, keys, provider)? {
            cmd.env(
                name,
                std::os::unix::ffi::OsStrExt::from_bytes(value.as_slice()) as &std::ffi::OsStr,
            );
            masks.push(value);
        }
        let routing = git_routing::prepare_project(
            root,
            project,
            &|id| vault::read_secret(root, provider, id),
            &|name| std::env::var_os(name),
        )?;
        for (name, value) in routing.iter().flat_map(Routing::variables) {
            match value {
                Some(value) => cmd.env(name, value),
                None => cmd.env_remove(name),
            }
        }
        masks.extend(routing.iter().flat_map(Routing::masks));
        self.spawn(
            cmd,
            project.into(),
            "shell".into(),
            routing,
            Mask::new(masks),
            language,
        )
    }
    pub fn open_project_shell(
        &self,
        root: &std::path::Path,
        project: &str,
        keys: &[Selection],
    ) -> Result<String, String> {
        self.open_project_shell_in(root, project, keys, Language::English)
    }
    pub fn open_project_shell_in(
        &self,
        root: &std::path::Path,
        project: &str,
        keys: &[Selection],
        language: Language,
    ) -> Result<String, String> {
        personal(language)?;
        self.open_shell(
            root,
            project,
            std::path::Path::new("/bin/zsh"),
            &["-l"],
            &vault::Keychain,
            keys,
            language,
        )
    }
    #[cfg(test)]
    pub(crate) fn start_program(
        &self,
        program: &std::path::Path,
        project: &str,
    ) -> Result<String, String> {
        self.spawn(
            CommandBuilder::new(program),
            project.into(),
            "shell".into(),
            None,
            Mask::new(vec![]),
            Language::English,
        )
    }
    pub fn shutdown(&self) {
        let ids = self
            .items
            .lock()
            .map(|m| m.keys().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        for id in ids {
            let _ = self.close(&id);
        }
    }
}

fn personal(language: Language) -> Result<(), String> {
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err(personal_refusal(language));
    }
    Ok(())
}
fn personal_refusal(language: Language) -> String {
    language
        .text(
            "Personal terminals are turned off in an isolated profile.",
            "격리된 프로필에서 개인 터미널은 비활성화됩니다.",
        )
        .into()
}
fn command(
    root: &std::path::Path,
    project: &str,
    exe: &std::path::Path,
) -> Result<CommandBuilder, String> {
    let mut cmd = CommandBuilder::new(exe);
    cmd.cwd(crate::storage::project_host::project_folder(root, project)?);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    for key in [
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "GEMINI_API_KEY",
        "CLAUDECODE",
    ] {
        cmd.env_remove(key);
    }
    Ok(cmd)
}
#[tauri::command(async)]
pub fn terminal_start(
    root: tauri::State<crate::profile::ProfileRoot>,
    project_id: String,
    provider: String,
    session_id: Option<String>,
    permission: String,
    remote_control: Option<bool>,
    env_secrets: Option<Vec<Selection>>,
) -> Result<String, String> {
    let language = Language::read(&root.0);
    if provider != "shell"
        || session_id.is_some()
        || permission != "ask"
        || remote_control == Some(true)
    {
        return Err(language
            .text(
                "This screen can open a shell for project work only.",
                "이 화면에서는 프로젝트 작업용 셸을 열 수 있어요.",
            )
            .into());
    }
    Terminals::shared().open_project_shell_in(
        &root.0,
        &project_id,
        &env_secrets.unwrap_or_default(),
        language,
    )
}
#[tauri::command(async)]
pub fn mcp_login(
    root: tauri::State<crate::profile::ProfileRoot>,
    project_id: String,
    server: String,
) -> Result<String, String> {
    let language = Language::read(&root.0);
    if server.trim().is_empty()
        || server.len() > 512
        || server.starts_with('-')
        || server.chars().any(char::is_control)
    {
        return Err(language
            .text(
                "Check the MCP server name.",
                "MCP 서버 이름을 확인해 주세요.",
            )
            .into());
    }
    personal(language)?;
    let mut cmd = command(
        &root.0,
        &project_id,
        &crate::onboarding::find_program("claude", &[])?,
    )?;
    cmd.args(["mcp", "login", &server]);
    Terminals::shared().spawn(
        cmd,
        project_id,
        format!("claude-mcp:{server}"),
        None,
        Mask::new(vec![]),
        language,
    )
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize)]
pub struct TerminalStatus {
    id: String,
    provider: String,
    running: bool,
}

#[tauri::command(async)]
pub fn terminal_list(
    root: tauri::State<crate::profile::ProfileRoot>,
    project_id: String,
) -> Result<Vec<TerminalStatus>, String> {
    Terminals::shared().list_in(&project_id, Language::read(&root.0))
}
#[tauri::command(async)]
pub fn terminal_read(
    root: tauri::State<crate::profile::ProfileRoot>,
    id: String,
    since: u64,
) -> Result<TerminalRead, String> {
    Terminals::shared().read_in(&id, since, Language::read(&root.0))
}
#[tauri::command(async)]
pub fn terminal_write(
    root: tauri::State<crate::profile::ProfileRoot>,
    id: String,
    text: String,
) -> Result<(), String> {
    Terminals::shared().write_in(&id, &text, Language::read(&root.0))
}
#[tauri::command(async)]
pub fn terminal_resize(
    root: tauri::State<crate::profile::ProfileRoot>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    Terminals::shared().resize(&id, cols, rows, Language::read(&root.0))
}
#[tauri::command(async)]
pub fn terminal_close(
    root: tauri::State<crate::profile::ProfileRoot>,
    id: String,
) -> Result<(), String> {
    Terminals::shared().close_in(&id, Language::read(&root.0))
}

#[cfg(test)]
#[path = "terminals_tests.rs"]
mod tests;
