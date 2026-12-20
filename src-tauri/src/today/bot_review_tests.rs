use super::*;
use crate::workspace::transitions::immediate;
fn profile(mode: &str) -> (tempfile::TempDir, Connection) {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');
    INSERT INTO threads(id,space_id,title) VALUES('parent','b','Plan');").unwrap();
    db.execute(
        "INSERT INTO bot_config(bot_id,autonomous,definition)VALUES('b',?,?)",
        params![
            mode == "auto",
            json!({"name":"Planner","duty":"Plan","projects":["p"],"skills":[],"runner":"codex"})
                .to_string()
        ],
    )
    .unwrap();
    db.execute(
        "INSERT INTO bot_renderer_settings(bot_id,meta)VALUES('b',?)",
        [json!({"autonomy":mode}).to_string()],
    )
    .unwrap();
    (home, db)
}
fn task(db: &Connection, key: &str) -> String {
    model::delegation::create(db, "parent", "p", "Prepare notes", key).unwrap()["id"]
        .as_str()
        .unwrap()
        .into()
}
fn count(db: &Connection, sql: &str) -> i64 {
    db.query_row(sql, [], |r| r.get(0)).unwrap()
}
fn run(db: &mut Connection, turn: &Turn, tier: &str, reply: &str, readonly: bool) {
    let options =
        serde_json::from_value(json!({"runner":"codex","model":"fixture","tier":tier})).unwrap();
    model::turn_with_options(db, turn, &options, |ctx| {
        assert_eq!(ctx.agent.unwrap().read_only, readonly);
        Ok(reply.into())
    })
    .unwrap();
}
fn design(db: &mut Connection) -> String {
    let id = task(db, "plan");
    run(
        db,
        &Turn {
            id: id.clone(),
            request: "plan".into(),
            text: "Prepare notes".into(),
        },
        "design",
        "Design document",
        false,
    );
    id
}
#[test]
fn p67_suggest_groups_success_and_failure_and_claims_only_once() {
    let (_home, mut db) = profile("suggest");
    for (key, state) in [("a", "done"), ("b", "failed")] {
        let id = task(&db, key);
        for _ in 0..2 {
            model::delegation::report(&db, &id, key, key, state).unwrap();
        }
    }
    let report = claim(&mut db).unwrap().expect("lead report");
    assert_eq!(report.turn.id, "parent");
    assert!(
        report.turn.text.contains("2건")
            && report.turn.text.contains("실패")
            && report.turn.text.contains("완료")
    );
    assert!(claim(&mut db).unwrap().is_none());
    assert!(provide(&db, "parent", &report.turn.request, &json!({}))
        .unwrap()
        .is_none());
}
#[test]
fn p67_auto_batches_only_related_projects_and_quiet_does_not_run() {
    for mode in ["auto", "quiet"] {
        let (_home, mut db) = profile(mode);
        for key in ["first", "second"] {
            let id = task(&db, key);
            model::delegation::report(&db, &id, key, "ready", "done").unwrap();
        }
        let report = claim(&mut db).unwrap();
        if mode == "auto" {
            assert!(report.unwrap().turn.text.contains("2건"));
        } else {
            assert!(report.is_none());
        }
        assert!(claim(&mut db).unwrap().is_none());
    }
}
#[test]
fn p67_design_is_checked_read_only_then_corrected_in_place_and_stops_after_second_fix() {
    let (_home, mut db) = profile("auto");
    let id = design(&mut db);
    let first = claim(&mut db).unwrap().expect("independent review");
    assert_ne!(first.turn.id, "parent");
    assert_ne!(first.turn.id, id);
    assert!(
        first.turn.text.contains("Design document") && first.turn.text.contains("Prepare notes")
    );
    let fix="```t2e-review\n{\"verdict\":\"fix\",\"summary\":\"Missing input\",\"issues\":[{\"text\":\"Check empty names\",\"where\":\"form\"}]}\n```";
    run(&mut db, &first.turn, "review", fix, true);
    let correction = claim(&mut db).unwrap().unwrap();
    assert_eq!(correction.turn.id, id);
    assert!(correction.turn.text.contains("Check empty names"));
    model::delegation::report(&db, &id, "plan", "Duplicate design", "done").unwrap();
    assert!(claim(&mut db).unwrap().is_none());
    run(
        &mut db,
        &correction.turn,
        "design",
        "Corrected design",
        false,
    );
    let second = claim(&mut db).unwrap().unwrap();
    assert_eq!(second.turn.id, first.turn.id);
    assert!(second.turn.text.contains("Corrected design"));
    run(&mut db, &second.turn, "review", fix, true);
    assert!(claim(&mut db).unwrap().is_none());
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM messages WHERE thread_id='parent' AND body LIKE '%t2e-review%'"
        ),
        2
    );
    assert_eq!(count(&db,"SELECT count(*) FROM messages WHERE thread_id='parent' AND body LIKE '%decide%' AND body LIKE '%\"round\":2%'"),1);
}
#[test]
fn p67_pass_requires_user_choice_before_build_and_lists_the_real_gate() {
    let (_home, mut db) = profile("auto");
    design(&mut db);
    let check = claim(&mut db).unwrap().unwrap();
    run(
        &mut db,
        &check.turn,
        "review",
        "```t2e-review\n{\"verdict\":\"pass\",\"summary\":\"Ready\"}\n```",
        true,
    );
    let lead = claim(&mut db).unwrap().unwrap();
    let next =
        json!({"phase":"build","text":"Implement","recommendation":"Use the plan","risk":"read"});
    let saved = crate::today::bots::calls::next(&db, "parent", &lead.turn.request, &next).unwrap();
    assert_eq!(saved["state"], "ready");
    assert_eq!(claim(&mut db).unwrap().unwrap().turn.text, "Implement");

    let (_home2, mut db2) = profile("suggest");
    db2.execute("UPDATE bot_config SET autonomous=1 WHERE bot_id='b'", [])
        .unwrap();
    design(&mut db2);
    let check2 = claim(&mut db2).unwrap().unwrap();
    run(
        &mut db2,
        &check2.turn,
        "review",
        "```t2e-review\n{\"verdict\":\"pass\",\"summary\":\"Ready\"}\n```",
        true,
    );
    let lead2 = claim(&mut db2).unwrap().unwrap();
    let saved2 =
        crate::today::bots::calls::next(&db2, "parent", &lead2.turn.request, &next).unwrap();
    assert_eq!(saved2["state"], "gated");
    let pending = crate::today::bots::roster_index(&db2).unwrap()[0]["next"][0].clone();
    assert_eq!(pending["id"], saved2["id"]);
    assert_eq!(pending["design"], true);
    assert!(claim(&mut db2).unwrap().is_none());
    decide(&db2, "one", "b", pending["id"].as_str().unwrap(), true).unwrap();
    assert!(decide(&db2, "one", "b", pending["id"].as_str().unwrap(), true).is_err());
    assert_eq!(claim(&mut db2).unwrap().unwrap().turn.text, "Implement");
}
#[test]
fn p67_rejects_stale_or_paused_next_and_exposes_pending_recommendation() {
    let (_home, db) = profile("auto");
    db.execute_batch("INSERT INTO bot_auto(id,origin,bot_id,parent_thread_id,project_id,kind,phase,text,recommendation,state)VALUES('review','origin','b','parent','p','review','build','Report','','running')").unwrap();
    let saved = crate::today::bots::calls::next(
        &db,
        "parent",
        "review",
        &json!({"phase":"build","text":"Publish","recommendation":"Release now","risk":"publish"}),
    )
    .unwrap();
    assert!(saved["id"].is_string());
    let id = saved["id"].as_str().unwrap();
    assert_eq!(roster_index(&db).unwrap()[0]["next"][0]["id"], id);
    db.execute_batch("UPDATE bot_renderer_settings SET paused=1")
        .unwrap();
    assert!(decide(&db, "one", "b", id, true).is_err());
    db.execute_batch("UPDATE bot_renderer_settings SET paused=0")
        .unwrap();
    decide(&db, "one", "b", id, false).unwrap();
    assert!(decide(&db, "one", "b", id, true).is_err());
    assert_eq!(
        count(&db, "SELECT count(*) FROM bot_auto WHERE state='stopped'"),
        1
    );
}

