use super::*;
use crate::test_support::{conversation, folders, profile_database, project as create_project};

struct Fixture {
    profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    thread: String,
    foreign: String,
    space: String,
}

fn fixture() -> Fixture {
    let (profile, mut db) = profile_database();
    let folders = folders(2);
    let project = create_project(&mut db, folders[0].path(), "personal");
    let other = create_project(&mut db, folders[1].path(), "company");
    let thread = conversation(&mut db, &project, "Muse");
    let foreign = conversation(&mut db, &other, "Elsewhere");
    Fixture {
        space: project,
        profile,
        _folders: folders,
        db,
        thread,
        foreign,
    }
}

fn draft(f: &Fixture, thread: &str, args: Value) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread,
        options: &options,
        notify: &|_| {},
        read_only: false,
    };
    let scope = super::super::scope(&f.db, thread)?;
    call(&ctx, &scope, &args)
}

fn muse(menu: &str) -> Value {
    json!({
        "manifest": {"schemaVersion":1,"packageId":"muse","name":"Muse","version":"1.0.0","kind":"addon",
            "panels":[{"id":"main","title":"Muse","entry":"views/main.json"}],
            "headers":[{"id":"open","title":menu,"panel":"main","placement":"menu"}]},
        "files": {"views/main.json":{"type":"list","items":["First idea","Second idea"]}}
    })
}

fn saved(f: &Fixture) -> Vec<Value> {
    crate::artifacts::handle(
        f.profile.path(),
        json!({"op":"list","context":{"organization":"personal","project":f.space}}),
    )
    .unwrap()
    .as_array()
    .unwrap()
    .clone()
}

#[test]
fn a_new_addon_draft_is_saved_once_only_when_the_user_presses_save() {
    let f = fixture();
    let made = draft(&f, &f.thread, muse("Open Muse")).unwrap();
    let id = made["draft"]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        made["show"],
        format!("```t2e-addon-draft\n{}\n```", json!({"id": id}))
    );
    assert_eq!(made["draft"]["kind"], "addon");
    assert_eq!(made["draft"]["files"], json!(["views/main.json"]));
    assert!(saved(&f).is_empty());
    let shown = review(f.profile.path(), &id).unwrap();
    let reply: AddonDraftReply = serde_json::from_value(shown.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(reply).unwrap(),
        shown,
        "addon_draft_review"
    );
    assert_eq!(shown["state"], "draft");
    assert!(shown.get("base").is_none());
    assert_eq!(
        shown["bundle"]["manifest"]["headers"][0]["title"],
        "Open Muse"
    );
    let context = json!({"organization":"personal","project":f.space});
    assert!(decide(
        f.profile.path(),
        &id,
        "save",
        &json!({"organization":"company"})
    )
    .is_err());
    let done = decide(f.profile.path(), &id, "save", &context).unwrap();
    let reply: AddonDraftReply = serde_json::from_value(done.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(reply).unwrap(),
        done,
        "addon_draft_decide"
    );
    assert_eq!(done["state"], "saved");
    let artifact = done["artifactId"].as_str().unwrap().to_owned();
    let again = decide(f.profile.path(), &id, "save", &context).unwrap();
    assert_eq!(again["artifactId"], artifact.as_str());
    assert_eq!(saved(&f).len(), 1);
    assert!(decide(f.profile.path(), &id, "discard", &context).is_err());
    let listed = draft(&f, &f.thread, json!({})).unwrap();
    assert_eq!(
        listed["packages"],
        json!([{"artifactId":artifact,"name":"Muse","kind":"addon","revision":1}])
    );
}

