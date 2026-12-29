use serde_json::{json, Value};
use std::{
    cell::RefCell,
    path::{Path, PathBuf},
    process::Command,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

mod act;
mod action;
mod daemon;
mod files;
mod held;
mod observation;
mod request;
mod script;
mod send_check;
mod session;
mod words;

use action::Action;
use request::Request;
use session::NamespaceData;

const MAX_STDOUT_BYTES: usize = 4_194_304;
const PROCESS_TIMEOUT: Duration = Duration::from_secs(35);
pub const ACCESSIBILITY_SETTINGS_URL: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
const ACCESSIBILITY_GUIDANCE: &str =
    "Enable T2E in System Settings -> Privacy & Security -> Accessibility.";
const TOOL_MISSING: &str = "The Mac app control tool is missing from the app. Rebuild the app.";
static BINARY: OnceLock<PathBuf> = OnceLock::new();
static ACTING: Mutex<(usize, Option<Instant>)> = Mutex::new((0, None));

struct Acting;

impl Acting {
    fn begin() -> Self {
        if let Ok(mut acting) = ACTING.lock() {
            acting.0 += 1;
        }
        Self
    }
}

impl Drop for Acting {
    fn drop(&mut self) {
        if let Ok(mut acting) = ACTING.lock() {
            *acting = (acting.0.saturating_sub(1), Some(Instant::now()));
        }
    }
}

pub(crate) fn acted_within(limit: Duration) -> bool {
    ACTING
        .lock()
        .is_ok_and(|acting| acting.0 > 0 || acting.1.is_some_and(|end| end.elapsed() <= limit))
}

type Call<'a> = dyn Fn(&[String]) -> Value + 'a;

pub fn use_binary(path: PathBuf) {
    let _ = BINARY.set(path);
}
fn binary() -> Result<&'static Path, String> {
    BINARY
        .get()
        .map(PathBuf::as_path)
        .filter(|path| path.is_file())
        .ok_or_else(|| TOOL_MISSING.into())
}

fn desktop_command(binary: &Path, root: &Path, namespace: &str) -> Result<Command, String> {
    use std::os::unix::fs::PermissionsExt;
    let dir = root.join("agent-desktop");
    if dir
        .symlink_metadata()
        .is_ok_and(|m| m.file_type().is_symlink())
    {
        return Err("The app control storage path is a symbolic link.".into());
    }
    std::fs::create_dir_all(&dir)
        .map_err(|_| "The app control storage folder couldn't be created.")?;
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))
        .map_err(|_| "The app control storage folder permissions couldn't be set.")?;
    let mut command = Command::new(binary);
    for key in [
        "AGENT_DESKTOP_SESSION",
        "AGENT_DESKTOP_AGENT_ID",
        "AGENT_DESKTOP_MACOS_HELPER_PATH",
    ] {
        command.env_remove(key);
    }
    command
        .env("AGENT_DESKTOP_HOME", &dir)
        .arg("--session")
        .arg(namespace);
    Ok(command)
}

fn invoke(
    binary: &Path,
    root: &Path,
    namespace: &str,
    args: &[String],
    deadline: Instant,
) -> Result<Value, String> {
    if Instant::now() >= deadline {
        return Ok(unknown_result());
    }
    let mut command = desktop_command(binary, root, namespace)?;
    let ran = crate::process_guard::run_until(command.args(args), MAX_STDOUT_BYTES + 1, &|| {
        Instant::now() >= deadline
    })
    .map_err(|_| "The Mac app control tool couldn't run.")?;
    if ran.status.is_none() || ran.stdout.len() > MAX_STDOUT_BYTES {
        return Ok(unknown_result());
    }
    Ok(serde_json::from_slice::<Value>(&ran.stdout)
        .ok()
        .filter(|value| value["ok"].is_boolean())
        .unwrap_or_else(unknown_result))
}

fn unknown_result() -> Value {
    json!({"ok":false,"error":{
        "code":"UNKNOWN_RESULT",
        "message":"The app control result is unknown.\nRead the current state again to check.\nDo not retry automatically.",
        "disposition":{"delivery":"unknown","retry":"unsafe"}
    }})
}

fn is_denied(value: &Value) -> bool {
    value["ok"] == false && value["error"]["code"] == "PERM_DENIED"
}

pub(crate) fn permission_denied(value: &Value) -> bool {
    is_denied(value) || value.get("postObservation").is_some_and(permission_denied)
}

fn enrich_permission_error(value: &mut Value) {
    if is_denied(value) {
        if let Some(error) = value.get_mut("error").and_then(Value::as_object_mut) {
            error.insert("settingsUrl".into(), json!(ACCESSIBILITY_SETTINGS_URL));
            error.insert("guidance".into(), json!(ACCESSIBILITY_GUIDANCE));
        }
    }
    if let Some(post) = value.get_mut("postObservation") {
        enrich_permission_error(post);
    }
}

