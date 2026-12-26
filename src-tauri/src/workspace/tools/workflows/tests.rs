use super::{
    driver::{tick, Tools},
    state::{self, Item, Outcome, Run, Status},
};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{cell::RefCell, collections::BTreeSet};
use uuid::Uuid;

#[derive(Default)]
struct Fake {
    seen: RefCell<Vec<Uuid>>,
}

impl Tools for Fake {
    fn read_only(&self, _: &Run, action: &str, _: &Value) -> bool {
        action == "sessions"
    }
    fn execute(&self, _: &Run, _: &str, items: &[Item]) -> Vec<(Uuid, Outcome)> {
        assert!(items.len() <= 3);
        items
            .iter()
            .map(|item| {
                let mut seen = self.seen.borrow_mut();
                let fail = [3, 7].contains(&item.input["n"].as_u64().unwrap_or_default())
                    && !seen.contains(&item.id);
                seen.push(item.id);
                let result = if fail {
                    Outcome::Failed("not sent".into())
                } else {
                    Outcome::Done(item.input.clone())
                };
                (item.id, result)
            })
            .collect()
    }
    fn observe(&self, _: &Run, _: &str, _: &str) -> state::Result<Option<Outcome>> {
        Ok(None)
    }
}

fn setup(test: bool) -> (Connection, Run, Fake) {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("../../../../schema.sql"))
        .unwrap();
    crate::sqlite_trace::attach(&db);
    setup_with(db, test)
}

fn setup_with(db: Connection, test: bool) -> (Connection, Run, Fake) {
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('wf-project','project','Fixture','example');
         INSERT INTO threads(id,space_id,title) VALUES('thread','wf-project','Fixture');",
    )
    .unwrap();
    let run = Run {
        id: Uuid::new_v4(),
        artifact: Uuid::new_v4(),
        revision: 1,
        title: "test".into(),
        org: "example".into(),
        thread_id: "thread".into(),
        auto: false,
        test,
        options: serde_json::from_value(
            json!({"runner":crate::onboarding::RunnerId::Claude,"model":"","effort":null}),
        )
        .unwrap(),
        parent: None,
        inputs: serde_json::from_value(json!({"items":(1..=9).collect::<Vec<_>>() })).unwrap(),
        steps: serde_json::from_value(json!([
            {"id":"read","do":"sessions","input":{}},
            {"id":"work","do":"generate","each":"{{inputs.items}}","input":{"n":"{{item}}"}}
        ]))
        .unwrap(),
        state: Status::Running,
        cursor: 0,
        items: Default::default(),
        checks: Default::default(),
        loops: Default::default(),
    };
    state::insert(&db, &run).unwrap();
    (db, run, Fake::default())
}

#[test]
fn retry_calls_only_two_failed_ids_out_of_nine() {
    let (db, run, tools) = setup(false);
    let epoch = Uuid::new_v4();
    for _ in 0..6 {
        tick(&db, run.id, epoch, &tools).unwrap();
    }
    let (before, mut failed) = state::load(&db, run.id).unwrap().unwrap();
    assert_eq!(failed.state, Status::Failed);
    let expected = failed.items["work"]
        .iter()
        .filter(|i| matches!(i.outcome, Outcome::Failed(_)))
        .map(|i| i.id)
        .collect::<BTreeSet<_>>();
    assert_eq!(expected.len(), 2);
    assert_eq!(tools.seen.borrow().len(), 10);
    failed.retry().unwrap();
    assert!(state::save(&db, &before, &failed).unwrap());
    for _ in 0..3 {
        tick(&db, run.id, Uuid::new_v4(), &tools).unwrap();
    }
    assert_eq!(
        tools.seen.borrow()[10..]
            .iter()
            .copied()
            .collect::<BTreeSet<_>>(),
        expected
    );
    assert_eq!(
        state::load(&db, run.id).unwrap().unwrap().1.state,
        Status::Done
    );
}

