use super::*;
use chrono::{Days, Local, TimeZone};
fn scan_day(db: &mut Connection, now: i64) -> Result<Option<i64>> {
    scan::scan_with(db, now, |item| {
        Ok(
            json!({"same":true,"reason":"same work","title":item.kind,"summary":"Daily summary","procedure":"Collect reports and summarize."}),
        )
    })
}
fn at(day: u32, hour: u32) -> i64 {
    Local
        .with_ymd_and_hms(2026, 12, day, hour, 0, 0)
        .earliest()
        .unwrap()
        .timestamp()
}
fn seed(db: &Connection, thread: &str, day: u32, hour: u32, words: &str) {
    db.execute(
        "INSERT INTO messages(thread_id,role,body)VALUES(?,'user',?)",
        params![thread, words],
    )
    .unwrap();
    note(db, db.last_insert_rowid(), at(day, hour)).unwrap();
}
#[test]
fn once_per_local_day_caps_suggestions_and_keeps_selected_card_and_draft_within_organization() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Project','org'),('q','project','Q','org'),('today:org','today','Today','org'),('today:other','today','Today','other');INSERT INTO threads(id,space_id,title) VALUES('t','p','T'),('u','q','U'),('v','p','V'),('today-a','today:org','A'),('today-b','today:other','B');").unwrap();
    for (i, day) in [1, 2, 3].into_iter().enumerate() {
        for (request, hour, thread) in [
            ("prepare daily finance summary", 9, "t"),
            (
                "review duplicate database invoices",
                8 + i as u32,
                if i == 1 { "u" } else { "t" },
            ),
            ("polish landing page introduction", 13 + i as u32, "v"),
        ] {
            seed(&db, thread, day, hour, request);
        }
        let thread = ["t", "u", "v"][i];
        for action in ["collect", "summarize", "save"] {
            record(&db, "org", thread, "connector", action, at(day, 15)).unwrap();
        }
    }
    scan_day(&mut db, at(4, 3)).unwrap();
    assert!(pending(&db, "org", &[]).unwrap().is_empty());
    scan_day(&mut db, at(4, 4)).unwrap();
    assert_eq!(pending(&db, "org", &[]).unwrap().len(), 3);
    scan_day(&mut db, at(4, 18)).unwrap();
    assert_eq!(pending(&db, "org", &[]).unwrap().len(), 3);
    scan_day(&mut db, at(5, 6)).unwrap();
    let values = pending(&db, "org", &[]).unwrap();
    assert_eq!(values.len(), 4);
    let kinds = values
        .iter()
        .map(|p| p.kind.as_str())
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(
        kinds,
        ["bot", "routine", "script", "skill"].into_iter().collect()
    );
    assert!(pending(&db, "other", &[]).unwrap().is_empty());
    let id = values.iter().find(|v| v.kind == "bot").unwrap().id;
    let selector = format!("#{id}");
    assert!(choose(&mut db, "other", "today-b", &selector, &[]).is_err());
    choose(&mut db, "org", "today-a", &selector, &[]).unwrap();
    let first = card(&db, "org", "today-a", &[]).unwrap();
    assert_eq!(first["id"], id);
    let second = values.iter().find(|v| v.kind == "routine").unwrap().id;
    choose(&mut db, "org", "today-a", &format!("#{second}"), &[]).unwrap();
    assert!(decide(&mut db, "org", "today-a", id, "save", "codex", &[]).is_err());
    decide(&mut db, "org", "today-a", second, "save", "codex", &[]).unwrap();
    decide(&mut db, "org", "today-a", second, "save", "codex", &[]).unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM saved_requests", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let later = Local
        .timestamp_opt(at(5, 6), 0)
        .unwrap()
        .checked_add_days(Days::new(1))
        .unwrap()
        .timestamp();
    scan_day(&mut db, later).unwrap();
    assert_eq!(pending(&db, "org", &[]).unwrap().len(), 3);
}

