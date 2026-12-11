use super::*;
use crate::workspace::model::{self, database};

fn fixture() -> (
    tempfile::TempDir,
    tempfile::TempDir,
    String,
    std::path::PathBuf,
) {
    let profile = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let mut act =
        |data: Value| model::mutate(&mut db, serde_json::from_value(data).unwrap()).unwrap();
    let project = act(json!({"kind":"connectProject","path":folder.path(),"org":"personal"}));
    let thread = act(json!({"kind":"newThread","space":project["id"],"title":"Site"}))["id"]
        .as_str()
        .unwrap()
        .to_owned();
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