#[test]
fn revising_by_name_edits_the_same_original_and_refuses_a_stale_draft() {
    let f = fixture();
    let context = json!({"organization":"personal","project":f.space});
    let first = draft(&f, &f.thread, muse("Open Muse")).unwrap();
    let artifact = decide(
        f.profile.path(),
        first["draft"]["id"].as_str().unwrap(),
        "save",
        &context,
    )
    .unwrap()["artifactId"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut renamed = muse("Muse board");
    renamed["artifactId"] = json!(artifact);
    let one = draft(&f, &f.thread, renamed.clone()).unwrap();
    let two = draft(&f, &f.thread, renamed).unwrap();
    let one_id = one["draft"]["id"].as_str().unwrap();
    let shown = review(f.profile.path(), one_id).unwrap();
    assert_eq!(
        shown["base"],
        json!({"artifactId":artifact,"revision":1,"name":"Muse"})
    );
    assert_eq!(
        shown["previous"]["manifest"]["headers"][0]["title"],
        "Open Muse"
    );
    let done = decide(f.profile.path(), one_id, "save", &context).unwrap();
    assert_eq!(done["artifactId"], artifact.as_str());
    let all = saved(&f);
    assert_eq!(all.len(), 1);
    assert_eq!(all[0]["revision"], 2);
    assert_eq!(
        all[0]["bundle"]["manifest"]["headers"][0]["title"],
        "Muse board"
    );
    let stale = decide(
        f.profile.path(),
        two["draft"]["id"].as_str().unwrap(),
        "save",
        &context,
    )
    .unwrap_err();
    assert_eq!(
        stale,
        "The original changed in the meantime. Make the draft again from the latest original."
    );
    crate::language::pretend_system_language(crate::language::Language::Korean);
    let stale = decide(
        f.profile.path(),
        two["draft"]["id"].as_str().unwrap(),
        "save",
        &context,
    )
    .unwrap_err();
    assert_eq!(
        stale,
        "그사이 원본이 바뀌었어요. 최신 원본으로 초안을 다시 만들어 주세요."
    );
    crate::language::pretend_system_language(crate::language::Language::English);
    assert_eq!(saved(&f)[0]["revision"], 2);
    let report = json!({"manifest":{"schemaVersion":1,"packageId":"weekly","name":"Weekly report","version":"1.0.0","kind":"workflow","steps":["Collect","Summarize"]}});
    let flow = draft(&f, &f.thread, report.clone()).unwrap();
    let workflow = decide(
        f.profile.path(),
        flow["draft"]["id"].as_str().unwrap(),
        "save",
        &context,
    )
    .unwrap()["artifactId"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut elsewhere = report;
    elsewhere["artifactId"] = json!(workflow);
    elsewhere["org"] = json!("company");
    assert!(draft(&f, &f.foreign, elsewhere).is_err());
    assert_eq!(
        draft(&f, &f.foreign, json!({})).unwrap()["packages"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn a_draft_that_cannot_be_saved_names_the_problem_and_saves_nothing() {
    let f = fixture();
    let mut broken = muse("Open Muse");
    broken["manifest"]["panels"][0]["entry"] = json!("views/missing.json");
    let refused = draft(&f, &f.thread, broken).unwrap_err();
    assert!(refused.contains("views/missing.json"), "{refused}");
    let connector = json!({"manifest":{"schemaVersion":1,"packageId":"c","name":"C","version":"1.0.0","kind":"connector",
        "baseUrl":"https://c.example.invalid","actions":[{"id":"a","title":"A","operation":"read","path":"/a"}]}});
    assert!(draft(&f, &f.thread, connector)
        .unwrap_err()
        .contains("connector_draft"));
    let made = draft(&f, &f.thread, muse("Open Muse")).unwrap();
    let id = made["draft"]["id"].as_str().unwrap();
    let context = json!({"organization":"personal","project":f.space});
    assert_eq!(
        decide(f.profile.path(), id, "discard", &context).unwrap()["state"],
        "discarded"
    );
    assert!(decide(f.profile.path(), id, "save", &context).is_err());
    assert!(saved(&f).is_empty());
    assert!(review(f.profile.path(), "not-a-draft").is_err());
}
