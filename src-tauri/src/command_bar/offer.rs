use super::{conversation, notify, owner};
use crate::{profile::ProfileRoot, workspace::model};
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
    ran: bool,
}

type Stamp = (u64, SystemTime);

struct Offered {
    session: String,
    path: PathBuf,
    stamp: Option<Stamp>,
    shown: RunOffer,
}

#[derive(Default)]
pub(super) struct Offers(Option<Offered>);

fn stamp(path: &Path) -> Option<Stamp> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.len(), meta.modified().ok()?))
}

impl Offers {
    pub(super) fn observe(&mut self, session: &str, result: &Result<Value, String>) {
        let Some(path) = result.as_ref().ok().and_then(|r| r["waiting"].as_str()) else {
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
            stamp: stamp(&file),
            path: file,
            shown: RunOffer {
                id: uuid::Uuid::new_v4().to_string(),
                name,
                path: path.into(),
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
    ) -> Result<Option<(String, String)>, String> {
        let offered = self
            .0
            .as_mut()
            .filter(|offered| offered.shown.id == id && !offered.shown.ran)
            .ok_or("현재 표시 중인 파일이 아니에요.")?;
        if !run {
            self.0 = None;
            return Ok(None);
        }
        if offered.stamp.is_none() || stamp(&offered.path) != offered.stamp {
            self.0 = None;
            return Err("묻는 사이 파일이 바뀌어서 열지 않았어요. 다시 요청해 주세요.".into());
        }
        launch(&offered.path)?;
        offered.shown.ran = true;
        Ok(Some((offered.session.clone(), offered.shown.name.clone())))
    }
}

static OFFERS: Mutex<Offers> = Mutex::new(Offers(None));

pub(crate) fn observe(session: &str, result: &Result<Value, String>) {
    if let Ok(mut offers) = OFFERS.lock() {
        offers.observe(session, result);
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
    let ran =
        OFFERS
            .lock()
            .map_err(crate::err)?
            .answer(&id, run, &crate::agent_desktop::run_offered);
    notify(&app);
    if let Some((session, name)) = ran? {
        conversation::note_opened(&model::database(&root.0)?, &session, &name)?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "offer_tests.rs"]
mod tests;
