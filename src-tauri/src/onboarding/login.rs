use super::{
    auth::{RunnerAuthAdapter, Subscription},
    RunnerId,
};
use rustix::process::{kill_process_group, Pid, Signal};
use serde::Serialize;
use std::{
    collections::HashMap,
    io::{Read, Write},
    os::unix::process::CommandExt,
    path::Path,
    process::{Child, ChildStdin, Command, ExitStatus, Stdio},
    sync::{mpsc, Arc, Condvar, LazyLock, Mutex, MutexGuard},
    time::{Duration, Instant},
};

pub struct ProfileScope<'a> {
    pub id: &'a str,
    pub dir: &'a Path,
    pub real_home: Option<&'a Path>,
}

pub const EVENT: &str = "t2e:onboarding-login";
pub const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

pub const IN_PROGRESS: &str = "A sign-in for this AI is already in progress.";
pub const NOT_RUNNING: &str = "This sign-in is no longer running.";
pub const NOT_WAITING: &str = "This sign-in is not waiting for a code.";
pub const INVALID_CODE: &str = "Enter the code shown in the browser.";
pub const CLI_FAILED: &str = "The official CLI could not complete sign-in. Try again.";
pub const NOT_CONNECTED: &str = "Sign-in finished, but this AI is still not connected. Try again.";
pub const TIMED_OUT: &str = "Sign-in timed out. Try again.";
pub const CANCELLED: &str = "Sign-in cancelled. You can try again.";
const STATE_ERROR: &str = "Sign-in state is unavailable.";

const OUTPUT_LIMIT: usize = 1024 * 1024;
const LINE_LIMIT: usize = 64 * 1024;
const CODE_LIMIT: usize = 4096;

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LoginState {
    Starting,
    WaitingBrowser,
    NeedsCode,
    Succeeded,
    Failed,
    Cancelled,
}

impl LoginState {
    fn finished(self) -> bool {
        matches!(self, Self::Succeeded | Self::Failed | Self::Cancelled)
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct LoginEvent {
    pub id: String,
    pub runner: RunnerId,
    #[serde(skip_serializing_if = "Option::is_none", rename = "profileId")]
    pub profile_id: Option<String>,
    pub state: LoginState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "accountHint")]
    pub account_hint: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct LoginStart {
    pub id: Option<String>,
    pub state: LoginState,
}

pub type Publish = Arc<dyn Fn(&LoginEvent) + Send + Sync>;

struct Progress {
    state: LoginState,
    url: Option<String>,
    message: Option<String>,
    stdin: Option<ChildStdin>,
    cancelled: bool,
    group: Option<Pid>,
}

struct Session {
    id: String,
    runner: RunnerId,
    profile_id: Option<String>,
    progress: Mutex<Progress>,
    finished: Condvar,
    publish: Publish,
}

impl Session {
    fn lock(&self) -> Result<MutexGuard<'_, Progress>, String> {
        self.progress.lock().map_err(|_| STATE_ERROR.to_owned())
    }
    fn announce(&self, progress: &Progress, account_hint: Option<String>) {
        (self.publish)(&LoginEvent {
            id: self.id.clone(),
            runner: self.runner,
            profile_id: self.profile_id.clone(),
            state: progress.state,
            url: progress.url.clone(),
            message: progress.message.clone(),
            account_hint,
        });
    }
    fn browser(&self, url: String) {
        let Ok(mut progress) = self.lock() else {
            return;
        };
        if progress.state.finished() || progress.url.as_deref() == Some(url.as_str()) {
            return;
        }
        progress.url = Some(url);
        if progress.state == LoginState::Starting || progress.state == LoginState::WaitingBrowser {
            progress.state = LoginState::WaitingBrowser;
            self.announce(&progress, None);
        }
    }
    fn code_prompt(&self) {
        let Ok(mut progress) = self.lock() else {
            return;
        };
        if progress.state.finished() || progress.state == LoginState::NeedsCode {
            return;
        }
        progress.state = LoginState::NeedsCode;
        self.announce(&progress, None);
    }
    fn finish_with_hint(
        &self,
        state: LoginState,
        message: Option<&str>,
        account_hint: Option<String>,
    ) {
        let Ok(mut progress) = self.lock() else {
            return;
        };
        if progress.state.finished() {
            return;
        }
        progress.state = state;
        progress.message = message.map(str::to_owned);
        progress.stdin = None;
        progress.group = None;
        self.announce(&progress, account_hint);
        self.finished.notify_all();
    }
    fn finish(&self, state: LoginState, message: Option<&str>) {
        self.finish_with_hint(state, message, None);
    }
    fn outcome(&self, limit: Option<Duration>) -> Result<LoginState, String> {
        let progress = self.lock()?;
        let still_running = |p: &mut Progress| !p.state.finished();
        let progress = match limit {
            Some(limit) => {
                self.finished
                    .wait_timeout_while(progress, limit, still_running)
                    .map_err(|_| STATE_ERROR.to_owned())?
                    .0
            }
            None => self
                .finished
                .wait_while(progress, still_running)
                .map_err(|_| STATE_ERROR.to_owned())?,
        };
        match progress.state {
            LoginState::Succeeded => Ok(LoginState::Succeeded),
            state if state.finished() => Err(progress.message.clone().unwrap_or_default()),
            state => Ok(state),
        }
    }
}

