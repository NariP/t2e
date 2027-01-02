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
    fn cli(&self, args: &[&str]) -> Result<Value, String> {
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
        list_api(&api, &account("oci"), "hobby", Some(d)).unwrap(),
    ] {
        let reply =
            super::super::commands::wire::decode_cloud_release_list(legacy.clone()).unwrap();
        assert_eq!(serde_json::to_value(reply).unwrap(), legacy);
    }
}

fn declared() -> Value {
    serde_json::from_str(
        &std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/declarations/release-pipelines.json"
        ))
        .expect("release pipeline declaration"),
    )
    .unwrap()
}
fn every_action() -> [(Value, Action); 4] {
    [
        (
            json!({"action":"vercel_redeploy","deployment":"dpl_test","production":true,"latest":false}),
            Action::VercelRedeploy {
                deployment: "dpl_test".into(),
                production: true,
                latest: false,
            },
        ),
        (
            json!({"action":"vercel_promote","deployment":"dpl_test"}),
            Action::VercelPromote {
                deployment: "dpl_test".into(),
            },
        ),
        (
            json!({"action":"oracle_run","pipeline":PIPE}),
            Action::OracleRun {
                pipeline: PIPE.into(),
            },
        ),
        (
            json!({"action":"oracle_approve","deployment":DEPLOY,"stage":STAGE,"approve":false,"reason":"No"}),
            Action::OracleApprove {
                deployment: DEPLOY.into(),
                stage: STAGE.into(),
                approve: false,
                reason: "No".into(),
            },
        ),
    ]
}
#[test]
fn every_action_keeps_its_wire_form() {
    for (wire, action) in every_action() {
        assert_eq!(serde_json::to_value(&action).unwrap(), wire);
        let read: Action = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(read).unwrap(), wire);
    }
    let without_latest: Action = serde_json::from_value(
        json!({"action":"vercel_redeploy","deployment":"dpl_test","production":false}),
    )
    .unwrap();
    assert!(matches!(
        without_latest,
        Action::VercelRedeploy { latest: false, .. }
    ));
}
#[test]
fn release_declaration_keeps_its_addresses_rules_and_action_names() {
    let d = declared();
    let web = &d["releases"]["vercel"];
    for (key, origin) in [
        ("apiOrigin", "https://api.vercel.com"),
        ("consoleOrigin", "https://vercel.com"),
    ] {
        assert_eq!(web[key], origin);
        assert_eq!(reqwest::Url::parse(origin).unwrap().scheme(), "https");
    }
    assert_eq!(web["kind"], "api-key");
    assert_eq!(web["overrideEnv"], "T2E_VERCEL_API_BASE");
    assert_eq!(web["idPrefix"], "dpl_");
    let cli = &d["releases"]["oci"];
    assert_eq!(cli["kind"], "cli");
    assert_eq!(cli["cliBinary"], "oci");
    assert_eq!(
        cli["scopePrefixes"],
        json!(["ocid1.tenancy.", "ocid1.compartment."])
    );
    assert_eq!(
        cli["idPrefixes"],
        json!({"pipeline":"ocid1.devopsdeploypipeline.","deployment":"ocid1.devopsdeployment.","stage":"ocid1.devopsdeploystage."})
    );
    assert_eq!(cli["maxReasonLength"], 500);
    let mut wired: Vec<_> = every_action()
        .iter()
        .map(|(wire, _)| s(wire, "action").to_owned())
        .collect();
    wired.sort();
    let declared: Vec<_> = d["actions"].as_object().unwrap().keys().cloned().collect();
    assert_eq!(declared, wired);
}
#[test]
fn targets_scopes_and_reasons_stay_inside_their_limits() {
    let a = account("oci");
    let run = |pipeline: &str| Action::OracleRun {
        pipeline: pipeline.into(),
    };
    let decide = |deployment: &str, stage: &str, reason: String| Action::OracleApprove {
        deployment: deployment.into(),
        stage: stage.into(),
        approve: true,
        reason,
    };
    assert!(validate(&a, &run(PIPE)).is_ok());
    assert!(validate(&a, &decide(DEPLOY, STAGE, "x".repeat(500))).is_ok());
    for refused in [
        run(DEPLOY),
        run("ocid1.devopsdeploypipeline.oc1/../x"),
        decide(PIPE, STAGE, "ok".into()),
        decide(DEPLOY, DEPLOY, "ok".into()),
        decide(DEPLOY, STAGE, "x".repeat(501)),
        decide(DEPLOY, STAGE, "  ".into()),
        redeploy(),
    ] {
        assert!(validate(&a, &refused).is_err(), "{refused:?}");
    }
    let mut tenancy = a.clone();
    tenancy.scope = "ocid1.tenancy.oc1.test".into();
    assert!(validate(&tenancy, &run(PIPE)).is_ok());
    for (scope, identity) in [
        ("ocid1.instance.oc1.test", "profile"),
        ("", "profile"),
        ("ocid1.compartment.oc1.test", "two words"),
    ] {
        let mut other = a.clone();
        other.scope = scope.into();
        other.identity = identity.into();
        assert!(validate(&other, &run(PIPE)).is_err());
    }
    for (service, kind) in [("vercel", "cli"), ("oci", "api-key"), ("gcp", "cli")] {
        let mut other = account(service);
        other.kind = kind.into();
        assert!(validate(&other, &redeploy()).is_err());
        assert!(validate(&other, &run(PIPE)).is_err());
        assert!(Provider::with_base(&other, String::new(), "http://127.0.0.1:1").is_err());
    }
}
#[test]
fn release_refusals_and_links_keep_their_words_in_both_languages() {
    for (language, target, scope, outside, id, choose, note) in [
        (
            Language::English,
            "Check the registered account and deployment target and connect a Vercel API key in the Vault before running the deployment.",
            "Check the profile and compartment scope.",
            "The target is outside the registered compartment.",
            "The deployment ID is invalid.",
            "Choose an API key for web deployment or a CLI account for pipeline deployment.",
            "This uses the artifacts and default arguments registered in Oracle. It may change servers and traffic.",
        ),
        (
            Language::Korean,
            "등록된 계정과 배포 대상을 확인해 주세요. Vercel 실행에는 금고의 API 키 연결이 필요해요.",
            "Oracle 프로필과 컴파트먼트 범위를 확인해 주세요.",
            "등록한 Oracle 컴파트먼트 밖의 대상이에요.",
            "Oracle 배포 ID 오류",
            "Vercel API 키 또는 Oracle CLI 계정을 선택해 주세요.",
            "Oracle에 등록된 아티팩트와 기본 인자로 실행합니다. 서버·트래픽이 변경될 수 있어요.",
        ),
    ] {
        let mut a = account("oci");
        a.language = language;
        let run = Action::OracleRun {
            pipeline: PIPE.into(),
        };
        let m = oracle_mock();
        assert_eq!(validate(&a, &redeploy()).unwrap_err(), target);
        assert_eq!(inspect(&m, &a, &run).unwrap().0["note"], note);
        assert_eq!(
            list_api(&m, &a, "hobby", Some("dpl_test")).unwrap_err(),
            id
        );
        a.scope = "ocid1.compartment.oc1.other".into();
        assert_eq!(inspect(&m, &a, &run).unwrap_err(), outside);
        a.scope = "other".into();
        assert_eq!(validate(&a, &run).unwrap_err(), scope);
        a.service = "gcp".into();
        assert_eq!(
            Provider::with_base(&a, String::new(), "http://127.0.0.1:1")
                .err()
                .unwrap(),
            choose
        );
    }
    let api = Mock::default();
    api.reads.borrow_mut().insert(
        "/v6/deployments?limit=30".into(),
        json!({"deployments":[{"uid":"dpl_1"}]}),
    );
    assert_eq!(
        list_api(&api, &account("vercel"), "hobby", None).unwrap()["rows"][0]["url"],
        "https://vercel.com/deployments/dpl_1"
    );
}
#[test]
fn service_answers_keep_their_words_in_both_languages() {
    for (status, english, korean) in [
        (
            401,
            "Check whether the token expired or deployment permissions are missing.",
            "Vercel 토큰 만료 또는 배포 권한을 확인해 주세요.",
        ),
        (
            412,
            "Refresh the list because the deployment status changed.",
            "배포 상태가 바뀌었어요. 다시 조회해 주세요.",
        ),
        (
            500,
            "The request failed with HTTP 500.",
            "Vercel 요청 실패 (HTTP 500)",
        ),
    ] {
        assert_eq!(refusal(Language::English, status), english);
        assert_eq!(refusal(Language::Korean, status), korean);
    }
}
