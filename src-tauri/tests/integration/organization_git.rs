use std::process::Command;
use t2e::organizations::git::write_identity;

#[test]
fn first_commit_uses_selected_repository_identity_and_preserves_other_config() {
    let root = tempfile::tempdir().unwrap();
    let repo = root.path().join("project");
    std::fs::create_dir(&repo).unwrap();
    let git = |args: &[&str]| {
        let out = Command::new("/usr/bin/git")
            .env_clear()
            .env("HOME", root.path())
            .env("PATH", "/usr/bin:/bin")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .current_dir(&repo)
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "--quiet"]);
    git(&["config", "custom.preserve", "untouched"]);
    write_identity(&repo, "Test Developer", "dev@example.invalid").unwrap();
    git(&["commit", "--allow-empty", "--message", "test"]);
    assert_eq!(
        git(&["log", "-1", "--format=%an <%ae>"]),
        "Test Developer <dev@example.invalid>"
    );
    assert_eq!(git(&["config", "custom.preserve"]), "untouched");
    let config = std::fs::read(repo.join(".git/config")).unwrap();
    write_identity(&repo, "Other", "other@example.invalid").unwrap();
    assert_eq!(std::fs::read(repo.join(".git/config")).unwrap(), config);
    assert!(write_identity(&repo, "New Name", "bad\nemail").is_err());
    assert_eq!(git(&["config", "user.name"]), "Test Developer");
    std::fs::write(repo.join(".git/config.lock"), b"other git process").unwrap();
    assert!(write_identity(&repo, "Other", "x@example.invalid").is_err());
    assert_eq!(
        std::fs::read(repo.join(".git/config.lock")).unwrap(),
        b"other git process"
    );
}
