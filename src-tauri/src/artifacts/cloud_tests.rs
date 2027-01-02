use super::execution::{self, HttpAction};
use super::manifest::Manifest;
use serde_json::{json, Value};
use uuid::Uuid;

const RESOURCES: [(&str, &str, &str, &str); 6] = [
    (
        "github-resources",
        "github",
        "https://api.github.com",
        "/user/repos",
    ),
    (
        "gcp-resources",
        "gcp",
        "https://cloudresourcemanager.googleapis.com",
        "/v1/projects",
    ),
    (
        "vercel-resources",
        "vercel",
        "https://api.vercel.com",
        "/v9/projects",
    ),
    (
        "oracle-resources",
        "oracle",
        "https://cloud.oracle.com",
        "/compartments",
    ),
    (
        "sentry-resources",
        "sentry",
        "https://sentry.io",
        "/api/0/organizations",
    ),
    (
        "clarity-resources",
        "clarity",
        "https://www.clarity.ms",
        "/export-data/api/v1/project-live-insights",
    ),
];

const RUN: usize = 0;
const COMPUTE: usize = 1;
const BUILD: usize = 2;
const ACTIONS: usize = 3;
const RELEASES: usize = 4;
const INSTANCES: usize = 5;
const PIPELINE: usize = 6;
const DEPLOYMENTS: [(&str, &str, &str, &[&str]); 7] = [
    (
        "gcp-cloud-run",
        "https://run.googleapis.com",
        "/v2/projects/p1/locations/us-central1/services",
        &["status"],
    ),
    (
        "gcp-compute",
        "https://compute.googleapis.com",
        "/compute/v1/projects/p1/aggregated/instances",
        &["status"],
    ),
    (
        "gcp-cloud-build",
        "https://cloudbuild.googleapis.com",
        "/v1/projects/p1/locations/global/builds",
        &["status", "approve", "reject"],
    ),
    (
        "github-actions-deploy",
        "https://api.github.com",
        "/repos/octo/app/actions",
        &[
            "status",
            "dispatch",
            "approve-environment",
            "reject-environment",
        ],
    ),
    (
        "vercel-deploy",
        "https://api.vercel.com",
        "/v9/projects/site",
        &["status", "redeploy", "promote"],
    ),
    (
        "oracle-compute",
        "https://iaas.us-ashburn-1.oraclecloud.com",
        "/20160918/instances/ocid1.compartment.x",
        &["status"],
    ),
    (
        "oracle-devops-pipeline",
        "https://devops.us-ashburn-1.oci.oraclecloud.com",
        "/20210630/deployPipelines/ocid1.pipeline.x",
        &["status", "release"],
    ),
];

fn legacy(provider: &str, base: &str, path: &str, actions: &[&str]) -> Value {
    let actions: Vec<Value> = actions
        .iter()
        .map(|id| {
            let read = provider == "cloudResources" || *id == "status";
            json!({"id":id,"title":id,"operation":if read {"read"} else {"create"},"path":path})
        })
        .collect();
    json!({"schemaVersion":1,"packageId":"cloud","name":"Cloud","version":"1.0.0","kind":"connector",
        "provider":provider,"baseUrl":base,"requiresAuth":true,"actions":actions})
}

fn resource(index: usize) -> Value {
    let (_, action, base, path) = RESOURCES[index];
    legacy("cloudResources", base, path, &[action])
}

fn deployment(index: usize) -> Value {
    let (_, base, path, actions) = DEPLOYMENTS[index];
    legacy("deployment", base, path, actions)
}

fn execute(
    manifest: &Value,
    action: &str,
    body: &Value,
    send: impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let root = tempfile::tempdir().unwrap();
    let context = json!({"organization":"work","project":"p"});
    let item = super::dispatch(
        root.path(),
        serde_json::from_value(
            json!({"op":"create","requestId":Uuid::new_v4(),"context":context,
            "bundle":{"manifest":manifest,"files":{}}}),
        )
        .unwrap(),
    )?;
    let call = json!({"id":item["id"],"revision":item["revision"],"action":action,"context":context,
        "requestId":Uuid::new_v4(),"mode":"allow","confirmed":true,"body":body});
    execution::execute(root.path(), serde_json::from_value(call).unwrap(), send)
}

