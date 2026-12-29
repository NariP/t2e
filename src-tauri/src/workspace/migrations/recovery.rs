use super::{backup, barrier, open, version, Language, LATEST};
use rusqlite::OpenFlags;
use std::{
    fmt,
    path::{Path, PathBuf},
    time::SystemTime,
};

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
        .filter(|path| {
            peek(path).is_some_and(|found| {
                found <= LATEST
                    && (found < super::media_split::VERSION
                        || crate::storage::media_database::backup_path(path)
                            .is_ok_and(|media| media.is_file()))
            })
        })
        .filter_map(|path| saved_at(&path))
        .max()
}

fn peek(path: &Path) -> Option<i64> {
    let db = crate::sqlite::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    version(&db).ok()
}

pub fn explain(root: &Path, error: &std::io::Error) -> StartFailure {
    explain_in(root, error, Language::read(root))
}

fn explain_in(root: &Path, error: &std::io::Error, language: Language) -> StartFailure {
    let is_workspace = error
        .get_ref()
        .is_some_and(|inner| inner.is::<Unavailable>());
    let reason = error.to_string();
    let is_busy =
        reason == barrier::busy(Language::English) || reason == barrier::busy(Language::Korean);
    if is_workspace && is_busy {
        return StartFailure {
            message: language
                .text(
                    "Background work is still running. Open the app again when it finishes.",
                    "진행 중인 백그라운드 작업이 있어요. 작업이 끝난 뒤 다시 열어 주세요.",
                )
                .into(),
            backup: None,
        };
    }
    let is_newer =
        is_workspace && peek(&root.join("workspace.sqlite3")).is_some_and(|found| found > LATEST);
    let mut message = if is_newer {
        language.text(
            "These records were saved by a newer version of t2e. Update the app and open it again.",
            "더 새 버전의 t2e가 저장한 기록이에요. 앱을 업데이트한 뒤 다시 열어 주세요.",
        ).to_owned()
    } else {
        let label = language.text(
            "Could not open the saved records. Reason:",
            "저장된 기록을 열지 못했어요. 이유:",
        );
        format!("{label} {reason}")
    };
    let can_restore = is_workspace && !open::was_opened(root);
    let found = can_restore.then(|| newest_backup(root)).flatten();
    if let Some((at, path)) = &found {
        let at = chrono::DateTime::<chrono::Utc>::from(*at)
            .with_timezone(&crate::clock::user_zone(root))
            .format(
                language
                    .base()
                    .text("%Y-%m-%d %H:%M", "%Y년 %-m월 %-d일 %H:%M"),
            );
        let instruction = match language {
            Language::English | Language::Pack(_) => format!(
                "\n\nYou can restore the backup created at {at}. Conversations and records saved after that time will no longer appear. The current file will be kept in the backup folder.\nBackup location: {}",
                path.display()
            ),
            Language::Korean => format!(
                "\n\n{at}에 만든 백업으로 되돌릴 수 있어요. 그 뒤의 대화와 기록은 보이지 않게 되고, 지금 파일은 백업 폴더에 남겨 둬요.\n백업 위치: {}",
                path.display()
            ),
        };
        message.push_str(&instruction);
    }
    StartFailure {
        message,
        backup: found.map(|(_, path)| path),
    }
}

pub fn show(root: &Path, error: &std::io::Error) {
    let language = Language::read(root);
    let failure = explain_in(root, error, language);
    let close = language.text("Close", "닫기");
    let restore = language.text("Restore from Backup", "백업으로 되돌리기");
    let notice = |message: &str| {
        rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Warning)
            .set_title(language.text("Could not open t2e", "t2e를 열 수 없어요"))
            .set_description(message)
    };
    let Some(saved) = failure.backup else {
        notice(&failure.message)
            .set_buttons(rfd::MessageButtons::OkCustom(close.into()))
            .show();
        return;
    };
    let answer = notice(&failure.message)
        .set_buttons(rfd::MessageButtons::OkCancelCustom(
            close.into(),
            restore.into(),
        ))
        .show();
    if answer != rfd::MessageDialogResult::Custom(restore.into()) {
        return;
    }
    let result = match open::restore(root, &saved) {
        Ok(()) => language
            .text(
                "The backup was restored. Open t2e again.",
                "백업으로 되돌렸어요. t2e를 다시 열어 주세요.",
            )
            .to_owned(),
        Err(reason) => {
            let label = language.text(
                "Could not restore the backup. The current file was kept. Reason:",
                "되돌리지 못했어요. 지금 파일은 그대로예요. 이유:",
            );
            format!("{label} {reason}")
        }
    };
    notice(&result)
        .set_buttons(rfd::MessageButtons::OkCustom(close.into()))
        .show();
}