#[test]
fn s4_bot_control_applies_approval_and_rejection() {
    use crate::today::bots::{control, Action};

    let (_home, mut db) = profile("auto");
    for (id, approve, expected) in [("accepted", true, "ready"), ("rejected", false, "stopped")] {
        db.execute(
            "INSERT INTO bot_auto(id,origin,bot_id,parent_thread_id,project_id,kind,phase,text,recommendation,state)
             VALUES(?1,?1,'b','parent','p','work','build','Inspect output','Proceed','gated')",
            [id],
        )
        .unwrap();
        control(
            &mut db,
            "one",
            Action::DecideNext {
                bot: "b".into(),
                id: id.into(),
                approve,
            },
            &[],
        )
        .unwrap();
        let state: String = db
            .query_row("SELECT state FROM bot_auto WHERE id=?", [id], |r| r.get(0))
            .unwrap();
        assert_eq!(state, expected);
    }
}

#[test]
fn s4_report_keeps_completion_until_its_branch_is_checked() {
    let (home, mut db) = profile("suggest");
    let first = task(&db, "first");
    let second = task(&db, "second");
    let tree = home.path().join("worktrees").join(&second);
    std::fs::create_dir_all(&tree).unwrap();
    let git = std::process::Command::new("git")
        .args(["init", "-q", "-b", "review-ready"])
        .current_dir(&tree)
        .output()
        .unwrap();
    assert!(git.status.success());
    db.execute(
        "INSERT INTO project_worktrees(thread_id,state) VALUES(?,'active')",
        [&second],
    )
    .unwrap();

    model::delegation::report(&db, &first, "first", "First done", "done").unwrap();
    let now = chrono::Utc::now().timestamp() + 5;
    let branches = receipts::ready_branches(&db, now).unwrap();
    let other = model::database(home.path()).unwrap();
    model::delegation::report(&other, &second, "second", "Second done", "done").unwrap();
    immediate(&db, |tx| {
        receipts::flush(tx, now, &Ok(Value::Null), &branches)
    })
    .unwrap();

    assert_eq!(count(&db, "SELECT count(*) FROM bot_receipts"), 2);
    assert_eq!(count(&db, "SELECT count(*) FROM bot_report_batches"), 0);
    let report = claim_at(&mut db, now).unwrap().unwrap();
    assert!(report.turn.text.contains("2건"));
    assert!(report.turn.text.contains("Worktree branch: review-ready"));
    assert_eq!(count(&db, "SELECT count(*) FROM bot_receipts"), 0);
    assert!(claim_at(&mut db, now).unwrap().is_none());
}

