use super::{error, Draft, Env, Kind, Origin, Result, AGAIN};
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
    fn verb(self) -> &'static str {
        match self {
            Action::Archive => "보관",
            Action::Restore => "복원",
            Action::Delete => "삭제",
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
        "SELECT t.id,t.title,t.archived FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=?1 AND CASE WHEN ?2 THEN t.space=?3 ELSE s.org=?4 END",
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
    Ok(crate::workspace::thread_lock(root, id)?.try_lock().is_err())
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
    let mut rows: Vec<(String, String)> = targets
        .iter()
        .map(|t| ("대화".to_owned(), t.title.clone()))
        .collect();
    let mut warnings = vec![];
    let mut payload = json!({"ids": ids});
    let summary = match action {
        Action::Archive => {
            for t in &targets {
                if replying(root, &t.id)? {
                    warnings.push(format!(
                        "‘{}’ 대화는 지금 응답 중이에요. 확정할 때도 응답 중이면 보관하지 않아요.",
                        t.title
                    ));
                }
            }
            "보관한 대화는 보관함에서 다시 꺼낼 수 있어요."
        }
        Action::Restore => "보관함의 대화를 대화 목록으로 되돌려요.",
        Action::Delete => {
            let review = plan(db, &ids).map_err(|_| {
                "Some of these archived conversations are still in use (a reply or generation is pending). Try again after they finish.".to_owned()
            })?;
            let attachments = review["attachments"].as_array().map_or(0, Vec::len);
            if attachments > 0 {
                rows.push(("함께 지우는 첨부".into(), format!("{attachments}개")));
            }
            payload["review"] = review;
            warnings.push("삭제한 대화와 첨부는 되돌릴 수 없어요.".into());
            "보관된 대화와 그 대화에만 쓰인 첨부를 지워요."
        }
    };
    Ok(Draft {
        title: format!("대화 {}개 {}", targets.len(), action.verb()),
        summary: Some(summary.into()),
        rows,
        warnings,
        confirm: action.verb().into(),
        danger: action == Action::Delete,
        payload,
    })
}

fn changed() -> String {
    format!("대상 대화가 바뀌었어요. {AGAIN}")
}

fn check(
    action: Action,
    env: &Env,
    db: &Connection,
    origin: &Origin,
    payload: &Value,
) -> Result<()> {
    let ids = ids(&payload["ids"]);
    if ids.is_empty() || ids.contains(&origin.thread) {
        return Err(changed());
    }
    for id in &ids {
        let found = target(db, origin, id)?.ok_or_else(changed)?;
        if found.archived != (action != Action::Archive) {
            return Err(changed());
        }
        if action == Action::Archive && replying(env.root, id)? {
            return Err(format!(
                "‘{}’ 대화가 응답 중이에요. 응답이 끝난 뒤 {AGAIN}",
                found.title
            ));
        }
    }
    if action == Action::Delete && plan(db, &ids).ok().as_ref() != Some(&payload["review"]) {
        return Err(changed());
    }
    Ok(())
}

fn commit(
    action: Action,
    env: &Env,
    db: &mut Connection,
    payload: &Value,
) -> Result<(String, Value)> {
    let ids = ids(&payload["ids"]);
    match action {
        Action::Archive => {
            let mut held = vec![];
            for id in &ids {
                let lock = crate::workspace::thread_lock(env.root, id)?;
                lock.try_lock()
                    .map_err(|_| "응답 중인 대화가 있어 보관하지 않았어요.".to_owned())?;
                held.push(lock);
            }
            for id in &ids {
                model::recover_interrupted(db, id)?;
                env.processes.mutate(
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
                env.processes.mutate(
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
                return Err(changed());
            }
            crate::storage::media::erase(db, &review)?;
            let _ = db.execute_batch("VACUUM");
        }
    }
    Ok((
        format!("대화 {}개를 {}했어요.", ids.len(), action.verb()),
        json!({"action": action.code(), "ids": ids}),
    ))
}
