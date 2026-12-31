use super::*;
use crate::test_support::{conversation, profile_database, project as create_project};

struct Fixture {
    profile: tempfile::TempDir,
    _folder: tempfile::TempDir,
    db: Connection,
    thread: String,
    space: String,
}

fn fixture() -> Fixture {
    let (profile, mut db) = profile_database();
    let folder = tempfile::tempdir().unwrap();
    let project = create_project(&mut db, folder.path(), "personal");
    let thread = conversation(&mut db, &project, "Analytics");
    ProfileRoot(profile.path().to_path_buf())
        .write(
            "organizations",
            &json!({
                "organizations":[{"id":"personal","name":"Personal"},{"id":"company","name":"Company"}],
                "accounts":[
                    {"id":"key-1","label":"Reports","scope":["personal"],"service":"analytics","kind":"api-key"},
                    {"id":"key-2","label":"Old","scope":["personal"],"service":"analytics","archived":true},
                    {"id":"key-3","label":"Elsewhere","scope":["company"],"service":"analytics"}
                ]
            }),
        )
        .unwrap();
    Fixture {
        space: project,
        profile,
        _folder: folder,
        db,
        thread,
    }
}

fn draft(f: &Fixture, args: Value) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread: &f.thread,
        options: &options,
        notify: &|_| {},
        read_only: false,
    };
    let scope = super::super::scope(&f.db, &f.thread)?;
    let shipped = Path::new(env!("CARGO_MANIFEST_DIR")).join("../connectors/templates");
    call_with(&ctx, &scope, &args, Some(&shipped))
}

fn peers(f: &Fixture) -> Value {
    crate::artifacts::handle(
        f.profile.path(),
        json!({"op":"listPeers","orgs":["personal"],"projectId":f.space}),
    )
    .unwrap()
}

fn installed(f: &Fixture) -> usize {
    crate::artifacts::handle(
        f.profile.path(),
        json!({"op":"list","context":{"organization":"personal","project":f.space}}),
    )
    .unwrap()
    .as_array()
    .unwrap()
    .len()
}

#[test]
fn a_template_draft_registers_once_with_its_account_only_when_the_user_presses_register() {
    let f = fixture();
    let made = draft(&f, json!({"template":"mixpanel-export","region":"eu"})).unwrap();
    let id = made["draft"]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        made["show"],
        format!("```t2e-connector-draft\n{}\n```", json!({"id": id}))
    );
    assert_eq!(made["draft"]["actions"][0]["operation"], "read");
    assert_eq!(installed(&f), 0);
    let shown = review(f.profile.path(), &id).unwrap();
    let reply: ConnectorDraftReply = serde_json::from_value(shown.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(reply).unwrap(),
        shown,
        "connector_draft_review"
    );
    assert_eq!(shown["state"], "draft");
    assert_eq!(shown["requiresAuth"], true);
    assert_eq!(shown["region"], "eu");
    assert!(shown["authHint"]
        .as_str()
        .unwrap()
        .contains("username:secret"));
    assert_eq!(
        shown["bundle"]["manifest"]["baseUrl"],
        "https://data-eu.mixpanel.com"
    );
    assert_eq!(
        shown["accounts"],
        json!([{"id":"key-1","name":"Reports","service":"analytics"}])
    );
    let context = json!({"organization":"personal","project":f.space});
    let elsewhere = json!({"organization":"company","project":null});
    assert!(decide(f.profile.path(), &id, "register", Some("key-1"), &elsewhere).is_err());
    assert!(decide(f.profile.path(), &id, "register", Some("key-3"), &context).is_err());
    assert_eq!(installed(&f), 0);
    let done = decide(f.profile.path(), &id, "register", Some("key-1"), &context).unwrap();
    let reply: ConnectorDraftReply = serde_json::from_value(done.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(reply).unwrap(),
        done,
        "connector_draft_decide"
    );
    assert_eq!(done["state"], "registered");
    let artifact = done["artifactId"].as_str().unwrap().to_owned();
    let again = decide(f.profile.path(), &id, "register", Some("key-1"), &context).unwrap();
    assert_eq!(again["artifactId"], artifact.as_str());
    assert_eq!(installed(&f), 1);
    assert!(decide(f.profile.path(), &id, "discard", None, &context).is_err());
    let settings = ProfileRoot(f.profile.path().to_path_buf())
        .read("organizations")
        .unwrap()
        .unwrap();
    assert_eq!(
        settings["connectorBindings"],
        json!([{"connectorId":artifact,"org":"personal","origin":"https://data-eu.mixpanel.com","service":"analytics","keyId":"key-1"}])
    );
}

#[test]
fn an_outside_agent_started_as_a_local_command_is_listed_once_registered_with_an_account() {
    let f = fixture();
    let made = draft(
        &f,
        json!({"manifest":{"schemaVersion":1,"packageId":"local-agent","name":"Local agent","names":{"en":"Local agent"},"version":"1.0.0","kind":"connector",
            "baseUrl":"stdio://local","requiresAuth":true,
            "transport":{"driver":"acp-stdio","command":"local-agent","args":[],"trust":"external_untrusted","capabilities":{"canJoinMeeting":true,"supportsStreaming":true}},
            "actions":[{"id":"ask","title":"Ask peer","operation":"create","path":"/ask"}]}}),
    )
    .unwrap();
    let id = made["draft"]["id"].as_str().unwrap().to_owned();
    let context = json!({"organization":"personal","project":f.space});
    assert_eq!(peers(&f), json!([]));
    decide(f.profile.path(), &id, "register", Some("key-1"), &context).unwrap();
    assert_eq!(peers(&f)[0]["packageId"], "local-agent");
}