fn record(name: &str, manifest: &Value, action: &str, body: Value, replies: Vec<Value>) -> Value {
    let mut sent = vec![];
    let mut replies = replies.into_iter();
    let result = execute(manifest, action, &body, |call| {
        assert!(call.requires_auth && !call.public_no_credentials && call.headers.is_empty());
        sent.push(json!({"method":call.method,"url":call.url.as_str(),"body":call.body,"regionalCli":call.oracle_cli}));
        Ok(replies.next().expect("an unplanned request"))
    });
    assert!(replies.next().is_none(), "{name} skipped a request");
    json!({"case":name,"sent":sent,"result":match result {Ok(v)=>json!({"ok":v}),Err(e)=>json!({"err":e})}})
}

fn resource_cases() -> Vec<Value> {
    let repos = json!([{"full_name":"octo/app","private":true,"secret":"x"},{"full_name":"Other/site","private":false},{"private":true}]);
    let many: Vec<Value> = (0..60)
        .map(|i| json!({"projectId":format!("p{i}"),"name":"N","lifecycleState":"ACTIVE"}))
        .collect();
    let info: Vec<Value> = (0..25)
        .map(|i| json!({"a":i,"b":"1.5","c":"text","d":"inf","e":null}))
        .collect();
    let metrics: Vec<Value> = (0..8)
        .map(|i| json!({"metricName":format!("m{i}"),"information":info}))
        .collect();
    let named =
        json!([{"id":7,"name":"n".repeat(400),"platform":"rust"},{"id":"","name":"dropped"}]);
    let compartments = json!({"data":[{"id":"c1","name":"C","lifecycle-state":"ACTIVE"}]});
    let team = json!({"projects":[{"id":"v1","name":"Site","framework":"nextjs"},{"id":"v2","name":"Bare","framework":null}]});
    [
        ("repositories", 0, json!({}), vec![repos.clone()]),
        (
            "repositories of one owner",
            0,
            json!({"scope":" OCTO "}),
            vec![repos],
        ),
        ("unsafe scope", 0, json!({"scope":"--help"}), vec![]),
        ("projects capped", 1, json!({}), vec![json!(many)]),
        (
            "one project",
            1,
            json!({"scope":"p3"}),
            vec![json!(many[..5])],
        ),
        ("team projects", 2, json!({"scope":"team-one"}), vec![team]),
        (
            "bare project list",
            2,
            json!({}),
            vec![json!([{"id":"v1","name":"Site"}])],
        ),
        (
            "compartments",
            3,
            json!({"scope":"ocid1.tenancy.oc1..x"}),
            vec![compartments],
        ),
        (
            "compartments without a list",
            3,
            json!({"scope":"ocid1.compartment.x"}),
            vec![json!({})],
        ),
        ("compartments elsewhere", 3, json!({"scope":"x"}), vec![]),
        ("compartments without a scope", 3, Value::Null, vec![]),
        (
            "error projects",
            4,
            json!({"scope":"work-team"}),
            vec![named],
        ),
        (
            "error projects without a slug",
            4,
            json!({"scope":"a.b"}),
            vec![],
        ),
        ("error projects without a scope", 4, json!({}), vec![]),
        ("metrics capped", 5, json!({}), vec![json!(metrics)]),
        ("metrics malformed", 5, json!({}), vec![json!({"rows":[]})]),
    ]
    .into_iter()
    .map(|(name, index, body, replies)| {
        record(name, &resource(index), RESOURCES[index].1, body, replies)
    })
    .collect()
}

fn build(state: &str) -> Value {
    json!({"id":"b1","status":"PENDING","approval":{"state":state},"createTime":"t1"})
}

fn google_cases() -> Vec<Value> {
    let decision = json!({"id":"b1","version":"t1"});
    let done = json!({"name":"operation"});
    [
        ("run status", RUN, "status", json!({}), vec![json!({"services":[{"name":"s1","terminalCondition":{"state":"CONDITION_SUCCEEDED"}},{"name":"s2"}]})]),
        ("run empty", RUN, "status", json!({}), vec![json!({})]),
        ("compute status", COMPUTE, "status", json!({}), vec![json!({"items":{"zones/a":{"instances":[{"id":"1","name":"vm","status":"RUNNING"}]},"zones/b":{"warning":{}},"zones/c":{"instances":[{"id":2,"name":"db"}]}}})]),
        ("build status", BUILD, "status", json!({}), vec![json!({"builds":[build("PENDING"),build("APPROVED")]})]),
        ("build approve", BUILD, "approve", decision.clone(), vec![build("PENDING"), done.clone()]),
        ("build reject", BUILD, "reject", decision.clone(), vec![build("PENDING"), done]),
        ("build already decided", BUILD, "approve", decision, vec![build("APPROVED")]),
        ("build version changed", BUILD, "approve", json!({"id":"b1","version":"t0"}), vec![build("PENDING")]),
        ("build another id", BUILD, "approve", json!({"id":"b2","version":"t1"}), vec![build("PENDING")]),
        ("build unsafe id", BUILD, "approve", json!({"id":"../b1","version":"t1"}), vec![]),
    ]
    .into_iter()
    .map(|(name, index, action, body, replies)| {
        record(name, &deployment(index), action, body, replies)
    })
    .collect()
}

