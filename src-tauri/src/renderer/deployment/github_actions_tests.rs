use super::*;
use std::cell::{Cell, RefCell};
const YAML:&str="name: Deploy\non:\n  workflow_dispatch:\n    inputs:\n      target:\n        type: choice\n        required: true\n        default: staging\n        options: [staging, production]\n      enabled:\n        type: boolean\n        default: false\n      count:\n        type: number\n      note:\n        type: string\n";
struct Mock {
    sha: RefCell<String>,
    yaml: RefCell<String>,
    allowed: Cell<bool>,
    waiting: Cell<bool>,
    reviewer: Cell<bool>,
    attempt: Cell<u64>,
    fail: Cell<bool>,
    posts: RefCell<Vec<(String, Value)>>,
}
impl Mock {
    fn new() -> Self {
        Self {
            sha: RefCell::new("a".repeat(40)),
            yaml: RefCell::new(YAML.into()),
            allowed: Cell::new(true),
            waiting: Cell::new(true),
            reviewer: Cell::new(true),
            attempt: Cell::new(1),
            fail: Cell::new(false),
            posts: RefCell::new(vec![]),
        }
    }
}
impl Api for Mock {
    fn get(&self, p: &str) -> Result<Value, String> {
        if p == "/repos/owner/app" {
            return Ok(
                json!({"full_name":"owner/app","default_branch":"main","permissions":{"push":self.allowed.get()}}),
            );
        }
        if p == "/repos/owner/app/actions/workflows/12" {
            return Ok(
                json!({"id":12,"state":"active","name":"Deploy","path":".github/workflows/deploy.yml"}),
            );
        }
        if p.contains("/contents/") {
            return Ok(
                json!({"encoding":"base64","content":base64::engine::general_purpose::STANDARD.encode(self.yaml.borrow().as_bytes())}),
            );
        }
        if p.contains("/git/ref/heads/") {
            return Ok(json!({"ref":"refs/heads/main"}));
        }
        if p.contains("/commits/") {
            return Ok(json!({"sha":self.sha.borrow().clone()}));
        }
        if p.ends_with("/pending_deployments") {
            return Ok(
                json!([{"environment":{"id":7,"name":"production"},"current_user_can_approve":self.reviewer.get()}]),
            );
        }
        if p == "/repos/owner/app/actions/runs/99" || p == "/repos/owner/app/actions/runs/100" {
            return Ok(
                json!({"id":if p.ends_with("100"){100}else{99},"status":if self.waiting.get(){"waiting"}else{"completed"},"name":"Deploy","head_sha":self.sha.borrow().clone(),"head_branch":"main","run_attempt":self.attempt.get()}),
            );
        }
        Err(format!("unexpected GET {p}"))
    }
    fn post(&self, p: &str, b: &Value) -> Result<Value, String> {
        self.posts.borrow_mut().push((p.into(), b.clone()));
        if self.fail.get() {
            return Err("timeout".into());
        }
        if p.ends_with("/dispatches") {
            Ok(json!({"workflow_run_id":100}))
        } else {
            Ok(json!([]))
        }
    }
}
fn a() -> Account {
    serde_json::from_value(json!({"id":"one","org":"hobby","service":"github","kind":"cli","label":"Fixture","identity":"owner@github.com","scope":"owner","archived":false,"hasSecret":false})).unwrap()
}
fn data() -> LocalData {
    LocalData::temporary()
}
fn req(action: &str) -> Action {
    Action {
        repo: "owner/app".into(),
        action: action.into(),
        workflow_id: 12,
        reference: "main".into(),
        inputs: json!({"target":"staging","enabled":false,"count":2}),
        run_id: 99,
        environment_id: 7,
    }
}
fn ticket(e: &Decisions, d: &LocalData, m: &Mock, a: &Account, r: Action) -> String {
    e.prepare(d, m, a, "hobby", r).unwrap()["ticket"]
        .as_str()
        .unwrap()
        .into()
}
#[test]
fn dispatch_is_explicit_typed_and_single_use() {
    let e = Decisions::default();
    let d = data();
    let m = Mock::new();
    let a = a();
    let t = ticket(&e, &d, &m, &a, req("dispatch"));
    assert_eq!(m.posts.borrow().len(), 0);
    let r = e.commit(&d, &m, &a, "hobby", &t).unwrap();
    assert_eq!(r["accepted"], true);
    assert_eq!(r["run"]["id"], 100);
    assert_eq!(
        m.posts.borrow()[0].1,
        json!({"ref":"main","inputs":{"target":"staging","enabled":false,"count":2}})
    );
    assert!(e.commit(&d, &m, &a, "hobby", &t).is_err());
    assert_eq!(m.posts.borrow().len(), 1);
}
#[test]
fn environment_approval_and_rejection_have_exact_scope() {
    for action in ["approved", "rejected"] {
        let e = Decisions::default();
        let d = data();
        let m = Mock::new();
        let a = a();
        let t = ticket(&e, &d, &m, &a, req(action));
        assert_eq!(m.posts.borrow().len(), 0);
        assert_eq!(e.commit(&d, &m, &a, "hobby", &t).unwrap()["accepted"], true);
        assert_eq!(
            m.posts.borrow()[0].0,
            "/repos/owner/app/actions/runs/99/pending_deployments"
        );
        assert_eq!(m.posts.borrow()[0].1["environment_ids"], json!([7]));
        assert_eq!(m.posts.borrow()[0].1["state"], action);
        assert!(e
            .prepare(
                &d,
                &m,
                &a,
                "hobby",
                req(if action == "approved" {
                    "rejected"
                } else {
                    "approved"
                })
            )
            .is_err());
    }
}
#[test]
fn changed_commit_workflow_or_permission_never_sends() {
    for change in 0..3 {
        let e = Decisions::default();
        let d = data();
        let m = Mock::new();
        let a = a();
        let t = ticket(&e, &d, &m, &a, req("dispatch"));
        match change {
            0 => *m.sha.borrow_mut() = "b".repeat(40),
            1 => m.yaml.borrow_mut().push_str("# changed\n"),
            _ => m.allowed.set(false),
        }
        assert!(e.commit(&d, &m, &a, "hobby", &t).is_err());
        assert!(m.posts.borrow().is_empty());
    }
}
#[test]
fn expired_wrong_org_identity_scope_archived_never_sends() {
    for change in 0..5 {
        let e = Decisions::default();
        let d = data();
        let m = Mock::new();
        let mut a = a();
        let t = ticket(&e, &d, &m, &a, req("dispatch"));
        match change {
            0 => e.tickets.expire(&t),
            1 => a.identity = "other@github.com".into(),
            2 => a.scope = "other".into(),
            3 => a.archived = true,
            _ => {}
        }
        assert!(e
            .commit(&d, &m, &a, if change == 4 { "acme" } else { "hobby" }, &t)
            .is_err());
        assert!(m.posts.borrow().is_empty());
    }
}
#[test]
fn lost_reviewer_changed_run_and_retry_attempt_never_sends() {
    for change in 0..3 {
        let e = Decisions::default();
        let d = data();
        let m = Mock::new();
        let a = a();
        let t = ticket(&e, &d, &m, &a, req("approved"));
        match change {
            0 => m.reviewer.set(false),
            1 => m.waiting.set(false),
            _ => m.attempt.set(2),
        }
        assert!(e.commit(&d, &m, &a, "hobby", &t).is_err());
        assert!(m.posts.borrow().is_empty());
    }
}
#[test]
fn uncertain_dispatch_survives_restart_and_second_panel() {
    let e = Decisions::default();
    let d = data();
    let m = Mock::new();
    let a = a();
    let t = ticket(&e, &d, &m, &a, req("dispatch"));
    let t2 = ticket(&e, &d, &m, &a, req("dispatch"));
    m.fail.set(true);
    assert_eq!(
        e.commit(&d, &m, &a, "hobby", &t).unwrap()["accepted"],
        false
    );
    assert!(e.commit(&d, &m, &a, "hobby", &t2).is_err());
    assert!(Decisions::default()
        .prepare(&d, &m, &a, "hobby", req("dispatch"))
        .is_err());
    assert_eq!(m.posts.borrow().len(), 1);
}
#[test]
fn schemas_validate_dispatch_and_typed_inputs() {
    let inputs = yaml_inputs(Language::English, YAML.as_bytes()).unwrap();
    let schema = json!({"inputs":inputs});
    assert!(validated_inputs(Language::English, &schema, &json!({"target":"unknown"})).is_err());
    assert!(validated_inputs(Language::English, &schema, &json!({"enabled":"false"})).is_err());
    assert!(validated_inputs(Language::English, &schema, &json!({"count":"2"})).is_err());
    assert!(validated_inputs(Language::English, &schema, &json!({"unknown":"x"})).is_err());
    assert_eq!(
        validated_inputs(Language::English, &schema, &json!({})).unwrap()["enabled"],
        false
    );
    assert!(yaml_inputs(Language::English, b"on: [push, pull_request]").is_err());
    assert_eq!(
        yaml_inputs(Language::English, b"on: workflow_dispatch").unwrap(),
        json!([])
    );
    assert_eq!(
        yaml_inputs(Language::English, b"on: [push, workflow_dispatch]").unwrap(),
        json!([])
    );
    assert_eq!(
        yaml_inputs(Language::English, b"'on':\n  workflow_dispatch:").unwrap(),
        json!([])
    );
}
#[test]
fn scope_and_paths_are_not_arbitrary() {
    let a = a();
    for r in ["../app", "other/app", "owner/app/extra", "owner/%2fapp"] {
        assert!(validate(&a, r).is_err())
    }
    assert!(validate(&a, "owner/app").is_ok());
    for r in ["--force", "main?x=y", "../../main", "main\n"] {
        assert!(ref_checked(Language::English, r).is_err())
    }
    assert!(ref_checked(Language::English, "feature/test").is_ok());
    assert!(number(Language::English, 0).is_err());
}

