use super::{
    conversation::{self, Done},
    notify, owner, permission,
};
use crate::{
    agent_desktop::{Held, NotRun},
    language::Language,
    profile::ProfileRoot,
};
use serde::Serialize;
use serde_json::Value;
use std::{path::Path, sync::Mutex};
use tauri::{AppHandle, State, Webview};

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RunOffer {
    id: String,
    name: String,
    path: String,
    body: Option<String>,
    ran: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Pressed {
    id: String,
    org: String,
    session: String,
    held: Held,
}

struct Offered {
    pressed: Pressed,
    is_running: bool,
    shown: RunOffer,
}

impl Pressed {
    fn run(&self, root: &Path) -> Result<(), NotRun> {
        self.run_with(&|held| held.run(root, &self.org, &self.session))
    }

    fn run_with(&self, run: &dyn Fn(&Held) -> Result<(), NotRun>) -> Result<(), NotRun> {
        let done = run(&self.held);
        permission::observe_pressed(&self.session, &done);
        done
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Gone;

impl Gone {
    fn said(&self, language: Language) -> String {
        language
            .text(
                "This line was already handled or closed.",
                "이미 처리했거나 닫은 줄이에요.",
            )
            .into()
    }
}

#[derive(Default)]
pub(super) struct Offers(Option<Offered>);

impl Offers {
    pub(super) fn observe(&mut self, org: &str, session: &str, result: &Result<Value, String>) {
        let Some(held) = Held::by(result) else { return };
        let is_same_file = self.0.as_ref().is_some_and(|offered| {
            matches!(held, Held::File { .. })
                && offered.pressed.session == session
                && offered.shown.path == held.place()
                && !offered.shown.ran
        });
        if is_same_file {
            return;
        }
        let id = uuid::Uuid::new_v4().to_string();
        self.0 = Some(Offered {
            shown: RunOffer {
                id: id.clone(),
                name: held.name(),
                path: held.place(),
                body: held.body().map(str::to_owned),
                ran: false,
            },
            is_running: false,
            pressed: Pressed {
                id,
                org: org.into(),
                session: session.into(),
                held,
            },
        });
    }

    pub(super) fn shown(&self, session: Option<&str>) -> Option<RunOffer> {
        self.0
            .as_ref()
            .filter(|offered| Some(offered.pressed.session.as_str()) == session)
            .map(|offered| offered.shown.clone())
    }

    pub(super) fn clear(&mut self) {
        self.0 = None;
    }

    pub(super) fn answer(&mut self, id: &str, run: bool) -> Result<Option<Pressed>, Gone> {
        let offered = self
            .0
            .as_mut()
            .filter(|offered| offered.shown.id == id && !offered.shown.ran && !offered.is_running)
            .ok_or(Gone)?;
        if !run {
            self.0 = None;
            return Ok(None);
        }
        offered.is_running = true;
        Ok(Some(offered.pressed.clone()))
    }

    pub(super) fn settle(&mut self, id: &str, has_run: bool) {
        let Some(offered) = self.0.as_mut().filter(|offered| offered.shown.id == id) else {
            return;
        };
        if has_run {
            offered.shown.ran = true;
        } else {
            self.0 = None;
        }
    }
}

static OFFERS: Mutex<Offers> = Mutex::new(Offers(None));

pub(crate) fn observe(org: &str, session: &str, result: &Result<Value, String>) {
    if let Ok(mut offers) = OFFERS.lock() {
        offers.observe(org, session, result);
    }
}

pub(super) fn shown(session: Option<&str>) -> Option<RunOffer> {
    OFFERS.lock().ok()?.shown(session)
}

pub(super) fn clear() {
    if let Ok(mut offers) = OFFERS.lock() {
        offers.clear();
    }
}

#[tauri::command(async)]
pub fn command_bar_offer(
    view: Webview,
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    id: String,
    run: bool,
) -> Result<(), String> {
    owner(&view)?;
    let language = Language::read(&root.0);
    let answered = OFFERS.lock().map_err(crate::err)?.answer(&id, run);
    notify(&app);
    let Some(pressed) = answered.map_err(|gone| gone.said(language))? else {
        return Ok(());
    };
    let done = pressed.run(&root.0);
    OFFERS
        .lock()
        .map_err(crate::err)?
        .settle(&pressed.id, done.is_ok());
    notify(&app);
    done.map_err(|reason| not_run(&pressed.held, &reason, language))?;
    let name = pressed.held.name();
    let done = match pressed.held.body() {
        None => Done::Opened(&name),
        Some(body) => Done::Sent { to: &name, body },
    };
    conversation::note_done(&root, &pressed.session, &done)
}

fn not_run(held: &Held, reason: &NotRun, language: Language) -> String {
    let text = match (held, reason) {
        (Held::File { .. }, NotRun::Changed) => language.text(
            "The file changed in the meantime, so it was not opened. Ask again.",
            "묻는 사이 파일이 바뀌어서 열지 않았어요. 다시 요청해 주세요.",
        ),
        (Held::File { .. }, NotRun::Failed(_)) => {
            language.text("The file could not be opened.", "파일을 열지 못했어요.")
        }
        (Held::Message { .. }, NotRun::Changed) => language.text(
            "The text or its window changed, so nothing was sent. Ask again.",
            "그 사이 글이나 받는 창이 바뀌어서 보내지 않았어요. 다시 요청해 주세요.",
        ),
        (Held::Message { .. }, NotRun::Failed(_)) => language.text(
            "Could not confirm that it was sent. Check the window.",
            "보냈는지 확인하지 못했어요. 받는 창을 확인해 주세요.",
        ),
    };
    let reason = match reason {
        NotRun::Failed(snag) if matches!(held, Held::Message { .. }) => snag.said(language),
        _ => None,
    };
    match reason {
        Some(reason) => language.fill(
            "{text} {reason}",
            "{text} ({reason})",
            &[("text", &text), ("reason", &reason)],
        ),
        None => text.into(),
    }
}

#[cfg(test)]
#[path = "offer_tests.rs"]
mod tests;