fn workflow_cases() -> Vec<Value> {
    let workflow = json!({"id":12,"name":"Release","state":"active"});
    let run = json!({"id":77,"display_title":"Ship","status":"waiting","head_sha":"abc"});
    let review = json!([{"environment":{"id":5,"name":"production"},"current_user_can_approve":true},{"environment":{"id":6,"name":"staging"},"current_user_can_approve":false}]);
    let decision = json!({"id":"77","version":"abc","environment":5});
    let dispatch = |id: &str, branch: Value| json!({"id":id,"branch":branch});
    [
        ("workflow status", "status", json!({}), vec![json!({"workflows":[workflow,{"id":13,"name":"Old","state":"disabled_manually"}]}), json!({"workflow_runs":[run,{"id":78,"display_title":"Test","status":"completed"},{"id":"../x"},{}]}), review.clone()]),
        ("dispatch", "dispatch", dispatch("12", json!("release/v1.2")), vec![workflow.clone(), Value::Null]),
        ("dispatch inactive", "dispatch", dispatch("12", json!("main")), vec![json!({"id":12,"state":"disabled_manually"})]),
        ("dispatch another workflow", "dispatch", dispatch("12", json!("main")), vec![json!({"id":13,"state":"active"})]),
        ("dispatch option ref", "dispatch", dispatch("12", json!("-main")), vec![workflow.clone()]),
        ("dispatch parent ref", "dispatch", dispatch("12", json!("a/../b")), vec![workflow.clone()]),
        ("dispatch without ref", "dispatch", dispatch("12", Value::Null), vec![workflow]),
        ("dispatch by name", "dispatch", dispatch("release", json!("main")), vec![]),
        ("dispatch without id", "dispatch", json!({"branch":"main"}), vec![]),
        ("environment approve", "approve-environment", decision.clone(), vec![run.clone(), review.clone(), json!([])]),
        ("environment reject", "reject-environment", decision.clone(), vec![run.clone(), review.clone(), json!([])]),
        ("environment new commit", "approve-environment", json!({"id":"77","version":"old","environment":5}), vec![run.clone()]),
        ("environment run finished", "approve-environment", decision, vec![json!({"id":77,"status":"completed","head_sha":"abc"})]),
        ("environment not a reviewer", "approve-environment", json!({"id":"77","version":"abc","environment":6}), vec![run.clone(), review.clone()]),
        ("environment unknown", "reject-environment", json!({"id":"77","version":"abc","environment":9}), vec![run.clone(), review.clone()]),
        ("environment missing", "approve-environment", json!({"id":"77","version":"abc"}), vec![run, review]),
    ]
    .into_iter()
    .map(|(name, action, body, replies)| record(name, &deployment(ACTIONS), action, body, replies))
    .collect()
}

