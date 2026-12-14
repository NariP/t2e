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
                LocalRunnerReadiness, CONTINUE_PROMPT,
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
    profiles::ensure_schema(&db).unwrap();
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
    assert_eq!(next.text, CONTINUE_PROMPT);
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
            (CONTINUE_PROMPT.into(), Codex),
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
