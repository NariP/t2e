use super::*;
use crate::artifacts::workflow_definition::{validate, Step};
use serde_json::Map;
use std::cell::Cell;

#[derive(Default)]
struct Calls {
    seen: RefCell<Vec<(String, Value)>>,
    down: Cell<bool>,
}

impl Tools for Calls {
    fn read_only(&self, _: &Run, action: &str, _: &Value) -> bool {
        action == "sessions"
    }
    fn execute(&self, _: &Run, action: &str, items: &[Item]) -> Vec<(Uuid, Outcome)> {
        items
            .iter()
            .map(|item| {
                let given = if action == state::CODE {
                    &item.input["input"]
                } else {
                    &item.input
                };
                self.seen.borrow_mut().push((action.into(), given.clone()));
                let number = |name: &str| given[name].as_f64().unwrap_or_default();
                let outcome = if self.down.get() {
                    Outcome::Failed("down".into())
                } else if given["x"].is_number() {
                    Outcome::Done(json!({"i":number("i") as i64 + 1,"sum":(number("sum")+number("x")) as i64}))
                } else if given["total"].is_number() {
                    Outcome::Done(json!({"avg":number("total")/number("i").max(1.0)}))
                } else {
                    Outcome::Done(given.clone())
                };
                (item.id, outcome)
            })
            .collect()
    }
    fn observe(&self, _: &Run, _: &str, _: &str) -> state::Result<Option<Outcome>> {
        Ok(None)
    }
}

fn steps(value: Value) -> Vec<Step> {
    serde_json::from_value(value).unwrap()
}

fn average() -> Vec<Step> {
    let code = |text: &str| json!({"language":"node","source":text});
    steps(json!([
        {"id":"loop",
         "repeat":{"while":{"left":"{{loop.i}}","op":"lt","right":"{{inputs.count}}"},"max":5,
                   "start":{"i":0,"sum":0},
                   "next":{"i":"{{steps.add.i}}","sum":"{{steps.add.sum}}"}},
         "steps":[
            {"id":"x","ask":"숫자 {{loop.i}}","type":"number"},
            {"id":"add","code":code("export default x => x"),
             "input":{"i":"{{loop.i}}","sum":"{{loop.sum}}","x":"{{steps.x.value}}"}}]},
        {"id":"avg","code":code("export default x => x"),
         "input":{"i":"{{steps.loop.i}}","total":"{{steps.loop.sum}}"}}
    ]))
}

fn start(steps: Vec<Step>, inputs: Value, test: bool) -> (Connection, Uuid, Calls) {
    let inputs: Map<String, Value> = serde_json::from_value(inputs).unwrap();
    validate(&steps, &inputs).unwrap();
    let (db, mut run, _) = setup(test);
    let (before, _) = state::load(&db, run.id).unwrap().unwrap();
    run.steps = steps;
    run.inputs = inputs;
    assert!(state::save(&db, &before, &run).unwrap());
    (db, run.id, Calls::default())
}

fn go(db: &Connection, id: Uuid, tools: &Calls) -> Run {
    for _ in 0..60 {
        tick(db, id, Uuid::new_v4(), tools).unwrap();
        let (_, run) = state::load(db, id).unwrap().unwrap();
        if run.state != Status::Running {
            return run;
        }
    }
    panic!("the run did not settle");
}

fn reply(db: &Connection, id: Uuid, value: Value) {
    let (before, mut run) = state::load(db, id).unwrap().unwrap();
    let key = run.view()["question"]["key"].as_str().unwrap().to_owned();
    run.reply(&key, &value).unwrap();
    assert!(state::save(db, &before, &run).unwrap());
}

#[test]
fn the_average_flow_asks_three_times_and_survives_a_restart() {
    let (db, id, tools) = start(average(), json!({"count":3}), false);
    for (round, number) in [3, 4, 5].into_iter().enumerate() {
        let run = go(&db, id, &tools);
        assert_eq!(run.state, Status::Ask);
        let view = run.view();
        assert_eq!(view["question"]["text"], format!("숫자 {round}"));
        assert_eq!(view["rounds"][0]["round"], round + 1);
        assert_eq!(view["marks"]["x"], "now");
        assert_eq!(tools.seen.borrow().len(), round);
        reply(&db, id, json!(number.to_string()));
    }
    let run = go(&db, id, &tools);
    assert_eq!(run.state, Status::Done);
    assert_eq!(run.view()["results"][0]["avg"], 4.0);
    assert_eq!(tools.seen.borrow().len(), 4);
}