#[test]
fn global_today_can_select_an_org_while_scoped_threads_keep_their_own_identity() {
    let temp = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(temp.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Project','corp'),('today:corp','today','Today','corp');INSERT INTO threads(id,space_id,title) VALUES('global','today','Today'),('work','p','Project'),('corp-today','today:corp','Today')").unwrap();
    assert!(validate_context(&db, "personal", "global", None).is_ok());
    assert!(validate_context(&db, "personal", "global", Some("p")).is_err());
    assert!(validate_context(&db, "personal", "work", Some("p")).is_err());
    assert!(validate_context(&db, "personal", "corp-today", None).is_err());
    assert!(validate_context(&db, "corp", "work", Some("p")).is_ok());
}

#[test]
fn a_selected_routine_opens_a_prefilled_editor_without_saving_plain_text() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('today:o','today','Today','o');
    INSERT INTO threads(id,space_id,title) VALUES('day','today:o','A');
    INSERT INTO today_proposals(id,org,title,state) VALUES(9,'o','Daily report','pending');
    INSERT INTO proposal_data VALUES(9,'o','routine','fp','[]','[]');",
    )
    .unwrap();
    choose(&mut db, "o", "day", "#9", &[]).unwrap();
    let result = decide(&mut db, "o", "day", 9, "save", "claude", &[]).unwrap();
    assert_eq!(result["open"], "routines");
    assert_eq!(result["prompt"], "Daily report");
    assert_eq!(
        db.query_row("SELECT count(*) FROM saved_requests", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn approved_skills_scripts_and_bot_proposals_use_real_stores_only_once() {
    let home = tempfile::tempdir().unwrap();
    let db = crate::test_support::legacy_database(home.path());
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('today','today','Today','');
        INSERT INTO threads(id,space,title) VALUES('day','today','Today');
        DROP TABLE proposal_details; DROP TABLE runner_returns;",
    )
    .unwrap();
    drop(db);
    let mut db = crate::workspace::model::database(home.path()).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM threads WHERE id='day' AND space_id='today' AND archived=0",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM runner_returns", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let create = json!({"schemaVersion":1,"kind":"connector","name":"Reports","packageId":"reports","version":"1.0.0","baseUrl":"https://catalog.example.invalid","actions":[{"id":"read","title":"Read","operation":"read","path":"/reports"}]});
    let context = json!({"organization":"personal"});
    let connector=crate::artifacts::handle(home.path(),json!({"op":"create","requestId":uuid::Uuid::new_v4(),"bundle":{"manifest":create,"files":{}},"context":context})).unwrap();
    let action = format!("{}/read", connector["id"].as_str().unwrap());
    for (id, kind) in [(1, "skill"), (2, "script"), (3, "bot")] {
        let source = if kind == "bot" { "work" } else { "personal" };
        db.execute(
            "INSERT INTO today_proposals VALUES(?,?,'Reports','pending')",
            params![id, source],
        )
        .unwrap();
        db.execute(
            "INSERT INTO proposal_data VALUES(?,?,?,?,'[]',?)",
            params![
                id,
                source,
                kind,
                kind,
                json!(["read", "read", "read"]).to_string()
            ],
        )
        .unwrap();
        let data = json!({"summary":"Summarize reports","procedure":"Collect and format reports","evidence":[action,action,action]});
        db.execute(
            "INSERT INTO proposal_details VALUES(?,'2026-12-16',?)",
            params![id, data.to_string()],
        )
        .unwrap();
        let selector = format!("#{id}");
        let org = super::super::proposal_org(
            &db,
            "all".into(),
            &super::super::Action::SelectSuggestion {
                thread: "day".into(),
                selector: selector.clone(),
            },
        )
        .unwrap();
        let selected = choose(&mut db, &org, "day", &selector, &[]).unwrap();
        assert_eq!(selected["state"], "pending");
        assert_eq!(
            db.query_row("SELECT count(*) FROM bot_proposals", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        if kind == "skill" {
            assert!(!home.path().join("runner-home").exists());
        }
        if kind == "script" {
            assert!(!home.path().join("studio/scripts/repeat-2").exists());
        }
        let action = super::super::Action::DecideSuggestion {
            thread: "day".into(),
            id,
            decision: "save".into(),
            runner: "claude".into(),
        };
        let parse = super::super::wire::parser(&action);
        let result = super::super::dispatch(&mut db, &org, action).unwrap();
        assert_eq!(result["state"], "saved");
        assert_eq!(
            serde_json::to_value(parse(result.clone()).unwrap()).unwrap(),
            result
        );
        decide(&mut db, &org, "day", id, "save", "claude", &[]).unwrap();
        match kind {
            "skill" => assert!(std::fs::read_to_string(
                home.path()
                    .join("runner-home/.claude/skills/repeat-1/SKILL.md")
            )
            .unwrap()
            .contains("Collect and format reports")),
            "script" => {
                let script = crate::artifacts::handle(
                    home.path(),
                    json!({"op":"get","id":result["script"],"context":context}),
                )
                .unwrap();
                assert_eq!(
                    script["bundle"]["manifest"]["calls"][2]["connector"],
                    connector["id"]
                );
            }
            _ => {
                let action=serde_json::from_value(json!({"kind":"bot","operation":{"kind":"creationCard","space":"today","proposal":1,"approve":null}})).unwrap();
                let actual = super::super::proposal_org(&db, "personal".into(), &action).unwrap();
                assert_eq!(actual, "work");
                assert_eq!(
                    super::super::dispatch(&mut db, &actual, action).unwrap()["status"],
                    "proposed"
                );
                assert_eq!(
                    db.query_row(
                        "SELECT count(*) FROM bot_proposals WHERE state='pending'",
                        [],
                        |r| r.get::<_, i64>(0)
                    )
                    .unwrap(),
                    1
                );
                assert_eq!(
                    db.query_row(
                        "SELECT count(*) FROM messages WHERE body LIKE '%t2e-bot%'",
                        [],
                        |r| r.get::<_, i64>(0)
                    )
                    .unwrap(),
                    1
                );
                assert_eq!(
                    db.query_row("SELECT count(*) FROM spaces WHERE kind='bot'", [], |r| r
                        .get::<_, i64>(0))
                        .unwrap(),
                    0
                );
            }
        }
    }
}

#[test]
fn global_briefing_ends_in_five_visible_text_choices_without_cards() {
    let home = tempfile::tempdir().unwrap();
    let root = crate::profile::ProfileRoot(home.path().to_owned());
    root.write(
        "preferences",
        &json!({"privacy":{"enabled":true,"organizations":["private"],"bots":["hidden"]}}),
    )
    .unwrap();
    let mut db = crate::workspace::model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO threads(id,space_id,title) VALUES('day','today','Today');")
        .unwrap();
    for id in 1..=8 {
        let org = if id == 8 { "private" } else { "personal" };
        let spaces = if id == 7 {
            json!(["hidden"])
        } else {
            json!([])
        };
        db.execute(
            "INSERT INTO today_proposals VALUES(?,?,?,'pending')",
            params![id, org, format!("Report {id}")],
        )
        .unwrap();
        db.execute(
            "INSERT INTO proposal_data VALUES(?,?,'routine',?,?,'[]')",
            params![id, org, id.to_string(), spaces.to_string()],
        )
        .unwrap();
    }
    let req = super::super::dialogue::Request {
        thread: "day".into(),
        organization: "all".into(),
        request: "daily".into(),
        kind: super::super::dialogue::Kind::Briefing,
        language: "ko".into(),
        text: "오늘 브리핑".into(),
    };
    super::super::dialogue::respond(&mut db, &req, &[], |prompt| {
        assert!(!prompt.contains("Report "));
        Ok("요약".into())
    })
    .unwrap();
    let body: String = db
        .query_row(
            "SELECT body FROM messages WHERE role='assistant'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(body.matches("제안 보기").count(), 5);
    assert!(body.contains("Report 6") && body.ends_with("(제안 보기 #2)"));
    assert!(
        !body.contains("t2e-suggestion")
            && !body.contains("Report 7")
            && !body.contains("Report 8")
    );
    assert!(card(&db, "personal", "day", &[]).unwrap().is_null());
    assert!(choose(&mut db, "personal", "day", "#7", &["hidden".into()]).is_err());
}

#[test]
fn negative_judgments_do_not_create_and_hidden_requests_are_never_rejudged() {
    let home = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Project','org');INSERT INTO threads(id,space_id,title) VALUES('t','p','T'),('day','today','D');").unwrap();
    for day in 1..=3 {
        seed(&db, "t", day, 9, "collect report totals");
    }
    let mut calls = 0;
    scan::scan_with(&mut db, at(4, 6), |_| {
        calls += 1;
        Ok(json!({"same":false,"reason":"different work"}))
    })
    .unwrap();
    assert_eq!(calls, 1);
    assert!(pending(&db, "org", &[]).unwrap().is_empty());
    scan_day(&mut db, at(5, 6)).unwrap();
    let id = pending(&db, "org", &[]).unwrap()[0].id;
    choose(&mut db, "org", "day", &format!("#{id}"), &[]).unwrap();
    decide(&mut db, "org", "day", id, "dismiss", "claude", &[]).unwrap();
    seed(&db, "t", 5, 10, "collect report totals today");
    scan::scan_with(&mut db, at(6, 6), |_| panic!("dismissed request")).unwrap();
    assert!(pending(&db, "org", &[]).unwrap().is_empty());
}

#[test]
fn light_tier_judges_today_evidence_and_names_the_proposal() {
    let home = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(home.path()).unwrap();
    let profile = crate::profile::ProfileRoot(home.path().to_owned());
    profile
        .write("onboarding", &json!({"runner":"claude"}))
        .unwrap();
    profile.write("preferences",&json!({"tierRunners":{"light":"codex"},"tiers":{"light":{"codex":{"model":"test-fast","effort":"low"}}}})).unwrap();
    db.execute_batch("INSERT INTO threads(id,space_id,title) VALUES('day','today','Today');")
        .unwrap();
    for day in 1..=3 {
        seed(
            &db,
            "day",
            day,
            9,
            "compile report totals contact@example.invalid",
        );
    }
    scan::scan_with(&mut db,at(4,5),|item|scan::judge_with(home.path(),item,|ctx,options|{
        assert_eq!(options.tier.as_deref(),Some("light"));
        assert_eq!(options.runner,crate::onboarding::RunnerId::Codex);
        assert_eq!(options.model(),"test-fast");
        assert!(ctx.agent.is_none());
        assert!(!ctx.prompt.contains("contact@example.invalid"));
        assert_eq!(ctx.prompt.matches("compile report totals").count(),3);
        let (instructions, data) = ctx.prompt.rsplit_once("\n\n").unwrap();
        assert!(instructions.is_ascii(), "{instructions}");
        assert!(instructions.contains("the language named by language"));
        assert_eq!(serde_json::from_str::<Value>(data).unwrap()["language"], "en");
        Ok(json!({"same":true,"reason":"같은 집계","title":"월별 합계","summary":"자료를 모아 합산합니다.","procedure":"목록의 총액을 집계하세요."}).to_string())
    })).unwrap();
    let proposals = pending(&db, "personal", &[]).unwrap();
    assert_eq!(proposals[0].title, "월별 합계");
}

#[test]
fn p78_a10_previous_automatic_entries_are_excluded_from_candidates() {
    let root = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Project','org');INSERT INTO threads(id,space_id,title) VALUES('t','p','T')").unwrap();
    for day in 1..=3 {
        let request = uuid::Uuid::new_v4().to_string();
        db.execute(
            "INSERT INTO restart_resume_links VALUES(?,'t','root')",
            [&request],
        )
        .unwrap();
        db.execute("INSERT INTO messages(thread_id,role,body,request)VALUES('t','user','Continue the prior request',?)",[&request]).unwrap();
        db.execute(
            "INSERT INTO proposal_activity VALUES(?,?)",
            params![db.last_insert_rowid(), at(day, 9)],
        )
        .unwrap();
    }
    assert!(candidates(&db, "org", 0).unwrap().is_empty());
}

fn long_prompt(opening: &str, day: u32) -> String {
    let tail: Vec<String> = (0..40)
        .map(|n| format!("detail{}x{}", day * 97 + n, n * 13 + day))
        .collect();
    format!("{opening} {}", tail.join(" "))
}

#[test]
fn long_prompts_that_open_with_the_same_intent_are_grouped_and_unrelated_ones_are_not() {
    let home = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Project','org');INSERT INTO threads(id,space_id,title) VALUES('t','p','T');").unwrap();
    let openings = [
        "주간 광고 성과 리포트를 정리해서 표로 만들어줘",
        "주간 광고 성과 리포트 정리해서 표로 만들어줘 부탁해",
        "이번에도 주간 광고 성과 리포트를 정리해서 표로 만들어줘",
    ];
    for (day, opening) in [1, 2, 3].into_iter().zip(openings) {
        seed(&db, "t", day, 9, &long_prompt(opening, day));
    }
    for (day, opening) in [
        (1, "새 로고 시안을 그려줘"),
        (2, "서버 로그에서 오류 원인 찾아줘"),
        (3, "다음 달 여행 일정 짜줘"),
    ] {
        seed(&db, "t", day, 15, &long_prompt(opening, day + 10));
    }
    let mut judged = vec![];
    scan::scan_with(&mut db, at(4, 6), |item| {
        judged.push(item.evidence.as_array().unwrap().len());
        Ok(json!({"same":true,"reason":"같은 리포트","title":"주간 리포트","summary":"광고 성과를 표로 정리","procedure":"성과를 모아 표로 만든다"}))
    })
    .unwrap();
    assert_eq!(judged, vec![3]);
    assert_eq!(pending(&db, "org", &[]).unwrap().len(), 1);
}

fn judgments(db: &Connection) -> Vec<(String, Value)> {
    let mut q = db
        .prepare("SELECT outcome,record FROM proposal_judgments ORDER BY id")
        .unwrap();
    q.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            serde_json::from_str(&r.get::<_, String>(1)?).unwrap(),
        ))
    })
    .unwrap()
    .collect::<rusqlite::Result<_>>()
    .unwrap()
}