fn release_cases() -> Vec<Value> {
    let team = json!({"id":"prj_1","name":"Site","accountId":"team_9"});
    let own = json!({"id":"prj_1","accountId":"user_9"});
    let live =
        |target: Value| json!({"id":"dpl_1","projectId":"prj_1","createdAt":100,"target":target});
    let args = json!({"id":"dpl_1","version":100,"project":"prj_1"});
    let list = json!({"deployments":[{"uid":"dpl_1","name":"site","state":"READY","created":100}]});
    let done = json!({"id":"dpl_2"});
    [
        (
            "release status",
            "status",
            json!({}),
            vec![team.clone(), list.clone()],
        ),
        (
            "release status without a team",
            "status",
            json!({}),
            vec![own.clone(), list],
        ),
        (
            "release project missing",
            "status",
            json!({}),
            vec![json!({})],
        ),
        (
            "redeploy preview",
            "redeploy",
            args.clone(),
            vec![team.clone(), live(Value::Null), done.clone()],
        ),
        (
            "redeploy production",
            "redeploy",
            args.clone(),
            vec![own.clone(), live(json!("production")), done.clone()],
        ),
        (
            "promote preview",
            "promote",
            args.clone(),
            vec![own, live(Value::Null), done.clone()],
        ),
        (
            "promote production",
            "promote",
            args.clone(),
            vec![team.clone(), live(json!("production")), done],
        ),
        (
            "release version changed",
            "promote",
            json!({"id":"dpl_1","version":99,"project":"prj_1"}),
            vec![team.clone(), live(Value::Null)],
        ),
        (
            "release other project",
            "redeploy",
            json!({"id":"dpl_1","version":100,"project":"prj_2"}),
            vec![team.clone(), live(Value::Null)],
        ),
        (
            "release moved project",
            "redeploy",
            args.clone(),
            vec![
                team.clone(),
                json!({"id":"dpl_1","projectId":"prj_2","createdAt":100}),
            ],
        ),
        (
            "release another id",
            "redeploy",
            args,
            vec![
                team.clone(),
                json!({"id":"dpl_9","projectId":"prj_1","createdAt":100}),
            ],
        ),
        (
            "release unsafe id",
            "redeploy",
            json!({"id":"a/b","version":100,"project":"prj_1"}),
            vec![team],
        ),
    ]
    .into_iter()
    .map(|(name, action, body, replies)| record(name, &deployment(RELEASES), action, body, replies))
    .collect()
}

fn regional_cases() -> Vec<Value> {
    let id = "ocid1.pipeline.x";
    let pipeline = |id: &str, state: &str| json!({"data":{"id":id,"display-name":"Ship","lifecycle-state":state}});
    [
        (
            "instances",
            INSTANCES,
            "status",
            json!({}),
            vec![json!({"data":[{"id":"i1","display-name":"vm","lifecycle-state":"RUNNING"}]})],
        ),
        (
            "pipeline status",
            PIPELINE,
            "status",
            json!({}),
            vec![pipeline(id, "ACTIVE")],
        ),
        (
            "pipeline swapped",
            PIPELINE,
            "status",
            json!({}),
            vec![pipeline("ocid1.other", "ACTIVE")],
        ),
        (
            "pipeline release",
            PIPELINE,
            "release",
            json!({"id":id}),
            vec![pipeline(id, "ACTIVE"), json!({"data":{"id":"d1"}})],
        ),
        (
            "pipeline inactive",
            PIPELINE,
            "release",
            json!({"id":id}),
            vec![pipeline(id, "DELETED")],
        ),
        (
            "pipeline another id",
            PIPELINE,
            "release",
            json!({"id":"ocid1.other"}),
            vec![pipeline(id, "ACTIVE")],
        ),
        (
            "pipeline swapped before release",
            PIPELINE,
            "release",
            json!({"id":id}),
            vec![pipeline("ocid1.other", "ACTIVE")],
        ),
        (
            "pipeline without id",
            PIPELINE,
            "release",
            json!({}),
            vec![pipeline(id, "ACTIVE")],
        ),
    ]
    .into_iter()
    .map(|(name, index, action, body, replies)| {
        record(name, &deployment(index), action, body, replies)
    })
    .collect()
}

#[test]
fn cloud_connectors_send_and_return_exactly_what_was_recorded_before_declarations() {
    let actual = json!({"resources":resource_cases(),"google":google_cases(),"workflows":workflow_cases(),
        "releases":release_cases(),"regional":regional_cases()});
    let golden: Value = serde_json::from_str(include_str!("cloud_golden.json")).unwrap();
    for (group, expected) in golden.as_object().unwrap() {
        let (seen, expected) = (
            actual[group].as_array().unwrap(),
            expected.as_array().unwrap(),
        );
        assert_eq!(seen.len(), expected.len(), "{group}");
        for (seen, expected) in seen.iter().zip(expected) {
            assert_eq!(seen, expected, "{}", expected["case"]);
        }
    }
}

