//! Viewing and changing what the overlay keeps, from Settings and from a conversation.
use super::{settings, shortcuts, Settings, Shortcut, WindowRef};
use crate::profile::ProfileRoot;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::State;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlaySettings {
    settings: Settings,
    remembered: Vec<shortcuts::Remembered>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change {
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub shortcut: Option<Shortcut>,
    #[serde(default)]
    pub attach_frontmost_window: Option<bool>,
    #[serde(default)]
    pub remember: Option<bool>,
    #[serde(default)]
    pub allow_secret_apps: Option<bool>,
    #[serde(default)]
    pub allow_self: Option<bool>,
}

pub enum Forget {
    Window(WindowRef),
    Windows,
    Request(String),
    Requests,
}

pub(crate) fn read(root: &ProfileRoot, db: &Connection) -> Result<OverlaySettings, String> {
    Ok(OverlaySettings {
        settings: settings(root)?,
        remembered: shortcuts::list(db)?,
    })
}

fn save(root: &ProfileRoot, settings: &Settings) -> Result<(), String> {
    root.write(
        "command-bar",
        &serde_json::to_value(settings).map_err(crate::err)?,
    )
    .map_err(crate::err)
}

pub(crate) fn change(root: &ProfileRoot, change: Change) -> Result<(), String> {
    let mut settings = settings(root)?;
    settings.enabled = change.enabled.unwrap_or(settings.enabled);
    settings.shortcut = change.shortcut.unwrap_or(settings.shortcut);
    settings.attach_frontmost_window = change
        .attach_frontmost_window
        .unwrap_or(settings.attach_frontmost_window);
    settings.remember = change.remember.unwrap_or(settings.remember);
    settings.allow_secret_apps = change
        .allow_secret_apps
        .unwrap_or(settings.allow_secret_apps);
    settings.allow_self = change.allow_self.unwrap_or(settings.allow_self);
    save(root, &settings)
}

/// Removes what was asked and says how many entries went away.
pub(crate) fn forget(root: &ProfileRoot, db: &Connection, what: Forget) -> Result<usize, String> {
    match what {
        Forget::Request(request) => shortcuts::forget(db, Some(&request)),
        Forget::Requests => shortcuts::forget(db, None),
        Forget::Window(window) => {
            let mut settings = settings(root)?;
            let before = settings.windows.len();
            settings.windows.retain(|kept| *kept != window);
            save(root, &settings)?;
            Ok(before - settings.windows.len())
        }
        Forget::Windows => {
            let mut settings = settings(root)?;
            let before = std::mem::take(&mut settings.windows).len();
            save(root, &settings)?;
            Ok(before)
        }
    }
}

/// Makes the running overlay follow a change that was saved.
pub(crate) fn applied(root: &ProfileRoot) {
    if let Ok(settings) = settings(root) {
        crate::agent_desktop::permit(settings.allow_secret_apps, settings.allow_self);
    }
    if let (Some(app), Ok(settings)) = (super::window::app(), settings(root)) {
        super::window::shortcut(&app, &settings);
        super::windows::refresh(&app, &settings);
        let _ = tauri::Emitter::emit(&app, "t2e:overlay-settings", ());
    }
}

fn shown(root: &ProfileRoot) -> Result<OverlaySettings, String> {
    applied(root);
    read(root, &crate::workspace::model::database(&root.0)?)
}

#[tauri::command(async)]
pub fn overlay_settings(root: State<'_, ProfileRoot>) -> Result<OverlaySettings, String> {
    read(&root, &crate::workspace::model::database(&root.0)?)
}

#[tauri::command(async)]
pub fn overlay_settings_set(
    root: State<'_, ProfileRoot>,
    enabled: Option<bool>,
    shortcut: Option<Shortcut>,
    attach_frontmost_window: Option<bool>,
    remember: Option<bool>,
    allow_secret_apps: Option<bool>,
    allow_self: Option<bool>,
) -> Result<OverlaySettings, String> {
    change(
        &root,
        Change {
            enabled,
            shortcut,
            attach_frontmost_window,
            remember,
            allow_secret_apps,
            allow_self,
        },
    )?;
    shown(&root)
}

#[tauri::command(async)]
pub fn overlay_window_forget(
    root: State<'_, ProfileRoot>,
    window: Option<WindowRef>,
) -> Result<OverlaySettings, String> {
    let db = crate::workspace::model::database(&root.0)?;
    forget(&root, &db, window.map_or(Forget::Windows, Forget::Window))?;
    shown(&root)
}

#[tauri::command(async)]
pub fn overlay_shortcut_forget(
    root: State<'_, ProfileRoot>,
    request: Option<String>,
) -> Result<OverlaySettings, String> {
    let db = crate::workspace::model::database(&root.0)?;
    forget(
        &root,
        &db,
        request.map_or(Forget::Requests, Forget::Request),
    )?;
    shown(&root)
}
