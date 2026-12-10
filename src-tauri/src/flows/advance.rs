use super::*;
fn asking(db: &Connection, child: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM thread_decisions WHERE thread=? AND state='pending')",
        [child],
        |r| r.get(0),
    )
    .map_err(err)
}
pub(super) fn advance(
    db: &mut Connection,
    thread: &str,
    id: Uuid,
    run: &mut impl FnMut(&Turn, Options) -> Result<()>,
) -> Result<()> {
    loop {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        let mut f = load(&tx, thread, id)?;
        if f.state != "running" {
            return Ok(());
        }
        let Some(i) = idx(&f) else {
            f.state = "done".into();
            save(&tx, &mut f)?;
            tx.commit().map_err(err)?;
            return Ok(());
        };
        let step = &f.steps[i];
        if step.state == "running" {
            let child = step.child.as_deref().ok_or("Missing flow child")?;
            let state: String = tx
                .query_row("SELECT state FROM tasks WHERE child=?", [child], |r| {
                    r.get(0)
                })
                .map_err(err)?;
            if state == "ready" && asking(&tx, child)? {
                f.state = "waiting".into();
                save(&tx, &mut f)?;
                tx.commit().map_err(err)?;
                return Ok(());
            }
            if state == "ready" {
                tx.execute("UPDATE tasks SET state='uncertain',finished=unixepoch() WHERE child=? AND state='ready'",[child]).map_err(err)?;
            }
            f.steps[i].state = if matches!(state.as_str(), "done" | "archived") {
                "done"
            } else {
                "failed"
            }
            .into();
            if f.steps[i].state == "failed" {
                f.state = "failed".into();
                f.steps[i].error =
                    Some("Inspect the interrupted task before choosing to retry.".into());
            }
            save(&tx, &mut f)?;
            tx.commit().map_err(err)?;
            continue;
        }
        if matches!(step.seed.kind, Kind::Decision | Kind::User) {
            f.state = "waiting".into();
            save(&tx, &mut f)?;
            tx.commit().map_err(err)?;
            return Ok(());
        }
        let project = step.seed.project.as_deref().ok_or("Missing flow project")?;
        let mut prompt = step.seed.title.clone();
        if let Some(branch) = &step.seed.branch {
            prompt.push_str(&format!("\nPlanned branch: {branch}"));
        }
        if i > 0 {
            if let Some(previous) = f.steps[..i]
                .iter()
                .rev()
                .filter_map(|s| s.child.as_ref())
                .next()
            {
                let output:Option<String>=tx.query_row("SELECT body FROM messages WHERE thread=? AND role='assistant' ORDER BY id DESC LIMIT 1",[previous],|r|r.get(0)).optional().map_err(err)?;
                if let Some(body) = output {
                    prompt.push_str("\nPrior step result:\n");
                    prompt.extend(body.chars().take(8000));
                }
            }
            for answer in f.steps[..i].iter().filter_map(|s| s.answer.as_ref()) {
                prompt.push_str(&format!("\nUser decision: {answer}"));
            }
        }
        let request = Uuid::new_v4().to_string();
        let child = scope(&tx, thread, project)
            .and_then(|_| delegation::create(&tx, thread, project, &prompt, &request));
        let child = match child {
            Ok(row) => row["id"]
                .as_str()
                .ok_or("Missing delegated conversation.")?
                .to_owned(),
            Err(e) => {
                f.state = "failed".into();
                f.steps[i].state = "failed".into();
                f.steps[i].error = Some(e);
                save(&tx, &mut f)?;
                tx.commit().map_err(err)?;
                return Ok(());
            }
        };
        tx.execute(
            "INSERT INTO bot_flow_jobs(request,flow) VALUES(?,?)",
            params![request, id.to_string()],
        )
        .map_err(err)?;
        f.steps[i].child = Some(child.clone());
        f.steps[i].state = "running".into();
        save(&tx, &mut f)?;
        tx.commit().map_err(err)?;
        let turn = Turn {
            id: child,
            request: request.clone(),
            text: prompt,
        };
        let result = run(&turn, f.options);
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        let mut f = load(&tx, thread, id)?;
        if f.steps[i].state == "running" && f.steps[i].child.as_deref() == Some(&turn.id) {
            match result {
                Ok(()) => {
                    f.steps[i].result=tx.query_row("SELECT substr(body,1,2000) FROM messages WHERE thread=? AND role='assistant' ORDER BY id DESC LIMIT 1",[&turn.id],|row|row.get(0)).optional().map_err(err)?;
                    let state: String = tx
                        .query_row("SELECT state FROM tasks WHERE request=?", [&request], |r| {
                            r.get(0)
                        })
                        .map_err(err)?;
                    if matches!(state.as_str(), "done" | "archived") {
                        f.steps[i].state = "done".into();
                    } else if state == "ready" && asking(&tx, &turn.id)? {
                        f.state = "waiting".into();
                    } else {
                        f.state = "failed".into();
                        f.steps[i].state = "failed".into();
                        f.steps[i].error =
                            Some("The runner did not report a completed task.".into());
                    }
                }
                Err(e) => {
                    f.state = "failed".into();
                    f.steps[i].state = "failed".into();
                    f.steps[i].error = Some(e);
                    tx.execute("UPDATE tasks SET state='failed',finished=unixepoch() WHERE request=? AND state='ready'",[request]).map_err(err)?;
                }
            }
            save(&tx, &mut f)?;
        }
        tx.commit().map_err(err)?;
    }
}