#[test]
fn judge_errors_refusals_and_invalid_replies_are_logged_as_json_records() {
    let home = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Project','org');INSERT INTO threads(id,space_id,title) VALUES('t','p','T');").unwrap();
    for day in 1..=3 {
        seed(&db, "t", day, 8, "collect report totals");
        seed(&db, "t", day, 12, "translate product manual pages");
        seed(&db, "t", day, 17, "rename screenshot files neatly");
    }
    scan::scan_with(&mut db, at(4, 6), |item| {
        let text = item.evidence[0]["text"].as_str().unwrap();
        if text.contains("collect") {
            Err("light model timed out".into())
        } else if text.contains("translate") {
            Ok(json!({"same":false,"reason":"서로 다른 문서"}))
        } else {
            Ok(json!({"same":"yes","title":7}))
        }
    })
    .unwrap();
    assert!(pending(&db, "org", &[]).unwrap().is_empty());
    let logged = judgments(&db);
    let outcomes: Vec<&str> = logged.iter().map(|(o, _)| o.as_str()).collect();
    assert_eq!(outcomes, vec!["invalid", "different", "error"]);
    assert_eq!(logged[2].1["error"], "light model timed out");
    assert_eq!(logged[1].1["reason"], "서로 다른 문서");
    assert!(logged[0].1["error"].as_str().unwrap().contains("boolean"));
    assert!(logged[0].1["reply"].as_str().unwrap().contains("yes"));
    assert!(logged
        .iter()
        .all(|(_, r)| r["kind"] == "routine" && r["day"] == "2026-12-04"));
}

