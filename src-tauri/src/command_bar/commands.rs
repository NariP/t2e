use super::{
    conversation, hide, in_language, midrun, notify, offer, owner, settings, shortcuts,
    update_window, window, BarStatus, Beside, CommandBar, Current, Mode, Settings, Shortcut, Work,
    LABEL,
};
use crate::{profile::ProfileRoot, workspace};
use std::time::Instant;
use tauri::{AppHandle, State, Webview};

#[tauri::command(async)]
pub fn command_bar_state(
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    state: State<'_, CommandBar>,
    replies: State<'_, crate::renderer::replies::Replies>,
) -> Result<BarStatus, String> {
    let preferences = settings(&root)?;
    let (work, next, mode, generation) = {
        let bar = state.0.lock().map_err(crate::err)?;
        (
            bar.work.clone(),
            bar.next_work.clone(),
            bar.mode,
            bar.generation,
        )
    };
    let follow = next
        .as_ref()
        .map(|next| conversation::follow(&workspace::model::database(&root.0)?, next))
        .transpose()?;
    let mut status = None;
    let mut detail = None;
    let mut decision = None;
    let mut progress = None;
    let mut invalidate = false;
    if mode != Mode::Hidden {
        if let Some(work) = &work {
            let db = workspace::model::database(&root.0)?;
            if conversation::visible(&db, &work.session_id).is_ok() {
                let (run, message) = conversation::run_state(&db, work)?;
                if !terminal(&run) {
                    decision = conversation::pending(&db, work)?;
                    let session = std::slice::from_ref(&work.session_id);
                    progress = crate::renderer::replies::progress(&db, &replies, session)?
                        .remove(&work.session_id);
                }
                if terminal(&run) {
                    shortcuts::settle(
                        &db,
                        &work.session_id,
                        &work.request,
                        run == "done",
                        crate::clock::now(),
                    )?;
                }
                status = Some(run);
                detail = message.map(|text| conversation::explained(&root, text));
            } else {
                invalidate = true;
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
        if bar.next_work == next {
            match follow {
                Some(conversation::Follow::Taken) => bar.next_work = None,
                Some(conversation::Follow::Lost) => {
                    bar.next_work = None;
                    bar.error = Some(in_language(&root, "방금 보낸 요청이 전달됐는지 확인하지 못했어요. 결과를 보고 다시 보내 주세요.", "Could not confirm that your last request arrived. Check the result and send it again."));
                }
                Some(conversation::Follow::Waiting) | None => {}
            }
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
        bar.mode = mode.after(status.as_deref(), decision.is_some(), bar.error.is_some());
        bar.observe_decision(decision.as_ref(), now);
    } else {
        decision = None;
        status = None;
        detail = None;
        progress = None;
    }
    let status = status.or_else(|| bar.error.is_some().then(|| "error".to_owned()));
    let status_is_live = status.as_deref().is_some_and(|status| !terminal(status));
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
        progress: progress.filter(|_| status_is_live),
        glass: window::glass(),
        remembered: bar.opened_at_once.is_some(),
        beside: bar.beside.clone(),
        offer: offer::shown(bar.session_id.as_deref()),
        language: crate::upgrade_notice::language(&root.0),
    };
    let mode = bar.mode;
    drop(bar);
    update_window(&app, old, mode);
    Ok(result)
}

fn terminal(status: &str) -> bool {
    matches!(status, "done" | "error")
}

pub(super) fn can_submit(bar: &Current) -> bool {
    matches!(bar.mode, Mode::Input | Mode::Hud | Mode::Done | Mode::Error)
        && !bar.submitting
        && bar.next_work.is_none()
        && !bar.answering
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
    if attach_context {
        super::windows::refresh(&app, &settings(&root)?);
    }
    let (source, session, previous, reopened) = {
        let mut bar = state.0.lock().map_err(crate::err)?;
        if !can_submit(&bar) {
            return Err(in_language(
                &root,
                "먼저 보낸 요청을 처리하고 있어요. 잠시 후 다시 보내 주세요.",
                "Your last request is still being handled. Send this again in a moment.",
            ));
        }
        let reopened = bar.mode != Mode::Input;
        bar.mode = Mode::Input;
        bar.submitting = true;
        bar.opened_at_once = None;
        offer::clear();
        bar.error = None;
        bar.generation = bar.generation.wrapping_add(1);
        let source = if attach_context {
            bar.source.clone()
        } else {
            None
        };
        (source, bar.session_id.clone(), bar.work.clone(), reopened)
    };
    crate::speech_input::cancel_window(LABEL);
    if reopened {
        window::present(&app, Mode::Input);
    }
    notify(&app);
    let path = root.0.clone();
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        let root = ProfileRoot(path);
        let (turn, mut options) = conversation::prepare(&root, session.as_deref(), &text)?;
        let remember = settings(&root)?.remember;
        if let Some(previous) = previous {
            let db = workspace::model::database(&root.0)?;
            let (status, _) = conversation::run_state(&db, &previous)?;
            if !terminal(&status) {
                if let Some(card) = conversation::pending(&db, &previous)? {
                    if card.kind != "question" {
                        return Err(in_language(
                            &root,
                            "먼저 대기 중인 확인에 응답해 주세요.",
                            "Answer the waiting question first.",
                        ));
                    }
                    conversation::decide(&root, &previous, &card.id, turn.text)?;
                    return Ok(Submission::Answered(previous));
                }
                options.untrusted_context = source;
                options.found_files = super::prefetch::found(&text);
                let beside = format!("{}-beside", turn.id);
                let opened = midrun::open_beside(
                    &root,
                    &turn,
                    &options.found_files,
                    remember,
                    crate::clock::now(),
                    &|prompt| midrun::ask(&root.0, &options, prompt),
                    &|args| {
                        let mut args = args.clone();
                        if args["action"] != "launch" {
                            args["pickedBy"] = "purpose".into();
                        }
                        let result = crate::agent_desktop::run_for(
                            &root.0,
                            "",
                            &beside,
                            false,
                            &args,
                            Some(std::slice::from_ref(&turn.text)),
                        );
                        offer::observe("", &turn.id, &result);
                        result
                    },
                )?;
                if let Some(aside) = opened {
                    let id = turn.request;
                    let opened = match aside {
                        midrun::Aside::Opened(name) => Some(Beside { id, name }),
                        midrun::Aside::Waiting => None,
                    };
                    return Ok(Submission::Beside(previous, opened));
                }
                shortcuts::spoil(&turn.id);
                let (session, sent) = (turn.id.clone(), turn.text.clone());
                super::hold(
                    &session,
                    &sent,
                    options.untrusted_context.clone(),
                    options.found_files.clone(),
                );
                let queued = conversation::queue(&root, turn, options);
                if queued.is_err() {
                    super::release(&session, &sent);
                }
                return queued.map(Submission::Queued);
            }
            shortcuts::settle(
                &db,
                &previous.session_id,
                &previous.request,
                status == "done",
                crate::clock::now(),
            )?;
        }
        if remember {
            let open = |args: &serde_json::Value| {
                crate::agent_desktop::run(&root.0, "", &turn.id, false, args)
            };
            if conversation::replay(&root, &turn, &options, crate::clock::now(), &open)? {
                return Ok(Submission::Opened(turn));
            }
            shortcuts::begin(&turn.id, &turn.request, &turn.text);
        }
        options.untrusted_context = source;
        options.found_files = super::prefetch::found(&text);
        Ok(Submission::Run(turn, Box::new(options)))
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
        Ok(Submission::Beside(running, opened)) => {
            let mut bar = state.0.lock().map_err(crate::err)?;
            bar.submitting = false;
            if opened.is_some() {
                bar.beside = opened;
            }
            drop(bar);
            notify(&app);
            Ok(running)
        }
        Ok(Submission::Answered(running)) => {
            let mut bar = state.0.lock().map_err(crate::err)?;
            bar.submitting = false;
            bar.shown_decision = None;
            drop(bar);
            workspace::schedule_drain(&app, running.session_id.clone());
            notify(&app);
            Ok(running)
        }
        Ok(Submission::Opened(turn)) => {
            let work = Work {
                session_id: turn.id.clone(),
                request: turn.request,
            };
            let mut bar = state.0.lock().map_err(crate::err)?;
            bar.session_id = Some(turn.id);
            bar.work = Some(work.clone());
            bar.opened_at_once = Some(turn.text);
            bar.submitting = false;
            bar.mode = bar.mode.or_rest(Mode::Done);
            let mode = bar.mode;
            drop(bar);
            window::present(&app, mode);
            notify(&app);
            Ok(work)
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
            }
            notify(&app);
            let started = workspace::workspace_run(app.clone(), root, turn, *options).await;
            let mut bar = state.0.lock().map_err(crate::err)?;
            bar.submitting = false;
            if let Err(error) = started {
                bar.error = Some(error);
                bar.work = None;
                bar.mode = bar.mode.or_rest(Mode::Error);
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
            let mode = bar.mode;
            drop(bar);
            window::present(&app, mode);
            notify(&app);
            Err(error)
        }
    }
}

enum Submission {
    Run(workspace::model::Turn, Box<workspace::Options>),
    Opened(workspace::model::Turn),
    Beside(Work, Option<Beside>),
    Answered(Work),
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
        return Err(in_language(
            &root,
            "현재 표시 중인 결정을 다시 확인해 주세요.",
            "This question has changed. Look at it again.",
        ));
    }
    let work = bar.work.as_ref().ok_or("실행 중인 대화가 없어요.")?;
    conversation::decide(&root, work, &id, answer)?;
    workspace::schedule_drain(&app, work.session_id.clone());
    bar.answering = false;
    bar.shown_decision = None;
    bar.mode = bar.mode.or_rest(Mode::Hud);
    let mode = bar.mode;
    drop(bar);
    window::present(&app, mode);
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
        .ok_or_else(|| in_language(&root, "중단할 작업이 없어요.", "Nothing is running."))?;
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
        }
    }
    hide(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn command_bar_clear(
    view: Webview,
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    state: State<'_, CommandBar>,
) -> Result<(), String> {
    owner(&view)?;
    let mut bar = state.0.lock().map_err(crate::err)?;
    let mut live = bar.submitting || bar.next_work.is_some();
    if let Some(work) = bar.work.as_ref().filter(|_| !live) {
        let db = workspace::model::database(&root.0)?;
        live = conversation::visible(&db, &work.session_id).is_ok()
            && !terminal(&conversation::run_state(&db, work)?.0);
    }
    if live {
        return Err(in_language(
            &root,
            "진행 중인 작업은 중단한 뒤에 지울 수 있어요.",
            "Stop the running work before clearing it.",
        ));
    }
    if let Some(text) = bar.opened_at_once.take() {
        shortcuts::forget(&workspace::model::database(&root.0)?, Some(&text))?;
    }
    let old = bar.mode;
    offer::clear();
    bar.clear();
    let mode = bar.mode;
    drop(bar);
    update_window(&app, old, mode);
    notify(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn command_bar_fit(
    view: Webview,
    app: AppHandle,
    height: f64,
    card: Option<window::Surface>,
    menu: Option<window::Surface>,
) -> Result<(), String> {
    owner(&view)?;
    if !height.is_finite() {
        return Err("티이 오버레이 크기를 확인해 주세요.".into());
    }
    window::fit(&app, height, window::surface(card), window::surface(menu));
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
pub fn command_bar_draft(
    view: Webview,
    state: State<'_, CommandBar>,
    active: bool,
) -> Result<(), String> {
    owner(&view)?;
    state.0.lock().map_err(crate::err)?.drafting = active;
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
        return Err(in_language(
            &root,
            "요청 준비가 끝나면 새 세션을 열 수 있어요.",
            "A new session can start once this request is ready.",
        ));
    }
    if let Some(session) = &bar.session_id {
        let _ = crate::workspace::cancel::stop_in(&root.0, session.clone());
        conversation::archive(&root, session)?;
    }
    offer::clear();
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
    let _ = app;
    super::manage::applied(&root);
    Ok(settings)
}
