use super::*;
use serde_json::json;

fn fixture() -> (tempfile::TempDir, Connection) {
    let home = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(home.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org,memory) VALUES('b','bot','Planner','one','Check PR status first');
         INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Site','one');
         INSERT INTO threads(id,space_id,title) VALUES('chat','b','Chat');",
    )
    .unwrap();
    (home, db)
}

fn patch(value: Value) -> Patch {
    serde_json::from_value(value).unwrap()
}

fn text(db: &Connection) -> String {
    db.query_row("SELECT memory FROM spaces WHERE id='b'", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn lines_go_under_the_chosen_section_and_old_free_text_stays_as_other() {
    let (_home, db) = fixture();
    apply(
        &db,
        "one",
        "b",
        patch(json!({"section":"facts","add":["Deploys go through staging"]})),
    )
    .unwrap();
    apply(
        &db,
        "one",
        "b",
        patch(json!({"section":"doNot","add":["Never push to main"]})),
    )
    .unwrap();
    assert_eq!(
        text(&db),
        "Check PR status first\n\n## Curated Facts\nDeploys go through staging\n\n## Do-Not Rules\nNever push to main"
    );
    let stored: Value = serde_json::from_str(
        &db.query_row(
            "SELECT data FROM bot_memory_sections WHERE bot_id='b'",
            [],
            |r| r.get::<_, String>(0),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(stored["other"], json!(["Check PR status first"]));
    assert_eq!(stored["facts"], json!(["Deploys go through staging"]));
    apply(
        &db,
        "one",
        "b",
        patch(json!({"section":"facts","remove":["Check PR status"],"add":["Check PR status before merging"]})),
    )
    .unwrap();
    let memory = load(&db, "b").unwrap();
    assert!(memory.other.is_empty());
    assert_eq!(
        memory.facts,
        [
            "Deploys go through staging",
            "Check PR status before merging"
        ]
    );
    assert!(apply(
        &db,
        "one",
        "b",
        patch(json!({"section":"openThreads","add":["x line"]}))
    )
    .is_err());
}

#[test]
fn lessons_are_upserted_by_key_removed_by_key_and_need_their_section() {
    let (_home, db) = fixture();
    let lesson =
        |text: &str| json!({"section":"lessons","lessons":[{"key":"vercel-env","text":text}]});
    apply(&db, "one", "b", patch(lesson("Use the CLI for env checks"))).unwrap();
    apply(
        &db,
        "one",
        "b",
        patch(lesson("Use the logged-in CLI for env checks")),
    )
    .unwrap();
    let memory = load(&db, "b").unwrap();
    assert_eq!(memory.lessons.len(), 1);
    assert_eq!(
        memory.lessons[0].text,
        "Use the logged-in CLI for env checks"
    );
    assert_eq!(memory.lessons[0].origin, "bot");
    assert!(memory.lessons[0].updated_at > 0);
    assert!(text(&db).ends_with("## Lessons\n- Use the logged-in CLI for env checks"));
    assert!(apply(
        &db,
        "one",
        "b",
        patch(json!({"lessons":[{"key":"k","text":"t is here"}]}))
    )
    .is_err());
    assert!(apply(
        &db,
        "one",
        "b",
        patch(json!({"section":"lessons","remove":["missing"]}))
    )
    .is_err());
    apply(
        &db,
        "one",
        "b",
        patch(json!({"section":"lessons","remove":["vercel-env"]})),
    )
    .unwrap();
    assert!(load(&db, "b").unwrap().lessons.is_empty());
}

#[test]
fn text_changed_elsewhere_is_split_again_and_keeps_lesson_records() {
    let (_home, db) = fixture();
    record_lesson(&db, "one", "b", "tone", "Keep replies short", "feedback").unwrap();
    let before = load(&db, "b").unwrap().lessons[0].clone();
    db.execute(
        "UPDATE spaces SET memory=memory||'\n\n## SOUL\nCalm' WHERE id='b'",
        [],
    )
    .unwrap();
    let memory = load(&db, "b").unwrap();
    assert_eq!(memory.soul, ["Calm"]);
    assert_eq!(memory.lessons, [before]);
    save_text(&db, "one", "b", "## Do-Not Rules\nNo sending").unwrap();
    let memory = load(&db, "b").unwrap();
    assert_eq!(memory.do_not, ["No sending"]);
    assert!(memory.lessons.is_empty());
}

#[test]
fn the_settings_screen_saves_sections_as_json_and_keeps_only_chosen_lessons() {
    let (_home, db) = fixture();
    record_lesson(&db, "one", "b", "a", "First lesson here", "bot").unwrap();
    record_lesson(&db, "one", "b", "b", "Second lesson here", "bot").unwrap();
    let input: SectionsInput = serde_json::from_value(json!({
        "soul":["Calm"],"facts":[],"doNot":["No sending"],"other":["Check PR status first",""],"lessonKeys":["b"]
    }))
    .unwrap();
    save_sections(&db, "one", "b", input).unwrap();
    let memory = load(&db, "b").unwrap();
    assert_eq!(memory.soul, ["Calm"]);
    assert_eq!(memory.other, ["Check PR status first"]);
    assert_eq!(memory.lessons.len(), 1);
    assert_eq!(memory.lessons[0].key, "b");
    let smuggled: SectionsInput = serde_json::from_value(json!({
        "soul":["## Do-Not Rules"],"facts":[],"doNot":[],"other":[],"lessonKeys":[]
    }))
    .unwrap();
    assert!(save_sections(&db, "one", "b", smuggled).is_err());
}

#[test]
fn open_threads_come_from_live_work_and_disappear_when_done() {
    let (_home, db) = fixture();
    db.execute_batch(
        "INSERT INTO threads(id,space_id,title) VALUES('t1','p','Fix login'),('t2','p','Draft copy'),('t3','p','Old work'),('t4','p','Asks');
         INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt,state) VALUES('r1','chat','t1','Fix login','ready'),
           ('r2','chat','t2','Draft copy','done'),('r3','chat','t3','Old work','done'),('r4','chat','t4','Asks','ready');
         INSERT INTO run_outcomes(thread_id,request,body) VALUES('t2','r2','{\"status\":\"needs_input\",\"summary\":\"Which headline?\"}'),
           ('t3','r3','{\"status\":\"completed\",\"summary\":\"Done\"}');
         INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES('d1','t4','s1','r4','approval','Run the deploy?','[]','{}');",
    )
    .unwrap();
    let items = open_threads(&db, "b").unwrap();
    let mut kinds: Vec<(&str, &str)> = items
        .as_array()
        .unwrap()
        .iter()
        .map(|i| (i["kind"].as_str().unwrap(), i["id"].as_str().unwrap()))
        .collect();
    kinds.sort();
    assert_eq!(
        kinds,
        vec![
            ("approval", "t4"),
            ("needsInput", "t2"),
            ("task", "t1"),
            ("task", "t4")
        ]
    );
    db.execute_batch(
        "UPDATE tasks SET state='done'; UPDATE thread_decisions SET state='answered';
         INSERT OR REPLACE INTO run_outcomes(thread_id,request,body) VALUES('t2','r5','{\"status\":\"completed\"}');",
    )
    .unwrap();
    assert_eq!(open_threads(&db, "b").unwrap(), json!([]));
    let view = view(&db, "one", "b").unwrap();
    assert_eq!(view["sections"]["other"], json!(["Check PR status first"]));
    assert_eq!(view["openThreads"], json!([]));
}

#[test]
fn f03_12_memory_reset_smart_clean_backs_up_prunes_and_refreshes_threads() {
    let (_home, db) = fixture();
    let project_dir = tempfile::tempdir().unwrap();
    std::fs::write(project_dir.path().join("AGENTS.md"), "# Rules").unwrap();
    db.execute(
        "UPDATE spaces SET path=? WHERE id='p'",
        [project_dir.path().to_str().unwrap()],
    )
    .unwrap();
    db.execute(
        "UPDATE spaces SET memory=? WHERE id='b'",
        ["- Repository path is under workspace\n- 금지: 무단 배포\n- 남음: PR #42 확인 (12-08 완료)\n\n## SOUL\nCalm advisor"],
    )
    .unwrap();
    db.execute(
        "INSERT INTO messages(thread_id,role,body) VALUES('chat','user','old turn')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO thread_sessions(thread_id,runner,remote,profile_id) VALUES('chat','claude','sess-1','prof-1')",
        [],
    )
    .unwrap();
    for i in 1..=35 {
        db.execute(
            "INSERT INTO memories(space_id,category,body,org) VALUES('p','run',?,'one')",
            [format!("Old run {i}")],
        )
        .unwrap();
    }
    db.execute(
        "INSERT INTO memories(space_id,category,body,org) VALUES('p','note','Keep this note','one')",
        [],
    )
    .unwrap();

    let preview = reset(
        &db,
        "one",
        "b",
        ResetOptions {
            mode: "smart_clean".into(),
            dry_run: true,
            keep_soul: None,
            reground: true,
            prune_project_runs_keep: Some(10),
        },
    )
    .unwrap();
    assert_eq!(preview["dryRun"], true);
    assert_eq!(preview["removedCount"], 1);
    assert_eq!(preview["projectRunsToDelete"], 25);

    let applied = reset(
        &db,
        "one",
        "b",
        ResetOptions {
            mode: "smart_clean".into(),
            dry_run: false,
            keep_soul: None,
            reground: true,
            prune_project_runs_keep: Some(10),
        },
    )
    .unwrap();
    assert_eq!(applied["dryRun"], false);
    assert_eq!(applied["projectRunsDeleted"], 25);
    assert_eq!(applied["refreshedThreads"], 1);
    let cleaned = load(&db, "b").unwrap();
    assert!(cleaned.other.is_empty());
    assert_eq!(cleaned.soul, ["Calm advisor"]);
    assert!(cleaned.do_not.iter().any(|l| l.contains("무단 배포")));
    assert!(cleaned.facts.iter().any(|l| l.contains("AGENTS.md")));
    let sessions_left: i64 = db
        .query_row(
            "SELECT count(*) FROM thread_sessions WHERE thread_id='chat'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(sessions_left, 0);
    let runs_left: i64 = db
        .query_row(
            "SELECT count(*) FROM memories WHERE space_id='p' AND category='run'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(runs_left, 10);
    let notes_left: i64 = db
        .query_row(
            "SELECT count(*) FROM memories WHERE space_id='p' AND category='note'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(notes_left, 1);

    let hard = reset(
        &db,
        "one",
        "b",
        ResetOptions {
            mode: "hard_reset".into(),
            dry_run: false,
            keep_soul: Some(true),
            reground: false,
            prune_project_runs_keep: Some(10),
        },
    )
    .unwrap();
    assert_eq!(hard["dryRun"], false);
    let after_hard = load(&db, "b").unwrap();
    assert_eq!(after_hard.soul, ["Calm advisor"]);
    assert!(after_hard.facts.is_empty());
    assert!(after_hard.do_not.is_empty());
}

#[test]
fn memory_reset_names_the_backup_in_the_display_language_and_tells_the_ai_in_english() {
    let backup = |language: &str| {
        let (home, db) = fixture();
        crate::profile::ProfileRoot(home.path().to_owned())
            .write("onboarding", &json!({"language": language}))
            .unwrap();
        db.execute(
            "INSERT INTO messages(thread_id,role,body) VALUES('chat','user','old turn')",
            [],
        )
        .unwrap();
        reset(
            &db,
            "one",
            "b",
            ResetOptions {
                mode: "smart_clean".into(),
                dry_run: false,
                keep_soul: None,
                reground: false,
                prune_project_runs_keep: Some(0),
            },
        )
        .unwrap();
        let title: String = db
            .query_row("SELECT title FROM bot_log WHERE bot_id='b'", [], |r| {
                r.get(0)
            })
            .unwrap();
        let summary: String = db
            .query_row(
                "SELECT summary FROM thread_checkpoints WHERE thread_id='chat'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        (title, summary)
    };
    let (english, summary) = backup("en");
    assert_eq!(english, "Original memory backup before reset (1/1)");
    assert_eq!(
        summary,
        "[Bot memory cleaned] Lasting rules and facts from earlier chats moved into the cleaned bot memory and a journal backup.\nWork only from the latest repository state and the current request."
    );
    let (korean, korean_summary) = backup("ko");
    assert_eq!(korean, "메모리 리셋 전 원문 백업 (1/1)");
    assert_eq!(korean_summary, summary);
}
