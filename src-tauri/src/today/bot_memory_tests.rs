use super::*;
use serde_json::json;

fn fixture() -> (tempfile::TempDir, Connection) {
    let home = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(home.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org,memory) VALUES('b','bot','Planner','one','Check PR status first');
         INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Site','one');
         INSERT INTO threads(id,space,title) VALUES('chat','b','Chat');",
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
            "SELECT data FROM bot_memory_sections WHERE bot='b'",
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
    assert_eq!(memory.lessons[0].source, "bot");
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
        "INSERT INTO threads(id,space,title) VALUES('t1','p','Fix login'),('t2','p','Draft copy'),('t3','p','Old work'),('t4','p','Asks');
         INSERT INTO tasks(request,parent,child,prompt,state) VALUES('r1','chat','t1','Fix login','ready'),
           ('r2','chat','t2','Draft copy','done'),('r3','chat','t3','Old work','done'),('r4','chat','t4','Asks','ready');
         INSERT INTO run_outcomes(thread,request,body) VALUES('t2','r2','{\"status\":\"needs_input\",\"summary\":\"Which headline?\"}'),
           ('t3','r3','{\"status\":\"completed\",\"summary\":\"Done\"}');
         INSERT INTO thread_decisions(id,thread,source,root,kind,prompt,choices,options) VALUES('d1','t4','s1','r4','approval','Run the deploy?','[]','{}');",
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
         INSERT OR REPLACE INTO run_outcomes(thread,request,body) VALUES('t2','r5','{\"status\":\"completed\"}');",
    )
    .unwrap();
    assert_eq!(open_threads(&db, "b").unwrap(), json!([]));
    let view = view(&db, "one", "b").unwrap();
    assert_eq!(view["sections"]["other"], json!(["Check PR status first"]));
    assert_eq!(view["openThreads"], json!([]));
}
