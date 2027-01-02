use super::blocked_for;

#[test]
fn only_secret_apps_and_the_running_build_are_closed_until_the_user_opens_them() {
    let closed = blocked_for("app.t2e.desktop.dev", false, false);
    for app in [
        "keychain access",
        "com.apple.passwords",
        "암호",
        "t2e.dev",
        "app.t2e.desktop.dev",
    ] {
        assert!(closed.contains(&app), "{app}");
    }
    for app in [
        "system settings",
        "com.apple.systempreferences",
        "t2e",
        "app.t2e.desktop",
    ] {
        assert!(
            !closed.contains(&app),
            "{app} stays open: the other build can be operated"
        );
    }
    let release = blocked_for("app.t2e.desktop", false, false);
    assert!(release.contains(&"티투이") && !release.contains(&"t2e.dev"));
    assert!(!blocked_for("app.t2e.desktop.dev", true, false).contains(&"passwords"));
    assert_eq!(
        blocked_for("app.t2e.desktop.dev", false, true),
        blocked_for("app.unknown", false, false),
        "opening the app to itself leaves only the secret apps closed"
    );
    assert!(blocked_for("app.t2e.desktop", true, true).is_empty());
}