#[test]
fn test_mode_runs_reads_and_skips_all_generation_items() {
    let (db, run, tools) = setup(true);
    for _ in 0..7 {
        tick(&db, run.id, Uuid::new_v4(), &tools).unwrap();
    }
    let (_, saved) = state::load(&db, run.id).unwrap().unwrap();
    assert_eq!(saved.state, Status::Done);
    assert_eq!(tools.seen.borrow().len(), 1);
    assert_eq!(saved.items["work"].len(), 9);
    assert!(saved.items["work"]
        .iter()
        .all(|i| matches!(&i.outcome,Outcome::Planned(v) if v["tool"]=="generate")));
}

#[test]
fn restart_keeps_completed_receipts_and_never_replays_unknown_writes() {
    let temp = tempfile::tempdir().unwrap();
    let (db, run, tools) = setup_with(
        crate::workspace::model::database(temp.path()).unwrap(),
        false,
    );
    let epoch = Uuid::new_v4();
    tick(&db, run.id, epoch, &tools).unwrap();
    let (before, mut run) = state::load(&db, run.id).unwrap().unwrap();
    run.advance(crate::language::Language::English).unwrap();
    run.current_items().unwrap()[0].outcome = Outcome::Claimed { epoch, read: false };
    assert!(state::save(&db, &before, &run).unwrap());
    drop(db);
    let db = crate::workspace::model::database(temp.path()).unwrap();
    tick(&db, run.id, Uuid::new_v4(), &tools).unwrap();
    let (_, saved) = state::load(&db, run.id).unwrap().unwrap();
    assert!(matches!(saved.items["read"][0].outcome, Outcome::Done(_)));
    assert_eq!(saved.state, Status::Uncertain);
    assert_eq!(tools.seen.borrow().len(), 1);
}

#[test]
fn test_run_does_not_feed_invented_results_to_the_next_step() {
    let (db, run, tools) = setup(true);
    let (before, mut run) = state::load(&db, run.id).unwrap().unwrap();
    run.steps.push(
        serde_json::from_value(json!({
            "id":"join","do":"background_run","input":{"command":"Use {{ steps.work.results }}"}
        }))
        .unwrap(),
    );
    assert!(state::save(&db, &before, &run).unwrap());
    for _ in 0..9 {
        tick(&db, run.id, Uuid::new_v4(), &tools).unwrap();
    }
    let (_, saved) = state::load(&db, run.id).unwrap().unwrap();
    assert_eq!(tools.seen.borrow().len(), 1);
    let item = &saved.items["join"][0];
    assert_eq!(item.input["command"], "Use {{ steps.work.results }}");
    assert!(matches!(item.outcome, Outcome::Planned(_)));
}

#[test]
fn check_uses_item_ids_even_when_inputs_are_identical() {
    let (db, run, tools) = setup(false);
    let (before, mut run) = state::load(&db, run.id).unwrap().unwrap();
    run.inputs.insert("items".into(), json!([1, 1]));
    run.steps.push(
        serde_json::from_value(json!({"id":"pick","check":"{{steps.work.results}}","redo":"work"}))
            .unwrap(),
    );
    assert!(state::save(&db, &before, &run).unwrap());
    let epoch = Uuid::new_v4();
    for _ in 0..4 {
        tick(&db, run.id, epoch, &tools).unwrap();
    }
    let (before, mut run) = state::load(&db, run.id).unwrap().unwrap();
    let a = run.items["work"][0].id;
    let b = run.items["work"][1].id;
    assert_ne!(a, b);
    assert!(run
        .answer(
            "pick",
            &[(a, "accept".into()), (Uuid::new_v4(), "redo".into())].into()
        )
        .is_err());
    run.answer("pick", &[(a, "accept".into()), (b, "redo".into())].into())
        .unwrap();
    assert!(state::save(&db, &before, &run).unwrap());
    tick(&db, run.id, epoch, &tools).unwrap();
    assert_eq!(&tools.seen.borrow()[3..], &[b]);
}

#[test]
fn only_a_plain_request_turns_auto_mode_on() {
    for text in [
        "오토모드로 해줘",
        "Daily 오토 모드 켜줘",
        "turn on auto mode",
    ] {
        assert!(super::auto_words(text, true), "{text}");
    }
    for text in [
        "오토모드가 뭐야",
        "오토모드 켜면 어떻게 돼?",
        "오토모드 말고 하나씩 해줘",
        "오토모드 꺼줘",
        "실행해줘",
    ] {
        assert!(!super::auto_words(text, true), "{text}");
    }
    assert!(super::auto_words("오토모드 꺼줘", false));
}