#[test]
fn every_legacy_manifest_that_names_a_provider_resolves_to_its_service() {
    let notifications = [
        ("figma", "https://api.figma.com", "/v1/files"),
        ("slack", "https://slack.com", "/api/conversations.history"),
        ("telegram", "https://telegram.org", "/unread"),
        ("notion", "https://api.notion.com", "/v1/comments"),
    ]
    .into_iter()
    .map(|(id, base, path)| {
        (
            id,
            json!({"schemaVersion":1,"packageId":id,"name":"Comments","version":"1.0.0","kind":"connector","provider":id,"baseUrl":base,"requiresAuth":true,"actions":[{"id":"collect","title":"Read","operation":"read","path":path}]}),
        )
    });
    let cases = RESOURCES
        .iter()
        .enumerate()
        .map(|(i, row)| (row.0, resource(i)))
        .chain(
            DEPLOYMENTS
                .iter()
                .enumerate()
                .map(|(i, row)| (row.0, deployment(i))),
        )
        .chain(notifications);
    for (id, raw) in cases {
        let manifest: Manifest =
            serde_json::from_value(raw).unwrap_or_else(|e| panic!("{id}: {e}"));
        manifest.validate().unwrap();
        let seen = serde_json::to_value(&manifest).unwrap();
        assert_eq!(seen["service"], id);
        assert!(seen.get("provider").is_none(), "{id}");
        let again: Manifest = serde_json::from_value(seen).unwrap();
        assert_eq!(again, manifest);
    }
}

#[test]
fn a_cloud_manifest_with_another_address_or_action_is_refused() {
    let refused = |manifest: Value| {
        serde_json::from_value::<Manifest>(manifest)
            .map_err(|e| e.to_string())
            .and_then(|m| m.validate())
            .is_err()
    };
    let cases = (0..RESOURCES.len())
        .map(resource)
        .chain((0..DEPLOYMENTS.len()).map(deployment));
    for manifest in cases {
        assert!(!refused(manifest.clone()));
        let change = |pointer: &str, value: Value| {
            let mut changed = manifest.clone();
            *changed.pointer_mut(pointer).unwrap() = value;
            changed
        };
        for (pointer, value) in [
            ("/baseUrl", json!("https://unsafe.example")),
            (
                "/baseUrl",
                json!(format!("{}/", manifest["baseUrl"].as_str().unwrap())),
            ),
            ("/actions", json!([])),
            ("/actions/0/id", json!("other")),
            ("/actions/0/operation", json!("delete")),
            ("/actions/0/path", json!("/elsewhere")),
            ("/requiresAuth", json!(false)),
        ] {
            assert!(refused(change(pointer, value.clone())), "{pointer} {value}");
        }
        let extras = [
            ("inputs", json!([{"name":"q","in":"query","type":"string"}])),
            ("response", json!("ndjson")),
        ];
        for (key, value) in extras {
            let mut changed = manifest.clone();
            changed["actions"][0][key] = value;
            assert!(refused(changed), "{key}");
        }
        for (key, value) in [
            ("service", json!("slack")),
            ("auth", json!("basic")),
            ("auth", json!({"header":"X-Key"})),
        ] {
            let mut changed = manifest.clone();
            changed[key] = value;
            assert!(refused(changed), "{key}");
        }
    }
    for region in ["", "US-EAST", "a.b", "a_b", &"a".repeat(50)] {
        for index in [INSTANCES, PIPELINE] {
            let mut manifest = deployment(index);
            let base = DEPLOYMENTS[index].1.replace("us-ashburn-1", region);
            manifest["baseUrl"] = json!(base);
            assert!(refused(manifest), "{region}");
        }
    }
    let mut unsafe_segment = deployment(ACTIONS);
    for action in unsafe_segment["actions"].as_array_mut().unwrap() {
        action["path"] = json!("/repos/-octo/app/actions");
    }
    assert!(refused(unsafe_segment));
    let mut write_as_read = deployment(BUILD);
    write_as_read["actions"][1]["operation"] = json!("read");
    assert!(refused(write_as_read));
}

#[test]
fn declared_cloud_services_stay_off_the_network_in_tests() {
    for (manifest, action, body) in (0..RESOURCES.len())
        .map(|i| {
            (
                resource(i),
                RESOURCES[i].1,
                json!({"scope":"ocid1.tenancy.x"}),
            )
        })
        .chain((0..DEPLOYMENTS.len()).map(|i| (deployment(i), "status", json!({}))))
        .filter(|(_, action, _)| *action != "sentry")
        .chain([(resource(4), "sentry", json!({"scope":"team"}))])
    {
        let error = execute(&manifest, action, &body, |call| {
            execution::send_http(call, None)
        })
        .unwrap_err();
        assert!(error.contains("blocked"), "{action}: {error}");
    }
}

