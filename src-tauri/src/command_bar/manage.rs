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

static SAVING: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(super) fn update<T>(
    root: &ProfileRoot,
    edit: impl FnOnce(&mut Settings) -> T,
) -> Result<T, String> {
    let _saving = SAVING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut settings = settings(root)?;
    let edited = edit(&mut settings);
    root.write(
        "command-bar",
        &serde_json::to_value(settings).map_err(crate::err)?,
    )
    .map_err(crate::err)?;
    Ok(edited)
}

pub(crate) fn change(root: &ProfileRoot, change: Change) -> Result<(), String> {
    fn set<T>(now: &mut T, wanted: Option<T>) {
        if let Some(wanted) = wanted {
            *now = wanted;
        }
    }
    update(root, |settings| {
        set(&mut settings.enabled, change.enabled);
        set(&mut settings.shortcut, change.shortcut);
        set(
            &mut settings.attach_frontmost_window,
            change.attach_frontmost_window,
        );
        set(&mut settings.remember, change.remember);
        set(&mut settings.allow_secret_apps, change.allow_secret_apps);
        set(&mut settings.allow_self, change.allow_self);
    })
}

pub(crate) fn forget(root: &ProfileRoot, db: &Connection, what: Forget) -> Result<usize, String> {
    match what {
        Forget::Request(request) => shortcuts::forget(db, Some(&request)),
        Forget::Requests => shortcuts::forget(db, None),
        Forget::Window(window) => update(root, |settings| {
            let before = settings.windows.len();
            settings.windows.retain(|kept| *kept != window);
            before - settings.windows.len()
        }),
        Forget::Windows => update(root, |settings| std::mem::take(&mut settings.windows).len()),
    }
}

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
