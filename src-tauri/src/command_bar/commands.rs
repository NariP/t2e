use super::{
    conversation, hide, notify, owner, settings, update_window, window, BarStatus, CommandBar,
    Mode, Settings, Shortcut, Work, FINISH_DISPLAY, LABEL,
};
use crate::{profile::ProfileRoot, workspace};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State, Webview};

#[tauri::command(async)]
pub fn command_bar_state(
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    state: State<'_, CommandBar>,
    pet: State<'_, crate::desktop_pet::Pet>,
) -> Result<BarStatus, String> {
    let preferences = settings(&root)?;
    let (work, mut mode, generation) = {
        let bar = state.0.lock().map_err(crate::err)?;
        (bar.work.clone(), bar.mode, bar.generation)
    };
    let mut status = None;
    let mut detail = None;
    let mut decision = None;
    let mut targets = Vec::new();
    let mut invalidate = false;
    if mode == Mode::Input {
        targets = conversation::targets(&root, &workspace::model::database(&root.0)?)?;
    } else if mode != Mode::Hidden {
        if let Some(work) = &work {
            let db = workspace::model::database(&root.0)?;
            if conversation::visible(&root, &db, work).is_ok() {
                let (run, message) = conversation::run_state(&db, work)?;
                if !matches!(run.as_str(), "done" | "error") {
                    decision = conversation::pending(&db, work)?.filter(|_| {
                        crate::desktop_pet::target(&root, &pet, &work.session_id).is_ok()
                    });
                }
                mode = match (run.as_str(), decision.is_some()) {
                    ("done", _) => Mode::Done,
                    ("error", _) => Mode::Error,
                    (_, true) => Mode::Approval,
                    _ => Mode::Hud,
                };
                status = Some(run);
                detail = message;
            } else {
                invalidate = true;
                mode = Mode::Hidden;
            }
        }
    }

    let mut bar = state.0.lock().map_err(crate::err)?;
    let old = bar.mode;
    if bar.work == work && bar.generation == generation {
        let now = Instant::now();
        if invalidate {
            bar.work = None;
        }
        if bar.error.is_some() && old != Mode::Hidden {
            mode = Mode::Error;
        }
        if mode == Mode::Done {
            let since = *bar.finished_at.get_or_insert(now);
            if since.elapsed() >= FINISH_DISPLAY {
                mode = Mode::Hidden;
                bar.work = None;
            }
        } else if mode != Mode::Hidden {
            bar.finished_at = None;
        }
        bar.mode = mode;
        bar.observe_decision(decision.as_ref(), now);
    } else {
        decision = None;
        status = None;
        detail = None;
    }
    let result = BarStatus {
        mode: bar.mode,
        settings: preferences,
        shortcut_error: bar.shortcut_error.clone(),
        context: bar.source.clone(),
        targets,
        work: bar.work.clone(),
        status,
        detail: bar.error.clone().or(detail),
        can_decide: decision
            .as_ref()
            .is_some_and(|d| bar.can_decide(&d.id, Instant::now())),
        decision,
    };
    let mode = bar.mode;
    let finished_at = bar.finished_at;
    drop(bar);
    update_window(&app, old, mode);
    if old != Mode::Done && mode == Mode::Done {
        if let Some(finished_at) = finished_at {
            hide_when_done(&app, finished_at);
        }
    }
    Ok(result)
}

fn hide_when_done(app: &AppHandle, finished_at: Instant) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FINISH_DISPLAY.saturating_sub(finished_at.elapsed())).await;
        let state = app.state::<CommandBar>();
        let Ok(mut bar) = state.0.lock() else { return };
        if bar.mode != Mode::Done || bar.finished_at != Some(finished_at) {
            return;
        }
        bar.mode = Mode::Hidden;
        bar.work = None;
        bar.finished_at = None;
        drop(bar);
        window::present(&app, Mode::Hidden);
        notify(&app);
    });
}