#[test]
fn the_shipped_outside_agent_templates_register_without_an_account() {
    let f = fixture();
    let context = json!({"organization":"personal","project":f.space});
    for template in ["openpickle-peer", "muse-peer"] {
        let made = draft(&f, json!({"template":template})).unwrap();
        let id = made["draft"]["id"].as_str().unwrap().to_owned();
        assert_eq!(
            review(f.profile.path(), &id).unwrap()["requiresAuth"],
            false,
            "{template}"
        );
        decide(f.profile.path(), &id, "register", None, &context).unwrap();
    }
    let listed = peers(&f);
    let mut ids: Vec<&str> = listed
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|peer| peer["packageId"].as_str())
        .collect();
    ids.sort_unstable();
    assert_eq!(ids, ["muse-peer", "openpickle-peer"]);
}

#[test]
fn a_discarded_or_invalid_draft_registers_nothing() {
    let f = fixture();
    let context = json!({"organization":"personal","project":f.space});
    let made = draft(
        &f,
        json!({"manifest":{"schemaVersion":1,"packageId":"orders","name":"Orders","version":"1.0.0","kind":"connector",
            "baseUrl":"https://orders.example.invalid",
            "actions":[{"id":"add","title":"Add order","operation":"create","path":"/orders"}]}}),
    )
    .unwrap();
    let id = made["draft"]["id"].as_str().unwrap().to_owned();
    assert_eq!(made["draft"]["actions"][0]["operation"], "create");
    assert_eq!(
        review(f.profile.path(), &id).unwrap()["requiresAuth"],
        false
    );
    let gone = decide(f.profile.path(), &id, "discard", None, &context).unwrap();
    assert_eq!(gone["state"], "discarded");
    assert!(decide(f.profile.path(), &id, "register", None, &context).is_err());
    assert_eq!(installed(&f), 0);
    for args in [
        json!({"manifest":{"schemaVersion":1,"packageId":"x","name":"X","version":"1.0.0","kind":"connector","baseUrl":"http://plain.example.invalid","actions":[{"id":"a","title":"A","operation":"read","path":"/a"}]}}),
        json!({"manifest":{"schemaVersion":1,"packageId":"x","name":"X","version":"1.0.0","kind":"connector","baseUrl":"https://x.example.invalid","actions":[{"id":"a","title":"A","path":"/a"}]}}),
        json!({"template":"mixpanel","region":"mars"}),
        json!({"template":"missing"}),
        json!({"template":"mixpanel","manifest":{}}),
    ] {
        assert!(draft(&f, args.clone()).is_err(), "{args}");
    }
    assert!(review(f.profile.path(), "not-a-draft").is_err());
}

#[test]
fn without_arguments_it_lists_the_templates_the_model_can_start_from() {
    let f = fixture();
    let listed = draft(&f, json!({})).unwrap();
    let templates = listed["templates"].as_array().unwrap();
    assert_eq!(templates[0]["id"], "mixpanel");
    assert_eq!(templates[0]["regions"], json!(["us", "eu", "in"]));
    assert_eq!(templates[1]["actions"][0]["operation"], "read");
    assert!(templates[0].get("manifest").is_none());
    assert!(templates[0].get("peer").is_none());
    let agent = templates
        .iter()
        .find(|template| template["id"] == "openpickle-peer")
        .unwrap();
    assert_eq!(agent["peer"], true);
    assert_eq!(agent["names"]["ko"], "피클");
}

#[test]
fn an_engine_is_added_and_changed_from_chat_only_after_the_card_shows_where_it_sends() {
    let f = fixture();
    let context = json!({"organization":"personal","project":null});
    let mut manifest = draft(&f, json!({"example":"workflow"})).unwrap()["manifest"].clone();
    assert!(draft(&f, json!({"example":"other"})).is_err());
    let made = draft(&f, json!({"manifest":manifest})).unwrap();
    let id = made["draft"]["id"].as_str().unwrap();
    let shown = review(f.profile.path(), id).unwrap();
    assert_eq!(shown["origin"], "http://127.0.0.1:8188");
    assert_eq!(shown["engine"]["paid"], false);
    assert_eq!(shown["engine"]["ownServer"], true);
    assert_eq!(shown["engine"]["workflow"], true);
    assert_eq!(shown["engine"]["makes"][0]["kind"], "image");
    let root = ProfileRoot(f.profile.path().to_path_buf());
    let engines = || crate::storage::creative::engines(&root, "personal").unwrap();
    assert!(engines().is_empty());
    let done = decide(f.profile.path(), id, "register", None, &context).unwrap();
    let connector = done["artifactId"].as_str().unwrap().to_owned();
    assert_eq!(engines()[0]["connector"], connector.as_str());

    manifest["baseUrl"] = json!("https://render.example");
    manifest["requiresAuth"] = json!(true);
    manifest["auth"] = json!("basic");
    let change = draft(&f, json!({"manifest":manifest,"connectorId":connector})).unwrap();
    let change = change["draft"]["id"].as_str().unwrap();
    let shown = review(f.profile.path(), change).unwrap();
    assert_eq!(shown["changes"]["origin"], "http://127.0.0.1:8188");
    assert_eq!(shown["origin"], "https://render.example");
    assert_eq!(engines()[0]["requiresAuth"], false);
    let changed = decide(
        f.profile.path(),
        change,
        "register",
        Some("key-1"),
        &context,
    )
    .unwrap();
    assert_eq!(changed["artifactId"], connector.as_str());
    assert_eq!(engines().len(), 1);
    assert_eq!(engines()[0]["account"], "key-1");
    assert_eq!(engines()[0]["revision"], 2);

    let mut foreign = manifest.clone();
    foreign["packageId"] = json!("another");
    assert!(draft(&f, json!({"manifest":foreign,"connectorId":connector})).is_err());
}