#[test]
fn p67_matching_single_or_group_wait_owns_the_report() {
    use crate::jobs::{WaitFor, WaitPolicy};
    for grouped in [false, true] {
        let (home, mut db) = profile("auto");
        let id = task(&db, "task");
        let session = WaitFor::Conversation { id: id.clone() };
        let wait = if grouped {
            WaitFor::Group {
                policy: WaitPolicy::AllSettled,
                targets: vec![session],
            }
        } else {
            session
        };
        let options = serde_json::from_value(json!({"runner":"codex","model":""})).unwrap();
        crate::jobs::park_conversation_until(
            home.path(),
            "parent",
            &wait,
            None,
            None,
            &options,
            "wait for task",
        )
        .unwrap();
        model::delegation::report(&db, &id, "task", "done", "done").unwrap();
        assert!(
            claim(&mut db).unwrap().is_none(),
            "wait_for must own this wake"
        );
    }
}
#[test]
fn p67_report_deadlines_survive_upgrade_and_resolved_approvals_disappear() {
    let (_home, db) = profile("suggest");
    let child = task(&db, "task");
    let other = task(&db, "other");
    let id = task(&db, "completed");
    let old = tempfile::tempdir().unwrap();
    let legacy = crate::test_support::legacy_copy(
        old.path(),
        &db,
        &[
            "spaces",
            "threads",
            "tasks",
            "bot_config",
            "bot_renderer_settings",
        ],
    );
    legacy
        .execute_batch(
            "DROP TABLE IF EXISTS bot_receipts; DROP TABLE IF EXISTS bot_design_reviews;",
        )
        .unwrap();
    drop(legacy);
    let mut db = model::database(old.path()).unwrap();
    use model::decisions::{open, settle, Opening, Settlement};
    immediate(&db, |tx| {
        for (key, thread) in [("task", &child), ("other", &other)] {
            open(
                tx,
                Opening::Card,
                params![key, thread, key, key, "approval", key, "[]", "{}"],
            )?;
        }
        settle(tx, Settlement::AnswerLive, ["answered", "approve", "other"])?;
        Ok(())
    })
    .unwrap();
    model::delegation::report(&db, &id, "completed", "finished", "done").unwrap();
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM bot_receipts WHERE due BETWEEN unixepoch()+4 AND unixepoch()+5"
        ),
        1
    );
    assert!(claim(&mut db)
        .unwrap()
        .unwrap()
        .turn
        .text
        .contains("finished"));
    assert!(claim(&mut db).unwrap().is_none());
    assert!(
        count(
            &db,
            "SELECT min(due)-unixepoch() FROM bot_receipts WHERE state='waiting'"
        ) >= 299
    );
    db.execute_batch("UPDATE bot_receipts SET due=0 WHERE state='waiting'")
        .unwrap();
    let report = claim(&mut db).unwrap().unwrap();
    assert!(
        report.turn.text.contains("승인 대기")
            && report.turn.text.contains(&child)
            && !report.turn.text.contains(&other)
    );
    assert!(claim(&mut db).unwrap().is_none());
}

