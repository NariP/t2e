use super::{backup, barrier, open, version, LATEST};
use rusqlite::{Connection, OpenFlags};
use std::{
    fmt,
    path::{Path, PathBuf},
    time::SystemTime,
};

const CLOSE: &str = "닫기";
const RESTORE: &str = "백업으로 되돌리기";

#[derive(Debug)]
pub struct Unavailable(pub String);

impl fmt::Display for Unavailable {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(&self.0)
    }
}

impl std::error::Error for Unavailable {}

pub struct StartFailure {
    pub message: String,
    pub backup: Option<PathBuf>,
}

fn saved_at(path: &Path) -> Option<(SystemTime, PathBuf)> {
    Some((path.metadata().ok()?.modified().ok()?, path.to_owned()))
}

fn newest_backup(root: &Path) -> Option<(SystemTime, PathBuf)> {
    backup::list(root)
        .into_iter()
        .filter(|path| peek(path).is_some_and(|found| found <= LATEST))
        .filter_map(|path| saved_at(&path))
        .max()
}

fn peek(path: &Path) -> Option<i64> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    version(&db).ok()
}

pub fn explain(root: &Path, error: &std::io::Error) -> StartFailure {
    let is_workspace = error
        .get_ref()
        .is_some_and(|inner| inner.is::<Unavailable>());
    let reason = error.to_string();
    if is_workspace && reason.contains(barrier::BUSY) {
        return StartFailure {
            message: "진행 중인 백그라운드 작업이 있어요. 작업이 끝난 뒤 다시 열어 주세요.".into(),
            backup: None,
        };
    }
    let is_newer =
        is_workspace && peek(&root.join("workspace.sqlite3")).is_some_and(|found| found > LATEST);
    let mut message = if is_newer {
        "더 새 버전의 t2e가 저장한 기록이에요. 앱을 업데이트한 뒤 다시 열어 주세요.".to_owned()
    } else {
        format!("저장된 기록을 열지 못했어요. 이유: {reason}")
    };
    let can_restore = is_workspace && !open::was_opened(root);
    let found = can_restore.then(|| newest_backup(root)).flatten();
    if let Some((at, path)) = &found {
        let at = chrono::DateTime::<chrono::Local>::from(*at).format("%Y년 %-m월 %-d일 %H:%M");
        message.push_str(&format!(
            "\n\n{at}에 만든 백업으로 되돌릴 수 있어요. 그 뒤의 대화와 기록은 보이지 않게 되고, 지금 파일은 백업 폴더에 남겨 둬요.\n백업 위치: {}",
            path.display()
        ));
    }
    StartFailure {
        message,
        backup: found.map(|(_, path)| path),
    }
}

pub fn show(root: &Path, error: &std::io::Error) {
    let failure = explain(root, error);
    let notice = |message: &str| {
        rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Warning)
            .set_title("t2e를 열 수 없어요")
            .set_description(message)
    };
    let close = || rfd::MessageButtons::OkCustom(CLOSE.into());
    let Some(saved) = failure.backup else {
        notice(&failure.message).set_buttons(close()).show();
        return;
    };
    let answer = notice(&failure.message)
        .set_buttons(rfd::MessageButtons::OkCancelCustom(
            CLOSE.into(),
            RESTORE.into(),
        ))
        .show();
    if answer != rfd::MessageDialogResult::Custom(RESTORE.into()) {
        return;
    }
    let result = match open::restore(root, &saved) {
        Ok(()) => "백업으로 되돌렸어요. t2e를 다시 열어 주세요.".to_owned(),
        Err(reason) => format!("되돌리지 못했어요. 지금 파일은 그대로예요. 이유: {reason}"),
    };
    notice(&result).set_buttons(close()).show();
}
