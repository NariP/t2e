use super::*;
use crate::workspace::model::{self, database};
use std::cell::RefCell;

struct Fixture {
    profile: tempfile::TempDir,
    _folder: tempfile::TempDir,
    db: rusqlite::Connection,
    thread: String,
    other: String,
}

fn fixture() -> Fixture {
    let profile = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let mut act =
        |data: Value| model::mutate(&mut db, serde_json::from_value(data).unwrap()).unwrap();
    let project = act(json!({"kind":"connectProject","path":folder.path(),"org":"personal"}));
    let mut thread = |title: &str| {
        act(json!({"kind":"newThread","space":project["id"],"title":title}))["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let main = thread("Release");
    let other = thread("Elsewhere");
    Fixture {
        profile,
        _folder: folder,
        db,
        thread: main,
        other,
    }
}

struct Calls {
    prepared: RefCell<Vec<(String, Value)>>,
    committed: RefCell<Vec<String>>,
}

fn run(
    f: &Fixture,
    thread: &str,
    action: &str,
    args: Value,
    read_only: bool,
    calls: &Calls,
) -> Result<Value> {
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread,
        options: &options,
        notify: &|_| {},
        read_only,
    };
    let scope = super::super::scope(&f.db, thread)?;
    let prepare = |_: &ProfileRoot, org: &str, account: &str, action: &str, request: &Value| {
        assert_eq!((org, account), ("personal", "deploy-1"));
        calls
            .prepared
            .borrow_mut()
            .push((action.to_owned(), request.clone()));
        Ok(
            json!({"ticket":format!("svc-{}", calls.prepared.borrow().len()),"expiresAt":0,"preview":{"workflow":"release.yml"}}),
        )
    };
    let commit = |_: &ProfileRoot, _: &str, _: &str, action: &str, ticket: &str| {
        calls
            .committed
            .borrow_mut()
            .push(format!("{action}:{ticket}"));
        Ok(json!({"accepted":true,"message":"accepted"}))
    };
    call_with(&ctx, &scope, action, &args, &prepare, &commit)
}

#[test]
fn a_deployment_write_runs_once_only_after_approval_in_the_same_conversation() {
    let f = fixture();
    let calls = Calls {
        prepared: RefCell::new(vec![]),
        committed: RefCell::new(vec![]),
    };
    let request = json!({"repo":"owner/app","action":"dispatch","workflowId":7,"reference":"main"});
    let args = json!({"accountId":"deploy-1","request":request});
    let asked = run(&f, &f.thread, "github_actions", args.clone(), false, &calls).unwrap();
    let approval = &asked["approvalRequired"];
    assert_eq!(approval["operation"], "create", "{asked}");
    assert!(approval["title"]
        .as_str()
        .unwrap()
        .contains("GitHub Actions"));
    assert!(approval["details"]
        .as_str()
        .unwrap()
        .contains("release.yml"));
    assert!(calls.committed.borrow().is_empty());
    let token = approval["token"].as_str().unwrap().to_owned();
    let mut confirmed = args.clone();
    confirmed["confirmToken"] = json!(token);
    assert!(run(
        &f,
        &f.other,
        "github_actions",
        confirmed.clone(),
        false,
        &calls
    )
    .is_err());
    let mut changed = confirmed.clone();
    changed["request"]["reference"] = json!("release");
    assert!(run(&f, &f.thread, "github_actions", changed, false, &calls).is_err());
    assert!(calls.committed.borrow().is_empty());
    let done = run(
        &f,
        &f.thread,
        "github_actions",
        confirmed.clone(),
        false,
        &calls,
    )
    .unwrap();
    assert_eq!(done["accepted"], true);
    assert_eq!(*calls.committed.borrow(), ["github_actions:svc-1"]);
    assert!(run(&f, &f.thread, "github_actions", confirmed, false, &calls).is_err());
    assert_eq!(calls.committed.borrow().len(), 1);
}

#[test]
fn approvals_and_releases_are_updates_and_a_read_only_conversation_cannot_write() {
    let f = fixture();
    let calls = Calls {
        prepared: RefCell::new(vec![]),
        committed: RefCell::new(vec![]),
    };
    let build = run(
        &f,
        &f.thread,
        "cloud_builds",
        json!({"accountId":"deploy-1","request":{"project":"demo","region":"global","buildId":"b1","decision":"approve"}}),
        false,
        &calls,
    )
    .unwrap();
    assert_eq!(build["approvalRequired"]["operation"], "update");
    let release = run(
        &f,
        &f.thread,
        "cloud_releases",
        json!({"accountId":"deploy-1","request":{"action":"vercel_promote","deployment":"dpl_1"}}),
        false,
        &calls,
    )
    .unwrap();
    assert_eq!(release["approvalRequired"]["operation"], "update");
    assert_eq!(calls.prepared.borrow().len(), 2);
    let refused = run(
        &f,
        &f.thread,
        "cloud_releases",
        json!({"accountId":"deploy-1","request":{"action":"vercel_promote","deployment":"dpl_1"}}),
        true,
        &calls,
    )
    .unwrap_err();
    assert!(refused.contains("read-only"), "{refused}");
    assert_eq!(calls.prepared.borrow().len(), 2);
    assert!(calls.committed.borrow().is_empty());
}