#[test]
fn p67_batches_across_the_same_bots_chats_only_when_the_first_deadline_arrives() {
    let (_home, mut db) = profile("suggest");
    let first = task(&db, "a");
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES('latest','b','Latest')",
        [],
    )
    .unwrap();
    let other = model::delegation::create(&db, "latest", "p", "Check notes", "b").unwrap();
    model::delegation::report(&db, &first, "a", "A", "done").unwrap();
    model::delegation::report(&db, other["id"].as_str().unwrap(), "b", "B", "done").unwrap();
    db.execute("UPDATE bot_receipts SET due=100 WHERE request='a'", [])
        .unwrap();
    assert!(claim_at(&mut db, 99).unwrap().is_none());
    let report = claim_at(&mut db, 100).unwrap().unwrap();
    assert_eq!(report.turn.id, "latest");
    assert!(report.turn.text.contains("2건"));
    assert!(claim(&mut db).unwrap().is_none());
}
#[test]
fn p67_wait_registered_during_batch_delay_consumes_the_receipt() {
    let (home, mut db) = profile("suggest");
    let id = task(&db, "a");
    run(
        &mut db,
        &Turn {
            id: id.clone(),
            request: "a".into(),
            text: "Test".into(),
        },
        "build",
        "Done",
        false,
    );
    assert_eq!(count(&db, "SELECT count(*) FROM bot_receipts"), 1);
    let options = serde_json::from_value(json!({"runner":"codex","model":""})).unwrap();
    crate::jobs::park_conversation_until(
        home.path(),
        "parent",
        &crate::jobs::WaitFor::Conversation { id },
        None,
        None,
        &options,
        "wait for task",
    )
    .unwrap();
    assert_eq!(count(&db, "SELECT count(*) FROM bot_receipts"), 0);
    assert!(claim(&mut db).unwrap().is_none());
}
#[test]
fn p67_malformed_verdict_asks_before_proceeding_and_never_schedules_build() {
    let (_home, mut db) = profile("auto");
    design(&mut db);
    let check = claim(&mut db).unwrap().unwrap();
    run(&mut db, &check.turn, "review", "not a verdict", true);
    let retry = claim(&mut db).unwrap().unwrap();
    assert_eq!(retry.kind, "check");
    run(&mut db, &retry.turn, "review", "still no verdict", true);
    assert!(claim(&mut db).unwrap().is_none());
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM bot_design_reviews WHERE state='unclear'"
        ),
        1
    );
    assert_eq!(count(&db,"SELECT count(*) FROM messages WHERE thread_id='parent' AND body LIKE '%설계서%완성%' AND body LIKE '%확인하지 못%' AND body LIKE '%Prepare notes%'"),1);
}
#[test]
fn p67_approval_is_only_reported_once_per_run_without_waking_a_quiet_bot() {
    let (_home, mut db) = profile("quiet");
    let child = task(&db, "a");
    for key in ["first", "second"] {
        immediate(&db, |tx| {
            model::decisions::open(
                tx,
                model::decisions::Opening::Card,
                params![key, child, key, "a", "approval", "Approve", "[]", "{}"],
            )
        })
        .unwrap();
        db.execute_batch("UPDATE bot_receipts SET due=0 WHERE due IS NOT NULL")
            .unwrap();
        assert!(claim(&mut db).unwrap().is_none());
        immediate(&db, |tx| {
            model::decisions::settle(
                tx,
                model::decisions::Settlement::AnswerLive,
                params!["answered", "approve", key],
            )
        })
        .unwrap();
    }
    assert_eq!(count(&db,"SELECT count(*) FROM messages WHERE thread_id='parent' AND role='system' AND body='Approve'"),1);
}

#[test]
fn p67_moved_project_cannot_expose_or_approve_a_stale_gate() {
    let (_home, db) = profile("auto");
    db.execute_batch("INSERT INTO bot_auto(id,origin,bot_id,parent_thread_id,project_id,kind,phase,text,recommendation,state)VALUES('next','origin','b','parent','p','work','build','Publish','Publish notes','gated');
    UPDATE spaces SET org='two' WHERE id='p';").unwrap();
    assert!(gates(&db, "one", "b")
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty());
    assert!(decide(&db, "one", "b", "next", true).is_err());
}

#[test]
fn p67_wait_on_delegated_request_during_batch_delay_consumes_only_its_result() {
    let (home, mut db) = profile("suggest");
    let turn = Turn {
        id: task(&db, "finished"),
        request: "finished".into(),
        text: "Prepare notes".into(),
    };
    crate::jobs::with_slot(
        home.path(),
        &turn,
        crate::onboarding::RunnerId::Codex,
        true,
        || {
            run(&mut db, &turn, "build", "Done", false);
            Ok(())
        },
    )
    .unwrap();
    let other = task(&db, "unrelated");
    model::delegation::report(&db, &other, "unrelated", "Other", "done").unwrap();
    let options = serde_json::from_value(json!({"runner":"codex","model":""})).unwrap();
    crate::jobs::park_conversation_until(
        home.path(),
        "parent",
        &crate::jobs::WaitFor::Background { id: turn.request },
        None,
        None,
        &options,
        "wait for job",
    )
    .unwrap();
    assert_eq!(count(&db, "SELECT count(*) FROM bot_receipts"), 1);
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM bot_receipts WHERE request='unrelated'"
        ),
        1
    );
}

