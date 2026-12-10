use serde_json::json;
use std::{cell::Cell, path::Path};
use t2e_worker::{command, open, tick, Capabilities, Input, Operation, Service, When};
struct Fake(Cell<usize>);
impl Service for Fake {
    fn capabilities(&self, _: &str) -> Capabilities {
        Capabilities {
            journal: true,
            browser: false,
            github: self.0.get() != 0,
        }
    }
    fn github(&self, org: &str) -> Result<String, String> {
        assert_eq!(org, "mint");
        self.0.set(self.0.get() + 1);
        Ok("fixture-user".into())
    }
    fn browser(&self, _: &str, _: &str) -> Result<String, String> {
        panic!("remote browser must not run")
    }
}
fn run(root: &Path, service: &Fake, now: i64, v: Input) -> Result<serde_json::Value, String> {
    command(&mut open(root)?, service, now, v)
}
#[test]
fn disabled_mac_still_gets_routine_and_event_results_from_reopened_worker() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    let service = Fake(Cell::new(0));
    let task = Input::Submit {
        organization: "mint".into(),
        id: "daily".into(),
        operation: Operation::Record {
            text: "Review".into(),
        },
        when: When::Routine {
            at: 120,
            every_seconds: 60,
        },
    };
    run(p, &service, 100, task.clone()).unwrap();
    run(p, &service, 100, task).unwrap();
    run(
        p,
        &service,
        101,
        Input::Enable {
            organization: "mint".into(),
            id: "journal-events".into(),
        },
    )
    .unwrap();
    assert_eq!(tick(&mut open(p).unwrap(), &service, 119).unwrap(), 0);
    assert_eq!(tick(&mut open(p).unwrap(), &service, 120).unwrap(), 1);
    for _ in 0..2 {
        run(
            p,
            &service,
            121,
            Input::Event {
                organization: "mint".into(),
                subscription: "journal-events".into(),
                id: "event-1".into(),
                text: "Meeting ended".into(),
            },
        )
        .unwrap();
    }
    let state = run(
        p,
        &service,
        130,
        Input::State {
            organization: "mint".into(),
        },
    )
    .unwrap();
    assert_eq!(state["results"].as_array().unwrap().len(), 2);
    assert_eq!(state["results"][0]["value"], "Meeting ended");
    assert!(run(
        p,
        &service,
        130,
        Input::State {
            organization: "rose".into()
        }
    )
    .unwrap()["results"]
        .as_array()
        .unwrap()
        .is_empty());
    assert_eq!(tick(&mut open(p).unwrap(), &service, 180).unwrap(), 1);
}
#[test]
fn server_credentials_are_required_on_server_and_browser_requires_mac() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    let service = Fake(Cell::new(0));
    let work = Input::Submit {
        organization: "mint".into(),
        id: "whoami".into(),
        operation: Operation::GithubAccount,
        when: When::Once,
    };
    assert!(run(p, &service, 1, work.clone())
        .unwrap_err()
        .contains("account"));
    assert_eq!(service.0.get(), 0);
    service.0.set(1);
    run(p, &service, 2, work.clone()).unwrap();
    assert_eq!(tick(&mut open(p).unwrap(), &service, 3).unwrap(), 1);
    assert_eq!(service.0.get(), 2);
    run(p, &service, 4, work).unwrap();
    assert_eq!(tick(&mut open(p).unwrap(), &service, 4).unwrap(), 0);
    let result = run(
        p,
        &service,
        4,
        Input::State {
            organization: "mint".into(),
        },
    )
    .unwrap();
    assert_eq!(result["results"][0]["value"], "fixture-user");
    assert!(run(
        p,
        &service,
        5,
        Input::Submit {
            organization: "mint".into(),
            id: "browser".into(),
            operation: Operation::BrowserSite {
                profile: "guest".into()
            },
            when: When::Once
        }
    )
    .is_err());
    assert!(serde_json::from_value::<Input>(json!({"kind":"exec","command":"whoami"})).is_err());
}