#[test]
fn a_decision_without_a_reviewed_version_is_never_sent() {
    let run = json!({"id":77,"status":"waiting"});
    let release = json!({"id":"dpl_1","projectId":"prj_1"});
    for (index, action, body, replies) in [
        (
            BUILD,
            "approve",
            json!({"id":"b1"}),
            vec![json!({"id":"b1","approval":{"state":"PENDING"}})],
        ),
        (
            ACTIONS,
            "approve-environment",
            json!({"id":"77","environment":5}),
            vec![
                run,
                json!([{"environment":{"id":5},"current_user_can_approve":true}]),
            ],
        ),
        (
            RELEASES,
            "promote",
            json!({"id":"dpl_1","project":"prj_1"}),
            vec![json!({"id":"prj_1"}), release],
        ),
    ] {
        let mut replies = replies.into_iter();
        let mut written = false;
        let result = execute(&deployment(index), action, &body, |call| {
            written |= call.method != "GET";
            Ok(replies.next().unwrap_or(Value::Null))
        });
        assert!(result.is_err() && !written, "{action}");
    }
}

#[test]
fn regional_commands_carry_only_the_profile_region_and_resource() {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().unwrap();
    let program = home.path().join("cli");
    let script = r#"#!/bin/sh
printf '%s\n' "$@" > "$HOME/arguments"
printf '{"data":[]}'
"#;
    std::fs::write(&program, script).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    let arguments = home.path().join("arguments");
    let options = "--profile DEV --region us-ashburn-1 --output json --connection-timeout 10 --read-timeout 30 --no-retry";
    for (index, expected) in [
        (
            INSTANCES,
            "compute instance list --compartment-id ocid1.compartment.x --limit 50",
        ),
        (
            PIPELINE,
            "devops deploy-pipeline get --pipeline-id ocid1.pipeline.x",
        ),
    ] {
        let mut plan = None;
        let _ = execute(&deployment(index), "status", &json!({}), |call| {
            plan = Some(call.clone());
            Ok(Value::Null)
        });
        let mut plan = plan.unwrap();
        let run = |plan: &HttpAction, profile: &[u8]| {
            crate::artifacts::oci::invoke_with(&program, home.path(), plan, profile)
        };
        assert_eq!(run(&plan, b"DEV\n").unwrap(), json!({"data":[]}));
        let seen = std::fs::read_to_string(&arguments).unwrap();
        assert_eq!(
            seen.lines().collect::<Vec<_>>().join(" "),
            format!("{expected} {options}")
        );
        std::fs::remove_file(&arguments).unwrap();
        for profile in [&b""[..], b"--debug", b"a b", b"\xff"] {
            assert!(run(&plan, profile).is_err());
        }
        plan.method = "DELETE";
        assert!(run(&plan, b"DEV").is_err());
        plan.method = "GET";
        let host = plan.url.host_str().unwrap().replace("us-ashburn-1", "a_b");
        plan.url.set_host(Some(&host)).unwrap();
        assert!(run(&plan, b"DEV").is_err());
        assert!(!arguments.exists());
    }
}

#[test]
fn a_cloud_declaration_must_review_before_it_writes() {
    let parse = |v: &Value| crate::artifacts::services::parse(v).is_ok();
    let build: Value = serde_json::from_str(include_str!(
        "../../declarations/services/gcp-cloud-build.json"
    ))
    .unwrap();
    let resource: Value = serde_json::from_str(include_str!(
        "../../declarations/services/github-resources.json"
    ))
    .unwrap();
    assert!(parse(&build) && parse(&resource));
    let review = "/does/deployment/actions/approve/review";
    for (source, pointer, value) in [
        (&build, review.to_owned(), json!([])),
        (&build, format!("{review}/0/checks"), json!([])),
        (&build, format!("{review}/0/checks/0/fields"), json!({})),
        (
            &build,
            "/does/deployment/actions/approve/send".into(),
            json!([]),
        ),
        (
            &build,
            "/does/deployment/status/0/actions".into(),
            json!(["erase"]),
        ),
        (
            &build,
            "/origins/0".into(),
            json!("https://{region}.example.com"),
        ),
        (&build, "/auth".into(), json!({"kind":"none"})),
        (&resource, "/actions/0/operation".into(), json!("create")),
        (&resource, "/actions".into(), json!([])),
        (&resource, "/does/resources/cli/method".into(), json!("GET")),
        (&resource, "/does/resources/row".into(), Value::Null),
    ] {
        let mut changed = source.clone();
        *changed.pointer_mut(&pointer).unwrap() = value;
        assert!(!parse(&changed), "{pointer}");
    }
}