#[test]
fn review_accepts_clear_answers_without_the_exact_fence() {
    for reply in [
        r#"{"verdict":"PASS","summary":"Ready"}"#,
        "검토했어요.\n```json\n{\"verdict\":\" pass \",\"issues\":[]}\n```",
        "``` T2E-REVIEW\n{\"verdict\":\"통과\"}\n```",
        "**판정:** 통과",
        "PASS",
    ] {
        let (_home, mut db) = profile("auto");
        design(&mut db);
        let check = claim(&mut db).unwrap().unwrap();
        run(&mut db, &check.turn, "review", reply, true);
        assert_eq!(
            count(
                &db,
                "SELECT count(*) FROM bot_design_reviews WHERE state='passed' AND round=1"
            ),
            1,
            "{reply}"
        );
        assert_eq!(claim(&mut db).unwrap().unwrap().kind, "review");
        assert!(claim(&mut db).unwrap().is_none());
    }
}

#[test]
fn review_never_discards_problems_even_when_the_verdict_conflicts() {
    for reply in [
        r#"{"verdict":"pass","issues":[{"text":"Missing input","where":"form"}]}"#,
        "```t2e-review\n{\"verdict\":\"fix\",\"summary\":\"Missing input\",\"issues\":[]}\n```",
        "```json\n{\"verdict\":\"FIX\",\"issues\":[\"Missing input\"]}\n```",
        "판정: 수정 필요\n- Missing input",
    ] {
        let (_home, mut db) = profile("auto");
        let id = design(&mut db);
        let check = claim(&mut db).unwrap().unwrap();
        run(&mut db, &check.turn, "review", reply, true);
        let fix = claim(&mut db).unwrap().unwrap();
        assert_eq!(fix.kind, "fix", "{reply}");
        assert_eq!(fix.turn.id, id);
        assert!(fix.turn.text.contains("Missing input"));
        assert!(claim(&mut db).unwrap().is_none());
    }
}

fn missing_check(reply: Result<String>, reason: &str) {
    let (home, mut db) = profile("auto");
    design(&mut db);
    let first = claim(&mut db).unwrap().unwrap();
    let options =
        serde_json::from_value(json!({"runner":"codex","model":"fixture","tier":"review"}))
            .unwrap();
    let attempt = |db: &mut Connection, turn: &Turn| {
        model::turn_with_options(db, turn, &options, |ctx| {
            assert!(ctx.agent.unwrap().read_only);
            reply.clone()
        })
        .unwrap_err();
    };
    attempt(&mut db, &first.turn);
    model::delegation::report(
        &db,
        &first.turn.id,
        &first.turn.request,
        "duplicate",
        "failed",
    )
    .unwrap();
    drop(db);
    let mut db = model::database(home.path()).unwrap();
    let retry = claim(&mut db).unwrap().expect("retry");
    assert_eq!(retry.kind, "check");
    assert_eq!(retry.phase, "review");
    assert_eq!(retry.turn.text, first.turn.text);
    assert_eq!(retry.turn.id, first.turn.id);
    assert_ne!(retry.turn.request, first.turn.request);
    assert!(claim(&mut db).unwrap().is_none());
    attempt(&mut db, &retry.turn);
    assert!(claim(&mut db).unwrap().is_none());
    assert_eq!(
        count(&db, "SELECT count(*) FROM bot_auto WHERE kind='check'"),
        2
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM bot_design_reviews WHERE state='unclear' AND round=1"
        ),
        1
    );
    let card: String = db
        .query_row(
            "SELECT body FROM messages WHERE thread_id='parent' AND body LIKE '%t2e-review%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(card.contains(reason), "{card}");
    assert!(!card.contains("private-error"));
}

#[test]
fn review_failure_retries_only_the_check_once() {
    missing_check(Err("private-error".into()), "실패");
}

#[test]
fn review_cancelled_by_runner_retries_only_the_check_once() {
    missing_check(Err("사용자가 작업을 중단했어요.".into()), "중단");
}

#[test]
fn review_blank_reply_retries_only_the_check_once() {
    missing_check(Ok("  ".into()), "비어");
}

