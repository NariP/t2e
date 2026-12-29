use super::*;
use crate::today::proposals::note;
use chrono::Local;
use chrono::TimeZone;

fn at(day: u32, hour: u32) -> i64 {
    Local
        .with_ymd_and_hms(2026, 12, day, hour, 0, 0)
        .earliest()
        .unwrap()
        .timestamp()
}

const LIMITS: Thresholds = Thresholds { low: 40, high: 80 };

fn fixture() -> (tempfile::TempDir, Connection) {
    let home = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(home.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org,connected) VALUES('p','project','Site','one',1),('b','bot','Planner','one',1);
         INSERT INTO threads(id,space_id,title) VALUES('t','p','Work'),('chat','b','Chat'),('job','p','Job');
         INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES('task','chat','job','Do it');",
    )
    .unwrap();
    (home, db)
}

fn say(db: &Connection, thread: &str, role: &str, body: &str, when: i64) -> i64 {
    db.execute(
        "INSERT INTO messages(thread_id,role,body,request) VALUES(?,?,?,?)",
        params![thread, role, body, format!("req-{when}-{role}")],
    )
    .unwrap();
    let id = db.last_insert_rowid();
    if role == "user" {
        note(db, id, when).unwrap();
    }
    id
}

fn feedback(db: &Connection, message: i64) -> Option<(i64, bool, String, String)> {
    db.query_row(
        "SELECT positivity,correction,source,methods FROM inferred_feedback WHERE message_id=?",
        [message],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )
    .optional()
    .unwrap()
}

fn count(db: &Connection, sql: &str) -> i64 {
    db.query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn the_correction_rules_come_from_the_declaration_file() {
    for text in [
        "아니 그거 말고 B로",
        "다시 해 줘",
        "그게 아니라 저쪽이요",
        "No, the other one",
    ] {
        assert!(is_correction(text).unwrap(), "{text}");
    }
    for text in [
        "좋아요 고마워",
        "아니면 내일 해도 돼?",
        "아니라고 생각해요?",
        "",
    ] {
        assert!(!is_correction(text).unwrap(), "{text}");
    }
    assert!(!is_correction(&format!("다시 해 {}", "x".repeat(500))).unwrap());
}

#[test]
fn an_explicit_correction_after_a_reply_is_scored_at_once_and_observed() {
    let (_home, db) = fixture();
    let first = say(&db, "t", "user", "아니 이건 처음 하는 말", at(3, 9));
    say(&db, "t", "assistant", "Here is the plan", at(3, 9));
    let fix = say(&db, "t", "user", "그게 아니라 B안으로 다시 해", at(3, 10));
    let fine = say(&db, "t", "user", "좋아요 고마워", at(3, 11));
    assert_eq!(feedback(&db, first), None);
    assert_eq!(feedback(&db, fine), None);
    let (score, correction, source, _) = feedback(&db, fix).unwrap();
    assert_eq!((score, correction, source.as_str()), (10, true, "rule"));
    assert_eq!(
        count(
            &db,
            &format!("SELECT correction FROM prompt_observations WHERE message_id={fix}")
        ),
        1
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM improvement_proposals WHERE reason='correction'"
        ),
        1
    );
}

#[test]
fn a_daily_batch_scores_each_reply_reaction_once_through_a_validated_schema() {
    let (_home, mut db) = fixture();
    say(&db, "t", "assistant", "Draft one ready", at(3, 8));
    let good = say(
        &db,
        "t",
        "user",
        "좋네요 이대로 진행해 주세요 contact@example.invalid",
        at(3, 9),
    );
    say(&db, "t", "assistant", "Draft two ready", at(3, 9));
    let meh = say(&db, "t", "user", "음 이 부분은 조금 애매해요", at(3, 10));
    let mut prompts = vec![];
    scan_with(&mut db, at(4, 5), LIMITS, |prompt| {
        prompts.push(prompt.to_owned());
        Ok(json!({"scores":[{"id":good,"positivity":90,"correction":false},{"id":meh,"positivity":55,"correction":false}]}))
    })
    .unwrap();
    assert_eq!(prompts.len(), 1);
    assert!(prompts[0].contains("\"scores\""));
    assert!(prompts[0].contains("Draft two ready"));
    assert!(!prompts[0].contains("contact@example.invalid"));
    assert_eq!(feedback(&db, good).unwrap().0, 90);
    assert_eq!(feedback(&db, meh).unwrap().0, 55);
    scan_with(&mut db, at(4, 6), LIMITS, |_| panic!("already scored")).unwrap();
    scan_with(&mut db, at(5, 6), LIMITS, |_| panic!("nothing new")).unwrap();
    assert_eq!(count(&db, "SELECT count(*) FROM prompt_observations"), 0);
}

