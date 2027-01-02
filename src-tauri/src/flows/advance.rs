use super::*;
use crate::routines::model::agent_settled;

pub(super) fn parallel(
    batch: Batch,
    run: impl Fn(&Turn, Options) -> Result<()> + Sync,
) -> Vec<Result<()>> {
    std::thread::scope(|scope| {
        let run = &run;
        let workers: Vec<_> = batch
            .into_iter()
            .map(|(turn, opts)| scope.spawn(move || run(&turn, opts)))
            .collect();
        workers
            .into_iter()
            .map(|worker| {
                worker
                    .join()
                    .unwrap_or_else(|_| Err("Flow worker interrupted.".into()))
            })
            .collect()
    })
}

fn dependencies(f: &Flow, i: usize) -> Vec<usize> {
    f.steps[i]
        .dependencies
        .clone()
        .unwrap_or_else(|| i.checked_sub(1).into_iter().collect())
}
pub(super) fn ready(f: &Flow, i: usize) -> bool {
    f.steps[i].state == "pending"
        && dependencies(f, i)
            .iter()
            .all(|&j| j < i && f.steps[j].state == "done")
}
fn prompt(f: &Flow, i: usize) -> String {
    let step = &f.steps[i];
    let mut text = step.seed.title.clone();
    if let Some(branch) = &step.seed.branch {
        text.push_str(&format!("\nPlanned branch: {branch}"));
    }
    let mut pending = dependencies(f, i);
    let mut prior = std::collections::BTreeSet::new();
    while let Some(j) = pending.pop() {
        if prior.insert(j) {
            pending.extend(dependencies(f, j));
        }
    }
    let mut budget = 16000;
    for j in prior.into_iter().rev() {
        let s = &f.steps[j];
        if let Some(answer) = &s.answer {
            text.push_str(&format!("\nUser decision: {answer}"));
        }
        if let Some(body) = &s.result {
            let chunk = fit_step_result(body, budget);
            if !chunk.is_empty() {
                text.push_str(&format!("\nPrior step result:\n{chunk}"));
                budget = budget.saturating_sub(chunk.chars().count());
            }
        }
    }
    text.chars().take(20000).collect()
}

fn fit_step_result(body: &str, budget: usize) -> String {
    if budget == 0 {
        return String::new();
    }
    if body.chars().count() <= budget {
        return body.to_owned();
    }
    if let Ok(mut value) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(obj) = value.as_object_mut() {
            obj.remove("text");
            let trimmed = serde_json::Value::Object(obj.clone()).to_string();
            if trimmed.chars().count() <= budget {
                return trimmed;
            }
        }
    }
    body.chars().take(budget).collect()
}

fn start(db: &rusqlite::Transaction<'_>, thread: &str, f: &Flow, i: usize) -> Result<Turn> {
    let step = &f.steps[i];
    let project = step
        .seed
        .project_id
        .as_deref()
        .ok_or("Missing flow project")?;
    scope(db, thread, project)?;
    let paused:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM bot_renderer_settings WHERE bot_id=(SELECT space_id AS space FROM threads WHERE id=?) AND paused=1)",[thread],|r|r.get(0)).map_err(err)?;
    if paused {
        return Err("Resume this bot before running the flow.".into());
    }
    let text = prompt(f, i);
    let request = Uuid::new_v4().to_string();
    let id = if let Some(child) = &step.child {
        let changed = delegation::set_state(
            db,
            delegation::TaskChange::RetryFlow {
                request: &request,
                child,
                parent: thread,
                project,
            },
        )?
        .len();
        if changed != 1 {
            return Err("Task cannot be retried.".into());
        }
        child.clone()
    } else {
        delegation::create_in_tx(db, thread, project, &text, &request)?["id"]
            .as_str()
            .ok_or("Missing delegated conversation.")?
            .to_owned()
    };
    db.execute(
        "INSERT INTO bot_flow_jobs(request,flow_id) VALUES(?,?)",
        params![request, f.id.to_string()],
    )
    .map_err(err)?;
    Ok(Turn { id, request, text })
}

