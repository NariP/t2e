use super::*;
fn list() -> Vec<(String, String)> {
    vec![
        ("default".into(), "Default".into()),
        ("opus".into(), "Opus 5.5".into()),
        ("claude-fable-5-2".into(), "Fable 5.2".into()),
        ("claude-fable-5-1".into(), "Fable 5.1".into()),
        ("sonnet".into(), "Sonnet 5.5".into()),
    ]
}
#[test]
fn a_family_resolves_to_its_newest_model() {
    assert_eq!(
        resolve(&list(), RunnerId::Claude, "fable").as_deref(),
        Some("claude-fable-5-2")
    );
    assert_eq!(
        resolve(&list(), RunnerId::Claude, "opus").as_deref(),
        Some("opus")
    );
    assert_eq!(
        resolve(&list(), RunnerId::Claude, "claude-fable-5-1").as_deref(),
        Some("claude-fable-5-1")
    );
    assert_eq!(resolve(&[], RunnerId::Claude, "fable"), None);
    assert_eq!(
        resolve(&[], RunnerId::Codex, "gpt-x").as_deref(),
        Some("gpt-x")
    );
    assert_eq!(resolve(&list(), RunnerId::Claude, ""), None);
}
#[test]
fn a_missing_family_falls_back_then_to_the_runner_default() {
    assert_eq!(
        pick(&list(), RunnerId::Claude, "fable", Some("opus")).as_deref(),
        Some("claude-fable-5-2")
    );
    assert_eq!(
        pick(&[], RunnerId::Claude, "fable", Some("opus")).as_deref(),
        Some("opus")
    );
    assert_eq!(pick(&[], RunnerId::Claude, "fable", None), None);
    assert!(!needs_catalog(RunnerId::Claude, "opus", None));
    assert!(needs_catalog(RunnerId::Claude, "fable", None));
    assert!(!needs_catalog(RunnerId::Codex, "gpt-x", Some("gpt-y")));
}