struct ChildGuard(Child);

impl ChildGuard {
    fn group(&self) -> Option<Pid> {
        Pid::from_raw(self.0.id() as i32)
    }
}

impl Drop for ChildGuard {
    fn drop(&mut self) {
        if let Some(group) = self.group() {
            let _ = kill_process_group(group, Signal::KILL);
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[derive(Default)]
pub struct Logins {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
}

static SHARED: LazyLock<Logins> = LazyLock::new(Logins::default);

impl Logins {
    pub fn shared() -> &'static Logins {
        &SHARED
    }

    fn table(&self) -> Result<MutexGuard<'_, HashMap<String, Arc<Session>>>, String> {
        self.sessions.lock().map_err(|_| STATE_ERROR.to_owned())
    }

    fn find(&self, id: &str) -> Result<Arc<Session>, String> {
        self.table()?
            .get(id)
            .cloned()
            .ok_or_else(|| NOT_RUNNING.to_owned())
    }

    fn release(&self, id: &str) {
        if let Ok(mut table) = self.table() {
            table.remove(id);
        }
    }

    pub fn start(
        &'static self,
        adapter: &'static dyn RunnerAuthAdapter,
        executable: &Path,
        publish: Publish,
        timeout: Duration,
    ) -> Result<LoginStart, String> {
        self.begin(adapter, executable, None, publish, timeout)
            .map(|(reply, _)| reply)
    }

    pub fn start_in(
        &'static self,
        adapter: &'static dyn RunnerAuthAdapter,
        executable: &Path,
        scope: ProfileScope<'_>,
        publish: Publish,
        timeout: Duration,
    ) -> Result<LoginStart, String> {
        self.begin(adapter, executable, Some(scope), publish, timeout)
            .map(|(reply, _)| reply)
    }

    pub fn connect(
        &'static self,
        adapter: &'static dyn RunnerAuthAdapter,
        executable: &Path,
        publish: Publish,
        timeout: Duration,
    ) -> Result<(), String> {
        match self.begin(adapter, executable, None, publish, timeout)? {
            (_, Some(session)) => session.outcome(None).map(|_| ()),
            (_, None) => Ok(()),
        }
    }

    pub fn connect_in(
        &'static self,
        adapter: &'static dyn RunnerAuthAdapter,
        executable: &Path,
        scope: ProfileScope<'_>,
        publish: Publish,
        timeout: Duration,
    ) -> Result<(), String> {
        match self.begin(adapter, executable, Some(scope), publish, timeout)? {
            (_, Some(session)) => session.outcome(None).map(|_| ()),
            (_, None) => Ok(()),
        }
    }

    fn begin(
        &'static self,
        adapter: &'static dyn RunnerAuthAdapter,
        executable: &Path,
        scope: Option<ProfileScope<'_>>,
        publish: Publish,
        timeout: Duration,
    ) -> Result<(LoginStart, Option<Arc<Session>>), String> {
        let profile_id = scope.as_ref().map(|s| s.id);
        let profile_dir = scope.as_ref().map(|s| s.dir);
        let real_home = scope.as_ref().and_then(|s| s.real_home);
        let runner = adapter.runner();
        let session = {
            let mut table = self.table()?;
            if table.values().any(|session| session.runner == runner) {
                return Err(IN_PROGRESS.into());
            }
            let session = Arc::new(Session {
                id: uuid::Uuid::new_v4().to_string(),
                runner,
                profile_id: profile_id.map(str::to_owned),
                progress: Mutex::new(Progress {
                    state: LoginState::Starting,
                    url: None,
                    message: None,
                    stdin: None,
                    cancelled: false,
                    group: None,
                }),
                finished: Condvar::new(),
                publish,
            });
            table.insert(session.id.clone(), session.clone());
            session
        };
        let active_check = match profile_dir {
            Some(dir) => adapter.check_subscription_in(executable, dir, real_home),
            None => super::auth::AuthCheck {
                subscription: adapter.check_subscription(executable),
                account_hint: None,
            },
        };
        if active_check.subscription == Subscription::Active {
            self.release(&session.id);
            return Ok((
                LoginStart {
                    id: None,
                    state: LoginState::Succeeded,
                },
                None,
            ));
        }
        let launched =
            launch(adapter, executable, profile_dir, real_home).and_then(|(child, stdin)| {
                let mut progress = session.lock()?;
                if progress.cancelled {
                    drop(progress);
                    drop(child);
                    return Err(CANCELLED.to_owned());
                }
                progress.stdin = Some(stdin);
                progress.group = child.group();
                session.announce(&progress, None);
                Ok(child)
            });
        let child = match launched {
            Ok(child) => child,
            Err(message) => {
                let state = if message == CANCELLED {
                    LoginState::Cancelled
                } else {
                    LoginState::Failed
                };
                session.finish(state, Some(&message));
                self.release(&session.id);
                return Err(message);
            }
        };
        let supervised = session.clone();
        let executable = executable.to_path_buf();
        let owned_profile_dir = profile_dir.map(Path::to_path_buf);
        let owned_real_home = real_home.map(Path::to_path_buf);
        std::thread::spawn(move || {
            supervise(
                &supervised,
                adapter,
                child,
                timeout,
                &executable,
                owned_profile_dir.as_deref(),
                owned_real_home.as_deref(),
            );
            self.release(&supervised.id);
        });
        Ok((
            LoginStart {
                id: Some(session.id.clone()),
                state: LoginState::Starting,
            },
            Some(session),
        ))
    }

    pub fn cancel(&self, id: &str) -> Result<(), String> {
        let session = self.find(id)?;
        {
            let mut progress = session.lock()?;
            if progress.state.finished() {
                return Ok(());
            }
            progress.cancelled = true;
            if let Some(group) = progress.group {
                let _ = kill_process_group(group, Signal::KILL);
            }
        }
        match session.outcome(Some(Duration::from_secs(5))) {
            Err(_) => Ok(()),
            Ok(LoginState::Succeeded) => Ok(()),
            Ok(_) => Err(STATE_ERROR.into()),
        }
    }

    pub fn submit_code(&self, id: &str, code: &str) -> Result<(), String> {
        let code = code.trim();
        if code.is_empty() || code.len() > CODE_LIMIT || code.chars().any(char::is_control) {
            return Err(INVALID_CODE.into());
        }
        let session = self.find(id)?;
        let mut progress = session.lock()?;
        if progress.state != LoginState::NeedsCode {
            return Err(NOT_WAITING.into());
        }
        let stdin = progress.stdin.as_mut().ok_or(NOT_RUNNING)?;
        let mut line = Vec::with_capacity(code.len() + 1);
        line.extend_from_slice(code.as_bytes());
        line.push(b'\n');
        stdin
            .write_all(&line)
            .and_then(|()| stdin.flush())
            .map_err(|_| NOT_RUNNING.to_owned())?;
        progress.state = LoginState::WaitingBrowser;
        session.announce(&progress, None);
        Ok(())
    }

    pub fn shutdown(&self) {
        let Ok(table) = self.table() else {
            return;
        };
        for session in table.values() {
            if let Ok(mut progress) = session.lock() {
                progress.cancelled = true;
                if let Some(group) = progress.group {
                    let _ = kill_process_group(group, Signal::KILL);
                }
            }
        }
    }
}

fn launch(
    adapter: &dyn RunnerAuthAdapter,
    executable: &Path,
    profile_dir: Option<&Path>,
    real_home: Option<&Path>,
) -> Result<(ChildGuard, ChildStdin), String> {
    let mut cmd = Command::new(executable);
    cmd.args(adapter.login_arguments())
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::runner_rpc::subscription_only(&mut cmd);
    if let Some(dir) = profile_dir {
        adapter.apply_profile_env(&mut cmd, dir, real_home);
    }
    if let Some(dir) = executable.parent() {
        let inherited = std::env::var_os("PATH").unwrap_or_default();
        let paths = std::iter::once(dir.to_path_buf()).chain(std::env::split_paths(&inherited));
        if let Ok(joined) = std::env::join_paths(paths) {
            cmd.env("PATH", joined);
        }
    }
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            format!("Install the {} CLI, then try again.", adapter.program())
        } else {
            CLI_FAILED.to_owned()
        }
    })?;
    let stdin = child.stdin.take();
    let guard = ChildGuard(child);
    let stdin = stdin.ok_or(CLI_FAILED)?;
    Ok((guard, stdin))
}

