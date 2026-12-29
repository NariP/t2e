mod commands;
mod conversation;
pub use commands::*;
mod manage;
pub(crate) mod midrun;
pub(crate) mod offer;
pub(crate) use conversation::latest_requests;
pub use manage::*;
pub use offer::*;
pub(crate) mod permission;
mod prefetch;
pub(crate) mod shortcuts;
pub use prefetch::*;
mod task;
mod window;
mod windows;
pub use windows::*;

use crate::{language::Language, profile::ProfileRoot};
use serde::{Deserialize, Serialize};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, Webview};

const LABEL: &str = "command-bar";
const COOLDOWN: Duration = Duration::from_millis(500);

pub fn window_permits(label: &str, command: &str, url: &url::Url, development: bool) -> bool {
    if label != LABEL {
        return crate::desktop_pet::permits(label, command, url, development);
    }
    crate::browser::shell_navigation(url, development)
        && matches!(
            command,
            "command_bar_state"
                | "read_language_pack"
                | "command_bar_submit"
                | "command_bar_decide"
                | "command_bar_offer"
                | "command_bar_stop"
                | "command_bar_dismiss"
                | "command_bar_clear"
                | "command_bar_pick"
                | "command_bar_prefetch"
                | "command_bar_fit"
                | "command_bar_drag"
                | "command_bar_input"
                | "command_bar_draft"
                | "command_bar_reset"
                | "command_bar_set"
                | "change_events_active"
                | "speech_input_start"
                | "speech_input_stop"
                | "open_accessibility_settings"
        )
}

type Held = (Option<FrontWindow>, Vec<serde_json::Value>);

static HELD: Mutex<Option<(String, String, Held)>> = Mutex::new(None);

fn hold(session: &str, text: &str, window: Option<FrontWindow>, files: Vec<serde_json::Value>) {
    if let Ok(mut held) = HELD.lock() {
        *held = Some((session.into(), text.into(), (window, files)));
    }
}

pub(crate) fn held(session: &str, text: &str) -> Option<Held> {
    let held = HELD.lock().ok()?;
    held.as_ref()
        .filter(|(owner, sent, _)| owner == session && sent == text)
        .map(|kept| kept.2.clone())
}

pub(crate) fn release(session: &str, text: &str) -> Option<Held> {
    let mut held = HELD.lock().ok()?;
    let is_wanted = held
        .as_ref()
        .is_some_and(|(owner, sent, _)| owner == session && sent == text);
    is_wanted.then(|| held.take()).flatten().map(|kept| kept.2)
}

