use super::{
    conversation::{self, Done},
    notify, owner,
};
use crate::{agent_desktop::Unsent, profile::ProfileRoot};
use serde::Serialize;
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};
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

type Stamp = (u64, SystemTime);

enum Kept {
    File { path: PathBuf, stamp: Option<Stamp> },
    Message { org: String, is_sending: bool },
}

struct Offered {
    session: String,
    kept: Kept,
    shown: RunOffer,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Answered {
    Closed,
    Opened { session: String, name: String },
    Send(Outgoing),
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Refused {
    Gone,
    Changed,
    Failed(String),
}

impl Refused {
    fn said(self, language: &str) -> String {
        let (ko, en) = match self {
            Self::Gone => (
                "이미 처리했거나 닫은 줄이에요.",
                "This line was already handled or closed.",
            ),
            Self::Changed => (
                "묻는 사이 파일이 바뀌어서 열지 않았어요. 다시 요청해 주세요.",
                "The file changed in the meantime, so it was not opened. Ask again.",
            ),
            Self::Failed(reason) if language == "ko" => return reason,
            Self::Failed(_) => ("", "The file could not be opened."),
        };
        if language == "ko" { ko } else { en }.into()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Outgoing {
    id: String,
    org: String,
    session: String,
    to: String,
    body: String,
}

#[derive(Default)]
pub(super) struct Offers(Option<Offered>);

fn stamp(path: &Path) -> Option<Stamp> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.len(), meta.modified().ok()?))
}

impl Offers {
    fn message(&mut self, org: &str, session: &str, message: &Value) {
        let text = |key: &str| message[key].as_str().unwrap_or_default().to_owned();
        self.0 = Some(Offered {
            session: session.into(),
            kept: Kept::Message {
                org: org.into(),
                is_sending: false,
            },
            shown: RunOffer {
                id: uuid::Uuid::new_v4().to_string(),
                name: text("to"),
                path: text("app"),
                body: Some(text("body")),
                ran: false,
            },
        });
    }

    pub(super) fn observe(&mut self, org: &str, session: &str, result: &Result<Value, String>) {
        let Ok(result) = result else { return };
        if result["waitingMessage"].is_object() {
            return self.message(org, session, &result["waitingMessage"]);
        }
        let Some(path) = result["waiting"].as_str() else {
            return;
        };
        let is_same = self.0.as_ref().is_some_and(|offered| {
            offered.session == session && offered.shown.path == path && !offered.shown.ran
        });
        if is_same {
            return;
        }
        let file = PathBuf::from(path);
        let name = file
            .file_name()
            .map_or_else(|| path.into(), |name| name.to_string_lossy().into_owned());
        self.0 = Some(Offered {
            session: session.into(),
            kept: Kept::File {
                stamp: stamp(&file),
                path: file,
            },
            shown: RunOffer {
                id: uuid::Uuid::new_v4().to_string(),
                name,
                path: path.into(),
                body: None,
                ran: false,
            },
        });
    }

    pub(super) fn shown(&self, session: Option<&str>) -> Option<RunOffer> {
        self.0
            .as_ref()
            .filter(|offered| Some(offered.session.as_str()) == session)
            .map(|offered| offered.shown.clone())
    }

    pub(super) fn clear(&mut self) {
        self.0 = None;
    }

    pub(super) fn answer(
        &mut self,
        id: &str,
        run: bool,
        launch: &dyn Fn(&Path) -> Result<(), String>,
    ) -> Result<Answered, Refused> {
        let offered = self
            .0
            .as_mut()
            .filter(|offered| offered.shown.id == id && !offered.shown.ran)
            .ok_or(Refused::Gone)?;
        if !run {
            self.0 = None;
            return Ok(Answered::Closed);
        }
        let (path, kept) = match &mut offered.kept {
            Kept::File { path, stamp } => (path, stamp),
            Kept::Message { org, is_sending } => {
                if std::mem::replace(is_sending, true) {
                    return Err(Refused::Gone);
                }
                return Ok(Answered::Send(Outgoing {
                    id: id.into(),
                    org: org.clone(),
                    session: offered.session.clone(),
                    to: offered.shown.name.clone(),
                    body: offered.shown.body.clone().unwrap_or_default(),
                }));
            }
        };
        if kept.is_none() || stamp(path) != *kept {
            self.0 = None;
            return Err(Refused::Changed);
        }
        launch(path).map_err(Refused::Failed)?;
        offered.shown.ran = true;
        Ok(Answered::Opened {
            session: offered.session.clone(),
            name: offered.shown.name.clone(),
        })
    }

    pub(super) fn sent(&mut self, id: &str, is_sent: bool) {
        let Some(offered) = self.0.as_mut().filter(|offered| offered.shown.id == id) else {
            return;
        };
        if is_sent {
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
    let answered =
        OFFERS
            .lock()
            .map_err(crate::err)?
            .answer(&id, run, &crate::agent_desktop::run_offered);
    notify(&app);
    let language = crate::upgrade_notice::language(&root.0);
    match answered.map_err(|refused| refused.said(language))? {
        Answered::Closed => Ok(()),
        Answered::Opened { session, name } => {
            conversation::note_done(&root, &session, &Done::Opened(&name))
        }
        Answered::Send(message) => {
            let sent = crate::agent_desktop::send_held(
                &root.0,
                &message.org,
                &message.session,
                &message.body,
            );
            OFFERS
                .lock()
                .map_err(crate::err)?
                .sent(&message.id, sent.is_ok());
            notify(&app);
            sent.map_err(|unsent| not_sent(&unsent, language))?;
            let (to, body) = (&message.to, &message.body);
            conversation::note_done(&root, &message.session, &Done::Sent { to, body })
        }
    }
}

fn not_sent(unsent: &Unsent, language: &str) -> String {
    let (ko, en) = match unsent {
        Unsent::Changed => (
            "그 사이 글이나 받는 창이 바뀌어서 보내지 않았어요. 다시 요청해 주세요.",
            "The text or its window changed, so nothing was sent. Ask again.",
        ),
        Unsent::Failed(_) => (
            "보냈는지 확인하지 못했어요. 받는 창을 확인해 주세요.",
            "Could not confirm that it was sent. Check the window.",
        ),
    };
    let text = if language == "ko" { ko } else { en };
    match unsent {
        Unsent::Failed(reason) if !reason.is_empty() => format!("{text} ({reason})"),
        _ => text.into(),
    }
}

#[cfg(test)]
#[path = "offer_tests.rs"]
mod tests;
