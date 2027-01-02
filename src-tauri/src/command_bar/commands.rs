use super::{
    apply_bar, change_bar, conversation, hide, midrun, offer, owner, permission, settings,
    shortcuts, window, BarStatus, Beside, CommandBar, Current, Mode, Settings, Shortcut, Work,
    LABEL,
};
use crate::{language::Language, profile::ProfileRoot, workspace};
use std::time::Instant;
use tauri::{AppHandle, Manager, State, Webview};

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
            bar.task.work().cloned(),
            bar.task.next().cloned(),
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
                detail = message;
            } else {
                invalidate = true;
            }
        }
    }

    Ok(apply_bar(&app, |bar| {
        if bar.task.work() == work.as_ref() && bar.generation == generation {
            let now = Instant::now();
            if invalidate {
                bar.task.forget();
                bar.session_id = None;
                bar.last_reply = None;
            }
            if bar.task.next() == next.as_ref() {
                match follow {
                    Some(conversation::Follow::Taken) => bar.task.drop_next(),
                    Some(conversation::Follow::Lost) => {
                        bar.task.lost_next(Language::read(&root.0).text("Could not confirm that your last request arrived. Check the result and send it again.", "방금 보낸 요청이 전달됐는지 확인하지 못했어요. 결과를 보고 다시 보내 주세요.").to_owned());
                    }
                    Some(conversation::Follow::Waiting) | None => {}
                }
            }
            if status.as_deref() == Some("done") {
                if let Some(reply) = detail.clone() {
                    bar.last_reply = Some(reply);
                }
            }
            let has_ended = status.as_deref().is_some_and(terminal);
            if has_ended && (bar.task.go_on_to_next() || bar.task.is_sending()) {
                status = Some("queued".into());
                detail = None;
            }
            bar.mode = mode.after(
                status.as_deref(),
                decision.is_some(),
                bar.task.failure().is_some(),
            );
            bar.observe_decision(decision.as_ref(), now);
        } else {
            decision = None;
            status = None;
            detail = None;
            progress = None;
        }
        let status = status.or_else(|| bar.task.failure().is_some().then(|| "error".to_owned()));
        let status_is_live = status.as_deref().is_some_and(|status| !terminal(status));
        let (language, language_pack) = crate::language::window_language(&root);
        BarStatus {
            mode: bar.mode,
            settings: preferences,
            shortcut_error: bar.shortcut_error.clone(),
            context: bar.source.clone(),
            session_id: bar.session_id.clone(),
            last_reply: bar.last_reply.clone(),
            answering: bar.is_answering(),
            queued: bar.task.next().is_some(),
            work: bar.task.work().cloned(),
            status,
            detail: bar.task.failure().map(str::to_owned).or(detail),
            can_decide: decision
                .as_ref()
                .is_some_and(|d| bar.can_decide(&d.id, Instant::now())),
            decision,
            progress: progress.filter(|_| status_is_live),
            glass: window::glass(),
            remembered: bar.task.opened_at_once().is_some(),
            beside: bar.beside.clone(),
            offer: offer::shown(bar.session_id.as_deref()),
            needs_accessibility: permission::shown(bar.session_id.as_deref()),
            language: language.code(),
            language_pack,
        }
    }))
}

fn terminal(status: &str) -> bool {
    matches!(status, "done" | "error")
}

fn can_submit(bar: &Current) -> bool {
    matches!(bar.mode, Mode::Input | Mode::Hud | Mode::Done | Mode::Error)
        && bar.task.takes_a_request()
        && !bar.is_answering()
}

