use super::model::*;
use rusqlite::Connection;
use serde_json::json;

#[test]
fn imported_playlists_and_edits_stay_with_org_and_profile() {
    let db = Connection::open_in_memory().unwrap();
    install_schema(&db).unwrap();
    let stored=migrate(&db,"personal","list-a",&json!({"id":"list-a","name":"Saved","tracks":[{"id":"abcdefghijk","title":"Demo","url":"https://example.invalid/ignored"}]})).unwrap();
    assert!(migrate(
        &db,
        "personal",
        "list-b",
        &json!({"id":"list-b","name":"Untrusted","url":"https://example.invalid/playlist?list=a"})
    )
    .is_err());
    let listed = list(&db, "personal", Some("Work")).unwrap();
    assert_eq!(listed[0]["name"], "Saved");
    assert_eq!(listed[0]["tracks"][0]["title"], "Demo");
    assert_eq!(
        list(&db, "studio", Some("Work"))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        0
    );
    let specific = save(&db, "personal", Some("Work"), None, "Work only", None, &[]).unwrap();
    assert_eq!(
        list(&db, "personal", Some("Default"))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(save(
        &db,
        "personal",
        Some("Default"),
        Some(&specific),
        "Overwrite",
        None,
        &[]
    )
    .is_err());
    assert!(save(&db, "studio", None, Some(&stored), "Overwrite", None, &[]).is_err());
    assert!(remove(&db, "studio", None, &stored).is_err());
    assert!(save(
        &db,
        "personal",
        None,
        None,
        "Unsafe",
        None,
        &[Track {
            id: "javascript:".into(),
            title: "No".into()
        }]
    )
    .is_err());
}

#[test]
fn only_the_installed_reviewed_package_enables_the_native_player() {
    let temp = tempfile::tempdir().unwrap();
    let root = crate::profile::ProfileRoot::open(temp.path().to_owned()).unwrap();
    assert!(super::require_addon(&root).is_err());
    let manifest: serde_json::Value =
        serde_json::from_str(include_str!("../../../addons/youtube-player/artifact.json")).unwrap();
    let doc: serde_json::Value = serde_json::from_str(include_str!(
        "../../../addons/youtube-player/panels/player.json"
    ))
    .unwrap();
    let mut bundle = json!({"manifest":manifest,"files":{"panels/player.json":doc}});
    let original = bundle.clone();
    bundle["files"]["panels/player.json"]["items"] = json!(["unreviewed"]);
    for (source, value, ok) in [
        ("local:other-source", bundle, false),
        ("local:reviewed", original, true),
    ] {
        crate::artifacts::handle(
            &root.0,
            json!({"op":"install","origin":source,"bundle":value,"context":null}),
        )
        .unwrap();
        assert_eq!(super::require_addon(&root).is_ok(), ok);
    }
    let time = t2e_chrome_host::now();
    let code = t2e_chrome_host::issue(&root.0, "personal", "Profile 1", time).unwrap();
    assert!(super::search_url(&root, "personal", "Profile 1", "test").is_err());
    t2e_chrome_host::exchange(
        &root.0,
        json!({"protocol":1,"action":"pair","code":code}),
        time,
    )
    .unwrap();
    let url = super::search_url(&root, "personal", "Profile 1", "tea & toast").unwrap();
    assert_eq!(
        url.as_str(),
        "https://www.youtube.com/results?search_query=tea+%26+toast"
    );
    assert!(super::search_url(&root, "personal", "Default", "tea").is_err());
    t2e_chrome_host::revoke(&root.0, "personal", "Profile 1").unwrap();
    assert!(super::search_url(&root, "personal", "Profile 1", "tea").is_err());
}