#[tauri::command]
pub async fn command_bar_submit(
    view: Webview,
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    state: State<'_, CommandBar>,
    target: String,
    text: String,
    attach_context: bool,
) -> Result<Work, String> {
    owner(&view)?;
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("격리 프로필에서는 개인 AI를 실행할 수 없어요.".into());
    }
    let source = {
        let mut bar = state.0.lock().map_err(crate::err)?;
        if bar.mode != Mode::Input || bar.submitting || bar.work.is_some() {
            return Err("커맨드 바의 요청을 확인해 주세요.".into());
        }
        bar.submitting = true;
        bar.mode = Mode::Hud;
        bar.generation = bar.generation.wrapping_add(1);
        if attach_context {
            bar.source.clone()
        } else {
            None
        }
    };
    crate::speech_input::cancel_window(LABEL);
    window::present(&app, Mode::Hud);
    let path = root.0.clone();
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        conversation::prepare(&ProfileRoot(path), &target, &text)
    })
    .await
    .map_err(crate::err)
    .and_then(|result| result);
    let (turn, mut options) = match prepared {
        Ok(value) => value,
        Err(error) => {
            let mut bar = state.0.lock().map_err(crate::err)?;
            bar.submitting = false;
            if bar.mode != Mode::Hidden {
                bar.mode = Mode::Input;
                drop(bar);
                window::present(&app, Mode::Input);
            }
            return Err(error);
        }
    };
    options.untrusted_context = source;
    let work = Work {
        session_id: turn.id.clone(),
        request: turn.request.clone(),
    };
    {
        let mut bar = state.0.lock().map_err(crate::err)?;
        bar.work = Some(work.clone());
        bar.source = None;
        bar.submitting = false;
    }
    if let Err(error) = workspace::workspace_run(app.clone(), root, turn, options).await {
        let mut bar = state.0.lock().map_err(crate::err)?;
        bar.error = Some(error);
        if bar.mode != Mode::Hidden {
            bar.mode = Mode::Error;
        }
        let mode = bar.mode;
        drop(bar);
        window::present(&app, mode);
    }
    notify(&app);
    Ok(work)
}

#[tauri::command(async)]
pub fn command_bar_decide(
    view: Webview,
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    state: State<'_, CommandBar>,
    pet: State<'_, crate::desktop_pet::Pet>,
    id: String,
    answer: String,
) -> Result<(), String> {
    owner(&view)?;
    let bar = state.0.lock().map_err(crate::err)?;
    if !bar.can_decide(&id, Instant::now()) {
        return Err("현재 표시 중인 결정을 다시 확인해 주세요.".into());
    }
    let work = bar.work.as_ref().ok_or("실행 중인 대화가 없어요.")?;
    conversation::decide(&root, &pet, work, &id, answer)?;
    workspace::schedule_drain(&app, work.session_id.clone());
    drop(bar);
    notify(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn command_bar_stop(
    view: Webview,
    root: State<'_, ProfileRoot>,
    state: State<'_, CommandBar>,
) -> Result<(), String> {
    owner(&view)?;
    let bar = state.0.lock().map_err(crate::err)?;
    if !matches!(bar.mode, Mode::Hud | Mode::Approval) {
        return Err("중단할 커맨드 바 작업이 없어요.".into());
    }
    let work = bar.work.as_ref().ok_or("중단할 커맨드 바 작업이 없어요.")?;
    conversation::visible(&root, &workspace::model::database(&root.0)?, work)?;
    workspace::stop_work(root, work.session_id.clone())
}

#[tauri::command(async)]
pub fn command_bar_dismiss(
    view: Webview,
    app: AppHandle,
    state: State<'_, CommandBar>,
) -> Result<(), String> {
    owner(&view)?;
    {
        let mut bar = state.0.lock().map_err(crate::err)?;
        if matches!(bar.mode, Mode::Done | Mode::Error) {
            bar.work = None;
            bar.error = None;
            bar.finished_at = None;
        }
    }
    hide(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn command_bar_open_main(
    view: Webview,
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    state: State<'_, CommandBar>,
) -> Result<(), String> {
    owner(&view)?;
    let work = state.0.lock().map_err(crate::err)?.work.clone();
    if let Some(work) = &work {
        conversation::visible(&root, &workspace::model::database(&root.0)?, work)?;
    }
    let main = app
        .get_webview_window("main")
        .ok_or("메인 창을 찾지 못했어요.")?;
    hide(&app);
    main.show().map_err(crate::err)?;
    main.unminimize().map_err(crate::err)?;
    main.set_focus().map_err(crate::err)?;
    if let Some(work) = work {
        app.emit_to(
            "main",
            "t2e:pet-open",
            serde_json::json!({"id":work.session_id}),
        )
        .map_err(crate::err)?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn command_bar_set(
    view: Webview,
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    enabled: bool,
    shortcut: Shortcut,
    attach_frontmost_window: bool,
) -> Result<Settings, String> {
    owner(&view)?;
    let mut settings = settings(&root)?;
    settings.enabled = enabled;
    settings.shortcut = shortcut;
    settings.attach_frontmost_window = attach_frontmost_window;
    root.write(
        "command-bar",
        &serde_json::to_value(&settings).map_err(crate::err)?,
    )
    .map_err(crate::err)?;
    window::shortcut(&app, &settings);
    Ok(settings)
}
