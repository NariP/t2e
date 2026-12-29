use super::{error, Draft, Env, Kind, Origin, Result};
use crate::language::Language;
use crate::workspace::model::{self, Mutation};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;

const MOST: usize = 50;

pub(super) const ARCHIVE: Kind = Kind {
    name: "session.archive",
    prepare: |root, db, origin, args| draft(Action::Archive, root, db, origin, args),
    check: |env, db, origin, payload| check(Action::Archive, env, db, origin, payload),
    commit: |env, db, payload| commit(Action::Archive, env, db, payload),
};
pub(super) const RESTORE: Kind = Kind {
    name: "session.restore",
    prepare: |root, db, origin, args| draft(Action::Restore, root, db, origin, args),
    check: |env, db, origin, payload| check(Action::Restore, env, db, origin, payload),
    commit: |env, db, payload| commit(Action::Restore, env, db, payload),
};
pub(super) const DELETE: Kind = Kind {
    name: "session.delete",
    prepare: |root, db, origin, args| draft(Action::Delete, root, db, origin, args),
    check: |env, db, origin, payload| check(Action::Delete, env, db, origin, payload),
    commit: |env, db, payload| commit(Action::Delete, env, db, payload),
};

#[derive(Clone, Copy, PartialEq)]
enum Action {
    Archive,
    Restore,
    Delete,
}

impl Action {
    fn code(self) -> &'static str {
        match self {
            Action::Archive => "archive",
            Action::Restore => "restore",
            Action::Delete => "delete",
        }
    }
    fn verb(self, language: Language) -> &'static str {
        match self {
            Action::Archive => language.text("Archive", "보관"),
            Action::Restore => language.text("Restore", "복원"),
            Action::Delete => language.text("Delete", "삭제"),
        }
    }
    fn title(self, count: usize, language: Language) -> String {
        let one = count == 1;
        match (self, one) {
            (Action::Archive, true) => {
                language.text("Archive 1 chat".to_owned(), "대화 1개 보관".to_owned())
            }
            (Action::Archive, false) => language.fill(
                "Archive {count} chats",
                "대화 {count}개 보관",
                &[("count", &count)],
            ),
            (Action::Restore, true) => {
                language.text("Restore 1 chat".to_owned(), "대화 1개 복원".to_owned())
            }
            (Action::Restore, false) => language.fill(
                "Restore {count} chats",
                "대화 {count}개 복원",
                &[("count", &count)],
            ),
            (Action::Delete, true) => {
                language.text("Delete 1 chat".to_owned(), "대화 1개 삭제".to_owned())
            }
            (Action::Delete, false) => language.fill(
                "Delete {count} chats",
                "대화 {count}개 삭제",
                &[("count", &count)],
            ),
        }
    }
    fn done(self, count: usize, language: Language) -> String {
        let one = count == 1;
        match (self, one) {
            (Action::Archive, true) => language.text(
                "Archived 1 chat.".to_owned(),
                "대화 1개를 보관했어요.".to_owned(),
            ),
            (Action::Archive, false) => language.fill(
                "Archived {count} chats.",
                "대화 {count}개를 보관했어요.",
                &[("count", &count)],
            ),
            (Action::Restore, true) => language.text(
                "Restored 1 chat.".to_owned(),
                "대화 1개를 복원했어요.".to_owned(),
            ),
            (Action::Restore, false) => language.fill(
                "Restored {count} chats.",
                "대화 {count}개를 복원했어요.",
                &[("count", &count)],
            ),
            (Action::Delete, true) => language.text(
                "Deleted 1 chat.".to_owned(),
                "대화 1개를 삭제했어요.".to_owned(),
            ),
            (Action::Delete, false) => language.fill(
                "Deleted {count} chats.",
                "대화 {count}개를 삭제했어요.",
                &[("count", &count)],
            ),
        }
    }
}

struct Target {
    id: String,
    title: String,
    archived: bool,
}

fn ids(value: &Value) -> Vec<String> {
    let mut ids: Vec<String> = vec![];
    for id in value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        let id = id.trim().to_owned();
        if !id.is_empty() && !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids
}

fn target(db: &Connection, origin: &Origin, id: &str) -> Result<Option<Target>> {
    db.query_row(
        "SELECT t.id,t.title,t.archived FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=?1 AND CASE WHEN ?2 THEN t.space_id=?3 ELSE s.org=?4 END",
        rusqlite::params![id, origin.project, origin.space, origin.org],
        |r| {
            Ok(Target {
                id: r.get(0)?,
                title: r.get(1)?,
                archived: r.get(2)?,
            })
        },
    )
    .optional()
    .map_err(error)
}

fn replying(root: &Path, id: &str) -> Result<bool> {
    Ok(crate::file_lock::is_held(&crate::workspace::thread_lock(root, id)?).unwrap_or(true))
}

fn plan(db: &Connection, ids: &[String]) -> Result<Value> {
    let review = crate::storage::media::plan_sessions(db, ids)?;
    serde_json::to_value(review).map_err(error)
}

