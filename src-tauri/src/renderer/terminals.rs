use crate::organizations::{
    git_routing::{self, Routing},
    vault::{self, WrappingKey},
};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    io::{Read, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
const MAX_BUFFER: usize = 2 * 1024 * 1024;
#[derive(Default)]
struct Output {
    bytes: VecDeque<u8>,
    offset: u64,
}
struct Terminal {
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
impl Terminals {
    fn spawn(
        &self,
        cmd: CommandBuilder,
        project: String,
        provider: String,
        routing: Option<Routing>,
    ) -> Result<String, String> {
        let mut items = self.items.lock().map_err(|_| "터미널 상태 오류")?;
        if items.len() >= 20 {
            return Err("열린 터미널을 종료한 뒤 다시 시작해 주세요.".into());
        }
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 28,
                cols: 90,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("터미널 생성 실패: {e}"))?;
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|_| "출력 연결 실패")?;
        let writer = pair.master.take_writer().map_err(|_| "입력 연결 실패")?;
        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("터미널 실행 실패: {e}"))?;
        drop(pair.slave);
        let terminal = Arc::new(Terminal {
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
                let safe = &buf[..n];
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
        self.items
            .lock()
            .map_err(|_| "터미널 오류")?
            .get(id)
            .cloned()
            .ok_or("터미널이 종료되었습니다.".into())
    }
    pub fn list(&self, project: &str) -> Result<Value, String> {
        let items = self.items.lock().map_err(|_| "터미널 오류")?;
        let mut rows = items
            .iter()
            .filter(|(_, t)| t.project == project)
            .collect::<Vec<_>>();
        rows.sort_by_key(|(_, t)| t.created);
        Ok(json!(rows.into_iter().map(|(id,t)|json!({"id":id,"provider":t.provider,"running":!t.done.load(Ordering::SeqCst)})).collect::<Vec<_>>()))
    }
    pub fn read(&self, id: &str, since: u64) -> Result<Value, String> {
        let t = self.get(id)?;
        let out = t.output.lock().map_err(|_| "출력 오류")?;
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
        Ok(
            json!({"reset":since<out.offset,"next":start+bytes.len() as u64,"bytes":bytes,"running":!t.done.load(Ordering::SeqCst)}),
        )
    }
    pub fn write(&self, id: &str, text: &str) -> Result<(), String> {
        if text.len() > 65536 {
            return Err("입력이 너무 깁니다.".into());
        }
        let t = self.get(id)?;
        if t.done.load(Ordering::SeqCst) {
            return Err("터미널 실행이 끝났습니다.".into());
        }
        let mut writer = t.writer.lock().map_err(|_| "입력 오류")?;
        writer
            .write_all(text.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|_| "입력 전달 실패".into())
    }
    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        if !(10..=500).contains(&cols) || !(3..=300).contains(&rows) {
            return Err("터미널 크기 오류".into());
        }
        let t = self.get(id)?;
        let result = t
            .master
            .lock()
            .map_err(|_| "크기 조절 오류")?
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|_| "크기 조절 실패".into());
        result
    }
    pub fn close(&self, id: &str) -> Result<(), String> {
        let t = self
            .items
            .lock()
            .map_err(|_| "터미널 오류")?
            .remove(id)
            .ok_or("터미널이 없습니다.")?;
        if !t.done.load(Ordering::SeqCst) {
            if let Some(pid) = i32::try_from(t.pid)
                .ok()
                .and_then(rustix::process::Pid::from_raw)
            {
                if rustix::process::getpgid(Some(pid)).ok() == Some(pid) {
                    let _ = rustix::process::kill_process_group(pid, rustix::process::Signal::HUP);
                }
            }
            let _ = t.killer.lock().map_err(|_| "종료 오류")?.kill();
        }
        Ok(())
    }
    pub fn open_shell(
        &self,
        root: &std::path::Path,
        project: &str,
        shell: &std::path::Path,
        args: &[&str],
        provider: &impl WrappingKey,
    ) -> Result<String, String> {
        let mut cmd = command(root, project, shell)?;
        cmd.args(args);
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
        self.spawn(cmd, project.into(), "shell".into(), routing)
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

fn personal() -> Result<(), String> {
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("격리된 프로필에서 개인 터미널은 비활성화됩니다.".into());
    }
    Ok(())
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
    terminals: tauri::State<Terminals>,
    project_id: String,
    provider: String,
    session_id: Option<String>,
    permission: String,
    remote_control: Option<bool>,
) -> Result<String, String> {
    if provider != "shell"
        || session_id.is_some()
        || permission != "ask"
        || remote_control == Some(true)
    {
        return Err("이 화면에서는 프로젝트 작업용 셸을 열 수 있어요.".into());
    }
    personal()?;
    terminals.open_shell(
        &root.0,
        &project_id,
        std::path::Path::new("/bin/zsh"),
        &["-l"],
        &vault::Keychain,
    )
}
#[tauri::command(async)]
pub fn mcp_login(
    root: tauri::State<crate::profile::ProfileRoot>,
    terminals: tauri::State<Terminals>,
    project_id: String,
    server: String,
) -> Result<String, String> {
    if server.trim().is_empty()
        || server.len() > 512
        || server.starts_with('-')
        || server.chars().any(char::is_control)
    {
        return Err("MCP 서버 이름을 확인해 주세요.".into());
    }
    personal()?;
    let mut cmd = command(
        &root.0,
        &project_id,
        &crate::onboarding::find_program("claude", &[])?,
    )?;
    cmd.args(["mcp", "login", &server]);
    terminals.spawn(cmd, project_id, format!("claude-mcp:{server}"), None)
}
#[tauri::command(async)]
pub fn terminal_list(
    terminals: tauri::State<Terminals>,
    project_id: String,
) -> Result<Value, String> {
    terminals.list(&project_id)
}
#[tauri::command(async)]
pub fn terminal_read(
    terminals: tauri::State<Terminals>,
    id: String,
    since: u64,
) -> Result<Value, String> {
    terminals.read(&id, since)
}
#[tauri::command(async)]
pub fn terminal_write(
    terminals: tauri::State<Terminals>,
    id: String,
    text: String,
) -> Result<(), String> {
    terminals.write(&id, &text)
}
#[tauri::command(async)]
pub fn terminal_resize(
    terminals: tauri::State<Terminals>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    terminals.resize(&id, cols, rows)
}
#[tauri::command(async)]
pub fn terminal_close(terminals: tauri::State<Terminals>, id: String) -> Result<(), String> {
    terminals.close(&id)
}