#[test]
fn a_loop_can_run_zero_times_and_stops_at_its_limit() {
    let (db, id, tools) = start(average(), json!({"count":0}), false);
    let run = go(&db, id, &tools);
    assert_eq!(run.state, Status::Done);
    assert_eq!(run.view()["results"][0]["avg"], 0.0);

    for (language, said) in [
        (
            crate::language::Language::English,
            "Stopped after repeating more than 5 times.",
        ),
        (crate::language::Language::Korean, "5번을 넘겨 멈췄어요."),
    ] {
        crate::language::pretend_system_language(language);
        let (db, id, tools) = start(average(), json!({"count":9}), false);
        for _ in 0..5 {
            assert_eq!(go(&db, id, &tools).state, Status::Ask);
            reply(&db, id, json!(1));
        }
        let run = go(&db, id, &tools);
        assert_eq!(run.state, Status::Failed);
        assert_eq!(tools.seen.borrow().len(), 5);
        assert!(run.view()["steps"].to_string().contains(said));
    }
}

#[test]
fn both_sides_of_a_branch_run_only_when_chosen_and_share_their_result() {
    let flow = || {
        steps(json!([
            {"id":"size","if":{"left":"{{inputs.n}}","op":"gt","right":10},
             "then":[{"id":"pick","do":"generate","input":{"way":"big"}}],
             "else":[{"id":"pick","do":"generate","input":{"way":"small"}},
                     {"id":"extra","do":"generate","input":{"way":"extra"}}]},
            {"id":"last","do":"generate","input":{"got":"{{steps.pick.way}}"}}
        ]))
    };
    for (n, expected) in [(11, vec!["big"]), (10, vec!["small", "extra"])] {
        let (db, id, tools) = start(flow(), json!({"n":n}), false);
        assert_eq!(go(&db, id, &tools).state, Status::Done);
        let seen = tools.seen.borrow();
        let ways: Vec<_> = seen.iter().filter_map(|(_, i)| i["way"].as_str()).collect();
        assert_eq!(ways, expected);
        assert_eq!(seen.last().unwrap().1["got"], expected[0]);
    }
}

#[test]
fn a_failure_inside_a_loop_is_retried_in_the_same_round() {
    let flow = steps(json!([
        {"id":"each","repeat":{"while":{"left":"{{loop.i}}","op":"lt","right":3},"max":9,
                               "start":{"i":0},"next":{"i":"{{steps.add.i}}"}},
         "steps":[{"id":"add","do":"generate","input":{"i":"{{loop.i}}","x":1}}]}
    ]));
    let (db, id, tools) = start(flow, json!({}), false);
    while tools.seen.borrow().len() < 2 {
        tick(&db, id, Uuid::new_v4(), &tools).unwrap();
    }
    tools.down.set(true);
    let failed = go(&db, id, &tools);
    assert_eq!(failed.state, Status::Failed);
    assert_eq!(failed.view()["marks"]["add"], "failed");
    tools.down.set(false);
    let (before, mut run) = state::load(&db, id).unwrap().unwrap();
    run.retry().unwrap();
    assert!(state::save(&db, &before, &run).unwrap());
    assert_eq!(go(&db, id, &tools).state, Status::Done);
    let rounds: Vec<_> = tools
        .seen
        .borrow()
        .iter()
        .map(|(_, input)| input["i"].as_f64().unwrap())
        .collect();
    assert_eq!(rounds, [0.0, 1.0, 2.0, 2.0]);
}

#[test]
fn a_test_run_stops_where_the_way_is_unknown_and_runs_code_and_questions() {
    let flow = steps(json!([
        {"id":"name","ask":"이름"},
        {"id":"made","do":"generate","input":{"who":"{{steps.name.value}}"}},
        {"id":"calc","code":{"source":"export default x => x"},"input":{"who":"{{steps.name.value}}"}},
        {"id":"size","if":{"left":"{{steps.made.count}}","op":"gt","right":1},
         "then":[{"id":"after","do":"sessions","input":{}}]}
    ]));
    let (db, id, tools) = start(flow, json!({}), true);
    assert_eq!(go(&db, id, &tools).state, Status::Ask);
    reply(&db, id, json!("하나"));
    let run = go(&db, id, &tools);
    assert_eq!(run.state, Status::Done);
    let seen = tools.seen.borrow();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].1["who"], "하나");
    let shown = run.view()["steps"].to_string();
    assert!(
        shown.contains("unknown") && !shown.contains("\"after\""),
        "{shown}"
    );
}

