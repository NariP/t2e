use super::{
    err, kit, live, now, settle_watchers, Connection, Path, Result, Selected, State, Store,
};
use crate::language::Language;
use crate::workspace::model;
use rusqlite::params;
use serde_json::json;

pub(crate) fn reason(language: Language) -> &'static str {
    language.text(
        "The run was interrupted. Check what was already done.",
        "실행이 중단됐어요. 이미 처리된 작업이 있는지 확인해 주세요.",
    )
}
pub(crate) fn interrupted(language: Language) -> String {
    crate::workspace::cancel::end(crate::workspace::cancel::RunEnd::Interrupted);
    reason(language).into()
}
pub(crate) fn notice(language: Language) -> &'static str {
    language.text(
        r#"The run was interrupted. Check what was received so far, then you can continue.
```t2e-next
{"exclusive":true,"options":[{"type":"reply","label":"Continue","prompt":"Check the chat and run history of the interrupted task and do only the remaining work. Don't repeat work that is already done. Don't rerun actions whose result is unclear, such as sending something outside. Ask me first."}]}
```"#,
        r#"실행이 중단됐어요. 지금까지 받은 내용을 확인한 뒤 이어갈 수 있어요.
```t2e-next
{"exclusive":true,"options":[{"type":"reply","label":"이어서 진행","prompt":"중단된 작업의 대화와 실행 기록을 확인하고 남은 일만 진행해 주세요. 이미 끝난 작업은 반복하지 마세요. 외부 전송 등 결과가 불분명한 동작은 재실행하지 말고 먼저 사용자에게 확인해 주세요."}]}
```"#,
    )
}
const PENDING: &str = "SELECT d.thread_id AS thread,d.request FROM deliveries d JOIN run_jobs j ON j.id=d.request AND j.thread_id=d.thread_id
WHERE d.state='submitted' AND (j.state='running'
OR (j.state='uncertain' AND json_extract(j.record,'$.result.reason')='execution_interrupted'))";

pub(crate) fn finish(tx: &rusqlite::Transaction<'_>, thread: &str, request: &str) -> Result<bool> {
    let changed = tx.execute(
        "UPDATE deliveries SET state='uncertain' WHERE thread_id=? AND request=? AND state='submitted'",
        params![thread,request],
    ).map_err(err)?;
    if changed == 0 {
        return Ok(false);
    }
    crate::workspace::bridge::expire(tx, thread)?;
    let store = Selected {
        db: tx,
        id: request,
    };
    if let Some(job) = store.list()?.pop() {
        if job.scope != thread {
            return Err(Language::for_database(tx)
                .text(
                    "The task and the chat don't match.",
                    "작업과 대화가 일치하지 않아요.",
                )
                .into());
        }
        kit::finish(
            &store,
            &job,
            State::Uncertain,
            json!({"reason":"execution_interrupted","retry":"reconcile_first"}),
            0,
        )?;
    }
    let original = model::decisions::root_request(tx, thread, request)?;
    if !crate::today::bots::autonomy::results::is_report(tx, &original)? {
        crate::workspace::messages::append_system(tx, thread, notice(Language::for_database(tx)))
            .map_err(err)?;
    }
    crate::today::bots::autonomy::settle(tx, &original, "failed", false)?;
    let reason = reason(Language::for_database(tx));
    model::relay::report(tx, thread, &original, reason, "failed")?;
    model::delegation::interrupt_in_tx(tx, thread, &original, reason)?;
    settle_watchers(
        tx,
        thread,
        &original,
        State::Uncertain,
        &format!("Interrupted: {reason}"),
    )?;
    Ok(true)
}

pub(crate) fn due(db: &Connection) -> Result<Option<i64>> {
    let pending: bool = db
        .query_row(&format!("SELECT EXISTS({PENDING})"), [], |r| r.get(0))
        .map_err(err)?;
    Ok(pending.then(|| now() + 10))
}

pub(crate) fn recover_thread(tx: &rusqlite::Transaction<'_>, thread: &str) -> Result<bool> {
    let mut q = tx
        .prepare(&format!("{PENDING} AND d.thread_id=?"))
        .map_err(err)?;
    let requests = q
        .query_map([thread], |row| row.get::<_, String>(1))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let mut recovered = false;
    for request in requests {
        if !live(&request) {
            recovered |= finish(tx, thread, &request)?;
        }
    }
    Ok(recovered)
}

pub(crate) fn sweep(root: &Path, db: &Connection) -> Result<Vec<String>> {
    let mut q = db.prepare(PENDING).map_err(err)?;
    let rows = q
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    if let Err(error) = super::release_answered(db, None, State::Succeeded) {
        eprintln!("Failed to release answered waiting runs: {error}");
    }
    let mut recovered = vec![];
    for (thread, request) in rows {
        if live(&request) {
            continue;
        }
        let Ok(lock) = crate::workspace::thread_lock(root, &thread) else {
            continue;
        };
        let Ok(_lock) = crate::file_lock::FileLock::try_exclusive(lock) else {
            continue;
        };
        match recover_locked(db, &thread) {
            Ok(true) => recovered.push(thread),
            Ok(false) => (),
            Err(error) => eprintln!("Failed to recover an interrupted chat: {error}"),
        }
    }
    Ok(recovered)
}

fn recover_locked(db: &Connection, thread: &str) -> Result<bool> {
    let tx = model::completion_transaction(db, model::Saving::Interrupted)?;
    if !recover_thread(&tx, thread)? {
        return Ok(false);
    }
    model::followups::recover(&tx, thread)?;
    tx.commit().map_err(err)?;
    Ok(true)
}