fn open_accessibility_with(
    isolated: bool,
    open: impl FnOnce(&str) -> Result<bool, String>,
) -> Result<(), String> {
    if isolated {
        return Err("System Settings is disabled in isolated profiles".into());
    }
    if !open(ACCESSIBILITY_SETTINGS_URL)? {
        return Err("Could not open Accessibility settings".into());
    }
    Ok(())
}

#[tauri::command(async)]
pub fn open_accessibility_settings() -> Result<(), String> {
    let isolated = crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some();
    open_accessibility_with(isolated, |url| {
        Command::new("/usr/bin/open")
            .arg(url)
            .status()
            .map(|status| status.success())
            .map_err(|e| e.to_string())
    })
}

fn execute(
    args: &Value,
    read_only: bool,
    state: &mut NamespaceData,
    now: i64,
    call: &Call<'_>,
) -> Result<Value, String> {
    let mut result = match request::parse(args, read_only, state)? {
        Request::Read(argv) => {
            let value = observation::validate_app_response(call(&argv));
            if observation::lists_no_windows(&argv, &value) {
                let apps = observation::validate_app_response(call(&["list-apps".to_owned()]));
                observation::running_without_windows(&argv, &apps).unwrap_or(value)
            } else {
                value
            }
        }
        Request::Get(argv, offset, max_chars) => {
            let mut value = observation::validate_app_response(call(&argv));
            observation::paginate_get(&mut value, offset, max_chars);
            value
        }
        Request::Snapshot(snapshot, scope) => {
            let value = observation::prepare_snapshot(call(&snapshot.argv()));
            if value["ok"] == true {
                state.register(&value["data"]["tree"], scope.observed(&value["data"]));
            }
            value
        }
        Request::Launch {
            argv,
            snapshot,
            mut scope,
        } => {
            let since = now - 1;
            let raw = call(&argv);
            let delivered = raw["ok"] == true;
            let mut launched = observation::validate_app_response(raw);
            launched["actionExecuted"] = json!(delivered);
            if !launched["data"]["window"].is_object() {
                let apps = observation::validate_app_response(call(&["list-apps".to_owned()]));
                let started = observation::started_since(&apps, since);
                if !started.is_empty() {
                    launched["startedApps"] = json!(started);
                    launched["guidance"] = json!(observation::STARTED_GUIDANCE);
                }
            }
            if delivered {
                state.clear();
            }
            let opened = launched["ok"] == true && launched["data"]["window"].is_object();
            if let Some(snapshot) = snapshot.filter(|_| opened) {
                scope.window_id = launched["data"]["window"]["id"]
                    .as_str()
                    .filter(|id| request::valid_window(id))
                    .map(str::to_owned);
                let snapshot = if scope.window_id.is_some() {
                    request::Snapshot::new(&scope, args, None)?
                } else {
                    snapshot
                };
                let (observed, actual_scope) =
                    act::observation_result(call(&snapshot.argv()), &scope, &snapshot, None);
                if let Some(actual_scope) = actual_scope {
                    state.register(&observed["tree"], actual_scope);
                }
                launched["postObservation"] = observed;
            }
            launched
        }
        Request::Change(change) => {
            let action = args["action"].as_str().expect("mutation has an action");
            let outcome = act::run_action(action, change, args, call)?;
            if outcome.invalidate_refs {
                state.clear();
            }
            if let Some(scope) = outcome.observed_scope {
                state.register(&outcome.response["postObservation"]["tree"], scope);
            }
            outcome.response
        }
    };
    enrich_permission_error(&mut result);
    Ok(result)
}

pub fn run(
    root: &Path,
    org: &str,
    thread: &str,
    read_only: bool,
    args: &Value,
) -> Result<Value, String> {
    run_for(root, org, thread, read_only, args, None)
}

pub(crate) fn run_for(
    root: &Path,
    org: &str,
    thread: &str,
    read_only: bool,
    args: &Value,
    said: Option<&[String]>,
) -> Result<Value, String> {
    let _acting = Acting::begin();
    let action = Action::of(args);
    if matches!(action, Some(Action::Find | Action::Open)) {
        let request = said.map(|said| said.first().map_or("", String::as_str));
        return files::run(read_only, args, request);
    }
    if action == Some(Action::Run) {
        let script = script::parse(read_only, args)?;
        if let Some(said) = said.filter(|_| words::reach(script.text).is_some()) {
            let asked = connected(root, org, thread, &Value::Null, &mut |state, call| {
                Ok(send_check::script(args, said, state, call)?.unwrap_or_else(|| json!({})))
            })?;
            if asked["command"].is_string() {
                return Ok(asked);
            }
        }
        return script::run(read_only, args);
    }
    let now = crate::clock::now();
    connected(root, org, thread, args, &mut |state, call| {
        checked(args, read_only, said, state, now, call)
    })
}