#[test]
fn answers_are_checked_against_the_question_on_screen() {
    let flow = steps(json!([
        {"id":"pick","ask":"어느 쪽?","type":"choice","choices":["가","나"]},
        {"id":"many","ask":"몇 개?","type":"number"}
    ]));
    let (db, id, tools) = start(flow, json!({}), false);
    let mut run = go(&db, id, &tools);
    assert!(run.reply("pick", &json!("다")).is_err());
    assert!(run.reply("many", &json!("가")).is_err());
    run.reply("pick", &json!("가")).unwrap();
    run.advance(crate::language::Language::English).unwrap();
    assert!(run.reply("many", &json!("여러 개")).is_err());
    run.reply("many", &json!("1,200")).unwrap();
    let Outcome::Done(value) = &run.items["many"][0].outcome else {
        panic!("the answer was not kept");
    };
    assert_eq!(value["value"], 1200);
}

#[test]
fn definitions_reject_values_that_may_not_exist() {
    let check = |value: Value| validate(&steps(value), &Map::new());
    let only_then = json!([
        {"id":"a","if":{"left":1,"op":"eq","right":1},"then":[{"id":"b","do":"sessions","input":{}}]},
        {"id":"c","do":"sessions","input":{"x":"{{steps.b.x}}"}}
    ]);
    assert!(check(only_then).is_err());
    let inside = |next: Value, input: Value| {
        json!([{"id":"r","repeat":{"while":{"left":"{{loop.i}}","op":"lt","right":2},"max":3,
                 "start":{"i":0},"next":next},
                "steps":[{"id":"b","do":"sessions","input":input}]}])
    };
    assert!(check(inside(
        json!({"i":"{{steps.b.i}}"}),
        json!({"n":"{{loop.i}}"})
    ))
    .is_ok());
    assert!(check(inside(json!({"other":1}), json!({}))).is_err());
    assert!(check(inside(json!({}), json!({"n":"{{loop.other}}"}))).is_err());
    let outside = json!([{"id":"b","do":"sessions","input":{"n":"{{loop.i}}"}}]);
    assert!(check(outside).is_err());
    let code = |source: Value| check(json!([{"id":"c","code":source}]));
    assert!(code(json!({"source":"export default () => 1"})).is_ok());
    assert!(code(json!({"file":"tools/cut.mjs"})).is_ok());
    for bad in [
        json!({}),
        json!({"file":"../cut.mjs"}),
        json!({"file":"/tmp/cut.mjs"}),
        json!({"source":"x","file":"a.mjs"}),
    ] {
        assert!(code(bad).is_err());
    }
    let mut deep = json!([{"id":"s","do":"sessions","input":{}}]);
    for depth in 0..4 {
        deep = json!([{"id":format!("d{depth}"),"if":{"left":1,"op":"eq","right":1},"then":deep}]);
        assert_eq!(check(deep.clone()).is_ok(), depth < 3);
    }
}

#[test]
fn only_recent_rounds_are_kept() {
    let flow = steps(json!([
        {"id":"each","repeat":{"while":{"left":"{{loop.i}}","op":"lt","right":30},"max":50,
                               "start":{"i":0},"next":{"i":"{{steps.add.i}}"}},
         "steps":[{"id":"add","do":"generate","input":{"i":"{{loop.i}}","x":1}}]}
    ]));
    let (db, id, tools) = start(flow, json!({}), false);
    for _ in 0..80 {
        tick(&db, id, Uuid::new_v4(), &tools).unwrap();
    }
    let (_, run) = state::load(&db, id).unwrap().unwrap();
    assert_eq!(run.state, Status::Done);
    assert_eq!(tools.seen.borrow().len(), 30);
    assert!(run.items.len() <= 20, "{}", run.items.len());
    assert!(run.items.contains_key("add#30"));
    assert_eq!(run.view()["marks"], json!({"add":"done"}));
    assert_eq!(run.detail("add")[0]["result"]["i"], 30);
    assert_eq!(run.detail("missing"), json!([]));
}
