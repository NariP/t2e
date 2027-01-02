use super::*;
use crate::workspace::model;
use serde_json::{json, Value};
use std::path::Path;
use zeroize::Zeroizing;

const SECRET: &str = "synthetic-terminal-key-4d2e81";
const ACCOUNT: &str = "3c9b7a10-6f24-4e8d-9b1a-5e0f2d7c8a41";

struct TestKey;
impl WrappingKey for TestKey {
    fn load(&self, _: &Path, _: bool) -> Result<Zeroizing<Vec<u8>>, String> {
        Ok(Zeroizing::new(vec![37; 32]))
    }
}

fn profile(org: &str) -> (tempfile::TempDir, tempfile::TempDir, String) {
    let root = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    let project = model::mutate(
        &mut db,
        serde_json::from_value(
            json!({"kind":"connectProject","path":folder.path(),"org":"personal"}),
        )
        .unwrap(),
    )
    .unwrap();
    crate::profile::ProfileRoot(root.path().to_owned())
        .write(
            "organizations",
            &json!({"accounts":[{"id":ACCOUNT,"label":"Example","kind":"api-key","scope":[org]}]}),
        )
        .unwrap();
    vault::write_secret(root.path(), &TestKey, ACCOUNT, SECRET.as_bytes()).unwrap();
    (root, folder, project["id"].as_str().unwrap().to_owned())
}

fn output(terminals: &Terminals, id: &str, needle: &str) -> String {
    crate::test_support::until(&format!("terminal output with {needle}"), || {
        let read = terminals.read(id, 0).unwrap();
        let shown = String::from_utf8_lossy(&read.bytes).into_owned();
        shown.contains(needle).then_some(shown)
    })
}

#[test]
fn a_chosen_vault_key_reaches_only_that_program_and_its_value_is_hidden_in_output() {
    let (root, _folder, project) = profile("personal");
    let terminals = Terminals::default();
    let keys: Vec<Selection> =
        serde_json::from_value(json!([{"name":"EXAMPLE_API_KEY","accountId":ACCOUNT}])).unwrap();
    let id = terminals
        .open_shell(
            root.path(),
            &project,
            Path::new("/bin/sh"),
            &[
                "-c",
                "printenv EXAMPLE_API_KEY; echo end-of-output; exec cat",
            ],
            &TestKey,
            &keys,
            Language::English,
        )
        .unwrap();
    let shown = output(&terminals, &id, "end-of-output");
    let read = terminals.read(&id, u64::MAX).unwrap();
    assert_eq!(
        serde_json::to_value(&read).unwrap(),
        json!({"reset":false,"next":read.next,"bytes":[],"running":true})
    );
    assert_eq!(
        serde_json::to_value(terminals.list(&project).unwrap()).unwrap(),
        json!([{"id":id,"provider":"shell","running":true}])
    );
    assert!(shown.contains("[REDACTED]"), "{shown}");
    assert!(!shown.contains(SECRET), "{shown}");
    assert!(std::env::var_os("EXAMPLE_API_KEY").is_none());
    terminals.shutdown();
}

#[test]
fn a_key_from_another_account_tag_or_with_a_plain_name_is_refused_before_starting() {
    let (root, _folder, project) = profile("work");
    let terminals = Terminals::default();
    let start = |keys: Value| {
        terminals.open_shell(
            root.path(),
            &project,
            Path::new("/usr/bin/printenv"),
            &[],
            &TestKey,
            &serde_json::from_value::<Vec<Selection>>(keys).unwrap(),
            Language::English,
        )
    };
    assert!(start(json!([{"name":"EXAMPLE_API_KEY","accountId":ACCOUNT}])).is_err());
    assert!(start(json!([{"name":"PATH","id":ACCOUNT}])).is_err());
    assert!(terminals.list(&project).unwrap().is_empty());
}

#[test]
fn login_code_requires_owned_silent_unchanged_prompt_and_never_echoes() {
    let t = Terminals::default();
    let dir = tempfile::tempdir().unwrap();
    let mut cmd = CommandBuilder::new("/bin/sh");
    cmd.cwd(dir.path());
    cmd.args([
        "-c",
        "stty -echo; printf 'Login code: '; read -r code; [ \"$code\" = '7Q4X19' ] && touch accepted; printf '%s' \"$code\"; while [ ! -e echoed ]; do sleep 0.05; done; printf ' Welcome back'",
    ]);
    let id = t
        .spawn(
            cmd,
            "p".into(),
            "shell".into(),
            None,
            Mask::new(vec![]),
            Language::English,
        )
        .unwrap();
    t.bind_thread(&id, "one").unwrap();
    let target = crate::test_support::until("the terminal to ask for the code", || {
        t.code_target(&id, "p", "one").ok()
    });
    assert!(t.code_target(&id, "p", "two").is_err());
    assert!(t.code_target(&id, "other", "one").is_err());
    t.fill_code(&id, &target, "7Q4X19").unwrap();
    assert!(t.fill_code(&id, &target, "7Q4X19").is_err());
    let shown = || String::from_utf8_lossy(&t.read(&id, 0).unwrap().bytes).into_owned();
    crate::test_support::until_true("the echoed code to be covered", || {
        shown().contains("[REDACTED]")
    });
    std::fs::write(dir.path().join("echoed"), "").unwrap();
    crate::test_support::until_true("the terminal to finish", || {
        t.get(&id).unwrap().done.load(Ordering::Acquire)
    });
    assert!(dir.path().join("accepted").exists());
    let data = t.read(&id, 0).unwrap();
    let bytes = data.bytes;
    let shown = String::from_utf8_lossy(&bytes);
    assert!(!shown.contains("7Q4X19"));
    assert!(shown.contains("[REDACTED] Welcome back"), "{shown}");
    t.shutdown();
}

#[test]
fn terminal_errors_for_the_screen_follow_the_display_language() {
    let terminals = Terminals::default();
    let gone = |language| terminals.read_in("missing", 0, language).err().unwrap();
    assert_eq!(gone(Language::English), "The terminal has closed.");
    assert_eq!(gone(Language::Korean), "터미널이 종료되었습니다.");
    let closed = |language| terminals.close_in("missing", language).unwrap_err();
    assert_eq!(closed(Language::English), "The terminal can't be found.");
    assert_eq!(closed(Language::Korean), "터미널이 없습니다.");
    let size = |language| terminals.resize("missing", 1, 1, language).unwrap_err();
    assert_eq!(size(Language::English), "The terminal size is not valid.");
    assert_eq!(size(Language::Korean), "터미널 크기 오류");
    let long = "x".repeat(70_000);
    let typed = |language| terminals.write_in("missing", &long, language).unwrap_err();
    assert_eq!(typed(Language::English), "The input is too long.");
    assert_eq!(typed(Language::Korean), "입력이 너무 깁니다.");
    assert_eq!(
        personal_refusal(Language::English),
        "Personal terminals are turned off in an isolated profile."
    );
    assert_eq!(
        personal_refusal(Language::Korean),
        "격리된 프로필에서 개인 터미널은 비활성화됩니다."
    );
}