fn at_work(run: &mut Run, outcomes: Vec<Outcome>) {
    run.cursor = 1;
    let rows = outcomes.into_iter().map(|outcome| Item {
        id: Uuid::new_v4(),
        input: json!({}),
        approved: false,
        request: Uuid::nil(),
        outcome,
    });
    run.items.insert("work".into(), rows.collect());
}

#[test]
fn a_task_a_workflow_waits_for_belongs_to_it_until_the_run_ends() {
    let (db, mut run, _) = setup(false);
    let (before, _) = state::load(&db, run.id).unwrap().unwrap();
    at_work(
        &mut run,
        vec![Outcome::Waiting {
            kind: "conversation".into(),
            id: "child".into(),
        }],
    );
    assert!(state::save(&db, &before, &run).unwrap());
    assert!(state::owns(&db, "thread", "child").unwrap());
    assert!(!state::owns(&db, "thread", "other").unwrap());
    assert!(!state::owns(&db, "elsewhere", "child").unwrap());
    let (before, mut run) = state::load(&db, run.id).unwrap().unwrap();
    run.state = Status::Stopped;
    assert!(state::save(&db, &before, &run).unwrap());
    assert!(!state::owns(&db, "thread", "child").unwrap());
}

#[test]
fn turning_auto_mode_on_releases_a_run_that_is_waiting_for_approval() {
    let (_, mut run, _) = setup(false);
    at_work(&mut run, vec![Outcome::Approval(json!({}))]);
    run.state = Status::Approval;
    run.set_auto(false);
    assert_eq!(run.state, Status::Approval);
    run.set_auto(true);
    assert!(run.auto);
    assert_eq!(run.state, Status::Running);
    assert!(matches!(run.items["work"][0].outcome, Outcome::Pending));
}

#[test]
fn an_unknown_send_continues_only_after_every_item_is_answered() {
    let (_, mut run, _) = setup(false);
    at_work(
        &mut run,
        vec![
            Outcome::Uncertain(String::new()),
            Outcome::Uncertain(String::new()),
        ],
    );
    run.state = Status::Uncertain;
    let ids: Vec<_> = run.items["work"].iter().map(|i| i.id).collect();
    assert!(run.resolve(Uuid::new_v4(), true).is_err());
    run.resolve(ids[0], false).unwrap();
    assert_eq!(run.state, Status::Uncertain);
    run.resolve(ids[1], true).unwrap();
    assert_eq!(run.state, Status::Running);
    assert!(matches!(run.items["work"][0].outcome, Outcome::Done(_)));
    assert!(matches!(run.items["work"][1].outcome, Outcome::Pending));
}

#[test]
fn a_finished_run_shows_the_results_of_its_last_step() {
    let (_, mut run, _) = setup(false);
    at_work(&mut run, vec![Outcome::Done(json!({"output":"film.mp4"}))]);
    assert_eq!(run.view()["results"], json!([]));
    run.cursor = run.steps.len();
    run.state = Status::Done;
    assert_eq!(run.view()["results"][0]["output"], "film.mp4");
}

#[test]
fn approving_items_runs_what_was_reviewed_and_leaves_the_rest() {
    let (_, mut run, _) = setup(false);
    let review = || Outcome::Approval(json!({"input":{"name":"tidy","version":2}}));
    at_work(&mut run, vec![review(), review(), review()]);
    run.state = Status::Approval;
    let ids: Vec<_> = run.items["work"].iter().map(|i| i.id).collect();
    assert!(run.approve(&[Uuid::new_v4()]).is_err());
    run.approve(&ids[..1]).unwrap();
    assert_eq!(run.state, Status::Running);
    run.approve(&ids[1..2]).unwrap();
    let rows = &run.items["work"];
    assert!(rows[0].approved && rows[1].approved && !rows[2].approved);
    assert_eq!(rows[0].input["version"], 2);
    assert!(matches!(rows[2].outcome, Outcome::Approval(_)));
    run.set_auto(true);
    assert!(matches!(run.items["work"][2].outcome, Outcome::Pending));
}