#[test]
fn the_judgment_log_keeps_only_the_latest_two_hundred_records() {
    let home = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(home.path()).unwrap();
    for n in 0..230 {
        scan::log_judgment(
            &db,
            "org",
            "2026-12-04",
            "skill",
            &format!("f{n}"),
            "error",
            json!({"error":n}),
        )
        .unwrap();
    }
    let (count, oldest): (i64, String) = db
        .query_row(
            "SELECT count(*),min(fingerprint) FROM proposal_judgments",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(count, 200);
    assert!(!db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM proposal_judgments WHERE fingerprint='f0')",
            [],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
    assert!(!oldest.is_empty());
}

#[test]
fn s5_proposals_remain_claimed_after_a_westward_date_change() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Project','org');
        INSERT INTO threads(id,space_id,title) VALUES('t','p','Project');
        INSERT INTO proposal_scan(org,day) VALUES('org','2026-12-09');",
    )
    .unwrap();
    for day in 4..=6 {
        seed(&db, "t", day, 9, "review duplicate database invoices");
    }
    tick_with(&mut db, at(8, 8), |_| {
        panic!("a previous date must not use another call")
    })
    .unwrap();
    let last = db
        .query_row("SELECT day FROM proposal_scan WHERE org='org'", [], |row| {
            row.get::<_, String>(0)
        })
        .unwrap();
    assert_eq!(last, "2026-12-09");
}

