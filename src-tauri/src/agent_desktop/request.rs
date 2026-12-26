use super::{action::Action, session::NamespaceData};
use serde::Serialize;
use serde_json::Value;

pub(super) const HEADED: &str = "--headed";
const ACTION_TIMEOUT_MS: u64 = 5_000;
const SNAPSHOT_TIMEOUT_MS: u64 = 8_000;
const MAX_GET_CHARS: u64 = 8_000;
const UNKNOWN: &str = "Unsupported Mac app control action.";
pub(super) const BLOCKED: &str =
    "This app is blocked from control. The user can unblock it in the Tii Overlay tab of Settings.";

const SECRET_APPS: &[&str] = &[
    "securityagent",
    "keychain access",
    "passwords",
    "키체인 접근",
    "암호",
    "com.apple.securityagent",
    "com.apple.keychainaccess",
    "com.apple.passwords",
];

const OWN_APPS: &[(&str, &[&str])] = &[
    ("app.t2e.desktop", &["t2e", "티투이"]),
    ("app.t2e.desktop.dev", &["t2e.dev"]),
];

static SECRETS_OPEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static SELF_OPEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(crate) fn permit(secrets: bool, itself: bool) {
    use std::sync::atomic::Ordering::Relaxed;
    SECRETS_OPEN.store(secrets, Relaxed);
    SELF_OPEN.store(itself, Relaxed);
}

pub(super) fn blocked_for(own_id: &str, secrets: bool, itself: bool) -> Vec<&'static str> {
    let mut blocked = Vec::new();
    if !secrets {
        blocked.extend(SECRET_APPS);
    }
    if !itself {
        for (id, names) in OWN_APPS.iter().filter(|(id, _)| *id == own_id) {
            blocked.push(*id);
            blocked.extend(*names);
        }
    }
    blocked
}

pub(super) fn blocked_apps() -> Vec<&'static str> {
    use std::sync::atomic::Ordering::Relaxed;
    blocked_for(
        crate::dev::bundle_identifier(),
        SECRETS_OPEN.load(Relaxed),
        SELF_OPEN.load(Relaxed),
    )
}

pub(crate) fn is_blocked_app(name: &str, bundle_id: &str) -> bool {
    let blocked = blocked_apps();
    [name, bundle_id]
        .iter()
        .any(|id| blocked.contains(&id.to_lowercase().as_str()))
}

pub(super) fn blocked_identity(app: &Value) -> bool {
    is_blocked_app(app["bundle_stem"].as_str().unwrap_or_default(), "")
        || is_blocked_app(
            app.as_str()
                .or_else(|| app["name"].as_str())
                .unwrap_or_default(),
            app["bundle_id"].as_str().unwrap_or_default(),
        )
}

#[cfg(target_os = "macos")]
fn call_native_identities(name: &str, resolve: bool) -> Vec<Value> {
    use std::ffi::{c_char, CStr, CString};
    extern "C" {
        fn t2e_ax_app_identities(name: *const c_char) -> *mut c_char;
        fn t2e_ax_resolve_app(name: *const c_char) -> *mut c_char;
        fn t2e_free_ax(ptr: *mut c_char);
    }
    let Ok(name) = CString::new(name) else {
        return Vec::new();
    };
    let query = if resolve {
        t2e_ax_resolve_app
    } else {
        t2e_ax_app_identities
    };
    unsafe {
        let ptr = query(name.as_ptr());
        if ptr.is_null() {
            return Vec::new();
        }
        let result = serde_json::from_slice(CStr::from_ptr(ptr).to_bytes()).unwrap_or_default();
        t2e_free_ax(ptr);
        result
    }
}

#[cfg(not(target_os = "macos"))]
fn call_native_identities(_: &str, _: bool) -> Vec<Value> {
    Vec::new()
}

pub(super) fn running_identities(name: &str) -> Vec<Value> {
    call_native_identities(name, false)
}

fn resolve_app_target(args: &Value) -> Result<String, String> {
    let app = app_name(args)?;
    let identities = call_native_identities(app, true);
    if identities.iter().any(blocked_identity) {
        return Err(BLOCKED.into());
    }
    Ok(super::observation::unique_bundle(&identities)
        .filter(|id| valid_app(id))
        .unwrap_or(app)
        .to_owned())
}