#[test]
fn declared_workflows_keep_origins_channels_and_account_guards() {
    let spec: Value = serde_json::from_str(include_str!(
        "../../../declarations/workflow-providers.json"
    ))
    .unwrap();
    let provider = &spec["workflowProvider"];
    assert_eq!(
        provider["identitySuffix"],
        format!("@{}", provider["host"].as_str().unwrap())
    );
    assert_eq!(provider["cliBinary"], "gh");
    assert_eq!(
        provider["cliTokenArgs"],
        json!([
            "auth",
            "token",
            "--hostname",
            provider["host"],
            "--user",
            "{login}"
        ])
    );
    assert_eq!(provider["verifyPath"], "/user");
    assert_eq!(
        provider["reviewComment"],
        "Reviewed and explicitly confirmed in T2E"
    );
    assert_eq!(
        provider["title"],
        spec["deploymentChannels"]["github_actions"]["title"]
    );
    for key in ["apiOrigin", "consoleOrigin"] {
        let url = reqwest::Url::parse(provider[key].as_str().unwrap()).unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.origin().ascii_serialization(), provider[key]);
        if key == "consoleOrigin" {
            assert_eq!(url.host_str().unwrap(), provider["consoleHost"]);
        }
    }
    for channel in ["github_actions", "cloud_builds", "cloud_releases"] {
        assert!(spec["deploymentChannels"][channel]["title"].is_string());
    }
    let mut account = a();
    account.language = Language::Korean;
    account.identity = "owner@github.com.invalid".into();
    assert_eq!(
        validate(&account, "owner/app").unwrap_err(),
        "등록된 github.com CLI 계정을 선택해 주세요."
    );
    account.identity = "owner@github.com".into();
    account.kind = "api-key".into();
    assert!(validate(&account, "owner/app").is_err());
    assert_eq!(
        run_row(&json!({"id":99}), "owner/app")["url"],
        "https://github.com/owner/app/actions/runs/99"
    );
}