#[test]
fn intent_strips_particles_only_after_a_long_enough_stem() {
    assert_eq!(
        intent(&[
            "프로젝트에서".into(),
            "프로젝트를".into(),
            "집에".into(),
            "status".into()
        ]),
        BTreeSet::from([
            "프로젝트".to_string(),
            "집에".to_string(),
            "status".to_string()
        ])
    );
}

#[test]
fn improvements_reserve_discovery_and_a_full_org_does_not_block_another() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','P','a'),('q','project','Q','b');
    INSERT INTO threads(id,space_id,title) VALUES('t','p','T'),('u','q','U');").unwrap();
    for day in 1..=3 {
        for thread in ["t", "u"] {
            seed(&db, thread, day, 9, "review duplicate database invoices");
        }
    }
    for id in 1..=3 {
        let item = Improvement {
            org: "a",
            day: "2026-12-04",
            id,
            space: "p",
            title: "Improve",
            procedure: "Check",
            message: id + 100,
        };
        assert_eq!(surface_improvement(&db, &item).unwrap(), id <= 2);
    }
    scan_day(&mut db, at(4, 8)).unwrap();
    assert_eq!(pending(&db, "a", &[]).unwrap().len(), 3);
    assert_eq!(pending(&db, "b", &[]).unwrap().len(), 1);
    db.execute("DELETE FROM proposal_scan WHERE org='a'", [])
        .unwrap();
    scan_day(&mut db, at(4, 9)).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM proposal_scan WHERE org='a'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn full_daily_scan_in_one_org_leaves_the_next_org_available() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','P','a'),('q','project','Q','b');
    INSERT INTO threads(id,space_id,title) VALUES('t','p','T'),('u','q','U');").unwrap();
    for day in 1..=3 {
        seed(&db, "u", day, 9, "review duplicate database invoices");
        for request in [
            "prepare daily finance summary",
            "review duplicate database invoices",
            "polish landing page introduction",
        ] {
            seed(&db, "t", day, 9, request);
        }
    }
    scan_day(&mut db, at(4, 8)).unwrap();
    assert_eq!(pending(&db, "a", &[]).unwrap().len(), 3);
    assert_eq!(pending(&db, "b", &[]).unwrap().len(), 1);
}

