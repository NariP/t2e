use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use t2e_worker::{command, open, tick, Capabilities, Input, Service};
struct Fake {
    version: RefCell<String>,
    calls: Cell<u8>,
}
impl Service for Fake {
    fn capabilities(&self, _: &str) -> Capabilities {
        Capabilities {
            journal: true,
            github: false,
            browser: false,
        }
    }
    fn github(&self, _: &str) -> Result<String, String> {
        unreachable!()
    }
    fn browser(&self, _: &str, _: &str) -> Result<String, String> {
        unreachable!()
    }
    fn compose(&self, org: &str, recipe: &str, expected: Option<&str>) -> Result<Value, String> {
        assert_eq!(org, "org");
        assert_eq!(recipe, "web-app");
        let rev = self.version.borrow().clone();
        if let Some(v) = expected {
            if v != rev {
                return Err("changed".into());
            }
            self.calls.set(self.calls.get() + 1);
        }
        Ok(json!({"revision":rev,"services":["web"]}))
    }
}
#[test]
fn registered_recipe_reviews_expire_and_run_once_for_own_org_and_reviewed_configuration() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = open(dir.path()).unwrap();
    let file = dir.path().join("compose.yml");
    std::fs::write(&file, "synthetic: true").unwrap();
    t2e_worker::compose::register(&db, "org", "web-app", &file).unwrap();
    let service = Fake {
        version: RefCell::new("a".repeat(64)),
        calls: Cell::new(0),
    };
    let request = |kind: &str, org: &str, ticket: &str| {
        let mut a = json!({"kind":kind,"organization":org,"recipe":"web-app"});
        if !ticket.is_empty() {
            a["ticket"] = json!(ticket);
        }
        serde_json::from_value::<Input>(a).unwrap()
    };
    let one = command(&mut db, &service, 1, request("composePreview", "org", "")).unwrap();
    let old = one["ticket"].as_str().unwrap();
    assert!(command(&mut db, &service, 2, request("composeCommit", "other", old)).is_err());
    assert!(command(&mut db, &service, 310, request("composeCommit", "org", old)).is_err());
    let p = command(&mut db, &service, 400, request("composePreview", "org", "")).unwrap();
    let id = p["ticket"].as_str().unwrap();
    command(&mut db, &service, 401, request("composeCommit", "org", id)).unwrap();
    service.version.replace("b".repeat(64));
    tick(&mut db, &service, 402).unwrap();
    assert_eq!(service.calls.get(), 0);
    let p = command(&mut db, &service, 410, request("composePreview", "org", "")).unwrap();
    let id = p["ticket"].as_str().unwrap();
    command(&mut db, &service, 411, request("composeCommit", "org", id)).unwrap();
    drop(db);
    let mut db = open(dir.path()).unwrap();
    tick(&mut db, &service, 412).unwrap();
    let result = command(&mut db, &service, 413, request("composeCommit", "org", id)).unwrap();
    assert_eq!(result["state"], "complete");
    tick(&mut db, &service, 414).unwrap();
    assert_eq!(service.calls.get(), 1);
    let bad = json!({"kind":"composePreview","organization":"org","recipe":"arbitrary"});
    assert!(command(&mut db, &service, 500, serde_json::from_value(bad).unwrap()).is_err());
    let list = |org: &str| json!({"kind":"composeRecipes","organization":org});
    let own = command(
        &mut db,
        &service,
        501,
        serde_json::from_value(list("org")).unwrap(),
    );
    assert_eq!(own.unwrap(), json!({"recipes":["web-app"]}));
    let other = command(
        &mut db,
        &service,
        502,
        serde_json::from_value(list("other")).unwrap(),
    );
    assert_eq!(other.unwrap(), json!({"recipes":[]}));
}
#[test]
fn any_locally_registered_recipe_sends_reviewed_models_to_the_fixed_runner() {
    use t2e_worker::compose::{execute_with, register, unregister};
    let dir = tempfile::tempdir().unwrap();
    let db = open(dir.path()).unwrap();
    let file = dir.path().join("compose.yml");
    std::fs::write(&file, "synthetic: true").unwrap();
    let model = json!({"name":"demo","services":{"web":{"environment":{"PRICE":"$10"}}}});
    let mut applied = Vec::new();
    let mut docker = |path: &std::path::Path, body: Option<&[u8]>| {
        assert_eq!(path, file.canonicalize().unwrap());
        if let Some(v) = body {
            applied.push(serde_json::from_slice::<Value>(v).unwrap());
        }
        Ok(model.to_string().into_bytes())
    };
    for recipe in ["web-app", "blog"] {
        register(&db, "org", recipe, &file).unwrap();
        let p = execute_with(&db, "org", recipe, None, &mut docker).unwrap();
        assert_eq!(p["services"], json!(["web"]));
        assert!(!p.to_string().contains("PRICE"));
        assert!(execute_with(&db, "other", recipe, None, &mut docker).is_err());
        assert!(execute_with(&db, "org", recipe, Some("old"), &mut docker).is_err());
        execute_with(&db, "org", recipe, p["revision"].as_str(), &mut docker).unwrap();
        unregister(&db, "org", recipe).unwrap();
        assert!(execute_with(&db, "org", recipe, None, &mut docker).is_err());
    }
    assert_eq!(applied.len(), 2);
    assert_eq!(
        applied[0]["services"]["web"]["environment"]["PRICE"],
        "$$10"
    );
}
#[test]
fn docker_with_runs_injected_executable_for_config_and_up() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let compose = dir.path().join("compose.yml");
    let args_log = dir.path().join("args.txt");
    let stdin_log = dir.path().join("stdin.txt");
    let script = dir.path().join("fake-docker.sh");
    std::fs::write(&compose, "services:\n  web:\n    image: alpine\n").unwrap();
    std::fs::write(
        &script,
        format!(
            "#!/bin/sh\nprintf '%s\\n' \"$*\" > \"{}\"\ncat > \"{}\"\nprintf '{{\"services\":{{\"web\":{{}}}}}}\\n'\n",
            args_log.display(),
            stdin_log.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let out = t2e_worker::compose::docker_with(&script, &compose, None).unwrap();
    assert_eq!(
        String::from_utf8(out).unwrap().trim(),
        r#"{"services":{"web":{}}}"#
    );
    let config_args = std::fs::read_to_string(&args_log).unwrap();
    assert!(
        config_args.contains("compose --project-directory"),
        "{config_args}"
    );
    assert!(
        config_args.contains("config --format json"),
        "{config_args}"
    );
    t2e_worker::compose::docker_with(&script, &compose, Some(br#"{"services":{}}"#)).unwrap();
    let up_args = std::fs::read_to_string(&args_log).unwrap();
    assert!(up_args.contains("-f - up --detach"), "{up_args}");
    assert_eq!(
        std::fs::read_to_string(&stdin_log).unwrap(),
        r#"{"services":{}}"#
    );
}

#[test]
fn a_configured_docker_path_never_falls_back_to_the_system_docker() {
    let dir = std::env::temp_dir().join(format!("t2e-docker-path-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let system = dir.join("system-docker");
    let stub = dir.join("stub-docker");
    std::fs::write(&system, "").unwrap();
    std::fs::write(&stub, "").unwrap();
    let path = t2e_worker::compose::docker_path;
    assert_eq!(path(Some(stub.clone()), &[&system]).unwrap(), stub);
    assert!(path(Some(dir.join("missing")), &[&system]).is_err());
    assert_eq!(path(None, &[&system]).unwrap(), system);
    assert!(path(None, &[&dir.join("absent")]).is_err());
    std::fs::remove_dir_all(&dir).unwrap();
}