#[test]
fn invalid_or_failed_batches_are_logged_as_json_and_retried_later() {
    let (_home, mut db) = fixture();
    say(&db, "t", "assistant", "Done", at(3, 8));
    let reaction = say(&db, "t", "user", "음 괜찮네요", at(3, 9));
    let mut tries = 0;
    scan_with(&mut db, at(4, 5), LIMITS, |_| {
        tries += 1;
        match tries {
            1 => Err("light model timed out".into()),
            2 => Ok(json!({"scores":[{"id":reaction + 100,"positivity":50,"correction":false}]})),
            _ => Ok(json!({"scores":[{"id":reaction,"positivity":"high"}]})),
        }
    })
    .unwrap();
    assert_eq!(tries, CALLS_PER_DAY as usize);
    assert_eq!(feedback(&db, reaction), None);
    let logged: Vec<(String, Value)> = {
        let mut q = db
            .prepare("SELECT outcome,record FROM feedback_log ORDER BY id")
            .unwrap();
        q.query_map([], |r| {
            Ok((
                r.get(0)?,
                serde_json::from_str(&r.get::<_, String>(1)?).unwrap(),
            ))
        })
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
    };
    assert_eq!(logged[0].0, "error");
    assert_eq!(logged[0].1["error"], "light model timed out");
    assert_eq!(logged[1].0, "invalid");
    assert!(logged[1].1["error"].as_str().unwrap().contains("not asked"));
    assert_eq!(logged[2].0, "invalid");
    scan_with(&mut db, at(5, 5), LIMITS, |_| {
        Ok(json!({"scores":[{"id":reaction,"positivity":70,"correction":false}]}))
    })
    .unwrap();
    assert_eq!(feedback(&db, reaction).unwrap().0, 70);
}

#[test]
fn low_scores_observe_and_teach_the_bot_while_high_scores_keep_the_methods_used() {
    let (_home, mut db) = fixture();
    let reply = say(
        &db,
        "chat",
        "assistant",
        "I checked with the vault token",
        at(3, 8),
    );
    let request: String = db
        .query_row("SELECT request FROM messages WHERE id=?", [reply], |r| {
            r.get(0)
        })
        .unwrap();
    db.execute(
        "INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES('chat',?1,'mcp__t2e__bots','{}',1),('chat',?1,'Read','{}',2),('chat',?1,'npm test','',3)",
        [&request],
    )
    .unwrap();
    let praise = say(&db, "chat", "user", "완벽해요 이 방식 좋아요", at(3, 9));
    say(&db, "job", "assistant", "Used the token again", at(3, 10));
    let complaint = say(
        &db,
        "job",
        "user",
        "음 토큰 쓰지 말라고 했잖아요",
        at(3, 11),
    );
    scan_with(&mut db, at(4, 5), LIMITS, |_| {
        Ok(json!({"scores":[
            {"id":praise,"positivity":95,"correction":false},
            {"id":complaint,"positivity":15,"correction":true,"lesson":{"key":"use-cli-not-token","text":"Use the logged-in CLI instead of the vault token"}}
        ]}))
    })
    .unwrap();
    let (_, _, _, methods) = feedback(&db, praise).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&methods).unwrap(),
        json!(["mcp__t2e__bots", "Read"])
    );
    assert!(feedback(&db, complaint).unwrap().1);
    assert_eq!(
        count(
            &db,
            &format!("SELECT correction FROM prompt_observations WHERE message_id={complaint}")
        ),
        1
    );
    let lessons = crate::today::bots::memory::load(&db, "b").unwrap().lessons;
    assert_eq!(lessons.len(), 1);
    assert_eq!(lessons[0].key, "use-cli-not-token");
    assert_eq!(lessons[0].origin, "feedback");
    let pending = crate::today::proposals::pending_for_tests(&db, "one");
    assert_eq!(
        pending,
        vec![(
            "skill".to_owned(),
            "Use the logged-in CLI instead of the vau".to_owned()
        )]
    );
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('today:one','today','Today','one');
        INSERT INTO threads(id,space_id,title) VALUES('day','today:one','Today');",
    )
    .unwrap();
    let title = pending[0].1.clone();
    crate::today::proposals::choose(&mut db, "one", "day", &title, &[]).unwrap();
    let id = crate::today::proposals::card(&db, "one", "day", &[]).unwrap()["id"]
        .as_i64()
        .unwrap();
    crate::today::proposals::decide(&mut db, "one", "day", id, "save", "claude", &[]).unwrap();
    let item = crate::skill_improvement::list_for_org(&db, "one", &[], &[])
        .unwrap()
        .pop()
        .unwrap();
    assert_eq!(item["applied_skill"], format!("repeat-{id}"));
    assert_eq!(item["applied_runner"], "claude");
}

