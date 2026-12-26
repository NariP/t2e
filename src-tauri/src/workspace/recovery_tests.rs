use super::{action, lookup};
use crate::{
    onboarding::{
        profiles,
        RunnerId::{self, Claude, Codex, Gemini},
    },
    workspace::{
        model::{
            database,
            fallback::{
                self, ActiveProfileCrossRunnerStrategy, FallbackContext, FallbackStrategy,
                LocalRunnerReadiness,
            },
            followups, turn_with_options, Turn,
        },
        Options, USAGE_LIMIT,
    },
};
use rusqlite::Connection;
use serde_json::json;
use tempfile::tempdir;

fn conversation(db: &mut Connection) -> String {
    action(
        db,
        json!({"kind":"newThread","space":"today","title":"Recovery"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn fallback_requires_installation_and_login_and_never_rotates_profiles() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    db.execute_batch(crate::workspace::legacy_baseline::workspace::RUNNER_PROFILES)
        .unwrap();
    profiles::ensure_defaults(&db).unwrap();
    db.execute("INSERT INTO runner_profiles(id,runner,label,account_hint,is_active,created_at,updated_at) VALUES('prof_claude_spare','claude','Spare','fixture',0,0,0)",[]).unwrap();
    let strategy = ActiveProfileCrossRunnerStrategy::new(LocalRunnerReadiness);
    let select = |current: RunnerId| {
        strategy.select_next(&FallbackContext {
            profile_root: Some(root.path()),
            current,
            tried: &[],
        })
    };
    let ready = json!({"installed":true,"subscription":true});
    let configure = |codex, gemini| {
        std::fs::write(
            root.path().join("fixture-engines.json"),
            json!({"claude":ready,"codex":codex,"gemini":gemini}).to_string(),
        )
        .unwrap()
    };
    configure(ready.clone(), ready.clone());
    assert_eq!(select(Claude), Some(Codex));
    assert_eq!(select(Codex), Some(Gemini));
    assert_eq!(select(Gemini), Some(Claude));
    let offline = json!({"installed":true,"subscription":false});
    let missing = json!({"installed":false,"subscription":true});
    let source = Turn {
        id: conversation(&mut db),
        request: "source".into(),
        text: "Original".into(),
    };
    let options = Options::builtin(Claude);
    configure(offline.clone(), missing.clone());
    assert!(
        fallback::plan_with_strategy(&db, &source, &source.request, &options, &strategy)
            .unwrap()
            .is_none()
    );
    assert_eq!(followups::list(&db, &source.id).unwrap(), json!([]));
    for unavailable in [offline, missing] {
        configure(unavailable, ready.clone());
        assert_eq!(select(Claude), Some(Gemini));
    }
    let notice = fallback::plan_with_strategy(&db, &source, &source.request, &options, &strategy)
        .unwrap()
        .unwrap();
    assert!(notice.contains("Gemini"));
    let next = followups::claim(&mut db, &source.id).unwrap().unwrap();
    assert_eq!(next.options.runner, Gemini);
    assert!(next.options.custom_profile_id.is_none());
    assert_eq!(
        next.text,
        fallback::continue_prompt(crate::language::Language::English)
    );
    assert_eq!(
        profiles::active_profile(root.path(), Claude).unwrap().id,
        profiles::default_id(Claude)
    );
}

#[test]
fn fallback_finishes_the_limited_followup_before_later_requests_without_replaying_it() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let thread = conversation(&mut db);
    for text in ["first", "second", "third"] {
        followups::add(&db, &thread, text, Options::builtin(Claude)).unwrap();
    }
    let mut calls = Vec::new();
    followups::drain(
        &mut db,
        &thread,
        |db, turn, opts| {
            calls.push((turn.text.clone(), opts.runner));
            turn_with_options(db, turn, &opts, |_| {
                if turn.text == "first" {
                    return Err(USAGE_LIMIT.into());
                }
                Ok(format!("done {}", calls.len()))
            })
        },
        || {},
    )
    .unwrap();
    assert_eq!(
        calls,
        [
            ("first".into(), Claude),
            (
                fallback::continue_prompt(crate::language::Language::English).into(),
                Codex,
            ),
            ("second".into(), Claude),
            ("third".into(), Claude)
        ]
    );
    let feed = lookup(&db, json!({"kind":"messages","id":thread}));
    let messages: Vec<_> = feed
        .as_array()
        .unwrap()
        .iter()
        .map(|m| (m["role"].as_str().unwrap(), m["text"].as_str().unwrap()))
        .collect();
    assert_eq!(
        messages,
        [
            ("user", "first"),
            (
                "system",
                "Subscription limit reached. Continuing this conversation with Codex."
            ),
            ("assistant", "done 2"),
            ("user", "second"),
            ("assistant", "done 3"),
            ("user", "third"),
            ("assistant", "done 4")
        ]
    );
    assert_eq!(followups::list(&db, &thread).unwrap(), json!([]));
}

#[test]
fn followups_after_cli_failure_require_explicit_retry_and_skip_cancelled_work() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let thread = conversation(&mut db);
    let mut calls = Vec::new();
    let mut requests = Vec::new();
    let mut drain = |db: &mut Connection| {
        followups::drain(
            db,
            &thread,
            |db, turn, options| {
                calls.push(turn.text.clone());
                requests.push(turn.request.clone());
                turn_with_options(db, turn, &options, |_| {
                    if calls.len() <= 2 {
                        return Err("CLI exited 1".into());
                    }
                    Ok("done".into())
                })
            },
            || {},
        )
        .unwrap()
    };
    for text in ["retry", "cancel", "next"] {
        followups::add(&db, &thread, text, Options::builtin(Claude)).unwrap();
    }
    drain(&mut db);
    drop(db);
    let mut db = database(root.path()).unwrap();
    followups::recover(&db, &thread).unwrap();
    drain(&mut db);
    let failures = followups::list(&db, &thread).unwrap();
    assert_eq!(failures.as_array().unwrap().len(), 2);
    for (index, op) in [(0, "retry"), (1, "delete")] {
        let row = &failures[index];
        assert_eq!(row["state"], "failed");
        assert_eq!(row["error"], "CLI exited 1");
        let control =
            json!({"kind":"queueControl","thread":thread,"id":row["id"],"op":op,"text":""});
        action(&mut db, control.clone()).unwrap();
        assert!(action(&mut db, control).is_err());
    }
    drain(&mut db);
    drain(&mut db);
    assert_eq!(calls, ["retry", "cancel", "next", "retry"]);
    assert_ne!(requests[0], requests[3]);
    assert_eq!(followups::list(&db, &thread).unwrap(), json!([]));
}

#[test]
fn fallback_preserves_build_cells_until_every_runner_has_hit_its_limit() {
    let home = tempdir().unwrap();
    let mut db = database(home.path()).unwrap();
    crate::profile::ProfileRoot(home.path().to_owned())
        .write(
            "preferences",
            &json!({
                "tierRunners":{"build":"claude"},
                "tiers":{"build":{
                    "claude":{"model":"sonnet","effort":"low"},
                    "codex":{"model":"codex-build","effort":"medium"},
                    "gemini":{"model":"gemini-build","effort":"high"}
                }}
            }),
        )
        .unwrap();
    let turn = Turn {
        id: conversation(&mut db),
        request: "build-turn".into(),
        text: "Build".into(),
    };
    let options = Options::builtin(Claude).with_tier(home.path(), "build");
    let failure = turn_with_options(&mut db, &turn, &options, |_| Err(USAGE_LIMIT.into()));
    let mut calls = Vec::new();
    let outcome = fallback::continue_if_needed(&mut db, &turn, failure, |db, next, opts| {
        calls.push((opts.runner, opts.model().to_owned(), opts.effort_name()));
        turn_with_options(db, next, &opts, |_| Err(USAGE_LIMIT.into()))
    });
    assert_eq!(outcome.unwrap_err(), USAGE_LIMIT);
    assert_eq!(
        calls,
        vec![
            (Codex, "codex-build".into(), Some("medium")),
            (Gemini, "gemini-build".into(), Some("high"))
        ]
    );
    let second = fallback::target(&db, &turn.id, &turn.request)
        .unwrap()
        .unwrap();
    let third = fallback::target(&db, &turn.id, &second).unwrap().unwrap();
    assert_eq!(fallback::target(&db, &turn.id, &third).unwrap(), None);
    assert_eq!(
        fallback::root(&db, &turn.id, &third).unwrap(),
        Some(turn.request.clone())
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM runner_switch_attempts WHERE root=?",
            [&turn.request],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        3
    );
    assert_eq!(
        followups::list(&db, &turn.id)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn restarted_delegation_keeps_its_root_through_retry_and_reports_once() {
    use crate::workspace::model::{decisions, delegation, recover_after_restart};
    use rusqlite::params;

    let root = tempdir().unwrap();
    let folder = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let project = action(
        &mut db,
        json!({"kind":"connectProject","path":folder.path(),"org":"one"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('bot','bot','Planner','one');
        INSERT INTO threads(id,space_id,title) VALUES('parent','bot','Plan');",
    )
    .unwrap();
    let definition =
        json!({"name":"Planner","duty":"Plan","skills":[],"projects":[project],"runner":null});
    db.execute(
        "INSERT INTO bot_config(bot_id,definition,revision) VALUES('bot',?,1)",
        [definition.to_string()],
    )
    .unwrap();
    let task = "task-before-restart";
    let child = delegation::create(&db, "parent", &project, "Analyze Slack", task).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    db.execute(
        "INSERT INTO deliveries(request,thread_id,text,state) VALUES(?,?,'Analyze Slack','submitted')",
        params![task, child],
    )
    .unwrap();
    db.execute(
        "INSERT INTO thread_run_settings(thread_id,request,settings) VALUES(?,?,?)",
        params![
            child,
            task,
            json!({"runner":"codex","model":"fixture","effort":null}).to_string()
        ],
    )
    .unwrap();
    db.execute("INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES(?,?,'reading','',unixepoch())",params![child,task]).unwrap();
    drop(db);
    assert_eq!(
        recover_after_restart(root.path()).unwrap(),
        std::slice::from_ref(&child)
    );
    let mut db = database(root.path()).unwrap();
    let resumed = followups::claim(&mut db, &child).unwrap().unwrap();
    assert_ne!(resumed.request, task);
    let original = decisions::root_request(&db, &child, &resumed.request).unwrap();
    assert_eq!(original, task);
    assert!(delegation::is_task(&db, &child, &original).unwrap());
    assert_eq!(
        decisions::root_request(&db, "parent", &resumed.request).unwrap(),
        resumed.request
    );
    followups::finish(&db, &resumed, Err("dispatch interrupted")).unwrap();
    followups::control(&db, &child, resumed.id, followups::Control::Retry, "", None).unwrap();
    followups::drain(
        &mut db,
        &child,
        |db, turn, opts| {
            assert_ne!(turn.request, resumed.request);
            assert_eq!(decisions::root_request(db, &child, &turn.request)?, task);
            turn_with_options(db, turn, &opts, |_| Ok("Analysis complete".into()))
        },
        || {},
    )
    .unwrap();
    assert!(followups::list(&db, &child)
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty());
    let status: (String, bool) = db
        .query_row(
            "SELECT state,finished IS NOT NULL FROM tasks WHERE request=?",
            [task],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(status, ("done".into(), true));
    let reports: i64 = db
        .query_row(
            "SELECT count(*) FROM bot_receipts WHERE parent_thread_id='parent' AND body='Analysis complete'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(reports, 1);
}

#[test]
fn request_roots_follow_mixed_links_and_stop_at_cycles_or_eight_hops() {
    use crate::workspace::model::decisions::root_request;
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(
        "CREATE TABLE thread_decisions(thread_id TEXT,resume TEXT,root TEXT);
        INSERT INTO thread_decisions VALUES('t','decision','restart');",
    )
    .unwrap();
    assert_eq!(root_request(&db, "t", "decision").unwrap(), "restart");
    db.execute_batch(
        "CREATE TABLE restart_resume_links(thread_id TEXT,target TEXT,root TEXT);
        CREATE TABLE runner_switches(thread_id TEXT,target TEXT,root TEXT);
        INSERT INTO restart_resume_links VALUES('t','restart','switch');
        INSERT INTO runner_switches VALUES('t','switch','original');",
    )
    .unwrap();
    assert_eq!(root_request(&db, "t", "decision").unwrap(), "original");
    db.execute_batch("INSERT INTO thread_decisions VALUES('t','original','decision');")
        .unwrap();
    assert_eq!(root_request(&db, "t", "decision").unwrap(), "decision");
    for i in 0..10 {
        db.execute(
            "INSERT INTO runner_switches VALUES('t',?,?)",
            [i.to_string(), (i + 1).to_string()],
        )
        .unwrap();
    }
    assert_eq!(root_request(&db, "t", "0").unwrap(), "8");
}

#[test]
fn fixture_engines_require_a_test_or_isolated_environment() {
    use fallback::RunnerReadiness;
    let root = tempdir().unwrap();
    std::fs::write(
        root.path().join("fixture-engines.json"),
        json!({"claude":{"installed":true,"subscription":true}}).to_string(),
    )
    .unwrap();
    for (test, isolated, custom_root, expected_fixture) in [
        (false, false, false, false),
        (true, false, false, true),
        (false, true, false, true),
        (false, false, true, true),
    ] {
        let mut probed = false;
        let ready = LocalRunnerReadiness::ready_with_probe(
            Some(root.path()),
            Claude,
            fallback::fixture_allowed(test, isolated, custom_root),
            || {
                probed = true;
                false
            },
        );
        assert_eq!(probed, !expected_fixture);
        assert_eq!(ready, expected_fixture);
    }
    assert!(LocalRunnerReadiness.is_ready(Some(root.path()), Claude));
}

#[test]
fn tier_limit_tries_alternate_before_provider_and_returns_only_automatic_choices() {
    let home = tempdir().unwrap();
    let mut db = database(home.path()).unwrap();
    crate::profile::ProfileRoot(home.path().to_owned()).write("preferences",&json!({"tiers":{"review":{"claude":{"model":"sonnet","fallback":"opus","effort":"low"},"codex":{"model":"review-codex"}}}})).unwrap();
    let turn = Turn {
        id: conversation(&mut db),
        request: "review-request".into(),
        text: "Check".into(),
    };
    let options = Options::builtin(Claude).with_tier(home.path(), "review");
    let failure = turn_with_options(&mut db, &turn, &options, |_| Err(USAGE_LIMIT.into()));
    let mut calls = vec![];
    fallback::continue_if_needed(&mut db, &turn, failure, |db, next, opts| {
        calls.push((opts.runner, opts.model().to_owned()));
        turn_with_options(db, next, &opts, |_| {
            if opts.runner == Claude {
                Err(USAGE_LIMIT.into())
            } else {
                Ok("ok".into())
            }
        })
    })
    .unwrap();
    assert_eq!(
        calls,
        vec![(Claude, "opus".into()), (Codex, "review-codex".into())]
    );
}

#[test]
fn return_waits_for_last_window_and_never_overrides_manual_runner_after_restart() {
    for manual in [false, true] {
        let home = tempdir().unwrap();
        let mut db = database(home.path()).unwrap();
        let now = crate::test_support::NOW;
        let turn = Turn {
            id: conversation(&mut db),
            request: "limited".into(),
            text: "Check".into(),
        };
        for (bucket, percent, delay) in [("day", 100, 30), ("week", 99, 60), ("other", 15, 90)] {
            db.execute(
                "INSERT INTO usage_limits VALUES('claude',?,?,?,?,?)",
                rusqlite::params![
                    profiles::default_id(Claude),
                    bucket,
                    percent,
                    now + delay,
                    now
                ],
            )
            .unwrap();
        }
        let original = Options::builtin(Claude);
        let failed = turn_with_options(&mut db, &turn, &original, |_| Err(USAGE_LIMIT.into()));
        fallback::continue_if_needed(&mut db, &turn, failed, |db, t, opts| {
            turn_with_options(db, t, &opts, |_| Ok("ok".into()))
        })
        .unwrap();
        drop(db);
        let db = database(home.path()).unwrap();
        let next = Turn {
            id: turn.id,
            request: "next".into(),
            text: "continue".into(),
        };
        let resume = |runner, at| {
            fallback::for_turn(
                &db,
                home.path(),
                &next,
                Options::builtin(runner),
                now + at,
                &fallback::TestDefaultReadiness,
            )
            .unwrap()
            .0
            .runner
        };
        assert_eq!(resume(Codex, 31), Codex);
        if manual {
            assert_eq!(resume(Gemini, 41), Gemini);
            assert_eq!(resume(Codex, 61), Codex);
        } else {
            assert_eq!(resume(Codex, 61), Claude);
            assert_eq!(resume(Codex, 62), Codex);
        }
    }
}

#[test]
fn reselecting_the_automatic_runner_clears_return_even_after_quota_refresh() {
    let home = tempdir().unwrap();
    let mut db = database(home.path()).unwrap();
    let turn = Turn {
        id: conversation(&mut db),
        request: "limit".into(),
        text: "Check".into(),
    };
    let failure = turn_with_options(&mut db, &turn, &Options::builtin(Claude), |_| {
        Err(USAGE_LIMIT.into())
    });
    fallback::continue_if_needed(&mut db, &turn, failure, |db, t, opts| {
        turn_with_options(db, t, &opts, |_| Ok("ok".into()))
    })
    .unwrap();
    let next = Turn {
        id: turn.id,
        request: "user".into(),
        text: "again".into(),
    };
    db.execute(
        "INSERT INTO usage_limits VALUES('claude',?,'day',15,unixepoch()+500,unixepoch()+1)",
        [profiles::default_id(Claude)],
    )
    .unwrap();
    for manual in [true, false] {
        assert_eq!(
            fallback::next_options(&db, &next, Options::builtin(Codex), manual)
                .unwrap()
                .runner,
            Codex
        );
    }
    assert_eq!(
        db.query_row("SELECT count(*) FROM runner_returns", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn bot_composer_preview_matches_the_next_run_without_changing_saved_returns() {
    let home = tempdir().unwrap();
    let db = database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('lead-bot','bot','Lead','org');INSERT INTO threads(id,space_id,title) VALUES('lead-chat','lead-bot','Chat'),('plain','today','Plain');").unwrap();
    crate::profile::ProfileRoot(home.path().to_owned())
        .write(
            "preferences",
            &serde_json::json!({"tierRunners":{"lead":"gemini"},"tiers":{"lead":{
                "gemini":{"model":"gemini-lead","effort":"medium"},
                "codex":{"model":"codex-lead","effort":"high"}}}}),
        )
        .unwrap();
    let ask = |thread: &str, runner: &str, manual: bool| {
        crate::workspace::model::query(
            &db,
            serde_json::from_value(
                serde_json::json!({"kind":"leadRoute","id":thread,"runner":runner,"manual":manual}),
            )
            .unwrap(),
        )
    };
    assert_eq!(
        ask("lead-chat", "claude", false).unwrap(),
        serde_json::json!({"runner":"gemini","model":"gemini-lead","effort":"medium","source":"tier"})
    );
    assert_eq!(
        ask("lead-chat", "codex", true).unwrap(),
        serde_json::json!({"runner":"codex","model":"codex-lead","effort":"high","source":"manual"})
    );
    let saved = serde_json::to_string(&Options::builtin(Gemini)).unwrap();
    db.execute(
        "INSERT INTO runner_returns(thread_id,origin,profile,settings,target,reset,since) VALUES('lead-chat','old',?,?,'codex',?,0)",
        rusqlite::params![profiles::default_id(Gemini), saved, crate::test_support::FAR],
    )
    .unwrap();
    let before = db.total_changes();
    assert_eq!(
        ask("lead-chat", "codex", false).unwrap(),
        serde_json::json!({"runner":"codex","model":"codex-lead","effort":"high","source":"limit"})
    );
    db.execute("UPDATE runner_returns SET reset=1", []).unwrap();
    assert_eq!(
        ask("lead-chat", "codex", false).unwrap()["runner"],
        "gemini"
    );
    assert_eq!(db.total_changes(), before + 1);
    assert!(ask("plain", "claude", false).is_err());
}

fn p78_bot(db: &Connection) {
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('b','bot','Lead','org'),('p','project','Site','org');INSERT INTO threads(id,space_id,title) VALUES('chat','b','Chat');").unwrap();
    db.execute(
        "INSERT INTO bot_config(bot_id,definition)VALUES('b',?)",
        [
            json!({"name":"Lead","runner":"gemini","duty":"Plan","skills":[],"projects":[]})
                .to_string(),
        ],
    )
    .unwrap();
}
#[test]
fn p78_a6_bot_default_restores_configured_runner() {
    let home = tempdir().unwrap();
    let db = database(home.path()).unwrap();
    p78_bot(&db);
    let turn = Turn {
        id: "chat".into(),
        request: "turn".into(),
        text: "work".into(),
    };
    let preview = crate::workspace::model::query(
        &db,
        crate::workspace::model::Query::LeadRoute {
            id: "chat".into(),
            runner: Codex,
            manual: false,
        },
    )
    .unwrap();
    let actual = fallback::next_options(&db, &turn, Options::builtin(Codex), false).unwrap();
    assert_eq!(preview["runner"], "gemini");
    assert_eq!(actual.runner, Gemini);
    assert_eq!(preview["model"], actual.model());
}
#[test]
fn p78_a7_followup_preserves_manual_runner() {
    let home = tempdir().unwrap();
    let mut db = database(home.path()).unwrap();
    p78_bot(&db);
    db.execute(
        "INSERT INTO thread_run_settings VALUES('chat','previous',?)",
        [json!({"runner":"claude","model":"old"}).to_string()],
    )
    .unwrap();
    let request = uuid::Uuid::new_v4().to_string();
    action(&mut db,json!({"kind":"queueSubmission","request":request,"thread":"chat","text":"go","first":false,"attachments":[],"provider":"codex","manualRunner":true})).unwrap();
    drop(db);
    let mut db = database(home.path()).unwrap();
    let mut ran = false;
    followups::drain(
        &mut db,
        "chat",
        |_, _, opts| {
            ran = true;
            assert_eq!(opts.runner, Codex);
            assert_eq!(opts.tier.as_deref(), Some("lead"));
            Ok(())
        },
        || {},
    )
    .unwrap();
    assert!(ran);
}
#[test]
fn p78_a8_archived_parent_does_not_lose_design() {
    for (deletion, language, notice) in [
        (
            false,
            "en",
            "The parent chat was archived or deleted, so the design review was skipped.",
        ),
        (
            true,
            "en",
            "The parent chat was archived or deleted, so the design review was skipped.",
        ),
        (
            false,
            "ko",
            "부모 대화가 보관되었거나 삭제되어 설계 검토를 건너뛰었어요.",
        ),
    ] {
        let home = tempdir().unwrap();
        crate::profile::ProfileRoot(home.path().into())
            .write("onboarding", &json!({ "language": language }))
            .unwrap();
        let mut db = database(home.path()).unwrap();
        p78_bot(&db);
        let child = crate::workspace::model::delegation::create(&db, "chat", "p", "plan", "design")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let turn = Turn {
            id: child.clone(),
            request: "design".into(),
            text: "plan".into(),
        };
        let mut options = Options::builtin(Codex);
        options.tier = Some("design".into());
        turn_with_options(&mut db, &turn, &options, |_| {
            let other = database(home.path())?;
            other
                .execute(
                    if deletion {
                        "DELETE FROM threads WHERE id='chat'"
                    } else {
                        "UPDATE threads SET archived=1 WHERE id='chat'"
                    },
                    [],
                )
                .unwrap();
            Ok("design answer".into())
        })
        .unwrap();
        assert_eq!(db.query_row("SELECT count(*) FROM messages WHERE thread_id=? AND (body='design answer' OR (role='system' AND body=?))",rusqlite::params![&child, notice],|r|r.get::<_,i64>(0)).unwrap(),2);
        assert_eq!(
            db.query_row("SELECT count(*) FROM bot_design_reviews", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
}
#[test]
fn p78_a10_automatic_turns_do_not_count_as_repeat_requests() {
    let home = tempdir().unwrap();
    let mut db = database(home.path()).unwrap();
    p78_bot(&db);
    let key = || uuid::Uuid::new_v4().to_string();
    let routine = key();
    let bot = key();
    db.execute("INSERT INTO bot_auto(id,origin,bot_id,parent_thread_id,project_id,kind,phase,text,recommendation,state) VALUES(?,'x','b','chat','p','review','review','plan','check','running')",[&bot]).unwrap();
    db.execute(
        "INSERT INTO restart_resume_links VALUES(?,'chat','root')",
        [&routine],
    )
    .unwrap();
    for request in [routine, bot, key()] {
        let turn = Turn {
            id: "chat".into(),
            request,
            text: "prepare".into(),
        };
        turn_with_options(
            &mut db,
            &turn,
            &Options::builtin(Codex),
            |_| Ok("ok".into()),
        )
        .unwrap();
    }
    assert_eq!(
        db.query_row("SELECT count(*) FROM proposal_activity", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn p78_a9_fallback_does_not_block_concurrent_writes() {
    let home = tempdir().unwrap();
    let mut db = database(home.path()).unwrap();
    let turn = Turn {
        id: conversation(&mut db),
        request: "limited".into(),
        text: "work".into(),
    };
    fallback::CHECK_WRITE.set(true);
    let _ = turn_with_options(&mut db, &turn, &Options::builtin(Claude), |_| {
        Err(USAGE_LIMIT.into())
    });
    assert!(!fallback::CHECK_WRITE.get());
}
