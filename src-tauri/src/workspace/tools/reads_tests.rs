use super::*;
use crate::test_support::{conversation, folders, profile_database, project as create_project};
use crate::workspace::model::database;
use rusqlite::Connection;
use std::cell::RefCell;

struct Fixture {
    profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    project: String,
    thread: String,
    foreign: String,
    today: String,
}

fn fixture() -> Fixture {
    let (profile, mut db) = profile_database();
    let folders = folders(2);
    let project = create_project(&mut db, folders[0].path(), "personal");
    let other = create_project(&mut db, folders[1].path(), "company");
    let thread = conversation(&mut db, &project, "Status");
    let foreign = conversation(&mut db, &other, "Elsewhere");
    let today = conversation(&mut db, "today", "Today");
    Fixture {
        profile,
        _folders: folders,
        db,
        project,
        thread,
        foreign,
        today,
    }
}

#[derive(Default)]
struct Fake {
    calls: RefCell<Vec<String>>,
}

impl Host for Fake {
    fn deployments(
        &self,
        root: &ProfileRoot,
        org: &str,
        account: Option<&str>,
        target: &str,
        refresh: bool,
    ) -> Result<Value> {
        crate::renderer::deployment::commands::dashboard(
            root,
            org,
            account,
            target,
            refresh,
            Some(&|account, _| {
                self.calls
                    .borrow_mut()
                    .push(format!("fetch {}", account["id"].as_str().unwrap()));
                Ok(json!({"rows":[{"name":"site","health":"healthy"}],"groups":[]}))
            }),
        )
    }
    fn tokens(&self, _: &Path) -> Result<Value> {
        self.calls.borrow_mut().push("tokens".into());
        Ok(json!({"rows":[{"provider":"claude"}]}))
    }
    fn limits(&self, _: &Path, runner: RunnerId) -> Result<Value> {
        self.calls.borrow_mut().push(format!("limits {runner:?}"));
        Ok(
            json!({"limits":[{"provider":"codex","used":40.0}],"subscription":{"rateLimitsByLimitId":{}},"rows":[]}),
        )
    }
    fn system(&self, _: &Path) -> Result<Value> {
        Ok(json!({"diskAvailable":5}))
    }
    fn engines(&self, _: &ProfileRoot) -> Result<Value> {
        Ok(json!({"codex":{"installed":true,"subscription":true}}))
    }
    fn skills(&self, _: &ProfileRoot, project: Option<String>, runner: &str) -> Result<Value> {
        self.calls
            .borrow_mut()
            .push(format!("skills {runner} {}", project.unwrap_or_default()));
        Ok(json!([{"name":"review","enabled":true}]))
    }
    fn servers(&self, _: &ProfileRoot, runner: RunnerId) -> Result<Value> {
        self.calls.borrow_mut().push(format!("servers {runner:?}"));
        Ok(json!([{"name":"docs","status":"connected"}]))
    }
}

fn run(f: &Fixture, thread: &str, action: &str, args: Value, host: &Fake) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread,
        options: &options,
        notify: &|_| {},
        read_only: true,
    };
    let scope = super::super::scope(&f.db, thread)?;
    call_with(&ctx, &scope, action, &args, host)
}

fn install_deployments(f: &Fixture) {
    let manifest: Value = serde_json::from_str(include_str!(
        "../../../../addons/deployment-dashboard/artifact.json"
    ))
    .unwrap();
    let panel: Value = serde_json::from_str(include_str!(
        "../../../../addons/deployment-dashboard/panels/deployments.json"
    ))
    .unwrap();
    crate::artifacts::handle(
        f.profile.path(),
        json!({"op":"install","origin":"local:fixture","context":{"organization":"personal"},
               "bundle":{"manifest":manifest,"files":{"panels/deployments.json":panel}}}),
    )
    .unwrap();
    let account = |id: &str, owner: &str| {
        json!({"id":id,"owner":owner,"service":"vercel","label":id,"identity":"tester",
               "serviceScope":"","connectionKind":"cli","scope":[]})
    };
    ProfileRoot(f.profile.path().to_path_buf())
        .write(
            "organizations",
            &json!({"organizations":[{"id":"personal"},{"id":"company"}],
                    "accounts":[account("site-a","personal"),account("site-b","company")]}),
        )
        .unwrap();
}