fn owner(view: &Webview) -> Result<(), String> {
    if view.label() == LABEL {
        Ok(())
    } else {
        let root = view.state::<ProfileRoot>();
        Err(Language::read(&root.0)
            .text(
                "Run this from the Tii Overlay.",
                "티이 오버레이에서 실행해 주세요.",
            )
            .into())
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FrontWindow {
    pub pid: i32,
    pub bundle_id: String,
    pub app_name: String,
    pub window_title: String,
    #[serde(default)]
    pub window_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub windows: Vec<WindowRef>,
}

impl FrontWindow {
    fn sanitized(mut self) -> Option<Self> {
        let blocked = crate::agent_desktop::is_blocked_app(&self.app_name, &self.bundle_id);
        let has_identity = self.pid > 0
            && !self.app_name.is_empty()
            && self.app_name.len() <= 160
            && self.bundle_id.len() <= 160
            && !self.app_name.chars().any(char::is_control)
            && !self.bundle_id.chars().any(char::is_control);
        if blocked || !has_identity {
            return None;
        }
        self.window_title = self
            .window_title
            .chars()
            .filter(|ch| !ch.is_control())
            .take(160)
            .collect();
        self.window_id = None;
        self.windows.clear();
        Some(self)
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    #[default]
    Hidden,
    Input,
    Hud,
    Approval,
    Done,
    Error,
}

impl Mode {
    fn after(self, status: Option<&str>, deciding: bool, failed: bool) -> Self {
        self.or_rest(match status {
            _ if deciding => Mode::Approval,
            _ if failed => Mode::Error,
            Some("done") => Mode::Done,
            Some("error") => Mode::Error,
            _ => Mode::Hud,
        })
    }

    fn or_rest(self, next: Mode) -> Self {
        match self {
            Mode::Hidden | Mode::Input => self,
            _ => next,
        }
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
pub enum Shortcut {
    #[default]
    #[serde(rename = "Alt+Space")]
    OptionSpace,
    #[serde(rename = "Alt+Shift+Space")]
    OptionShiftSpace,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum HudPosition {
    TopRight,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    enabled: bool,
    shortcut: Shortcut,
    attach_frontmost_window: bool,
    hud_position: HudPosition,
    windows: Vec<WindowRef>,
    remember: bool,
    allow_secret_apps: bool,
    allow_self: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            shortcut: Shortcut::default(),
            attach_frontmost_window: true,
            hud_position: HudPosition::TopRight,
            windows: Vec::new(),
            remember: true,
            allow_secret_apps: false,
            allow_self: false,
        }
    }
}

fn settings(root: &ProfileRoot) -> Result<Settings, String> {
    root.read("command-bar")
        .map_err(crate::err)?
        .map(serde_json::from_value)
        .transpose()
        .map_err(crate::err)
        .map(Option::unwrap_or_default)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, Serialize)]
pub struct Decision {
    id: String,
    kind: String,
    prompt: String,
    choices: Vec<String>,
    questions: Vec<serde_json::Value>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Work {
    session_id: String,
    request: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Beside {
    id: String,
    name: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BarStatus {
    mode: Mode,
    settings: Settings,
    shortcut_error: Option<String>,
    context: Option<FrontWindow>,
    session_id: Option<String>,
    last_reply: Option<String>,
    answering: bool,
    queued: bool,
    work: Option<Work>,
    status: Option<String>,
    detail: Option<String>,
    decision: Option<Decision>,
    can_decide: bool,
    progress: Option<crate::renderer::replies::TaskProgress>,
    glass: bool,
    remembered: bool,
    beside: Option<Beside>,
    offer: Option<offer::RunOffer>,
    needs_accessibility: bool,
    language: &'static str,
    language_pack: Option<String>,
}

struct Card {
    id: String,
    since: Instant,
    is_answering: bool,
}

#[derive(Default)]
struct Current {
    mode: Mode,
    generation: u64,
    source: Option<FrontWindow>,
    task: task::Task,
    session_id: Option<String>,
    last_reply: Option<String>,
    drafting: bool,
    card: Option<Card>,
    shortcut_error: Option<String>,
    beside: Option<Beside>,
}

impl Current {
    fn clear(&mut self) {
        self.task = task::Task::Idle;
        self.last_reply = None;
        self.beside = None;
        if matches!(self.mode, Mode::Done | Mode::Error) {
            self.mode = Mode::Hud;
        }
    }

    fn rest(&mut self) {
        if self.mode == Mode::Input {
            self.mode = Mode::Hud;
            self.answer(false);
        }
    }

    fn is_answering(&self) -> bool {
        self.card.as_ref().is_some_and(|card| card.is_answering)
    }

    fn answer(&mut self, is_answering: bool) {
        if let Some(card) = &mut self.card {
            card.is_answering = is_answering;
        }
    }

    fn keeps_keys(&self, by_person: bool, app_action: bool) -> bool {
        self.mode == Mode::Input && self.drafting && !by_person && app_action
    }

    fn can_decide(&self, id: &str, now: Instant) -> bool {
        matches!(self.mode, Mode::Approval | Mode::Input)
            && self.card.as_ref().is_some_and(|card| {
                card.id == id && now.saturating_duration_since(card.since) >= COOLDOWN
            })
    }

    fn observe_decision(&mut self, decision: Option<&Decision>, now: Instant) {
        let Some(decision) = decision else {
            self.card = None;
            return;
        };
        if self.card.as_ref().is_none_or(|card| card.id != decision.id) {
            self.card = Some(Card {
                id: decision.id.clone(),
                since: now,
                is_answering: self.is_answering(),
            });
        }
    }
}

#[derive(Default)]
pub struct CommandBar(Mutex<Current>);

pub fn restore(app: &AppHandle, root: &ProfileRoot) {
    if let Ok(settings) = settings(root) {
        crate::agent_desktop::permit(settings.allow_secret_apps, settings.allow_self);
        window::shortcut(app, &settings);
        window::preload(app, &settings);
    }
}

pub fn open(app: &AppHandle) {
    window::open(app);
}

fn apply_bar<T>(app: &AppHandle, work: impl FnOnce(&mut Current) -> T) -> T {
    let (done, old, new) = {
        let state = app.state::<CommandBar>();
        let mut bar = state
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let old = bar.mode;
        let done = work(&mut bar);
        (done, old, bar.mode)
    };
    if old != new {
        window::present(app, new);
    }
    done
}

fn change_bar<T>(app: &AppHandle, work: impl FnOnce(&mut Current) -> T) -> T {
    let done = apply_bar(app, work);
    notify(app);
    done
}

fn notify(app: &AppHandle) {
    let _ = app.emit_to(LABEL, "t2e:command-bar", ());
}

fn hide(app: &AppHandle) {
    crate::speech_input::cancel_window(LABEL);
    change_bar(app, |bar| {
        bar.mode = Mode::Hidden;
        bar.generation = bar.generation.wrapping_add(1);
        bar.source = None;
        bar.card = None;
    });
}

#[cfg(test)]
mod tests;