#[test]
fn review_retry_uses_the_corrected_design_and_keeps_the_second_round_limit() {
    let (_home, mut db) = profile("auto");
    design(&mut db);
    let fix = "```t2e-review\n{\"verdict\":\"fix\",\"issues\":[\"Missing input\"]}\n```";
    let check = claim(&mut db).unwrap().unwrap();
    run(&mut db, &check.turn, "review", "unclear", true);
    let retry = claim(&mut db).unwrap().unwrap();
    assert_eq!(retry.kind, "check");
    run(&mut db, &retry.turn, "review", fix, true);
    let correction = claim(&mut db).unwrap().unwrap();
    run(
        &mut db,
        &correction.turn,
        "design",
        "Corrected design",
        false,
    );
    let second = claim(&mut db).unwrap().unwrap();
    run(&mut db, &second.turn, "review", "no verdict", true);
    let again = claim(&mut db).unwrap().unwrap();
    assert_eq!(again.turn.text, second.turn.text);
    assert!(again.turn.text.contains("Corrected design"));
    run(&mut db, &again.turn, "review", fix, true);
    assert!(claim(&mut db).unwrap().is_none());
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM bot_design_reviews WHERE state='decide' AND round=2"
        ),
        1
    );
    assert_eq!(
        count(&db, "SELECT count(*) FROM bot_auto WHERE kind='fix'"),
        1
    );
}

#[test]
fn review_failure_before_start_retries_once_and_can_still_pass() {
    let (_home, mut db) = profile("auto");
    design(&mut db);
    let first = claim(&mut db).unwrap().unwrap();
    conclude(&db, &first, Err("runner unavailable".into())).unwrap();
    let retry = claim(&mut db).unwrap().unwrap();
    assert_eq!(retry.kind, "check");
    assert_eq!(retry.turn.text, first.turn.text);
    run(&mut db, &retry.turn, "review", "판정: PASS", true);
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM bot_design_reviews WHERE state='passed' AND round=1"
        ),
        1
    );
    assert_eq!(claim(&mut db).unwrap().unwrap().kind, "review");
    assert!(claim(&mut db).unwrap().is_none());
}

#[test]
fn review_cancellation_ignores_partial_verdict_and_does_not_restart_a_fix() {
    let (_home, mut db) = profile("auto");
    design(&mut db);
    let first = claim(&mut db).unwrap().unwrap();
    model::delegation::report(
        &db,
        &first.turn.id,
        &first.turn.request,
        "PASS",
        "cancelled",
    )
    .unwrap();
    let retry = claim(&mut db).unwrap().unwrap();
    assert_eq!(retry.kind, "check");
    run(
        &mut db,
        &retry.turn,
        "review",
        "판정: 수정 필요\n- Missing input",
        true,
    );
    let fix = claim(&mut db).unwrap().unwrap();
    assert_eq!(fix.kind, "fix");
    conclude(&db, &fix, Err("correction failed".into())).unwrap();
    assert!(claim(&mut db).unwrap().is_none());
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM bot_design_reviews WHERE state='decide'"
        ),
        1
    );
    assert_eq!(count(&db,"SELECT count(*) FROM messages WHERE thread_id='parent' AND body LIKE '%Missing input%' AND body LIKE '%decide%'"),1);
}

#[test]
fn review_ambiguous_or_broken_payloads_cannot_approve_implementation() {
    for reply in [
        "통과 여부를 판단할 수 없습니다.",
        "not a PASS",
        "PASS\n- Missing input",
        r#"{"verdict":"pass","issues":[{"unknown":"Missing input"}]}"#,
        r#"{"verdict":"pass","issues":["Missing input"]"#,
    ] {
        let (_home, mut db) = profile("auto");
        design(&mut db);
        let first = claim(&mut db).unwrap().unwrap();
        run(&mut db, &first.turn, "review", reply, true);
        assert_eq!(
            count(
                &db,
                "SELECT count(*) FROM bot_design_reviews WHERE state='passed'"
            ),
            0,
            "{reply}"
        );
        assert_eq!(
            count(&db, "SELECT count(*) FROM bot_receipts WHERE state='done'"),
            0
        );
    }
}

#[test]
fn report_visibility_one_summary_for_a_batch_even_after_restart() {
    let (home, mut db) = profile("suggest");
    for (key, state) in [("first", "done"), ("second", "failed")] {
        let child = task(&db, key);
        model::delegation::report(&db, &child, key, "raw result", state).unwrap();
    }
    let visible = "SELECT count(*) FROM messages WHERE thread_id='parent' AND internal=0";
    assert_eq!(count(&db, visible), 0);
    let report = claim(&mut db).unwrap().unwrap();
    assert!(report.turn.text.contains("2건"));
    run(&mut db, &report.turn, "lead", "summary", false);
    conclude(&db, &report, Ok(())).unwrap();
    drop(db);
    let mut db = model::database(home.path()).unwrap();
    assert!(claim(&mut db).unwrap().is_none());
    assert_eq!(count(&db, visible), 1);
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM messages WHERE thread_id='parent' AND internal=1 AND role='user'"
        ),
        1
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM messages WHERE thread_id='parent' AND body='summary' AND internal=0"
        ),
        1
    );
}