#[tauri::command]
pub async fn command_bar_submit(
    view: Webview,
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    text: String,
    attach_context: bool,
) -> Result<Work, String> {
    owner(&view)?;
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err(Language::read(&root.0)
            .text(
                "An isolated profile can't run your personal AI.",
                "격리 프로필에서는 개인 AI를 실행할 수 없어요.",
            )
            .into());
    }
    if attach_context {
        super::windows::refresh(&app, &settings(&root)?);
    }
    let (source, session, previous) = change_bar(&app, |bar| {
        if !can_submit(bar) {
            return Err(Language::read(&root.0)
                .text(
                    "Your last request is still being handled. Send this again in a moment.",
                    "먼저 보낸 요청을 처리하고 있어요. 잠시 후 다시 보내 주세요.",
                )
                .to_owned());
        }
        bar.mode = Mode::Input;
        let previous = bar.task.send();
        offer::clear();
        permission::clear();
        bar.generation = bar.generation.wrapping_add(1);
        let source = bar.source.clone().filter(|_| attach_context);
        Ok((source, bar.session_id.clone(), previous))
    })?;
    crate::speech_input::cancel_window(LABEL);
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
                        return Err(Language::read(&root.0)
                            .text(
                                "Answer the waiting question first.",
                                "먼저 대기 중인 확인에 응답해 주세요.",
                            )
                            .to_owned());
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
                        permission::observe(&turn.id, &result);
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
                let result = crate::agent_desktop::run(&root.0, "", &turn.id, false, args);
                permission::observe(&turn.id, &result);
                result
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
            change_bar(&app, |bar| bar.task.queued(next.clone()));
            workspace::schedule_drain(&app, next.session_id.clone());
            Ok(next)
        }
        Ok(Submission::Beside(running, opened)) => {
            change_bar(&app, |bar| {
                bar.task.sent();
                if opened.is_some() {
                    bar.beside = opened;
                }
            });
            Ok(running)
        }
        Ok(Submission::Answered(running)) => {
            change_bar(&app, |bar| {
                bar.task.sent();
                bar.card = None;
            });
            workspace::schedule_drain(&app, running.session_id.clone());
            Ok(running)
        }
        Ok(Submission::Opened(turn)) => {
            let work = Work::of(&turn);
            change_bar(&app, |bar| {
                bar.session_id = Some(turn.id);
                bar.task.opened(work.clone(), turn.text);
                bar.mode = bar.mode.or_rest(Mode::Done);
            });
            Ok(work)
        }
        Ok(Submission::Run(turn, options)) => {
            let work = Work::of(&turn);
            change_bar(&app, |bar| {
                bar.session_id = Some(turn.id.clone());
                bar.task.show(work.clone());
            });
            let started = workspace::workspace_run(app.clone(), root, turn, *options).await;
            change_bar(&app, |bar| match started {
                Ok(_) => bar.task.sent(),
                Err(error) => {
                    bar.task.not_started(error);
                    bar.mode = bar.mode.or_rest(Mode::Error);
                }
            });
            Ok(work)
        }
        Err(error) => {
            change_bar(&app, |bar| bar.task.sent());
            Err(error)
        }
    }
}

