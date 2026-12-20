use super::*;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
#[derive(Default)]
struct Mock {
    reads: RefCell<HashMap<String, Value>>,
    writes: RefCell<Vec<(String, Value)>>,
    fail: Cell<bool>,
}
impl Api for Mock {
    fn get(&self, p: &str) -> Result<Value, String> {
        self.reads
            .borrow()
            .get(p)
            .cloned()
            .ok_or(format!("unexpected GET {p}"))
    }
    fn post(&self, p: &str, b: Value) -> Result<Value, String> {
        self.writes.borrow_mut().push((p.into(), b));
        if self.fail.get() {
            Err("uncertain".into())
        } else {
            Ok(json!({"id":"dpl_new","name":"test","readyState":"QUEUED"}))
        }
    }
    fn oci(&self, args: &[&str]) -> Result<Value, String> {
        let key = args.join(" ");
        if args.contains(&"get") || args.contains(&"list") {
            self.get(&key)
        } else {
            self.post(&key, json!({}))
        }
    }
}
fn account(service: &str) -> Account {
    serde_json::from_value(json!({"id":"account","org":"hobby","service":service,"kind":if service=="vercel"{"api-key"}else{"cli"},"identity":"profile","label":"test","scope":if service=="vercel"{"team_test"}else{"ocid1.compartment.oc1.test"},"archived":false,"hasSecret":true})).unwrap()
}
fn data() -> LocalData {
    LocalData::temporary()
}
fn mock() -> Mock {
    let m = Mock::default();
    m.reads.borrow_mut().insert("/v13/deployments/dpl_test".into(),json!({"id":"dpl_test","projectId":"prj_test","name":"test","readyState":"READY","target":"preview","env":{"KEY":"DO_NOT_EXPOSE"},"meta":{"githubCommitSha":"aaa"}}));
    m.reads.borrow_mut().insert(
        "/v9/projects/prj_test".into(),
        json!({"id":"prj_test","env":[{"value":"DO_NOT_EXPOSE"}]}),
    );
    m
}
fn redeploy() -> Action {
    Action::VercelRedeploy {
        deployment: "dpl_test".into(),
        production: false,
        latest: false,
    }
}
fn ticket(e: &Decisions, d: &LocalData, m: &Mock, a: &Account, action: Action) -> String {
    s(&e.prepare(d, m, a, "hobby", action).unwrap(), "ticket").into()
}
#[test]
fn vercel_confirm_once_and_no_secrets() {
    let e = Decisions::default();
    let d = data();
    let m = mock();
    let a = account("vercel");
    let p = e.prepare(&d, &m, &a, "hobby", redeploy()).unwrap();
    assert!(!p.to_string().contains("DO_NOT_EXPOSE"));
    assert!(m.writes.borrow().is_empty());
    let result = e.commit(&d, &m, &a, "hobby", s(&p, "ticket")).unwrap();
    assert_eq!(result["accepted"], true);
    assert!(!result.to_string().contains("DO_NOT_EXPOSE"));
    assert!(m.writes.borrow()[0].1.get("target").is_none());
    assert_eq!(m.writes.borrow()[0].1["withLatestCommit"], false);
    assert!(e.commit(&d, &m, &a, "hobby", s(&p, "ticket")).is_err());
    assert_eq!(m.writes.borrow().len(), 1);
}
#[test]
fn vercel_preview_promotion_rebuilds_with_production_env() {
    let m = mock();
    let a = account("vercel");
    let action = Action::VercelPromote {
        deployment: "dpl_test".into(),
    };
    let (summary, _) = inspect(&m, &a, &action).unwrap();
    assert_eq!(summary["rebuild"], true);
    submit(&m, &action, &summary).unwrap();
    assert_eq!(m.writes.borrow()[0].0, "/v13/deployments");
    assert_eq!(m.writes.borrow()[0].1["target"], "production");
    assert_eq!(m.writes.borrow()[0].1["deploymentId"], "dpl_test");
}
#[test]
fn production_promotion_uses_domains_endpoint() {
    let m = mock();
    m.reads
        .borrow_mut()
        .get_mut("/v13/deployments/dpl_test")
        .unwrap()["target"] = json!("production");
    let action = Action::VercelPromote {
        deployment: "dpl_test".into(),
    };
    let (summary, _) = inspect(&m, &account("vercel"), &action).unwrap();
    assert_eq!(summary["rebuild"], false);
    submit(&m, &action, &summary).unwrap();
    assert_eq!(
        m.writes.borrow()[0].0,
        "/v10/projects/prj_test/promote/dpl_test"
    );
}
#[test]
fn latest_commit_requires_branch_and_does_not_claim_old_sha() {
    let m = mock();
    let a = account("vercel");
    let action = Action::VercelRedeploy {
        deployment: "dpl_test".into(),
        production: true,
        latest: true,
    };
    assert!(inspect(&m, &a, &action).is_err());
    m.reads
        .borrow_mut()
        .get_mut("/v13/deployments/dpl_test")
        .unwrap()["meta"]["githubCommitRef"] = json!("main");
    let (summary, _) = inspect(&m, &a, &action).unwrap();
    assert!(summary["deployment"]["commit"].is_null());
    assert_eq!(summary["deployment"]["branch"], "main");
    submit(&m, &action, &summary).unwrap();
    assert_eq!(m.writes.borrow()[0].1["withLatestCommit"], true);
    assert_eq!(m.writes.borrow()[0].1["target"], "production");
}
#[test]
fn changed_settings_expiry_scope_and_archived_block() {
    for change in [
        "settings", "expires", "org", "identity", "scope", "archived",
    ] {
        let e = Decisions::default();
        let d = data();
        let m = mock();
        let mut a = account("vercel");
        let t = ticket(&e, &d, &m, &a, redeploy());
        match change {
            "settings" => {
                m.reads
                    .borrow_mut()
                    .get_mut("/v9/projects/prj_test")
                    .unwrap()["env"] = json!([])
            }
            "expires" => e.tickets.expire(&t),
            "identity" => a.identity = "other".into(),
            "scope" => a.scope = "other".into(),
            "archived" => a.archived = true,
            _ => (),
        };
        assert!(
            e.commit(
                &d,
                &m,
                &a,
                if change == "org" { "globex" } else { "hobby" },
                &t
            )
            .is_err(),
            "{change}"
        );
        assert!(m.writes.borrow().is_empty());
    }
}
#[test]
fn uncertain_result_and_two_panels_cannot_resend() {
    let e = Decisions::default();
    let d = data();
    let m = mock();
    let a = account("vercel");
    let t = ticket(&e, &d, &m, &a, redeploy());
    let second = ticket(&e, &d, &m, &a, redeploy());
    m.fail.set(true);
    assert_eq!(
        e.commit(&d, &m, &a, "hobby", &t).unwrap()["accepted"],
        false
    );
    assert!(e.commit(&d, &m, &a, "hobby", &second).is_err());
    let restarted = Decisions::default();
    assert!(restarted.prepare(&d, &m, &a, "hobby", redeploy()).is_err());
    assert_eq!(m.writes.borrow().len(), 1);
}
#[test]
fn rejects_paths_other_services_and_unknown_args() {
    let a = account("vercel");
    for id in ["dpl_a/../../teams", "https://evil.test", "--help", ""] {
        assert!(validate(
            &a,
            &Action::VercelPromote {
                deployment: id.into()
            }
        )
        .is_err())
    }
    assert!(validate(&account("oci"), &redeploy()).is_err());
    assert!(serde_json::from_value::<Action>(
        json!({"action":"vercel_promote","deployment":"dpl_test","endpoint":"evil"})
    )
    .is_err());
    let m = mock();
    m.reads
        .borrow_mut()
        .get_mut("/v13/deployments/dpl_test")
        .unwrap()["readyState"] = json!("ERROR");
    assert!(inspect(
        &m,
        &a,
        &Action::VercelPromote {
            deployment: "dpl_test".into()
        }
    )
    .is_err());
}
const PIPE: &str = "ocid1.devopsdeploypipeline.oc1.test";
const DEPLOY: &str = "ocid1.devopsdeployment.oc1.test";
const STAGE: &str = "ocid1.devopsdeploystage.oc1.test";
fn oracle_mock() -> Mock {
    let m = Mock::default();
    let progress = json!({"stage":{"deploy-stage-id":STAGE,"deploy-stage-type":"MANUAL_APPROVAL","status":"IN_PROGRESS"}});
    let mut reads = m.reads.borrow_mut();
    reads.insert(format!("devops deployment get --deployment-id {DEPLOY}"),json!({"data":{"id":DEPLOY,"compartment-id":"ocid1.compartment.oc1.test","deploy-pipeline-id":PIPE,"lifecycle-state":"IN_PROGRESS","deployment-execution-progress":{"deploy-stage-execution-progress":progress}}}));
    reads.insert(format!("devops deploy-stage get --stage-id {STAGE}"),json!({"data":{"id":STAGE,"compartment-id":"ocid1.compartment.oc1.test","deploy-pipeline-id":PIPE,"deploy-stage-type":"MANUAL_APPROVAL"}}));
    reads.insert(format!("devops deploy-pipeline get --pipeline-id {PIPE}"),json!({"data":{"id":PIPE,"compartment-id":"ocid1.compartment.oc1.test","lifecycle-state":"ACTIVE"}}));
    reads.insert(
        format!("devops deploy-stage list --pipeline-id {PIPE} --limit 100"),
        json!({"data":{"items":[]}}),
    );
    drop(reads);
    m
}
fn approval(approve: bool) -> Action {
    Action::OracleApprove {
        deployment: DEPLOY.into(),
        stage: STAGE.into(),
        approve,
        reason: "확인 완료".into(),
    }
}
#[test]
fn oracle_run_uses_only_registered_pipeline() {
    let m = oracle_mock();
    let a = account("oci");
    let action = Action::OracleRun {
        pipeline: PIPE.into(),
    };
    let (summary, _) = inspect(&m, &a, &action).unwrap();
    submit(&m, &action, &summary).unwrap();
    assert_eq!(
        m.writes.borrow()[0].0,
        format!("devops deployment create-pipeline-deployment --pipeline-id {PIPE}")
    );
}
#[test]
fn oracle_approval_and_rejection_share_reservation() {
    let e = Decisions::default();
    let d = data();
    let m = oracle_mock();
    let a = account("oci");
    let yes = ticket(&e, &d, &m, &a, approval(true));
    let no = ticket(&e, &d, &m, &a, approval(false));
    assert_eq!(
        e.commit(&d, &m, &a, "hobby", &yes).unwrap()["accepted"],
        true
    );
    assert!(e.commit(&d, &m, &a, "hobby", &no).is_err());
    assert_eq!(m.writes.borrow().len(), 1);
    assert!(m.writes.borrow()[0].0.contains("--action APPROVE"));
}
#[test]
fn oracle_blocks_cross_compartment_wrong_pipeline_or_completed_stage() {
    for change in ["scope", "pipeline", "completed"] {
        let m = oracle_mock();
        let mut a = account("oci");
        match change {
            "scope" => a.scope = "ocid1.compartment.oc1.other".into(),
            "pipeline" => {
                m.reads
                    .borrow_mut()
                    .get_mut(&format!("devops deploy-stage get --stage-id {STAGE}"))
                    .unwrap()["data"]["deploy-pipeline-id"] = json!("other")
            }
            _ => {
                m.reads
                    .borrow_mut()
                    .get_mut(&format!("devops deployment get --deployment-id {DEPLOY}"))
                    .unwrap()["data"]["lifecycle-state"] = json!("SUCCEEDED")
            }
        };
        assert!(inspect(&m, &a, &approval(true)).is_err());
        assert!(m.writes.borrow().is_empty());
    }
}
#[test]
fn vercel_provider_uses_injected_loopback_base_url_and_sends_bearer_and_team_id() {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buf = [0u8; 4096];
        let n = stream.read(&mut buf).unwrap();
        let req = String::from_utf8_lossy(&buf[..n]).into_owned();
        let body = r#"{"deployments":[{"uid":"dpl_1"}]}"#;
        let reply = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        stream.write_all(reply.as_bytes()).unwrap();
        req
    });
    let mut a = account("vercel");
    a.scope = "team_abc".into();
    let p = Provider::with_base(&a, "tok-123".into(), format!("http://{addr}/")).unwrap();
    let res = p.get("/v6/deployments?limit=20").unwrap();
    assert_eq!(res["deployments"][0]["uid"], "dpl_1");
    let raw = server.join().unwrap();
    assert!(
        raw.starts_with("GET /v6/deployments?limit=20&teamId=team_abc HTTP/1.1"),
        "{raw}"
    );
    assert!(
        raw.to_ascii_lowercase()
            .contains("authorization: bearer tok-123"),
        "{raw}"
    );
}
#[test]
fn vercel_base_env_override_accepts_only_loopback_urls() {
    assert_eq!(
        resolved_base(Some("http://127.0.0.1:9999/"), false),
        "https://api.vercel.com"
    );
    assert_eq!(
        resolved_base(Some("http://127.0.0.1:9999/"), true),
        "http://127.0.0.1:9999"
    );
    assert_eq!(
        resolved_base(Some("http://localhost:8080/"), true),
        "http://localhost:8080"
    );
    assert_eq!(
        resolved_base(Some("https://evil.example.invalid"), true),
        "https://api.vercel.com"
    );
    assert_eq!(resolved_base(None, true), "https://api.vercel.com");
}

