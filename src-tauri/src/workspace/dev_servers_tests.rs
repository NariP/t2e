use super::*;
use crate::test_support::{conversation, profile_database, project as create_project};

fn fixture() -> (
    tempfile::TempDir,
    tempfile::TempDir,
    String,
    std::path::PathBuf,
) {
    let (profile, mut db) = profile_database();
    let folder = tempfile::tempdir().unwrap();
    let project = create_project(&mut db, folder.path(), "personal");
    let thread = conversation(&mut db, &project, "Site");
    let helper = profile.path().join("helper.mjs");
    std::fs::write(
        &helper,
        "const r=JSON.parse(Buffer.from(process.argv[2],'base64').toString());process.stdout.write(JSON.stringify({echo:r}));",
    )
    .unwrap();
    (profile, folder, thread, helper)
}

#[test]
fn the_conversation_starts_a_server_in_its_own_folder_and_a_read_only_one_only_lists() {
    let (profile, folder, thread, helper) = fixture();
    let started = chat_with(
        profile.path(),
        &helper,
        &thread,
        false,
        &json!({"action":"start","command":"pnpm dev"}),
    )
    .unwrap();
    let request = &started["echo"];
    assert_eq!(request["action"], "start");
    assert_eq!(request["command"], "pnpm dev");
    assert_eq!(request["sessionId"], thread.as_str());
    assert_eq!(
        std::path::Path::new(request["cwd"].as_str().unwrap())
            .canonicalize()
            .unwrap(),
        folder.path().canonicalize().unwrap()
    );
    assert!(chat_with(
        profile.path(),
        &helper,
        &thread,
        false,
        &json!({"action":"start"})
    )
    .is_err());
    let listed = chat_with(
        profile.path(),
        &helper,
        &thread,
        true,
        &json!({"action":"list"}),
    )
    .unwrap();
    assert_eq!(listed["echo"]["action"], "list");
    for action in ["start", "stop", "remove"] {
        let refused = chat_with(
            profile.path(),
            &helper,
            &thread,
            true,
            &json!({"action":action,"command":"pnpm dev","id":"x"}),
        )
        .unwrap_err();
        assert!(refused.contains("read-only"), "{refused}");
    }
    assert!(chat_with(
        profile.path(),
        &helper,
        &thread,
        false,
        &json!({"action":"purge"})
    )
    .is_err());
}

#[test]
fn every_helper_request_names_the_display_language() {
    let (profile, _folder, thread, helper) = fixture();
    for language in ["ko", "en"] {
        crate::profile::ProfileRoot(profile.path().into())
            .write("onboarding", &json!({ "language": language }))
            .unwrap();
        let listed = chat_with(
            profile.path(),
            &helper,
            &thread,
            false,
            &json!({"action":"list"}),
        )
        .unwrap();
        assert_eq!(listed["echo"]["language"], language);
    }
}

#[test]
fn dev_server_refusals_follow_the_display_language() {
    let (profile, _folder, thread, helper) = fixture();
    let refuse = |language: &str| {
        crate::profile::ProfileRoot(profile.path().to_owned())
            .write("onboarding", &serde_json::json!({ "language": language }))
            .unwrap();
        [
            manage(profile.path(), &helper, &thread, "start", None).unwrap_err(),
            manage(profile.path(), &helper, "short", "list", None).unwrap_err(),
        ]
    };
    assert_eq!(
        refuse("en"),
        [
            "Choose the development server again.",
            "Choose the chat again."
        ]
    );
    assert_eq!(
        refuse("ko"),
        [
            "개발 서버를 다시 선택해 주세요.",
            "대화를 다시 선택해 주세요."
        ]
    );
}