fn listed(v: &Value) -> Vec<String> {
    v["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["account"]["id"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn deployments_reads_saved_status_of_this_organization_and_refreshes_only_when_asked() {
    let f = fixture();
    install_deployments(&f);
    let host = Fake::default();
    let mine = run(&f, &f.thread, "deployments", json!({}), &host).unwrap();
    assert_eq!(listed(&mine), ["site-a"]);
    assert_eq!(mine["readOnly"], true);
    assert!(run(
        &f,
        &f.thread,
        "deployments",
        json!({"accountId":"site-b"}),
        &host
    )
    .is_err());
    let cached = run(
        &f,
        &f.thread,
        "deployments",
        json!({"accountId":"site-a"}),
        &host,
    )
    .unwrap();
    assert_eq!(cached["rows"], json!([]));
    assert_eq!(cached["stale"], true);
    assert!(run(&f, &f.thread, "deployments", json!({"refresh":true}), &host).is_err());
    assert!(host.calls.borrow().is_empty());
    let fresh = run(
        &f,
        &f.thread,
        "deployments",
        json!({"accountId":"site-a","refresh":true}),
        &host,
    )
    .unwrap();
    assert_eq!(fresh["rows"][0]["name"], "site");
    assert_eq!(*host.calls.borrow(), ["fetch site-a"]);
    let saved = run(
        &f,
        &f.thread,
        "deployments",
        json!({"accountId":"site-a"}),
        &host,
    )
    .unwrap();
    assert_eq!(saved["rows"][0]["name"], "site");
    assert_eq!(host.calls.borrow().len(), 1);
    assert!(run(
        &f,
        &f.foreign,
        "deployments",
        json!({"org":"personal"}),
        &host,
    )
    .is_err());
    let theirs = run(&f, &f.foreign, "deployments", json!({}), &host).unwrap();
    assert_eq!(listed(&theirs), ["site-b"]);
}

#[test]
fn today_reads_need_an_org_and_hidden_organizations_stay_hidden() {
    let f = fixture();
    install_deployments(&f);
    let host = Fake::default();
    let missing = run(&f, &f.today, "deployments", json!({}), &host).unwrap_err();
    assert!(missing.contains("org"), "{missing}");
    let chosen = run(&f, &f.today, "deployments", json!({"org":"company"}), &host).unwrap();
    assert_eq!(listed(&chosen), ["site-b"]);
    ProfileRoot(f.profile.path().to_path_buf())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["company"]}}),
        )
        .unwrap();
    for (action, args) in [
        ("deployments", json!({"org":"company"})),
        ("notices", json!({"org":"company"})),
        ("usage", json!({"action":"balances","org":"company"})),
    ] {
        assert!(run(&f, &f.today, action, args, &host).is_err(), "{action}");
    }
}

#[test]
fn usage_reads_tokens_saved_limits_and_this_organizations_balances() {
    let f = fixture();
    let host = Fake::default();
    let root = ProfileRoot(f.profile.path().to_path_buf());
    for (org, service) in [("personal", "Images"), ("company", "Search")] {
        crate::today::balance::run(
            &root,
            org,
            crate::today::balance::Action::Record {
                service: service.into(),
                value: "12.5".into(),
                unit: "USD".into(),
            },
            |_| unreachable!(),
        )
        .unwrap();
    }
    let balances = run(&f, &f.thread, "usage", json!({"action":"balances"}), &host).unwrap();
    assert_eq!(balances["org"], "personal");
    let services: Vec<&str> = balances["balances"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["service"].as_str().unwrap())
        .collect();
    assert_eq!(services, ["Images"]);
    let today = run(
        &f,
        &f.today,
        "usage",
        json!({"action":"balances","org":"company"}),
        &host,
    )
    .unwrap();
    assert_eq!(today["balances"][0]["service"], "Search");
    let saved = run(&f, &f.thread, "usage", json!({"action":"limits"}), &host).unwrap();
    assert_eq!(saved, json!({"limits":[]}));
    assert!(host.calls.borrow().is_empty());
    assert!(run(
        &f,
        &f.thread,
        "usage",
        json!({"action":"limits","refresh":true}),
        &host
    )
    .is_err());
    let fresh = run(
        &f,
        &f.thread,
        "usage",
        json!({"action":"limits","refresh":true,"runner":"codex"}),
        &host,
    )
    .unwrap();
    assert_eq!(fresh["limits"][0]["used"], 40.0);
    assert!(fresh["subscription"].is_object());
    let tokens = run(&f, &f.thread, "usage", json!({"action":"tokens"}), &host).unwrap();
    assert_eq!(tokens["rows"][0]["provider"], "claude");
    assert_eq!(*host.calls.borrow(), ["limits Codex", "tokens"]);
    assert!(run(&f, &f.thread, "usage", json!({}), &host).is_err());
}