fn same_project(f: &Flow, i: usize, j: usize) -> bool {
    i != j && f.steps[i].seed.project_id == f.steps[j].seed.project_id
}
fn folder_holder(f: &Flow, i: usize) -> Option<String> {
    (0..f.steps.len())
        .filter(|&j| same_project(f, i, j))
        .find_map(|j| f.steps[j].folder.clone())
}
fn folder_taken(f: &Flow, i: usize) -> bool {
    let writes = |step: &Step| !matches!(step.seed.kind, Kind::Design | Kind::Review);
    writes(&f.steps[i])
        && (0..f.steps.len())
            .any(|j| same_project(f, i, j) && f.steps[j].state == "running" && writes(&f.steps[j]))
}
fn folder_note(
    profile: &Path,
    db: &Connection,
    child: &str,
    tier: &str,
    changes: Option<&[String]>,
) -> Result<String> {
    use crate::organizations::project_git;
    let resolved =
        if tier != "build" && changes.is_none() && project_git::feature_id(db, child)?.is_some() {
            project_git::existing_isolation(profile, db, child)?
        } else {
            project_git::apply_changes(profile, db, child, changes)?
        };
    let Some(info) = resolved else {
        return Ok(String::new());
    };
    let shared = "Every step of this flow works in this same worktree, so the earlier steps' changes are already there. Continue from them.";
    if tier != "build" {
        return Ok(format!(
            "\n\nThe flow's work is in the Git worktree {} on branch {}. Read it there and do not create other Git worktrees. {shared}",
            info.path, info.branch
        ));
    }
    let merge_allowed = crate::today::bots::allowed_actions(db, child)
        .is_ok_and(|kinds| kinds.iter().any(|kind| kind == "merge"));
    Ok(format!(
        "\n\n{} {shared}",
        project_git::worktree_instruction_with_merge(&info, merge_allowed)
    ))
}

fn settle(db: &rusqlite::Transaction<'_>, s: &mut Step) -> Result<()> {
    let child = s.child.as_deref().ok_or("Missing flow child")?;
    if !agent_settled(db, child)? {
        return Ok(());
    }
    let state: String = db
        .query_row(
            "SELECT state FROM tasks WHERE child_thread_id=?",
            [child],
            |r| r.get(0),
        )
        .map_err(err)?;
    if matches!(state.as_str(), "done" | "archived") {
        let body = db
            .query_row(
                "SELECT body FROM messages WHERE thread_id=? AND role='assistant' ORDER BY id DESC LIMIT 1",
                [child],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(err)?;
        let report = db
            .query_row(
                "SELECT body FROM run_outcomes WHERE thread_id=? ORDER BY rowid DESC LIMIT 1",
                [child],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(err)?;
        let outcome = crate::jobs::wire_packet(child, "completed", report.as_deref())
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok());
        let text_cap = if outcome.is_some() { 400 } else { 1600 };
        let excerpt: String = body
            .as_deref()
            .unwrap_or("")
            .trim()
            .chars()
            .take(text_cap)
            .collect();
        let mut packet = serde_json::Map::new();
        packet.insert(
            "t2ePacket".into(),
            serde_json::json!("flow_step_outcome/v1"),
        );
        packet.insert("title".into(), serde_json::json!(s.seed.title));
        packet.insert("ref".into(), serde_json::json!(format!("thread:{child}")));
        if let Some(outcome_val) = outcome {
            packet.insert("outcome".into(), outcome_val);
        }
        if !excerpt.is_empty() {
            packet.insert("text".into(), serde_json::json!(excerpt));
        }
        s.result = Some(serde_json::Value::Object(packet).to_string());
        s.state = "done".into();
        s.error = None;
    } else if state == "failed" && s.attempts == 1 {
        s.state = "pending".into();
    } else {
        delegation::set_state(db, delegation::TaskChange::Uncertain { child })?;
        s.state = "failed".into();
        s.error
            .get_or_insert_with(|| "Inspect the interrupted task before choosing to retry.".into());
    }
    Ok(())
}

fn has_question(db: &Connection, id: Uuid) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM bot_flow_jobs j JOIN tasks a ON a.request=j.request
        JOIN thread_decisions q ON q.thread_id=a.child_thread_id WHERE j.flow_id=? AND q.state='pending')",
        [id.to_string()],
        |r| r.get(0),
    )
    .map_err(err)
}