#[test]
fn cloud_release_wire_preserves_provider_queue_and_oracle_approval_detail() {
    let d = "ocid1.devopsdeployment.oc1.test";
    let api = Mock::default();
    api.reads.borrow_mut().insert(
        format!("devops deployment get --deployment-id {d}"),
        json!({"data":{
            "id":d,"compartment-id":"ocid1.compartment.oc1.test",
            "display-name":"Fixture Release","lifecycle-state":"IN_PROGRESS",
            "deploy-pipeline-id":"ocid1.devopsdeploypipeline.oc1.test",
            "deployment-execution-progress":{"deploy-stage-execution-progress":{
                "manual":{"deploy-stage-type":"MANUAL_APPROVAL","status":"IN_PROGRESS",
                    "deploy-stage-id":"ocid1.devopsdeploystage.oc1.test","deploy-stage-display-name":"Approve"}
            }}
        }}),
    );
    api.reads
        .borrow_mut()
        .insert("/v6/deployments?limit=30".into(), json!({"deployments":[]}));
    for legacy in [
        list_api(&api, &account("vercel"), "hobby", None).unwrap(),
        list_api(&api, &account(OCI), "hobby", Some(d)).unwrap(),
    ] {
        let reply =
            super::super::commands::wire::decode_cloud_release_list(legacy.clone()).unwrap();
        assert_eq!(serde_json::to_value(reply).unwrap(), legacy);
    }
}