#[test]
fn reactions_after_an_improvement_update_its_verification() {
    let (_home, mut db) = fixture();
    say(&db, "t", "assistant", "First answer", at(2, 8));
    say(&db, "t", "user", "다시 해 줘 이건 틀렸어요", at(2, 9));
    say(&db, "t", "assistant", "Second answer", at(2, 10));
    let count_rows = "SELECT count(*) FROM improvement_verifications";
    let mut asked = vec![];
    for hour in 11..16 {
        asked.push(say(
            &db,
            "t",
            "user",
            &format!("좋아요 {hour}"),
            at(3, hour),
        ));
        say(&db, "t", "assistant", "Next", at(3, hour));
    }
    scan_with(&mut db, at(4, 5), LIMITS, |_| {
        let scores: Vec<Value> = asked
            .iter()
            .map(|id| json!({"id":id,"positivity":85,"correction":false}))
            .collect();
        Ok(json!({ "scores": scores }))
    })
    .unwrap();
    assert_eq!(count(&db, count_rows), 0);
    db.execute("UPDATE improvement_proposals SET state='applied',applied_seq=(SELECT min(message_id) FROM inferred_feedback)",[]).unwrap();
    assert_eq!(
        crate::skill_improvement::refresh_verifications(&db, "one", "p").unwrap(),
        1
    );
    let metrics: Value = serde_json::from_str(
        &db.query_row(
            "SELECT metrics FROM improvement_verifications ORDER BY id DESC LIMIT 1",
            [],
            |r| r.get::<_, String>(0),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(metrics["before_samples"], 1);
    assert_eq!(metrics["after_samples"], 5);
    for hour in 16..18 {
        let id = say(&db, "t", "user", "fine", at(3, hour));
        db.execute("INSERT INTO inferred_feedback(message_id,reply,positivity,correction,source,at) VALUES(?,1,90,0,'model',1)",[id]).unwrap();
        assert_eq!(
            crate::skill_improvement::refresh_verifications(&db, "one", "p").unwrap(),
            1
        );
        assert_eq!(count(&db, count_rows), 1);
        assert_eq!(
            count(
                &db,
                "SELECT json_extract(metrics,'$.after_samples') FROM improvement_verifications"
            ),
            i64::from(hour) - 10
        );
        assert_eq!(
            crate::skill_improvement::refresh_verifications(&db, "one", "p").unwrap(),
            0
        );
    }
    assert_eq!(metrics["after_correction_rate"], 0.0);
    assert_eq!(metrics["rollback_recommended"], false);
}

#[test]
fn unified_today_correction_applies_lists_and_refreshes_under_personal() {
    let (_home, mut db) = fixture();
    db.execute_batch(
        "INSERT OR IGNORE INTO spaces(id,kind,name,org) VALUES('today','today','Today','');
        INSERT INTO threads(id,space_id,title) VALUES('day','today','Today');",
    )
    .unwrap();
    say(&db, "day", "assistant", "First answer", at(2, 8));
    let complaint = say(&db, "day", "user", "다시 해 줘 이건 틀렸어요", at(2, 9));
    say(&db, "day", "assistant", "Second answer", at(2, 10));
    let proposal = crate::skill_improvement::observe_correction(&db, "", "today", "day", complaint)
        .unwrap()
        .unwrap();
    crate::today::proposals::surface_improvement(
        &db,
        &crate::today::proposals::Improvement {
            org: "personal",
            day: "2026-12-02",
            id: proposal,
            space: "today",
            title: "Use concise replies",
            procedure: "Keep replies concise.",
            message: complaint,
        },
    )
    .unwrap();
    crate::today::proposals::choose(&mut db, "personal", "day", "Use concise replies", &[])
        .unwrap();
    let card_id = crate::today::proposals::card(&db, "personal", "day", &[]).unwrap()["id"]
        .as_i64()
        .unwrap();
    crate::today::proposals::decide(&mut db, "personal", "day", card_id, "save", "claude", &[])
        .unwrap();
    let mut asked = vec![];
    for hour in 11..16 {
        say(&db, "day", "assistant", "Reply", at(2, hour) - 1);
        asked.push(say(&db, "day", "user", "좋아 다음 단계 해 줘", at(2, hour)));
    }
    scan_with(&mut db, at(3, 5), LIMITS, |_| {
        let scores: Vec<_> = asked
            .iter()
            .map(|id| json!({"id":id,"positivity":90,"correction":false}))
            .collect();
        Ok(json!({ "scores": scores }))
    })
    .unwrap();
    let items = crate::skill_improvement::list_for_org(&db, "personal", &[], &[]).unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["org_scope"], "personal");
    assert_eq!(items[0]["applied_skill"], format!("repeat-{card_id}"));
    assert_eq!(items[0]["verification"]["after_samples"], 5);
    assert_eq!(
        crate::skill_improvement::refresh_verifications(&db, "", "today").unwrap(),
        0
    );
}

#[test]
fn a_day_sends_at_most_five_batches_of_twenty() {
    let (_home, mut db) = fixture();
    for n in 0..130 {
        say(&db, "t", "assistant", "Reply", at(3, 8));
        say(&db, "t", "user", &format!("반응 {n}"), at(3, 9));
    }
    let mut sizes = vec![];
    scan_with(&mut db, at(4, 5), LIMITS, |prompt| {
        let items: Value =
            serde_json::from_str(&prompt[prompt.rfind("\n\n").unwrap() + 2..]).unwrap();
        assert!(prompt.starts_with("Score how satisfied the user was with each AI reply"));
        assert!(prompt
            .contains("\nWrite lesson text in the language named by language in the input.\n"));
        assert_eq!(items["language"], "en");
        let ids: Vec<i64> = items["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["id"].as_i64().unwrap())
            .collect();
        sizes.push(ids.len());
        let scores: Vec<Value> = ids
            .iter()
            .map(|id| json!({"id":id,"positivity":60,"correction":false}))
            .collect();
        Ok(json!({ "scores": scores }))
    })
    .unwrap();
    assert_eq!(sizes, vec![BATCH; CALLS_PER_DAY as usize]);
    assert_eq!(count(&db, "SELECT count(*) FROM inferred_feedback"), 100);
}

#[test]
fn thresholds_come_from_preferences_and_fall_back_when_inconsistent() {
    assert_eq!(
        Thresholds::from_preferences(&json!({})),
        Thresholds { low: 40, high: 80 }
    );
    assert_eq!(
        Thresholds::from_preferences(&json!({"learning":{"low":30,"high":90}})),
        Thresholds { low: 30, high: 90 }
    );
    assert_eq!(
        Thresholds::from_preferences(&json!({"learning":{"low":90,"high":30}})),
        Thresholds { low: 40, high: 80 }
    );
}

#[test]
fn s5_feedback_remains_claimed_after_a_westward_date_change() {
    let (_root, mut db) = fixture();
    db.execute(
        "INSERT INTO feedback_scan(id,day,calls) VALUES(1,'2026-12-05',2)",
        [],
    )
    .unwrap();
    say(&db, "t", "assistant", "Draft ready", at(3, 8));
    say(&db, "t", "user", "좋네요 이대로 진행해 주세요", at(3, 9));
    assert!(tick(&mut db, at(4, 8), LIMITS).unwrap().is_some());
    scan_with(&mut db, at(4, 8), LIMITS, |_| {
        panic!("a previous date must not use another call")
    })
    .unwrap();
    let claims = db
        .query_row(
            "SELECT day||':'||calls FROM feedback_scan WHERE id=1",
            [],
            |row| row.get::<_, String>(0),
        )
        .unwrap();
    assert_eq!(claims, "2026-12-05:2");
}

#[test]
fn an_improvement_from_chat_reactions_is_summarised_in_the_display_language() {
    for (language, expected) in [
        ("en", "An improvement found in chat reactions."),
        ("ko", "대화 반응에서 나온 고칠 점"),
    ] {
        let (home, mut db) = fixture();
        crate::profile::ProfileRoot(home.path().into())
            .write("onboarding", &json!({ "language": language }))
            .unwrap();
        say(&db, "job", "assistant", "Used the token again", at(3, 10));
        let complaint = say(&db, "job", "user", "Stop using the token", at(3, 11));
        scan_with(&mut db, at(4, 5), LIMITS, |_| {
            Ok(json!({"scores":[
                {"id":complaint,"positivity":15,"correction":true,"lesson":{"key":"use-cli","text":"Use the logged-in CLI"}}
            ]}))
        })
        .unwrap();
        let summary: String = db
            .query_row(
                "SELECT json_extract(details,'$.summary') FROM proposal_details",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(summary, expected);
    }
}