impl Work {
    fn of(turn: &workspace::model::Turn) -> Self {
        Self {
            session_id: turn.id.clone(),
            request: turn.request.clone(),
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
    id: String,
    answer: String,
) -> Result<(), String> {
    owner(&view)?;
    change_bar(&app, |bar| {
        if !bar.can_decide(&id, Instant::now()) {
            return Err(Language::read(&root.0)
                .text(
                    "This question has changed. Look at it again.",
                    "현재 표시 중인 결정을 다시 확인해 주세요.",
                )
                .to_owned());
        }
        let work = bar.task.work().ok_or(
            Language::read(&root.0).text("No chat is running.", "실행 중인 대화가 없어요."),
        )?;
        conversation::decide(&root, work, &id, answer)?;
        workspace::schedule_drain(&app, work.session_id.clone());
        bar.card = None;
        bar.mode = bar.mode.or_rest(Mode::Hud);
        Ok(())
    })
}

#[tauri::command(async)]
pub fn command_bar_stop(
    view: Webview,
    root: State<'_, ProfileRoot>,
    state: State<'_, CommandBar>,
) -> Result<(), String> {
    owner(&view)?;
    let mut bar = state.0.lock().map_err(crate::err)?;
    let work = bar.task.work().ok_or_else(|| {
        Language::read(&root.0)
            .text("Nothing is running.", "중단할 작업이 없어요.")
            .to_owned()
    })?;
    conversation::visible(&workspace::model::database(&root.0)?, &work.session_id)?;
    workspace::stop_work(root, work.session_id.clone())?;
    bar.task.drop_next();
    Ok(())
}

#[tauri::command(async)]
pub fn command_bar_dismiss(view: Webview, app: AppHandle) -> Result<(), String> {
    owner(&view)?;
    apply_bar(&app, |bar| {
        if matches!(bar.mode, Mode::Done | Mode::Error) {
            bar.task.forget();
        }
    });
    hide(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn command_bar_clear(
    view: Webview,
    app: AppHandle,
    root: State<'_, ProfileRoot>,
) -> Result<(), String> {
    owner(&view)?;
    change_bar(&app, |bar| {
        let mut live = !bar.task.takes_a_request();
        if let Some(work) = bar.task.work().filter(|_| !live) {
            let db = workspace::model::database(&root.0)?;
            live = conversation::visible(&db, &work.session_id).is_ok()
                && !terminal(&conversation::run_state(&db, work)?.0);
        }
        if live {
            return Err(Language::read(&root.0)
                .text(
                    "Stop the running work before clearing it.",
                    "진행 중인 작업은 중단한 뒤에 지울 수 있어요.",
                )
                .to_owned());
        }
        if let Some(text) = bar.task.opened_at_once() {
            shortcuts::forget(&workspace::model::database(&root.0)?, Some(text))?;
        }
        offer::clear();
        permission::clear();
        bar.clear();
        Ok(())
    })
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
        let root = app.state::<ProfileRoot>();
        return Err(Language::read(&root.0)
            .text(
                "Check the Tii Overlay size.",
                "티이 오버레이 크기를 확인해 주세요.",
            )
            .into());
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
pub fn command_bar_input(view: Webview, app: AppHandle, answer: bool) -> Result<(), String> {
    owner(&view)?;
    let language = Language::read(&app.state::<ProfileRoot>().0);
    apply_bar(&app, |bar| {
        if answer && bar.card.is_none() {
            return Err(language.text("There's no card to answer.", "응답할 카드가 없어요."));
        }
        bar.answer(answer);
        Ok(())
    })?;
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
) -> Result<(), String> {
    owner(&view)?;
    change_bar(&app, |bar| {
        if bar.task.is_sending() {
            return Err(Language::read(&root.0)
                .text(
                    "A new session can start once this request is ready.",
                    "요청 준비가 끝나면 새 세션을 열 수 있어요.",
                )
                .to_owned());
        }
        if let Some(session) = &bar.session_id {
            let _ = crate::workspace::cancel::stop_in(&root.0, session.clone());
            conversation::archive(&root, session)?;
        }
        offer::clear();
        permission::clear();
        *bar = Current {
            mode: Mode::Input,
            source: bar.source.take(),
            shortcut_error: bar.shortcut_error.take(),
            generation: bar.generation.wrapping_add(1),
            ..Default::default()
        };
        Ok(())
    })?;
    crate::speech_input::cancel_window(LABEL);
    window::input(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn command_bar_set(
    view: Webview,
    root: State<'_, ProfileRoot>,
    enabled: bool,
    shortcut: Shortcut,
    attach_frontmost_window: bool,
) -> Result<Settings, String> {
    owner(&view)?;
    super::manage::change(
        &root,
        super::Change {
            enabled: Some(enabled),
            shortcut: Some(shortcut),
            attach_frontmost_window: Some(attach_frontmost_window),
            ..Default::default()
        },
    )?;
    super::manage::applied(&root);
    settings(&root)
}

#[cfg(test)]
#[path = "commands_tests.rs"]
mod tests;