#[test]
fn overview_filters_before_paging_and_dismiss_requires_visible_pending_state() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    for id in 1..=9 {
        let org = if id == 9 { "private" } else { "personal" };
        let spaces = if id == 8 {
            json!(["hidden"])
        } else {
            json!([])
        };
        db.execute(
            "INSERT INTO today_proposals VALUES(?,?,?,'pending')",
            params![id, org, format!("Report {id}")],
        )
        .unwrap();
        db.execute(
            "INSERT INTO proposal_data VALUES(?,?,'routine',?,?,'[]')",
            params![id, org, id.to_string(), spaces.to_string()],
        )
        .unwrap();
    }
    let orgs = ["private".to_owned()];
    let bots = ["hidden".to_owned()];
    let items = pending_overview(&db, None, &orgs, &bots).unwrap();
    assert_eq!(
        items.iter().map(|item| item.id).collect::<Vec<_>>(),
        vec![7, 6, 5, 4, 3, 2, 1]
    );
    assert_eq!(
        brief_items(&db, None, &orgs, &bots, false).unwrap().len(),
        5
    );
    let action = super::super::Action::DismissSuggestion { id: 7 };
    let org = super::super::proposal_org(&db, "all".into(), &action).unwrap();
    assert_eq!(org, "personal");
    assert!(dismiss(&mut db, "private", 7, &[]).is_err());
    assert!(dismiss(&mut db, &org, 8, &bots).is_err());
    assert_eq!(
        super::super::dispatch(&mut db, &org, action).unwrap(),
        Value::Null
    );
    assert_eq!(
        db.query_row("SELECT state FROM today_proposals WHERE id=7", [], |r| {
            r.get::<_, String>(0)
        })
        .unwrap(),
        "dismissed"
    );
    assert!(dismiss(&mut db, &org, 7, &[]).is_err());
}