fn assigned(db: &Connection, thread: &str) -> Result<i64> {
    db.query_row("SELECT count(*) FROM tasks a JOIN threads t ON t.id=a.parent_thread_id WHERE t.space_id=(SELECT space_id AS space FROM threads WHERE id=?) AND a.state='ready'",[thread],|r|r.get(0)).map_err(err)
}

pub(super) fn due(db: &Connection) -> Result<(bool, Vec<(String, Action)>)> {
    let mut stmt=db.prepare("SELECT f.thread_id,f.body FROM bot_flows f
        JOIN threads t ON t.id=f.thread_id JOIN spaces s ON s.id=t.space_id
        LEFT JOIN bot_renderer_settings x ON x.bot_id=s.id
        WHERE s.kind='bot' AND s.connected=1 AND t.archived=0 AND coalesce(x.paused,0)=0
          AND (json_extract(f.body,'$.state')='running'
            OR (json_extract(f.body,'$.state')='waiting'
              AND EXISTS(SELECT 1 FROM json_each(f.body,'$.steps') WHERE json_extract(value,'$.state')='running')
              AND NOT EXISTS(SELECT 1 FROM bot_flow_jobs j JOIN tasks a ON a.request=j.request
                JOIN thread_decisions q ON q.thread_id=a.child_thread_id WHERE j.flow_id=f.id)))").map_err(err)?;
    let mut actions = vec![];
    let mut pending = false;
    let mut rows = stmt.query([]).map_err(err)?;
    while let Some(row) = rows.next().map_err(err)? {
        pending = true;
        let thread: String = row.get(0).map_err(err)?;
        if !agent_settled(db, &thread)? {
            continue;
        }
        let f: Flow = serde_json::from_str(&row.get::<_, String>(1).map_err(err)?).map_err(err)?;
        let mut busy = false;
        for s in f.steps.iter().filter(|s| s.state == "running") {
            if let Some(child) = s.child.as_deref() {
                busy |= !agent_settled(db, child)?;
            }
        }
        if busy && !has_question(db, f.id)? {
            continue;
        }
        if !f.steps.iter().any(|s| s.state == "running") && assigned(db, &thread)? >= 3 {
            continue;
        }
        actions.push((
            thread,
            Action::Resume {
                id: f.id,
                rev: f.rev,
            },
        ));
    }
    Ok((pending, actions))
}

pub(super) fn advance(
    db: &mut Connection,
    thread: &str,
    id: Uuid,
    run: &mut impl FnMut(Batch) -> Vec<Result<()>>,
) -> Result<bool> {
    loop {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        let mut f = load(&tx, thread, id)?;
        if f.state != "running" {
            return Ok(false);
        }
        let parent_ready = agent_settled(&tx, thread)?;
        if parent_ready {
            for step in f.steps.iter_mut().filter(|s| s.state == "running") {
                settle(&tx, step)?;
            }
        }
        if f.steps.iter().all(|s| s.state == "done") {
            f.state = "done".into();
            let report = finished_report(
                crate::language::Language::for_database(&tx),
                &f.draft.title,
                f.steps.len(),
            );
            crate::workspace::model::followups::add(&tx, thread, &report, f.options.clone())?;
            save(&tx, &mut f)?;
            tx.commit().map_err(err)?;
            return Ok(true);
        }
        let active = assigned(&tx, thread)?;
        let mut batch = vec![];
        let mut indices = vec![];
        for i in 0..f.steps.len() {
            if !parent_ready
                || active + batch.len() as i64 >= 3
                || f.steps.iter().any(|s| s.state == "failed")
            {
                break;
            }
            if !ready(&f, i) || matches!(f.steps[i].seed.kind, Kind::Decision | Kind::User) {
                continue;
            }
            if folder_taken(&f, i) {
                continue;
            }
            let turn = match start(&tx, thread, &f, i) {
                Ok(t) => t,
                Err(e) => {
                    f.steps[i].state = "failed".into();
                    f.steps[i].error = Some(e);
                    break;
                }
            };
            let holder = folder_holder(&f, i).unwrap_or_else(|| turn.id.clone());
            let s = &mut f.steps[i];
            s.child = Some(turn.id.clone());
            s.folder.get_or_insert(holder);
            s.state = "running".into();
            s.error = None;
            s.attempts += 1;
            indices.push((i, turn.request.clone()));
            batch.push((turn, f.options.clone()));
        }
        if batch.is_empty() {
            if f.steps.iter().any(|s| s.state == "failed") {
                f.state = "failed".into();
            } else if has_question(&tx, id)?
                || idx(&f)
                    .is_some_and(|i| matches!(f.steps[i].seed.kind, Kind::Decision | Kind::User))
            {
                f.state = "waiting".into();
            }
        }
        save(&tx, &mut f)?;
        tx.commit().map_err(err)?;
        if batch.is_empty() {
            return Ok(false);
        }
        let profile = db
            .path()
            .and_then(|s| Path::new(s).parent())
            .ok_or("Missing flow profile")?;
        let mut results = Vec::with_capacity(batch.len());
        let mut placed = vec![];
        for (slot, ((i, _), (mut turn, opts))) in indices.iter().zip(batch).enumerate() {
            let tier = match f.steps[*i].seed.kind {
                Kind::Design => "design",
                Kind::Review => "review",
                _ => "build",
            };
            let project = crate::workspace::model::thread_space(db, &turn.id).map_err(err)?;
            let previous = folder_holder(&f, *i);
            let step = &f.steps[*i];
            let source = previous
                .as_deref()
                .or(step.folder.as_deref())
                .unwrap_or(&turn.id);
            let spec = step.seed.feature.clone().unwrap_or_default();
            let inherited = crate::organizations::project_git::feature_id(db, source)?;
            let requested = if inherited.is_some() {
                Value::Null
            } else {
                spec
            };
            let choice = crate::organizations::project_git::selection(
                db, &project, source, &requested, false,
            )?;
            let write = tier == "build"
                && step
                    .seed
                    .changes
                    .as_ref()
                    .is_none_or(|repos| !repos.is_empty());
            if let Some(fid) = crate::organizations::project_git::bind_feature(
                profile, db, &turn.id, &choice, write,
            )? {
                f.steps[*i].folder = Some(fid);
            }
            match folder_note(
                profile,
                db,
                &turn.id,
                tier,
                f.steps[*i].seed.changes.as_deref(),
            ) {
                Ok(note) => {
                    if let Some(fid) = crate::organizations::project_git::feature_id(db, &turn.id)?
                    {
                        f.steps[*i].folder = Some(fid);
                    }
                    turn.text.push_str(&note);
                    results.push(Ok(()));
                    let opts = opts.in_bot_preset(db, profile, thread);
                    placed.push((slot, (turn, opts.flow_step(profile, tier))));
                }
                Err(reason) => results.push(Err(reason)),
            }
        }
        let (slots, runnable): (Vec<usize>, Batch) = placed.into_iter().unzip();
        if !runnable.is_empty() {
            for (slot, result) in slots.into_iter().zip(run(runnable)) {
                results[slot] = result;
            }
        }
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        for ((i, request), result) in indices.into_iter().zip(results) {
            if let Err(e) = result {
                delegation::set_state(&tx, delegation::TaskChange::FailReady { key: &request })?;
                f.steps[i].error = Some(e);
            }
        }
        save(&tx, &mut f)?;
        tx.commit().map_err(err)?;
    }
}

fn finished_report(language: crate::language::Language, title: &str, steps: usize) -> String {
    let english = if steps == 1 {
        format!("The only step of the flow \"{title}\" is done.\nCheck its result.\nReport only what was completed and what still needs checking.\nDo not start new work.")
    } else {
        format!("All {steps} steps of the flow \"{title}\" are done.\nCheck each step's result.\nReport only what was completed and what still needs checking.\nDo not start new work.")
    };
    language.text(
        english,
        format!("플로우 ‘{title}’의 {steps}개 단계가 끝났어요. 각 단계 결과를 확인하고 완료 내용과 남은 확인 사항만 사용자에게 보고하세요. 새 작업을 시작하지 마세요."),
    )
}

#[cfg(test)]
#[path = "advance_tests.rs"]
mod tests;