#[test]
fn report_visibility_falls_back_without_instructions() {
    for mode in ["suggest", "quiet", "paused", "limited"] {
        let (_home, mut db) = profile(mode);
        let child = task(&db, "first");
        if mode == "paused" {
            db.execute_batch("UPDATE bot_renderer_settings SET paused=1")
                .unwrap();
        }
        model::delegation::report(&db, &child, "first", "original", "done").unwrap();
        let job = claim(&mut db).unwrap();
        if mode == "suggest" {
            conclude(&db, &job.unwrap(), Err("limit".into())).unwrap();
        } else if mode == "limited" {
            let job = job.unwrap();
            let outcome = model::turn(&mut db, &job.turn, |_| {
                Err(crate::workspace::USAGE_LIMIT.into())
            });
            assert!(outcome.is_err());
            conclude(&db, &job, outcome).unwrap();
            assert_eq!(count(&db, "SELECT count(*) FROM followups"), 0);
        } else {
            assert!(job.is_none());
        }
        assert!(claim(&mut db).unwrap().is_none());
        assert_eq!(count(&db,"SELECT count(*) FROM messages WHERE thread_id='parent' AND internal=0 AND body='original'"),1);
        assert_eq!(
            count(
                &db,
                "SELECT count(*) FROM messages WHERE thread_id='parent' AND internal=0"
            ),
            1
        );
    }
}

#[test]
fn report_visibility_runner_error_and_approval_have_one_result() {
    for failed in [true, false] {
        let (_home, mut db) = profile("suggest");
        let child = task(&db, "first");
        immediate(&db, |tx| {
            model::decisions::open(
                tx,
                model::decisions::Opening::Card,
                params![
                    "approval",
                    child,
                    "first",
                    "first",
                    "approval",
                    "allow this?",
                    "[]",
                    "{}"
                ],
            )
        })
        .unwrap();
        db.execute_batch("UPDATE bot_receipts SET due=0").unwrap();
        let report = claim(&mut db).unwrap().unwrap();
        let outcome = model::turn(&mut db, &report.turn, |_| {
            if failed {
                Err("runner failed".into())
            } else {
                Ok("needs approval".into())
            }
        });
        conclude(&db, &report, outcome).unwrap();
        let page = model::feed::page(&db, "parent", None, None, None).unwrap();
        assert_eq!(page["messages"].as_array().unwrap().len(), 1);
        assert_eq!(
            page["messages"][0]["text"],
            if failed {
                "allow this?"
            } else {
                "needs approval"
            }
        );
        if !failed {
            assert_eq!(page["messages"][0]["reports"][0]["body"], "allow this?");
        }
        assert!(claim(&mut db).unwrap().is_none());
    }
}

#[test]
fn report_visibility_migrates_only_linked_messages_and_excludes_them_from_context() {
    let home = tempfile::tempdir().unwrap();
    let legacy = crate::test_support::legacy_database(home.path());
    let text = "[봇 보고] 1건\ninternal\n완료 · Prepare notes (p, child)\noriginal";
    legacy.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');
         INSERT INTO threads(id,space,title) VALUES ('parent','b','Plan'),('child','p','Prepare notes');
         INSERT INTO tasks(request,parent,child,prompt,state) VALUES('job','parent','child','Prepare notes','done');
         INSERT INTO messages(thread,role,body) VALUES('child','assistant','original');",
    )
    .unwrap();
    legacy.execute(
        "INSERT INTO bot_auto(id,origin,bot,parent,project,kind,phase,text,recommendation,state,target)
         VALUES('receipt','receipt','b','parent','p','report','review',?,'','done','parent')",
        [text],
    )
    .unwrap();
    legacy
        .execute(
            "INSERT INTO deliveries VALUES('receipt','parent',?,'done')",
            [text],
        )
        .unwrap();
    legacy.execute("INSERT INTO messages(thread,role,body,request) VALUES('parent','assistant','done'||char(10)||'Prepare notes'||char(10)||'original',NULL),('parent','user',?,'receipt'),('parent','assistant','summary',NULL),('parent','user','[봇 보고] 직접 쓴 글','own')",[text]).unwrap();
    results::migrate(&legacy).unwrap();
    results::migrate(&legacy).unwrap();
    drop(legacy);
    let db = model::database(home.path()).unwrap();
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM messages WHERE thread_id='parent'"
        ),
        4
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM messages WHERE thread_id='parent' AND internal=1"
        ),
        2
    );
    for context in [
        model::history::context(&db, "parent", false).unwrap().text,
        model::history::handoff(&db, "parent", "next", false)
            .unwrap()
            .unwrap(),
    ] {
        assert!(context.contains("직접 쓴 글") && context.contains("summary"));
        assert!(!context.contains("original"));
    }
}