enum Output {
    Chunk(usize, Vec<u8>),
    Closed(usize),
}

fn forward(index: usize, mut source: impl Read, tx: mpsc::Sender<Output>) {
    let mut buffer = [0u8; 4096];
    loop {
        match source.read(&mut buffer) {
            Ok(0) | Err(_) => {
                let _ = tx.send(Output::Closed(index));
                return;
            }
            Ok(len) => {
                if tx
                    .send(Output::Chunk(index, buffer[..len].to_vec()))
                    .is_err()
                {
                    return;
                }
            }
        }
    }
}

fn strip_escapes(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match chars.peek() {
            Some('[') => {
                chars.next();
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            Some(']') => {
                chars.next();
                while let Some(c) = chars.next() {
                    if c == '\u{7}' || (c == '\u{1b}' && chars.next_if_eq(&'\\').is_some()) {
                        break;
                    }
                }
            }
            _ => {
                chars.next();
            }
        }
    }
    out
}

struct Reader {
    pending: [String; 2],
    total: usize,
}

impl Reader {
    fn take(
        &mut self,
        index: usize,
        bytes: &[u8],
        adapter: &dyn RunnerAuthAdapter,
        session: &Session,
    ) {
        if self.total >= OUTPUT_LIMIT {
            return;
        }
        self.total += bytes.len();
        let pending = &mut self.pending[index];
        pending.push_str(&strip_escapes(&String::from_utf8_lossy(bytes)));
        while let Some(end) = pending.find(['\n', '\r']) {
            let line: String = pending.drain(..=end).collect();
            scan(&line, adapter, session);
        }
        if adapter.asks_for_code(pending) {
            pending.clear();
            session.code_prompt();
        }
        if pending.len() > LINE_LIMIT {
            pending.clear();
        }
    }
    fn close(&mut self, index: usize, adapter: &dyn RunnerAuthAdapter, session: &Session) {
        let rest = std::mem::take(&mut self.pending[index]);
        scan(&rest, adapter, session);
    }
}