fn draft(
    action: Action,
    root: &Path,
    db: &Connection,
    origin: &Origin,
    args: &Value,
) -> Result<Draft> {
    let ids = ids(&args["ids"]);
    if ids.is_empty() || ids.len() > MOST {
        return Err(format!(
            "ids needs 1 to {MOST} conversation ids from sessions."
        ));
    }
    if ids.contains(&origin.thread) {
        return Err("A conversation cannot archive, restore or delete itself.".into());
    }
    let mut targets = vec![];
    for id in &ids {
        let found = target(db, origin, id)?.ok_or_else(|| {
            format!("{id} is not a conversation of this project. Use ids returned by sessions.")
        })?;
        match action {
            Action::Archive if found.archived => {
                return Err(format!("{} is already archived.", found.title))
            }
            Action::Restore | Action::Delete if !found.archived => {
                return Err(format!(
                    "{} is not archived. Only archived conversations can be {}; archive it first.",
                    found.title,
                    if action == Action::Delete {
                        "deleted"
                    } else {
                        "restored"
                    }
                ))
            }
            _ => {}
        }
        targets.push(found);
    }
    let language = Language::read(root);
    let mut rows: Vec<(String, String)> = targets
        .iter()
        .map(|t| (language.text("Chat", "대화").to_owned(), t.title.clone()))
        .collect();
    let mut warnings = vec![];
    let mut payload = json!({"ids": ids});
    let summary = match action {
        Action::Archive => {
            for t in &targets {
                if replying(root, &t.id)? {
                    let title = &t.title;
                    warnings.push(language.fill(
"‘{title}’ is replying right now. If it's still replying when you confirm, it won't be archived.",
"‘{title}’ 대화는 지금 응답 중이에요. 확정할 때도 응답 중이면 보관하지 않아요.",
&[
("title", &title),
],
));
                }
            }
            language.text(
                "Archived chats can be restored from the archive.",
                "보관한 대화는 보관함에서 다시 꺼낼 수 있어요.",
            )
        }
        Action::Restore => language.text(
            "Moves the archived chats back to the chat list.",
            "보관함의 대화를 대화 목록으로 되돌려요.",
        ),
        Action::Delete => {
            let review = plan(db, &ids).map_err(|_| {
                "Some of these archived conversations are still in use (a reply or generation is pending). Try again after they finish.".to_owned()
            })?;
            let attachments = review["attachments"].as_array().map_or(0, Vec::len);
            if attachments > 0 {
                rows.push((
                    language
                        .text("Attachments deleted with them", "함께 지우는 첨부")
                        .into(),
                    language.fill(
                        "{attachments}",
                        "{attachments}개",
                        &[("attachments", &attachments)],
                    ),
                ));
            }
            if let Some(losses) = review["warnings"].as_array() {
                warnings.extend(losses.iter().filter_map(Value::as_str).map(str::to_owned));
            }
            payload["review"] = review;
            warnings.push(
                language
                    .text(
                        "Deleted chats and attachments can't be restored.",
                        "삭제한 대화와 첨부는 되돌릴 수 없어요.",
                    )
                    .into(),
            );
            language.text(
                "Deletes the archived chats and the attachments used only by them.",
                "보관된 대화와 그 대화에만 쓰인 첨부를 지워요.",
            )
        }
    };
    Ok(Draft {
        title: action.title(targets.len(), language),
        summary: Some(summary.into()),
        rows,
        warnings,
        confirm: action.verb(language).into(),
        danger: action == Action::Delete,
        payload,
    })
}

fn changed(language: Language) -> String {
    language
        .text(
            "The chats have changed. Check again.",
            "대상 대화가 바뀌었어요. 다시 확인해 주세요.",
        )
        .into()
}

fn check(
    action: Action,
    env: &Env,
    db: &Connection,
    origin: &Origin,
    payload: &Value,
) -> Result<()> {
    let language = Language::read(env.root);
    let ids = ids(&payload["ids"]);
    if ids.is_empty() || ids.contains(&origin.thread) {
        return Err(changed(language));
    }
    for id in &ids {
        let found = target(db, origin, id)?.ok_or_else(|| changed(language))?;
        if found.archived != (action != Action::Archive) {
            return Err(changed(language));
        }
        if action == Action::Archive && replying(env.root, id)? {
            let title = &found.title;
            return Err(language.fill(
                "‘{title}’ is replying. Check again after the reply finishes.",
                "‘{title}’ 대화가 응답 중이에요. 응답이 끝난 뒤 다시 확인해 주세요.",
                &[("title", &title)],
            ));
        }
    }
    if action == Action::Delete && plan(db, &ids).ok().as_ref() != Some(&payload["review"]) {
        return Err(changed(language));
    }
    Ok(())
}

fn commit(
    action: Action,
    env: &Env,
    db: &mut Connection,
    payload: &Value,
) -> Result<(String, Value)> {
    let language = Language::read(env.root);
    let ids = ids(&payload["ids"]);
    match action {
        Action::Archive => {
            let mut held = vec![];
            for id in &ids {
                let lock = crate::file_lock::FileLock::try_exclusive(
                    crate::workspace::thread_lock(env.root, id)?,
                )
                .map_err(|_| {
                    language
                        .text(
                            "A chat is replying, so nothing was archived.",
                            "응답 중인 대화가 있어 보관하지 않았어요.",
                        )
                        .to_owned()
                })?;
                held.push(lock);
            }
            for id in &ids {
                model::recover_interrupted(db, id)?;
                model::mutate(
                    db,
                    Mutation::ArchiveThread {
                        id: id.clone(),
                        archived: true,
                    },
                )?;
            }
        }
        Action::Restore => {
            for id in &ids {
                model::mutate(
                    db,
                    Mutation::ArchiveThread {
                        id: id.clone(),
                        archived: false,
                    },
                )?;
            }
        }
        Action::Delete => {
            let _maintenance = crate::storage::maintenance::exclusive(env.root)?;
            let review = crate::storage::media::plan_sessions(db, &ids)?;
            if serde_json::to_value(&review).map_err(error)? != payload["review"] {
                return Err(changed(language));
            }
            crate::storage::media::erase(db, &review)?;
            let _ = db.execute_batch("VACUUM");
        }
    }
    Ok((
        action.done(ids.len(), language),
        json!({"action": action.code(), "ids": ids}),
    ))
}