#[test]
fn report_visibility_restart_during_summary_restores_only_original() {
    let (home, mut db) = profile("suggest");
    let child = task(&db, "job");
    let original = "full result ".repeat(200);
    model::delegation::report(&db, &child, "job", &original, "done").unwrap();
    let job = claim(&mut db).unwrap().unwrap();
    db.execute(
        "INSERT INTO deliveries VALUES(?,'parent',?,'submitted')",
        params![job.turn.request, job.turn.text],
    )
    .unwrap();
    db.execute(
        "INSERT INTO messages(thread_id,role,body,request,internal) VALUES('parent','user',?,?,1)",
        params![job.turn.text, job.turn.request],
    )
    .unwrap();
    db.execute("INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES('parent',?,'test','test',unixepoch())",[&job.turn.request]).unwrap();
    db.execute("INSERT INTO thread_run_settings VALUES('parent',?,'{\"runner\":\"codex\",\"model\":\"\"}')",[&job.turn.request]).unwrap();
    assert_eq!(
        model::feed::page(&db, "parent", None, None, None).unwrap()["reporting"],
        true
    );
    for _ in 0..2 {
        assert!(model::recover_after_restart(home.path())
            .unwrap()
            .is_empty());
        assert!(begin(home.path(), &mut db, true).unwrap().is_none());
        let page = model::feed::page(&db, "parent", None, None, None).unwrap();
        assert_eq!(page["messages"].as_array().unwrap().len(), 1);
        assert_eq!(page["messages"][0]["text"], original);
        assert_eq!(page["reporting"], false);
    }
}
#[test]
fn report_visibility_restores_the_hidden_flag_of_imported_notes_only() {
    let home = tempfile::tempdir().unwrap();
    let db = crate::test_support::legacy_database(home.path());
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('b','bot','Planner','one');
        INSERT INTO threads(id,space,title) VALUES('parent','b','Plan');
        INSERT INTO messages(id,thread,role,body) VALUES
        (901,'parent','user','[봇 보고] 맡긴 일 1건의 결과예요.\nraw'),
        (902,'parent','assistant','[맡긴 일 결과 원문]\nraw'),
        (903,'parent','user','[깨움] 기다린 시간이 지났어요.'),
        (904,'parent','user','[봇 보고] 이 말이 왜 보여?'),
        (905,'parent','user','[봇 보고] 맡긴 일 1건의 결과예요. 직접 쓴 글'),
        (906,'parent','user','[맡긴 알림] 알림 ID: 1');
        INSERT INTO migration_ids VALUES('message','a','901',x''),('message','b','902',x''),('message','c','903',x''),('message','d','904',x''),('message','f','906',x'');").unwrap();
    results::migrate(&db).unwrap();
    let hidden: String = db
        .query_row(
            "SELECT group_concat(id) FROM (SELECT id FROM messages WHERE thread='parent' AND internal=1 ORDER BY id)",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(hidden, "901,902,903");
}

#[test]
fn design_review_loop_carries_design_outcome_packet_and_typed_fix_envelope() {
    let (_home, mut db) = profile("auto");
    let id = task(&db, "plan");
    db.execute(
        "INSERT INTO run_outcomes(thread_id,request,body) VALUES(?,'plan',?)",
        params![
            id,
            json!({
                "source":"agent_report",
                "status":"completed",
                "summary":"Architecture spec saved in docs/design.md",
                "evidence":["wrote docs/design.md"],
                "remaining":[],
                "evidenceKind":"direct",
                "basis":"design output"
            })
            .to_string()
        ],
    )
    .unwrap();
    run(
        &mut db,
        &Turn {
            id: id.clone(),
            request: "plan".into(),
            text: "Prepare notes".into(),
        },
        "design",
        "Design document",
        false,
    );
    let first = claim(&mut db).unwrap().expect("review turn");
    let meta_json = first
        .turn
        .text
        .split_once("메타 패킷\n")
        .and_then(|(_, rest)| rest.lines().next())
        .unwrap();
    let check_packet: Value = serde_json::from_str(meta_json).unwrap();
    assert_eq!(check_packet["t2ePacket"], "design_check/v1");
    assert_eq!(check_packet["ref"], format!("thread:{id}"));
    assert_eq!(check_packet["outcome"]["t2ePacket"], "task_outcome/v1");

    let fix = "```t2e-review\n{\"verdict\":\"fix\",\"summary\":\"Missing validation\",\"issues\":[{\"text\":\"Handle empty form\",\"where\":\"form.rs\"}]}\n```";
    run(&mut db, &first.turn, "review", fix, true);
    let correction = claim(&mut db).unwrap().expect("fix turn");
    let review_json = correction.turn.text.lines().last().unwrap();
    let review_packet: Value = serde_json::from_str(review_json).unwrap();
    assert_eq!(review_packet["t2ePacket"], "design_review/v1");
    assert_eq!(review_packet["round"], 1);
    assert_eq!(review_packet["ref"], format!("thread:{}", first.turn.id));
    assert_eq!(review_packet["issues"][0]["text"], "Handle empty form");
}