#[test]
fn system_status_reads_the_mac_and_runner_capabilities_for_this_project() {
    let f = fixture();
    let host = Fake::default();
    let plain = run(&f, &f.thread, "system_status", json!({}), &host).unwrap();
    assert_eq!(plain["system"]["diskAvailable"], 5);
    assert_eq!(plain["engines"]["codex"]["subscription"], true);
    assert!(plain["profiles"]["claude"]["activeProfileId"].is_string());
    assert!(plain["profiles"]["claude"]["profiles"].is_array());
    assert!(plain.get("capabilities").is_none());
    assert!(host.calls.borrow().is_empty());
    let codex = run(
        &f,
        &f.thread,
        "system_status",
        json!({"runner":"codex"}),
        &host,
    )
    .unwrap();
    assert_eq!(codex["capabilities"]["skills"][0]["name"], "review");
    assert_eq!(codex["capabilities"]["servers"][0]["name"], "docs");
    run(
        &f,
        &f.today,
        "system_status",
        json!({"runner":"claude"}),
        &host,
    )
    .unwrap();
    assert_eq!(
        *host.calls.borrow(),
        [
            format!("skills codex {}", f.project),
            "servers Codex".into(),
            "skills claude ".into(),
            "servers Claude".into(),
        ]
    );
    assert!(run(
        &f,
        &f.thread,
        "system_status",
        json!({"runner":"other"}),
        &host
    )
    .is_err());
}

#[test]
fn notices_lists_this_organizations_notifications_with_search_and_limit() {
    let f = fixture();
    let host = Fake::default();
    let mut inbox = database(f.profile.path()).unwrap();
    crate::inbox::model::setup(&inbox).unwrap();
    for (org, count) in [("personal", 3), ("company", 2)] {
        let source = crate::inbox::model::dispatch(
            &mut inbox,
            serde_json::from_value(json!({"kind":"saveSource","organization":org,"name":"Channel","service":"slack",
                "connector":"fd86508a-e822-4106-a473-5dc073f47777","revision":1,"readAction":"history",
                "replyAction":null,"account":null,"target":"channel","place":"Team"}))
            .unwrap(),
        )
        .unwrap();
        let messages: Vec<Value> = (0..count)
            .map(|n| json!({"ts":format!("{org}{n}"),"user":"Guest","text":format!("{org} note {n}")}))
            .collect();
        crate::inbox::model::ingest_on(
            &mut inbox,
            org,
            source["id"].as_str().unwrap(),
            &json!({"messages":messages}),
            crate::test_support::day(),
        )
        .unwrap();
    }
    let all = run(&f, &f.thread, "notices", json!({}), &host).unwrap();
    assert_eq!(all["org"], "personal");
    let rows = all["notices"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().all(|n| n.to_string().contains("personal note")));
    assert_eq!(all["next"], Value::Null);
    let first = run(&f, &f.thread, "notices", json!({"limit":2}), &host).unwrap();
    assert_eq!(first["notices"].as_array().unwrap().len(), 2);
    assert_eq!(first["next"], 2);
    let found = run(&f, &f.thread, "notices", json!({"search":"note 1"}), &host).unwrap();
    assert_eq!(found["notices"].as_array().unwrap().len(), 1);
    let foreign = run(&f, &f.foreign, "notices", json!({}), &host).unwrap();
    assert_eq!(foreign["notices"].as_array().unwrap().len(), 2);
    let today = run(&f, &f.today, "notices", json!({"org":"company"}), &host).unwrap();
    assert_eq!(today["notices"].as_array().unwrap().len(), 2);
}

#[test]
fn hidden_runner_profiles_are_masked_with_an_english_label_for_the_agent() {
    let dir = tempfile::tempdir().unwrap();
    crate::language::pretend_system_language(crate::language::Language::Korean);
    let hidden = crate::onboarding::profiles::create_profile(
        dir.path(),
        RunnerId::Claude,
        "Company",
        Some("vault"),
        false,
    )
    .unwrap();
    crate::onboarding::profiles::activate_profile(dir.path(), RunnerId::Claude, &hidden.id)
        .unwrap();
    crate::profile::ProfileRoot(dir.path().into())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["vault"],"bots":[]}}),
        )
        .unwrap();
    let summary = super::profiles_summary(dir.path()).unwrap();
    assert_eq!(summary["claude"]["activeProfileLabel"], "Profile");
    let masked: Vec<_> = summary["claude"]["profiles"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| p["id"] == hidden.id.as_str())
        .collect();
    assert_eq!(masked[0]["label"], "Profile");
}