fn valid_app(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 160
        && !name.starts_with('-')
        && !name.contains('/')
        && !name.chars().any(char::is_control)
}

fn app_name(args: &Value) -> Result<&str, String> {
    let app = field(args, "app")?.trim();
    if !valid_app(app) {
        return Err("Give a valid app name.".into());
    }
    if is_blocked_app(app, "") || running_identities(app).iter().any(blocked_identity) {
        return Err(BLOCKED.into());
    }
    Ok(app)
}

fn field<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args[key]
        .as_str()
        .filter(|s| !s.is_empty() && !s.contains('\0'))
        .ok_or_else(|| format!("{key} is required."))
}

fn optional_string<'a>(args: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    if args[key].is_null() {
        return Ok(None);
    }
    field(args, key).map(Some)
}

fn integer(args: &Value, key: &str, min: u64, max: u64, default: u64) -> Result<u64, String> {
    if args[key].is_null() {
        return Ok(default);
    }
    args[key]
        .as_u64()
        .filter(|v| (min..=max).contains(v))
        .ok_or_else(|| format!("{key} must be an integer from {min} to {max}."))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct TargetScope {
    pub app: String,
    pub bundle_id: Option<String>,
    pub window_id: Option<String>,
    pub title: Option<String>,
    pub surface: String,
}

pub(super) fn valid_window(id: &str) -> bool {
    id.strip_prefix("w-")
        .is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
}

impl TargetScope {
    pub(super) fn app_target(&self) -> &str {
        self.bundle_id.as_deref().unwrap_or(&self.app)
    }

    pub(super) fn is_app(&self, name: &str, resolve: impl FnOnce() -> Option<String>) -> bool {
        let matches = |name: &str| {
            name.eq_ignore_ascii_case(&self.app) || name.eq_ignore_ascii_case(self.app_target())
        };
        matches(name) || resolve().is_some_and(|resolved| matches(&resolved))
    }

    pub(super) fn observed(&self, data: &Value) -> Self {
        let identity = &data["app"];
        let name = identity.as_str().or_else(|| identity["name"].as_str());
        Self {
            app: name.filter(|s| valid_app(s)).unwrap_or(&self.app).into(),
            bundle_id: identity
                .get("bundle_id")
                .or_else(|| data.get("bundle_id"))
                .unwrap_or(&Value::Null)
                .as_str()
                .filter(|s| valid_app(s))
                .map(str::to_owned)
                .or_else(|| self.bundle_id.clone()),
            window_id: data["window"]["id"]
                .as_str()
                .filter(|s| valid_window(s))
                .map(str::to_owned)
                .or_else(|| self.window_id.clone()),
            title: data["window"]["title"]
                .as_str()
                .map(str::to_owned)
                .or_else(|| self.title.clone()),
            surface: self.surface.clone(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub(super) struct Snapshot {
    app: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    window_id: Option<String>,
    surface: String,
    compact: bool,
    skeleton: bool,
    max_depth: u64,
    interactive_only: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    root: Option<String>,
    timeout_ms: u64,
}

impl Snapshot {
    pub(super) fn new(
        scope: &TargetScope,
        options: &Value,
        root: Option<String>,
    ) -> Result<Self, String> {
        let mode = optional_string(options, "observe")?.unwrap_or("auto");
        if !["auto", "full", "interactive"].contains(&mode) {
            return Err("observe must be auto, full or interactive.".into());
        }
        let interactive_only =
            options["interactiveOnly"].as_bool().unwrap_or(false) || mode == "interactive";
        let skeleton = scope.surface == "window"
            && root.is_none()
            && !interactive_only
            && mode != "full"
            && options["skeleton"].as_bool().unwrap_or(true);
        let default_depth = match (root.is_some(), skeleton) {
            (true, _) => 6,
            (_, true) => 3,
            _ => 12,
        };
        let max_depth = integer(options, "depth", 1, 25, default_depth)?;
        Ok(Self {
            app: scope.app_target().into(),
            window_id: scope.window_id.clone(),
            surface: scope.surface.clone(),
            compact: true,
            skeleton,
            max_depth,
            interactive_only,
            root,
            timeout_ms: SNAPSHOT_TIMEOUT_MS,
        })
    }

    pub(super) fn mode(&self) -> &'static str {
        if self.skeleton {
            "skeleton"
        } else if self.interactive_only {
            "interactive"
        } else {
            "full"
        }
    }

    pub(super) fn argv(&self) -> Vec<String> {
        let mut args = vec![
            "snapshot".into(),
            format!("--app={}", self.app),
            "--compact".into(),
            format!("--max-depth={}", self.max_depth),
            format!("--timeout-ms={}", self.timeout_ms),
        ];
        if let Some(id) = &self.window_id {
            args.push(format!("--window-id={id}"));
        }
        if let Some(root) = &self.root {
            args.push(format!("--root={root}"));
        } else {
            args.push(format!("--surface={}", self.surface));
        }
        if self.skeleton {
            args.push("--skeleton".into());
        }
        if self.interactive_only {
            args.push("-i".into());
        }
        args
    }
}

#[derive(Serialize)]
#[serde(tag = "command", content = "args", rename_all = "kebab-case")]
pub(super) enum BatchEntry<'a> {
    ListSurfaces {
        app: &'a str,
    },
    Click(RefArgs<'a>),
    DoubleClick(RefArgs<'a>),
    Press {
        combo: &'a str,
        app: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        window_id: Option<&'a str>,
    },
    Check(RefArgs<'a>),
    Uncheck(RefArgs<'a>),
    Expand(RefArgs<'a>),
    Collapse(RefArgs<'a>),
    SetValue {
        #[serde(flatten)]
        target: RefArgs<'a>,
        value: &'a str,
    },
    Type {
        #[serde(flatten)]
        target: RefArgs<'a>,
        text: &'a str,
    },
    Select {
        #[serde(flatten)]
        target: RefArgs<'a>,
        value: &'a str,
    },
    Scroll {
        #[serde(flatten)]
        target: RefArgs<'a>,
        direction: &'a str,
        amount: u64,
    },
    Snapshot(&'a Snapshot),
}

#[derive(Serialize, Clone, Copy)]
pub(super) struct RefArgs<'a> {
    ref_id: &'a str,
    timeout_ms: u64,
}

pub(super) struct Change<'a> {
    pub scope: &'a TargetScope,
    pub entry: BatchEntry<'a>,
    pub focus: Option<&'a str>,
    pub wait: Option<Vec<String>>,
}

impl BatchEntry<'_> {
    pub(super) fn takes_the_pointer(&self) -> bool {
        matches!(self, Self::DoubleClick(_))
    }

    fn action_argv(&self) -> Vec<String> {
        if let Self::Press {
            combo,
            app,
            window_id,
        } = self
        {
            let mut args = vec!["press".into(), format!("--app={app}")];
            args.extend(window_id.map(|id| format!("--window-id={id}")));
            args.extend(["--".into(), (*combo).into()]);
            return args;
        }
        let (name, target) = match self {
            Self::DoubleClick(target) => ("double-click", target),
            Self::Click(target) => ("click", target),
            Self::Check(target) => ("check", target),
            Self::Uncheck(target) => ("uncheck", target),
            Self::Expand(target) => ("expand", target),
            Self::Collapse(target) => ("collapse", target),
            Self::SetValue { target, .. } => ("set-value", target),
            Self::Type { target, .. } => ("type", target),
            Self::Select { target, .. } => ("select", target),
            Self::Scroll { target, .. } => ("scroll", target),
            _ => unreachable!("only mutations use the post-action wait"),
        };
        let mut args = vec![name.into(), format!("--timeout-ms={}", target.timeout_ms)];
        if let Self::Scroll {
            direction, amount, ..
        } = self
        {
            args.extend([
                format!("--direction={direction}"),
                format!("--amount={amount}"),
            ]);
        }
        args.extend(["--".into(), target.ref_id.into()]);
        match self {
            Self::SetValue { value, .. }
            | Self::Type { text: value, .. }
            | Self::Select { value, .. } => {
                args.push((*value).into());
            }
            _ => {}
        }
        args
    }
}

pub(super) enum Request<'a> {
    Read(Vec<String>),
    Snapshot(Snapshot, TargetScope),
    Get(Vec<String>, usize, usize),
    Change(Change<'a>),
    Launch {
        argv: Vec<String>,
        snapshot: Option<Snapshot>,
        scope: TargetScope,
    },
}

fn snapshot_request(args: &Value, state: &NamespaceData) -> Result<Request<'static>, String> {
    let app = optional_string(args, "app")?
        .map(|_| app_name(args))
        .transpose()?;
    let window_id = optional_string(args, "windowId")?;
    if window_id.is_some_and(|id| !valid_window(id)) {
        return Err("Use a windowId returned by list_windows.".into());
    }
    let surface = optional_string(args, "surface")?.unwrap_or("window");
    if !["window", "menu", "menubar", "sheet", "popover", "alert"].contains(&surface) {
        return Err("Unsupported surface.".into());
    }
    if surface != "window" && args["skeleton"] == true {
        return Err("Do not use skeleton for menus and dialogs.".into());
    }
    let root = optional_string(args, "root")?;
    let scope = if let Some(root) = root {
        let scope = state.scope(root)?;
        let wrong_app = app.is_some_and(|app| !scope.is_app(app, || resolve_app_target(args).ok()));
        let wrong_window = window_id.is_some_and(|id| Some(id) != scope.window_id.as_deref());
        if surface != "window" || scope.surface != "window" || wrong_app || wrong_window {
            return Err("Use root with a ref returned from the same app window.".into());
        }
        scope.clone()
    } else {
        TargetScope {
            app: resolve_app_target(args)?,
            bundle_id: None,
            window_id: window_id.map(str::to_owned),
            title: None,
            surface: surface.into(),
        }
    };
    Ok(Request::Snapshot(
        Snapshot::new(&scope, args, root.map(str::to_owned))?,
        scope,
    ))
}

fn get_request(args: &Value, state: &NamespaceData) -> Result<Request<'static>, String> {
    let reference = field(args, "ref")?;
    state.scope(reference)?;
    let property = optional_string(args, "property")?.unwrap_or("text");
    if !["text", "value", "title", "bounds", "role", "states"].contains(&property) {
        return Err("Unsupported property.".into());
    }
    let offset = integer(args, "offset", 0, usize::MAX as u64, 0)? as usize;
    let max_chars = integer(args, "maxChars", 1, MAX_GET_CHARS, MAX_GET_CHARS)? as usize;
    Ok(Request::Get(
        vec![
            "get".into(),
            reference.into(),
            format!("--property={property}"),
        ],
        offset,
        max_chars,
    ))
}

pub(super) fn is_send_key(keys: &str) -> bool {
    const MOVES: &[&str] = &[
        "escape",
        "esc",
        "tab",
        "up",
        "down",
        "left",
        "right",
        "home",
        "end",
        "pageup",
        "pagedown",
        "delete",
        "backspace",
        "forwarddelete",
        "a",
        "c",
        "f",
        "v",
        "w",
        "x",
        "z",
    ];
    let keys = keys.to_lowercase();
    !MOVES.contains(&keys.rsplit('+').next().unwrap_or(&keys))
}

fn key_combo(args: &Value) -> Result<&str, String> {
    let keys = field(args, "keys")?;
    let is_combo =
        keys.len() <= 40 && !keys.starts_with('-') && keys.bytes().all(|b| b.is_ascii_graphic());
    is_combo
        .then_some(keys)
        .ok_or_else(|| "keys must be one key or shortcut, such as return, escape or cmd+f.".into())
}

fn mutation<'a>(
    action: Action,
    args: &'a Value,
    state: &'a NamespaceData,
) -> Result<Request<'a>, String> {
    let ref_id = field(args, "ref")?;
    let scope = state.scope(ref_id)?;
    let target = RefArgs {
        ref_id,
        timeout_ms: ACTION_TIMEOUT_MS,
    };
    let entry = match action {
        Action::Click => BatchEntry::Click(target),
        Action::DoubleClick => BatchEntry::DoubleClick(target),
        Action::Press => BatchEntry::Press {
            combo: key_combo(args)?,
            app: scope.app_target(),
            window_id: scope.window_id.as_deref(),
        },
        Action::Check => BatchEntry::Check(target),
        Action::Uncheck => BatchEntry::Uncheck(target),
        Action::Expand => BatchEntry::Expand(target),
        Action::Collapse => BatchEntry::Collapse(target),
        Action::Scroll => {
            let direction = optional_string(args, "direction")?.unwrap_or("down");
            if !["up", "down", "left", "right"].contains(&direction) {
                return Err("direction must be up, down, left or right.".into());
            }
            BatchEntry::Scroll {
                target,
                direction,
                amount: integer(args, "amount", 1, 20, 3)?,
            }
        }
        Action::SetValue | Action::Type | Action::Select => {
            let text = field(args, "text")?;
            if text.len() > 6000 {
                return Err("text is limited to 6000 bytes.".into());
            }
            match action {
                Action::SetValue => BatchEntry::SetValue {
                    target,
                    value: text,
                },
                Action::Select => BatchEntry::Select {
                    target,
                    value: text,
                },
                _ => BatchEntry::Type { target, text },
            }
        }
        Action::Status
        | Action::ListApps
        | Action::ListWindows
        | Action::Snapshot
        | Action::Get
        | Action::Launch
        | Action::Find
        | Action::Open
        | Action::Run => return Err(UNKNOWN.into()),
    };
    let wait = match (
        optional_string(args, "waitFor")?,
        optional_string(args, "waitForGone")?,
    ) {
        (None, None) => None,
        (Some(_), Some(_)) => return Err("Use only one of waitFor and waitForGone.".into()),
        (present, gone) => {
            let (flag, selector) = present
                .map(|s| ("--wait-for", s))
                .or_else(|| gone.map(|s| ("--wait-for-gone", s)))
                .unwrap();
            let timeout = integer(args, "waitTimeoutMs", 100, 10_000, 8_000)?;
            let mut argv = vec![
                format!("{flag}={selector}"),
                format!("--wait-timeout={timeout}"),
            ];
            if entry.takes_the_pointer() {
                argv.insert(0, HEADED.into());
            }
            argv.extend(entry.action_argv());
            Some(argv)
        }
    };
    Ok(Request::Change(Change {
        scope,
        entry,
        focus: (action == Action::Press).then_some(ref_id),
        wait,
    }))
}

pub(super) fn parse<'a>(
    args: &'a Value,
    readonly: bool,
    state: &'a NamespaceData,
) -> Result<Request<'a>, String> {
    const OPTIONS: &[&str] = &[
        "action",
        "app",
        "windowId",
        "ref",
        "text",
        "keys",
        "draft",
        "body",
        "property",
        "direction",
        "amount",
        "surface",
        "depth",
        "skeleton",
        "observe",
        "root",
        "interactiveOnly",
        "offset",
        "maxChars",
        "waitFor",
        "waitForGone",
        "waitTimeoutMs",
        "activate",
    ];
    if args
        .as_object()
        .is_none_or(|o| o.keys().any(|k| !OPTIONS.contains(&k.as_str())))
    {
        return Err("Unsupported app control option.".into());
    }
    let action = Action::of(args).ok_or(UNKNOWN)?;
    if !args["activate"].is_null() {
        if action != Action::Launch {
            return Err("activate works only with launch.".into());
        }
        if !args["activate"].is_boolean() {
            return Err("activate must be a boolean.".into());
        }
    }
    match action {
        Action::Status => Ok(Request::Read(vec!["status".into()])),
        Action::ListApps => Ok(Request::Read(vec!["list-apps".into()])),
        Action::ListWindows => Ok(Request::Read(vec![
            "list-windows".into(),
            format!("--app={}", resolve_app_target(args)?),
        ])),
        Action::Snapshot => snapshot_request(args, state),
        Action::Get => get_request(args, state),
        _ if readonly => Err("Mac apps cannot be controlled from a read-only chat.".into()),
        Action::Launch => {
            let target = resolve_app_target(args)?;
            let mut argv = vec!["launch".into(), "--timeout=15000".into()];
            if args["activate"].as_bool().unwrap_or(true) {
                argv.push("--activate".into());
            }
            argv.extend(["--".into(), target.clone()]);
            let scope = TargetScope {
                app: target,
                bundle_id: None,
                window_id: None,
                title: None,
                surface: "window".into(),
            };
            let snapshot = if args["observe"] == "none" {
                None
            } else {
                Some(Snapshot::new(&scope, args, None)?)
            };
            Ok(Request::Launch {
                argv,
                snapshot,
                scope,
            })
        }
        action => mutation(action, args, state),
    }
}
