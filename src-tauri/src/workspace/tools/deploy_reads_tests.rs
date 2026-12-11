use super::*;
use crate::workspace::model::{self, database};
use rusqlite::Connection;
use std::cell::RefCell;

struct Fixture {
    profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    thread: String,
    today: String,
}

fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

fn id(v: &Value) -> String {
    v["id"].as_str().unwrap().to_owned()
}

fn fixture(install: bool) -> Fixture {
    let profile = tempfile::tempdir().unwrap();
    let folders = vec![tempfile::tempdir().unwrap()];
    let mut db = database(profile.path()).unwrap();
    let project = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[0].path(),"org":"personal"}),
    );
    let thread = id(&act(
        &mut db,
        json!({"kind":"newThread","space":project["id"],"title":"Deploy"}),
    ));
    let today = id(&act(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Today"}),
    ));
    let f = Fixture {
        profile,
        _folders: folders,
        db,
        thread,
        today,
    };
    if install {
        install_deployments(&f);
    }
    f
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
    let account = |id: &str, owner: &str, service: &str, kind: &str| {
        json!({"id":id,"owner":owner,"service":service,"label":id,"identity":"tester@github.com",
               "serviceScope":"","connectionKind":kind,"scope":[]})
    };
    ProfileRoot(f.profile.path().to_path_buf())
        .write(
            "organizations",
            &json!({"organizations":[{"id":"personal"},{"id":"company"}],
            "accounts":[
                account("repo-bot","personal","github","cli"),
                account("builds","personal","gcp","cli"),
                account("site-a","personal","vercel","api-key"),
                account("site-b","company","vercel","api-key"),
            ]}),
        )
        .unwrap();
}

#[derive(Default)]
struct Fake {
    calls: RefCell<Vec<String>>,
}

impl Fake {
    fn probe(&self, account: &Value, label: &str) -> Result<Value> {
        self.calls.borrow_mut().push(format!(
            "{} {} {label}",
            account["org"].as_str().unwrap(),
            account["id"].as_str().unwrap()
        ));
        Ok(json!({"kind":"fixture","rows":[{"id":"row-1"}]}))
    }
}

fn run(f: &Fixture, thread: &str, action: &str, args: Value, fake: &Fake) -> Result<Value> {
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
    call_with(&ctx, &scope, action, &args, Some(&|a, l| fake.probe(a, l)))
}

#[test]
fn each_read_returns_the_lookup_with_the_deployments_panel_of_this_organization() {
    let f = fixture(true);
    let fake = Fake::default();
    for (action, args) in [
        (
            "github_actions",
            json!({"accountId":"repo-bot","repo":"owner/app"}),
        ),
        (
            "cloud_builds",
            json!({"accountId":"builds","project":"demo-project"}),
        ),
        (
            "cloud_builds",
            json!({"accountId":"builds","project":"demo-project","region":"asia-northeast3"}),
        ),
        ("cloud_releases", json!({"accountId":"site-a"})),
    ] {
        let out = run(&f, &f.thread, action, args, &fake).unwrap();
        assert_eq!(out["rows"][0]["id"], "row-1", "{action}");
        assert_eq!(out["panel"], "deployments", "{action}");
        assert_eq!(out["targetOrg"], "personal", "{action}");
    }
    assert_eq!(
        *fake.calls.borrow(),
        [
            "personal repo-bot github_actions owner/app",
            "personal builds cloud_builds demo-project global",
            "personal builds cloud_builds demo-project asia-northeast3",
            "personal site-a cloud_releases",
        ]
    );
}

#[test]
fn reads_refuse_other_organizations_wrong_services_and_missing_arguments_before_any_lookup() {
    let f = fixture(true);
    let fake = Fake::default();
    for (action, args, expected) in [
        ("cloud_releases", json!({"accountId":"site-b"}), "계정"),
        (
            "github_actions",
            json!({"accountId":"site-a","repo":"owner/app"}),
            "github",
        ),
        (
            "cloud_builds",
            json!({"accountId":"repo-bot","project":"demo-project"}),
            "gcp",
        ),
        ("cloud_releases", json!({"accountId":"builds"}), "vercel"),
        ("cloud_releases", json!({}), "accountId"),
        ("github_actions", json!({"accountId":"repo-bot"}), "repo"),
        ("cloud_builds", json!({"accountId":"builds"}), "project"),
    ] {
        let err = run(&f, &f.thread, action, args, &fake).unwrap_err();
        assert!(err.contains(expected), "{action}: {err}");
    }
    assert!(fake.calls.borrow().is_empty());
}

#[test]
fn today_reads_need_an_org_and_hidden_organizations_stay_hidden() {
    let f = fixture(true);
    let fake = Fake::default();
    let missing = run(
        &f,
        &f.today,
        "cloud_releases",
        json!({"accountId":"site-b"}),
        &fake,
    )
    .unwrap_err();
    assert!(missing.contains("org"), "{missing}");
    let chosen = run(
        &f,
        &f.today,
        "cloud_releases",
        json!({"accountId":"site-b","org":"company"}),
        &fake,
    )
    .unwrap();
    assert_eq!(chosen["targetOrg"], "company");
    ProfileRoot(f.profile.path().to_path_buf())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["company"]}}),
        )
        .unwrap();
    assert!(run(
        &f,
        &f.today,
        "cloud_releases",
        json!({"accountId":"site-b","org":"company"}),
        &fake,
    )
    .is_err());
    assert_eq!(*fake.calls.borrow(), ["company site-b cloud_releases"]);
}

#[test]
fn reads_need_the_deployment_dashboard_and_never_reach_a_service_without_it() {
    let f = fixture(false);
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread: &f.thread,
        options: &options,
        notify: &|_| {},
        read_only: true,
    };
    let scope = super::super::scope(&f.db, &f.thread).unwrap();
    let err = call(
        &ctx,
        &scope,
        "cloud_releases",
        &json!({"accountId":"site-a"}),
    )
    .unwrap_err();
    assert!(err.contains("Deployment dashboard"), "{err}");
}

#[test]
fn the_three_reads_are_declared_read_only() {
    let declared = super::super::declared().unwrap();
    for name in ["github_actions", "cloud_builds", "cloud_releases"] {
        let d = declared
            .iter()
            .find(|d| d.name == name)
            .unwrap_or_else(|| panic!("{name} not declared"));
        assert!(!d.mutating, "{name}");
        assert!(super::super::AVAILABLE.contains(&name), "{name}");
    }
}
