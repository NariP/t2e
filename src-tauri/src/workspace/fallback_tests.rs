use super::{fixture_allowed, LocalRunnerReadiness, RunnerReadiness};
use crate::onboarding::RunnerId::Claude;
use serde_json::json;
use tempfile::tempdir;

#[test]
fn fixture_engines_require_a_test_or_isolated_environment() {
    let root = tempdir().unwrap();
    std::fs::write(
        root.path().join("fixture-engines.json"),
        json!({"claude":{"installed":true,"subscription":true}}).to_string(),
    )
    .unwrap();
    for (test, isolated, custom_root, expected_fixture) in [
        (false, false, false, false),
        (true, false, false, true),
        (false, true, false, true),
        (false, false, true, true),
    ] {
        let mut probed = false;
        let ready = LocalRunnerReadiness::ready_with_probe(
            Some(root.path()),
            Claude,
            fixture_allowed(test, isolated, custom_root),
            || {
                probed = true;
                false
            },
        );
        assert_eq!(probed, !expected_fixture);
        assert_eq!(ready, expected_fixture);
    }
    assert!(LocalRunnerReadiness.is_ready(Some(root.path()), Claude));
}