#[test]
fn long_results_are_shortened_on_the_card() {
    let (_, mut run, _) = setup(false);
    at_work(
        &mut run,
        vec![Outcome::Done(json!({"output":"a".repeat(9000)}))],
    );
    run.cursor = run.steps.len();
    run.state = Status::Done;
    let shown = run.view()["results"][0]["output"].as_str().unwrap().len();
    assert!(shown < 2100, "{shown}");
}

#[test]
fn a_check_directly_follows_the_step_it_repeats() {
    let steps = |middle: bool| {
        let mut rows = vec![
            json!({"id":"make","do":"sessions","each":"{{inputs.items}}","input":{}}),
            json!({"id":"look","check":"{{steps.make.results}}","redo":"make"}),
        ];
        if middle {
            rows.insert(1, json!({"id":"use","do":"sessions","input":{}}));
        }
        serde_json::from_value::<Vec<crate::artifacts::workflow_definition::Step>>(json!(rows))
            .unwrap()
    };
    let inputs = serde_json::from_value(json!({"items":{"type":"list"}})).unwrap();
    let check = |middle| crate::artifacts::workflow_definition::validate(&steps(middle), &inputs);
    assert!(check(false).is_ok());
    assert!(check(true).is_err());
}

#[test]
fn f04_08_workflow_treats_bot_consult_as_read_only_and_awaits_swarm_board() {
    let dir = tempfile::tempdir().unwrap();
    let (db, run, _) = setup_with(
        crate::workspace::model::database(dir.path()).unwrap(),
        false,
    );
    assert!(super::host::read_only(
        dir.path(),
        &json!({}),
        "bot_consult",
        &json!({"name":"QA","question":"status"})
    ));
    assert!(!super::host::read_only(
        dir.path(),
        &json!({}),
        "bot_team",
        &json!({"title":"Ship feature"})
    ));

    let steps: Vec<crate::artifacts::workflow_definition::Step> = serde_json::from_value(json!([
        {"id":"consult","do":"bot_consult","input":{"name":"QA","question":"Safe?"}},
        {"id":"team","do":"bot_team","input":{"title":"Ship feature"}}
    ]))
    .unwrap();
    let inputs = serde_json::from_value(json!({})).unwrap();
    assert!(crate::artifacts::workflow_definition::validate(&steps, &inputs).is_ok());

    let waiting = super::host::await_result(
        "bot_team",
        json!({"created":true,"state":"active","board":{"id":"wf-board-1"}}),
    );
    assert!(matches!(
        waiting,
        Outcome::Waiting { ref kind, ref id } if kind == "swarmBoard" && id == "wf-board-1"
    ));

    db.execute(
        "INSERT INTO swarm_boards(id,org,repo_root,title,created_at,staging_branch,state,summary,updated_at)
         VALUES('wf-board-1','example','/tmp/repo','Team WF',1,'team/wf-board-1','active',NULL,1)",
        [],
    )
    .unwrap();
    assert!(
        super::host::lookup_result(&db, &run, "swarmBoard", "wf-board-1")
            .unwrap()
            .is_none()
    );

    db.execute(
        "UPDATE swarm_boards SET state='done', summary='All merged' WHERE id='wf-board-1'",
        [],
    )
    .unwrap();
    let resolved = super::host::lookup_result(&db, &run, "swarmBoard", "wf-board-1")
        .unwrap()
        .unwrap();
    match resolved {
        Outcome::Done(v) => {
            assert_eq!(v["boardId"], "wf-board-1");
            assert_eq!(v["stagingBranch"], "team/wf-board-1");
            assert_eq!(v["summary"], "All merged");
        }
        other => panic!("unexpected outcome: {other:?}"),
    }
}

#[path = "flow_tests.rs"]
mod flow;

#[test]
fn a_code_step_is_named_as_a_risk_in_the_display_language() {
    let home = tempfile::tempdir().unwrap();
    let item = json!({"bundle":{"manifest":{"steps":[
        {"id":"calc","code":{"source":"export default x => x"}}
    ]}}});
    let risks = || super::risk_steps(home.path(), &json!({}), &item);
    assert_eq!(risks(), vec![json!({"id":"calc","tool":"Code"})]);
    crate::profile::ProfileRoot(home.path().into())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    assert_eq!(risks(), vec![json!({"id":"calc","tool":"코드"})]);
}
