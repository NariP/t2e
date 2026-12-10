use serde_json::json;
use std::{cell::Cell, ffi::OsStr, fs, path::Path, process::Command};
use t2e::organizations::clone::clone_with;
use zeroize::Zeroizing;

fn directory() -> serde_json::Value {
    json!({"organizations":[{"id":"work"}],"accounts":[{"id":"account","scope":["work"],"service":"https://git.example.invalid"}],"git":{"profiles":[{"id":"author","org":"work","name":"Unit Tester","email":"qa@example.invalid","account":"account"}]}})
}
#[test]
fn credential_is_selected_for_the_exact_origin_before_clone_and_never_saved_to_the_repository() {
    let dir = tempfile::tempdir().unwrap();
    let url = "https://git.example.invalid/team/project.git";
    let called = Cell::new(0);
    let saved = clone_with(
        dir.path(),
        &directory(),
        "work",
        "author",
        url,
        |id| {
            assert_eq!(id, "account");
            Ok(Zeroizing::new(b"synthetic-password".to_vec()))
        },
        |cmd, work| {
            assert!(!cmd
                .get_args()
                .any(|arg| arg.to_string_lossy().contains("synthetic")));
            assert_eq!(
                cmd.get_envs()
                    .find(|(k, _)| k == &OsStr::new("GIT_TERMINAL_PROMPT"))
                    .unwrap()
                    .1
                    .unwrap(),
                "0"
            );
            assert!(cmd.get_envs().any(|(k, v)| k == "GIT_CONFIG_VALUE_0"
                && v.unwrap()
                    .to_string_lossy()
                    .starts_with("Authorization: Basic ")));
            called.set(called.get() + 1);
            let result = Command::new("/usr/bin/git")
                .env_clear()
                .env("HOME", dir.path())
                .args(["init", "-q"])
                .arg(work)
                .status()
                .unwrap();
            assert!(result.success());
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(saved, dir.path().join("project"));
    assert_eq!(called.get(), 1);
    let cfg = fs::read_to_string(saved.join(".git/config")).unwrap();
    assert!(cfg.contains("Unit Tester"));
    assert!(!cfg.contains("Authorization"));
    let denied = |org: &str, url: &str, scope: serde_json::Value| {
        clone_with(
            dir.path(),
            &scope,
            org,
            "author",
            url,
            |_| panic!("unexpected credential access"),
            |_, _: &Path| panic!("unexpected transport"),
        )
    };
    assert!(denied(
        "work",
        "https://unexpected.example.invalid/team/repo.git",
        directory()
    )
    .is_err());
    assert!(denied(
        "work",
        "https://token@git.example.invalid/team/repo.git",
        directory()
    )
    .is_err());
    assert!(denied("outside", url, directory()).is_err());
    let mut revoked = directory();
    revoked["accounts"][0]["scope"] = json!([]);
    assert!(denied("work", url, revoked).is_err());
    assert!(denied("work", url, directory()).is_err());
}
