use super::super::{commit, review};
use crate::profile::ProfileRoot;
use crate::test_support::{conversation, profile_database, project as create_project};
use crate::workspace::tools::{self, Context};
use rusqlite::Connection;
use serde_json::{json, Value};

struct Fixture {
    profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    mine: String,
    marketing: String,
    marketing_thread: String,
    sales_thread: String,
    space: String,
}

fn fixture() -> Fixture {
    let (profile, mut db) = profile_database();
    let folders: Vec<_> = (0..3).map(|_| tempfile::tempdir().unwrap()).collect();
    let personal = create_project(&mut db, folders[0].path(), "personal");
    let marketing = create_project(&mut db, folders[1].path(), "company");
    let sales = create_project(&mut db, folders[2].path(), "company");
    let mut thread = |space: &str| conversation(&mut db, space, "Work");
    let mine = thread(&personal);
    let marketing_thread = thread(&marketing);
    let sales_thread = thread(&sales);
    ProfileRoot(profile.path().to_path_buf())
        .write(
            "organizations",
            &json!({"organizations":[{"id":"personal","name":"Personal"},{"id":"company","name":"Company"}]}),
        )
        .unwrap();
    ProfileRoot(profile.path().to_path_buf())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    Fixture {
        space: personal,
        marketing,
        profile,
        _folders: folders,
        db,
        mine,
        marketing_thread,
        sales_thread,
    }
}

fn call(f: &Fixture, thread: &str, action: &str, args: Value) -> Value {
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    tools::call(
        &Context {
            db: &f.db,
            root: f.profile.path(),
            thread,
            options: &options,
            notify: &|_| {},
            read_only: false,
        },
        action,
        &args,
    )
}

fn workflow(f: &Fixture) -> String {
    let made = crate::artifacts::handle(
        f.profile.path(),
        json!({"op":"create","requestId":uuid::Uuid::new_v4(),"context":{"organization":"personal","project":f.space},
            "bundle":{"manifest":{"schemaVersion":1,"packageId":"weekly","name":"Weekly report","version":"1.0.0","kind":"workflow","steps":["Collect","Summarize"]}}}),
    )
    .unwrap();
    made["id"].as_str().unwrap().to_owned()
}

#[test]
fn sharing_waits_for_the_card_and_lets_the_target_project_edit_the_same_original() {
    let f = fixture();
    let id = workflow(&f);
    let made = call(
        &f,
        &f.mine,
        "artifact_share",
        json!({"artifactId":id,"targets":[{"org":"company","project":"Work"}]}),
    );
    assert!(made["error"].is_string(), "ambiguous project name: {made}");
    let made = call(
        &f,
        &f.mine,
        "artifact_share",
        json!({"artifactId":id,"targets":[{"org":"company","projectId":f.marketing}]}),
    );
    let ticket = made["ticket"].as_str().unwrap().to_owned();
    assert_eq!(
        made["show"],
        format!("```t2e-confirm\n{}\n```", json!({"ticket": ticket}))
    );
    let card = review(f.profile.path(), &ticket).unwrap();
    assert_eq!(card["kind"], "artifact.share");
    assert_eq!(card["confirmLabel"], "공유");
    assert!(card["rows"].to_string().contains("Weekly report"));
    assert!(card["rows"].to_string().contains("Company"));
    let listed = |thread: &str| call(&f, thread, "addon_draft", json!({}))["packages"].clone();
    assert_eq!(listed(&f.marketing_thread), json!([]));
    let done = commit(f.profile.path(), &ticket).unwrap();
    assert_eq!(done["state"], "done");
    assert_eq!(listed(&f.marketing_thread)[0]["artifactId"], id.as_str());
    assert_eq!(listed(&f.sales_thread), json!([]));
    let edit = call(
        &f,
        &f.marketing_thread,
        "addon_draft",
        json!({"artifactId":id,"manifest":{"schemaVersion":1,"packageId":"weekly","name":"Weekly report","version":"1.0.1","kind":"workflow","steps":["Collect","Summarize","Add revenue column"]}}),
    );
    let draft = edit["draft"]["id"].as_str().unwrap();
    let saved = crate::workspace::tools::addon_drafts::decide(
        f.profile.path(),
        draft,
        "save",
        &json!({"organization":"company","project":f.marketing}),
    )
    .unwrap();
    assert_eq!(saved["artifactId"], id.as_str());
    let outside = call(
        &f,
        &f.sales_thread,
        "addon_draft",
        json!({"artifactId":id,"manifest":{"schemaVersion":1,"packageId":"weekly","name":"Weekly report","version":"9.0.0","kind":"workflow","steps":["Wipe"]}}),
    );
    assert!(outside["error"].is_string());
    let all = crate::artifacts::handle(
        f.profile.path(),
        json!({"op":"list","context":{"organization":"personal","project":f.space}}),
    )
    .unwrap();
    assert_eq!(all.as_array().unwrap().len(), 1);
    assert_eq!(
        all[0]["bundle"]["manifest"]["steps"][2],
        "Add revenue column"
    );
}

