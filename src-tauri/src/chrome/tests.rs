use super::*;
use rusqlite::params;
#[test]
fn a_conversation_group_is_scoped_to_its_live_visible_space() {
    let dir = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(dir.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org) VALUES('bot-a','bot','A','personal')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES('thread-a','bot-a','Review')",
        [],
    )
    .unwrap();
    let (key, title) = conversation_group(dir.path(), "personal", "thread-a").unwrap();
    assert_eq!(title, "Review");
    assert_eq!(key.len(), 64);
    assert!(conversation_group(dir.path(), "work", "thread-a").is_err());
    ProfileRoot(dir.path().to_owned())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"bots":["bot-a"],"organizations":[]}}),
        )
        .unwrap();
    assert!(conversation_group(dir.path(), "personal", "thread-a").is_err());
    ProfileRoot(dir.path().to_owned())
        .write("preferences", &json!({}))
        .unwrap();
    db.execute(
        "UPDATE threads SET archived=1 WHERE id=?",
        params!["thread-a"],
    )
    .unwrap();
    assert!(conversation_group(dir.path(), "personal", "thread-a").is_err());
}

#[test]
fn p78_today_groups_require_a_visible_organization() {
    let dir = tempfile::tempdir().unwrap();
    let profile = ProfileRoot(dir.path().into());
    profile
        .write(
            "organizations",
            &json!({"organizations":[{"id":"team"},{"id":"other"},{"id":"hidden"}]}),
        )
        .unwrap();
    profile
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["hidden"]}}),
        )
        .unwrap();
    let db = crate::workspace::model::database(dir.path()).unwrap();
    let id = crate::workspace::model::new_thread(&db, "today", "Overview").unwrap();
    let group = |org| conversation_group(dir.path(), org, &id);
    assert_ne!(group("team").unwrap().0, group("other").unwrap().0);
    for org in ["", "all", "unknown", "hidden"] {
        assert!(group(org).is_err());
    }
}

#[test]
fn reveal_extension_respects_isolation_and_existing_path() {
    let dir = tempfile::tempdir().unwrap();
    let package = dir.path().join("t2e-chrome-extension.zip");
    let missing = dir.path().join("missing.zip");
    std::fs::write(&package, b"zip").unwrap();
    let mut called = Vec::new();
    assert_eq!(
        reveal_extension_with(&package, true, |_| panic!("unexpected open")).unwrap_err(),
        "Finder is disabled in isolated profiles"
    );
    assert!(reveal_extension_with(&missing, false, |_| panic!("unexpected open")).is_err());
    reveal_extension_with(&package, false, |target| {
        called.push(target.to_path_buf());
        Ok(true)
    })
    .unwrap();
    assert_eq!(called, vec![package.clone()]);
    assert!(reveal_extension_with(&package, false, |_| Ok(false)).is_err());
}

#[test]
fn link_settings_messages_follow_the_display_language() {
    use t2e_chrome_host as host;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for (org, id) in [
        ("mint", "Default"),
        ("mint", "Profile 2"),
        ("rose", "Profile 3"),
    ] {
        let code = host::issue(root, org, id, host::now()).unwrap();
        host::exchange(
            root,
            serde_json::json!({"protocol":1,"action":"pair","code":code}),
            host::now(),
        )
        .unwrap();
    }
    let change = |org: &str, scope: &str| -> links::LinkChange {
        serde_json::from_value(
            serde_json::json!({"scope": scope, "org": org, "profileId": "Profile 2"}),
        )
        .unwrap()
    };
    let said = |org: &str, scope: &str| -> Result<String, String> {
        links::settings(root, "mint", Some(change(org, scope)))
            .map(|data| data["show"].as_str().unwrap().to_owned())
    };
    assert_eq!(
        said("mint", "organization").unwrap(),
        "This organization's links now open in the mint · Profile 2 profile."
    );
    assert_eq!(
        said("mint", "global").unwrap(),
        "Links without an organization now open in the mint · Profile 2 profile."
    );
    assert_eq!(
        said("rose", "organization").unwrap_err(),
        "Choose a Chrome profile from an organization this chat can use."
    );
    crate::profile::ProfileRoot(root.to_path_buf())
        .write("onboarding", &serde_json::json!({"language": "ko"}))
        .unwrap();
    assert_eq!(
        said("mint", "organization").unwrap(),
        "이 조직의 링크는 이제 mint · Profile 2 프로필로 열어요."
    );
    assert_eq!(
        said("mint", "global").unwrap(),
        "조직이 없는 링크는 이제 mint · Profile 2 프로필로 열어요."
    );
    assert_eq!(
        said("rose", "organization").unwrap_err(),
        "이 대화에서 사용할 수 있는 조직의 Chrome 프로필을 골라 주세요."
    );
}

#[test]
fn link_open_guidance_follows_the_display_language() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let cases = [
        (
            "Choose the Chrome profile to open this URL",
            "Choose the Chrome profile to open links from this organization. This choice will be remembered.",
            "이 조직에서 링크를 열 Chrome 프로필을 골라 주세요. 다음부터 이 선택을 기억할게요.",
        ),
        (
            "Pair a Chrome profile in this organization first",
            "Connect a Chrome profile first to open links.",
            "링크를 열려면 먼저 Chrome 프로필을 연결해 주세요.",
        ),
        (
            "Selected Chrome profile is paused",
            "The chosen Chrome profile is paused. Connect it again or choose another profile.",
            "선택한 Chrome 프로필이 일시정지됐어요. 다시 연결하거나 다른 프로필을 골라 주세요.",
        ),
        (
            "Selected Chrome profile was disconnected",
            "The default Chrome profile was disconnected. Connect it again or choose another profile.",
            "기본 Chrome 프로필의 연결이 해제됐어요. 다시 연결하거나 다른 프로필을 골라 주세요.",
        ),
        (
            "No Chrome profile with that ID is paired in this organization (paired profile IDs: Default).",
            "No Chrome profile with that ID is connected to this organization. Choose one of the connected profiles.",
            "이 조직에 그 ID의 Chrome 프로필이 연결돼 있지 않아요. 연결된 프로필 중에서 골라 주세요.",
        ),
    ];
    let shown = |error: &str| match open_error(root, error.to_owned()) {
        ChromeOpenError::Profile(prompt) => {
            assert_eq!(prompt.code, "chrome_profile_required");
            Some(prompt.message.to_owned())
        }
        ChromeOpenError::Message(message) => {
            assert_eq!(message, error);
            None
        }
    };
    for (error, english, _) in cases {
        assert_eq!(shown(error).as_deref(), Some(english));
    }
    assert_eq!(shown("Invalid web address"), None);
    crate::profile::ProfileRoot(root.to_path_buf())
        .write("onboarding", &serde_json::json!({"language": "ko"}))
        .unwrap();
    for (error, _, korean) in cases {
        assert_eq!(shown(error).as_deref(), Some(korean));
    }
    assert_eq!(shown("Invalid web address"), None);
}