fn scan(line: &str, adapter: &dyn RunnerAuthAdapter, session: &Session) {
    if let Some(url) = adapter.browser_url(line) {
        session.browser(url);
    }
    if adapter.asks_for_code(line) {
        session.code_prompt();
    }
}

fn supervise(
    session: &Session,
    adapter: &'static dyn RunnerAuthAdapter,
    mut child: ChildGuard,
    timeout: Duration,
    executable: &Path,
    profile_dir: Option<&Path>,
    real_home: Option<&Path>,
) {
    let (tx, rx) = mpsc::channel();
    if let Some(out) = child.0.stdout.take() {
        let tx = tx.clone();
        std::thread::spawn(move || forward(0, out, tx));
    }
    if let Some(err) = child.0.stderr.take() {
        let tx = tx.clone();
        std::thread::spawn(move || forward(1, err, tx));
    }
    drop(tx);
    let mut reader = Reader {
        pending: [String::new(), String::new()],
        total: 0,
    };
    let deadline = Instant::now() + timeout;
    let handle = |output: Output, reader: &mut Reader| match output {
        Output::Chunk(index, bytes) => reader.take(index, &bytes, adapter, session),
        Output::Closed(index) => reader.close(index, adapter, session),
    };
    let status: Option<ExitStatus> = loop {
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(output) => handle(output, &mut reader),
            Err(mpsc::RecvTimeoutError::Timeout | mpsc::RecvTimeoutError::Disconnected) => {}
        }
        if session.lock().map(|p| p.cancelled).unwrap_or(true) {
            drop(child);
            session.finish(LoginState::Cancelled, Some(CANCELLED));
            return;
        }
        match child.0.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {}
            Err(_) => break None,
        }
        if Instant::now() >= deadline {
            drop(child);
            session.finish(LoginState::Failed, Some(TIMED_OUT));
            return;
        }
    };
    let drain = Instant::now() + Duration::from_millis(200);
    while let Ok(output) = rx.recv_timeout(drain.saturating_duration_since(Instant::now())) {
        handle(output, &mut reader);
    }
    drop(child);
    if session.lock().map(|p| p.cancelled).unwrap_or(true) {
        session.finish(LoginState::Cancelled, Some(CANCELLED));
        return;
    }
    if !status.is_some_and(|status| status.success()) {
        session.finish(LoginState::Failed, Some(CLI_FAILED));
        return;
    }
    let check = match profile_dir {
        Some(dir) => adapter.check_subscription_in(executable, dir, real_home),
        None => super::auth::AuthCheck {
            subscription: adapter.check_subscription(executable),
            account_hint: None,
        },
    };
    if check.subscription == Subscription::Active {
        session.finish_with_hint(LoginState::Succeeded, None, check.account_hint);
    } else {
        session.finish(LoginState::Failed, Some(NOT_CONNECTED));
    }
}

#[cfg(test)]
#[path = "login_tests.rs"]
mod tests;