fn checked(
    args: &Value,
    read_only: bool,
    said: Option<&[String]>,
    state: &mut NamespaceData,
    now: i64,
    call: &Call<'_>,
) -> Result<Value, String> {
    let Some(said) = said else {
        return execute(args, read_only, state, now, call);
    };
    request::parse(args, read_only, state)?;
    if let Some(asked) = send_check::guard(args, said, state, call)? {
        return Ok(asked);
    }
    let typing = send_check::typing(args, state);
    let result = execute(args, read_only, state, now, call)?;
    if let Some(draft) = typing {
        state.sending.typed(draft, args, &result, said);
    }
    Ok(result)
}

fn send_held(root: &Path, org: &str, thread: &str, body: &str) -> Result<(), NotRun> {
    let _acting = Acting::begin();
    let now = crate::clock::now();
    let mut sent = Err(NotRun::Changed);
    connected(root, org, thread, &Value::Null, &mut |state, call| {
        sent = release(body, state, now, call, &|args| script::run(false, args));
        Ok(json!({}))
    })
    .map_err(|error| NotRun::Failed(Snag::of_error(&error)))?;
    sent
}

type RunScript<'a> = dyn Fn(&Value) -> Result<Value, String> + 'a;

fn release(
    body: &str,
    state: &mut NamespaceData,
    now: i64,
    call: &Call<'_>,
    run_script: &RunScript<'_>,
) -> Result<(), NotRun> {
    let mut sending = std::mem::take(&mut state.sending);
    let held = sending.release(body, call);
    state.sending = sending;
    let held = held?;
    if Action::of(&held) == Some(Action::Run) {
        let done = run_script(&held).map_err(|error| NotRun::Failed(Snag::of_error(&error)))?;
        if done["ok"] == true {
            return Ok(());
        }
        return Err(NotRun::Failed(Snag::Unexplained));
    }
    let result = execute(&held, false, state, now, call).map_err(|_| NotRun::Changed)?;
    if result["actionExecuted"] == true {
        return Ok(());
    }
    Err(NotRun::Failed(Snag::of_code(
        result["error"]["code"].as_str().unwrap_or_default(),
    )))
}

type Work<'a> = dyn FnMut(&mut NamespaceData, &Call<'_>) -> Result<Value, String> + 'a;

fn connected(
    root: &Path,
    org: &str,
    thread: &str,
    args: &Value,
    work: &mut Work<'_>,
) -> Result<Value, String> {
    let binary = binary()?;
    session::with_namespace(root, org, thread, |namespace, state| {
        let deadline = Instant::now() + PROCESS_TIMEOUT;
        let watch_app = args["ref"]
            .as_str()
            .and_then(|r| state.scope(r).ok())
            .map(|scope| scope.app_target().to_owned());
        let transport = RefCell::new((
            state.daemon.take(),
            std::mem::take(&mut state.pending_events),
        ));
        let mut result = work(state, &|argv| {
            if argv
                .first()
                .is_some_and(|arg| arg == "launch" || arg == request::HEADED)
            {
                return invoke(binary, root, namespace, argv, deadline)
                    .unwrap_or_else(|_| unknown_result());
            }
            let mut transport = transport.borrow_mut();
            let (value, events) = daemon::Daemon::request(
                &mut transport.0,
                binary,
                root,
                namespace,
                argv,
                watch_app.as_deref(),
                deadline,
            );
            session::append_events(&mut transport.1, events);
            value
        });
        (state.daemon, state.pending_events) = transport.into_inner();
        if let Ok(result) = &mut result {
            result["eventsSinceLastCall"] = json!(std::mem::take(&mut state.pending_events));
        }
        result
    })
}

pub(crate) use action::Action as DesktopAction;
pub(crate) use files::suggested;
pub(crate) use held::{Held, NotRun, Snag};
pub(crate) use request::{is_blocked_app, permit};
pub(crate) use words::{composed, letters, spaceless};

pub(crate) fn front_window_id(
    root: &Path,
    source: &crate::command_bar::FrontWindow,
) -> Option<String> {
    if source.window_title.is_empty() || is_blocked_app(&source.app_name, &source.bundle_id) {
        return None;
    }
    let app = if source.bundle_id.is_empty() {
        &source.app_name
    } else {
        &source.bundle_id
    };
    let value = invoke(
        binary().ok()?,
        root,
        "command-bar-capture",
        &["list-windows".into(), format!("--app={app}")],
        Instant::now() + Duration::from_secs(2),
    )
    .ok()?;
    match_front_window(&value["data"], source)
}

pub(crate) fn match_front_window(
    windows: &Value,
    source: &crate::command_bar::FrontWindow,
) -> Option<String> {
    let mut matches = windows.as_array()?.iter().filter(|window| {
        window["pid"].as_i64() == Some(i64::from(source.pid))
            && window["title"]
                .as_str()
                .is_some_and(|title| title.chars().take(160).eq(source.window_title.chars()))
    });
    let row = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    let id = row["id"].as_str()?;
    id.strip_prefix("w-")
        .filter(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))?;
    Some(id.into())
}

pub(crate) fn clear_thread(db_path: Option<&str>, thread: &str) {
    if let Some(root) = db_path.and_then(|file| Path::new(file).parent()) {
        session::clear_thread(root, thread);
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
use std::process::Stdio;
