use super::{
    conversation, hide, notify, owner, settings, update_window, window, BarStatus, CommandBar,
    Current, Mode, Settings, Shortcut, Work, FINISH_DISPLAY, LABEL,
};
use crate::{profile::ProfileRoot, workspace};
use std::time::Instant;
use tauri::{AppHandle, Manager, State, Webview};

#[tauri::command(async)]
pub fn command_bar_state(
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    state: State<'_, CommandBar>,
) -> Result<BarStatus, String> {
    let preferences = settings(&root)?;
    let (work, mut mode, generation) = {
        let bar = state.0.lock().map_err(crate::err)?;
        (bar.work.clone(), bar.mode, bar.generation)
    };
    let mut status = None;
    let mut detail = None;
    let mut decision = None;
    let mut invalidate = false;
    if mode != Mode::Hidden {
        if let Some(work) = &work {
            let db = workspace::model::database(&root.0)?;
            if conversation::visible(&db, &work.session_id).is_ok() {
                let (run, message) = conversation::run_state(&db, work)?;
                if !terminal(&run) {
                    decision = conversation::pending(&db, work)?;
                }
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
            bar.next_work = None;
            bar.session_id = None;
            bar.last_reply = None;
            bar.error = None;
        }
        if status.as_deref() == Some("done") {
            if let Some(reply) = detail.clone() {
                bar.last_reply = Some(reply);
            }
        }
        if status.as_deref().is_some_and(terminal) {
            if let Some(next) = bar.next_work.take() {
                bar.work = Some(next);
                status = Some("queued".into());
                detail = None;
            }
        }
        if bar.submitting && status.as_deref().is_some_and(terminal) {
            status = Some("queued".into());
            detail = None;
        }
        if decision.is_none() {
            bar.answering = false;
        }
        if mode != Mode::Hidden {
            mode = match (mode, bar.answering, status.as_deref(), decision.is_some()) {
                (Mode::Input, true, _, _) => Mode::Input,
                (_, _, _, true) => Mode::Approval,
                (Mode::Input, _, _, _) => Mode::Input,
                (_, _, _, _) if bar.error.is_some() => Mode::Error,
                (_, _, Some("done"), _) => Mode::Done,
                (_, _, Some("error"), _) => Mode::Error,
                _ => Mode::Hud,
            };
        }
        if mode == Mode::Done {
            let since = *bar.finished_at.get_or_insert(now);
            if since.elapsed() >= FINISH_DISPLAY {
                mode = Mode::Hidden;
                bar.work = None;
                bar.finished_at = None;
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
        session_id: bar.session_id.clone(),
        last_reply: bar.last_reply.clone(),
        answering: bar.answering,
        queued: bar.next_work.is_some(),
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

fn terminal(status: &str) -> bool {
    matches!(status, "done" | "error")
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
    text: String,
    attach_context: bool,
) -> Result<Work, String> {
    owner(&view)?;
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("격리 프로필에서는 개인 AI를 실행할 수 없어요.".into());
    }
    let (source, session, previous) = {
        let mut bar = state.0.lock().map_err(crate::err)?;
        if bar.mode != Mode::Input || bar.submitting || bar.next_work.is_some() || bar.answering {
            return Err("티이 오버레이에 보낼 요청을 확인해 주세요.".into());
        }
        bar.submitting = true;
        bar.error = None;
        bar.mode = Mode::Hud;
        bar.generation = bar.generation.wrapping_add(1);
        let source = if attach_context {
            bar.source.clone()
        } else {
            None
        };
        (source, bar.session_id.clone(), bar.work.clone())
    };
    crate::speech_input::cancel_window(LABEL);
    window::present(&app, Mode::Hud);
    notify(&app);
    let path = root.0.clone();
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        let root = ProfileRoot(path);
        let (turn, mut options) = conversation::prepare(&root, session.as_deref(), &text)?;
        options.untrusted_context = source;
        if let Some(previous) = previous {
            let db = workspace::model::database(&root.0)?;
            let (status, _) = conversation::run_state(&db, &previous)?;
            if !terminal(&status) {
                if conversation::pending(&db, &previous)?.is_some() {
                    return Err("먼저 대기 중인 확인에 응답해 주세요.".into());
                }
                return conversation::queue(&root, turn, options).map(Submission::Queued);
            }
        }
        Ok(Submission::Run(turn, options))
    })
    .await
    .map_err(crate::err)
    .and_then(|result| result);
    match prepared {
        Ok(Submission::Queued(next)) => {
            let mut bar = state.0.lock().map_err(crate::err)?;
            bar.next_work = Some(next.clone());
            bar.submitting = false;
            drop(bar);
            workspace::schedule_drain(&app, next.session_id.clone());
            notify(&app);
            Ok(next)
        }
        Ok(Submission::Run(turn, options)) => {
            let work = Work {
                session_id: turn.id.clone(),
                request: turn.request.clone(),
            };
            {
                let mut bar = state.0.lock().map_err(crate::err)?;
                bar.session_id = Some(turn.id.clone());
                bar.work = Some(work.clone());
                bar.source = None;
            }
            notify(&app);
            let started = workspace::workspace_run(app.clone(), root, turn, options).await;
            let mut bar = state.0.lock().map_err(crate::err)?;
            bar.submitting = false;
            if let Err(error) = started {
                bar.error = Some(error);
                bar.work = None;
                if bar.mode != Mode::Hidden {
                    bar.mode = Mode::Error;
                }
            }
            let mode = bar.mode;
            drop(bar);
            window::present(&app, mode);
            notify(&app);
            Ok(work)
        }
        Err(error) => {
            let mut bar = state.0.lock().map_err(crate::err)?;
            bar.submitting = false;
            if bar.mode != Mode::Hidden {
                bar.mode = Mode::Input;
            }
            let mode = bar.mode;
            drop(bar);
            window::present(&app, mode);
            notify(&app);
            Err(error)
        }
    }
}

enum Submission {
    Run(workspace::model::Turn, workspace::Options),
    Queued(Work),
}

#[tauri::command(async)]
pub fn command_bar_decide(
    view: Webview,
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    state: State<'_, CommandBar>,
    id: String,
    answer: String,
) -> Result<(), String> {
    owner(&view)?;
    let mut bar = state.0.lock().map_err(crate::err)?;
    if !bar.can_decide(&id, Instant::now()) {
        return Err("현재 표시 중인 결정을 다시 확인해 주세요.".into());
    }
    let work = bar.work.as_ref().ok_or("실행 중인 대화가 없어요.")?;
    conversation::decide(&root, work, &id, answer)?;
    workspace::schedule_drain(&app, work.session_id.clone());
    bar.answering = false;
    bar.shown_decision = None;
    bar.mode = Mode::Hud;
    drop(bar);
    crate::speech_input::cancel_window(LABEL);
    window::present(&app, Mode::Hud);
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
    let mut bar = state.0.lock().map_err(crate::err)?;
    let work = bar
        .work
        .as_ref()
        .ok_or("중단할 티이 오버레이 작업이 없어요.")?;
    conversation::visible(&workspace::model::database(&root.0)?, &work.session_id)?;
    workspace::stop_work(root, work.session_id.clone())?;
    bar.next_work = None;
    Ok(())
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
pub fn command_bar_fit(view: Webview, app: AppHandle, height: f64) -> Result<(), String> {
    owner(&view)?;
    if !height.is_finite() {
        return Err("티이 오버레이 크기를 확인해 주세요.".into());
    }
    window::fit(&app, height);
    Ok(())
}

#[tauri::command(async)]
pub fn command_bar_drag(view: Webview, app: AppHandle) -> Result<(), String> {
    owner(&view)?;
    window::drag(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn command_bar_input(
    view: Webview,
    app: AppHandle,
    state: State<'_, CommandBar>,
    answer: bool,
) -> Result<(), String> {
    owner(&view)?;
    {
        let mut bar = state.0.lock().map_err(crate::err)?;
        if answer && bar.shown_decision.is_none() {
            return Err("응답할 카드가 없어요.".into());
        }
        bar.answering = answer;
    }
    window::input(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn command_bar_reset(
    view: Webview,
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    state: State<'_, CommandBar>,
) -> Result<(), String> {
    owner(&view)?;
    let mut bar = state.0.lock().map_err(crate::err)?;
    if bar.submitting {
        return Err("요청 준비가 끝나면 새 세션을 열 수 있어요.".into());
    }
    if let Some(session) = &bar.session_id {
        let _ = crate::workspace::cancel::stop_in(&root.0, session.clone());
        conversation::archive(&root, session)?;
    }
    *bar = Current {
        mode: Mode::Input,
        source: bar.source.take(),
        shortcut_error: bar.shortcut_error.take(),
        generation: bar.generation.wrapping_add(1),
        ..Default::default()
    };
    drop(bar);
    crate::speech_input::cancel_window(LABEL);
    window::input(&app);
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