#[test]
fn only_the_owning_organization_can_share_and_a_changed_original_needs_a_new_card() {
    let f = fixture();
    let id = workflow(&f);
    let refused = call(
        &f,
        &f.marketing_thread,
        "artifact_share",
        json!({"artifactId":id,"targets":[{"org":"company","project":f.marketing}]}),
    );
    assert!(refused["error"].is_string());
    let unknown = call(
        &f,
        &f.mine,
        "artifact_share",
        json!({"artifactId":id,"targets":[{"org":"nowhere"}]}),
    );
    assert!(unknown["error"].is_string());
    let made = call(
        &f,
        &f.mine,
        "artifact_share",
        json!({"artifactId":id,"targets":[{"org":"company"}]}),
    );
    let ticket = made["ticket"].as_str().unwrap().to_owned();
    crate::artifacts::handle(
        f.profile.path(),
        json!({"op":"edit","id":id,"revision":1,"context":{"organization":"personal","project":f.space},
            "bundle":{"manifest":{"schemaVersion":1,"packageId":"weekly","name":"Weekly report","version":"1.1.0","kind":"workflow","steps":["Changed"]}}}),
    )
    .unwrap();
    let stale = commit(f.profile.path(), &ticket).unwrap_err();
    assert!(stale.contains("다시 확인해 주세요"), "{stale}");
    assert_eq!(
        review(f.profile.path(), &ticket).unwrap()["state"],
        "pending"
    );
}

#[test]
fn the_share_card_and_its_outcome_follow_the_display_language() {
    let f = fixture();
    let id = workflow(&f);
    let speak = |language: &str| {
        ProfileRoot(f.profile.path().to_path_buf())
            .write("onboarding", &json!({ "language": language }))
            .unwrap();
    };
    let share = |targets: Value| {
        let made = call(
            &f,
            &f.mine,
            "artifact_share",
            json!({"artifactId":id,"targets":targets}),
        );
        made["ticket"].as_str().unwrap().to_owned()
    };
    let shown = |ticket: &str| {
        let card = review(f.profile.path(), ticket).unwrap();
        json!([
            card["title"],
            card["summary"],
            card["confirmLabel"],
            card["rows"]
        ])
    };
    speak("en");
    let english = share(json!([{"org":"company","projectId":f.marketing}]));
    let name = |id: &str| -> String {
        f.db.query_row("SELECT name FROM spaces WHERE id=?", [id], |r| r.get(0))
            .unwrap()
    };
    let marketing = name(&f.marketing);
    assert_eq!(
        shown(&english),
        json!([
            "Share ‘Weekly report’",
            "Those you share with use and edit the same original. No copy is made.",
            "Share",
            [
                {"label":"Item","value":"Weekly report"},
                {"label":"Type","value":"Workflow"},
                {"label":"Share with","value":format!("Company · {marketing}")},
            ],
        ])
    );
    assert_eq!(
        commit(f.profile.path(), &english).unwrap()["message"],
        "Shared ‘Weekly report’ with 1 more place."
    );
    speak("ko");
    let korean = share(json!([{"org":"company"}]));
    assert_eq!(
        shown(&korean),
        json!([
            "‘Weekly report’ 공유",
            "공유 대상은 같은 원본을 그대로 쓰고 고칠 수 있어요. 복사본은 만들지 않아요.",
            "공유",
            [
                {"label":"항목","value":"Weekly report"},
                {"label":"종류","value":"워크플로"},
                {"label":"공유 대상","value":"Company 전체"},
            ],
        ])
    );
    assert_eq!(
        commit(f.profile.path(), &korean).unwrap()["message"],
        "‘Weekly report’을(를) 1곳에 더 공유했어요."
    );
}

#[test]
fn core_pack_lookup_card() {
    let f = fixture();
    let id = workflow(&f);
    crate::language::enable_pack(
        f.profile.path(),
        json!({
            "Share ‘{name}’":"{name} · ShareJP",
            "Workflow":"FlowJP"
        }),
    );
    let made = call(
        &f,
        &f.mine,
        "artifact_share",
        json!({"artifactId":id,"targets":[{"org":"company"}]}),
    );
    let card = review(f.profile.path(), made["ticket"].as_str().unwrap()).unwrap();
    assert_eq!(card["title"], "Weekly report · ShareJP");
    assert_eq!(card["rows"][1]["value"], "FlowJP");
}
