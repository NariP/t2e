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
fn renamed() -> Vec<(String, String)> {
    vec![
        ("claude-opus-9-1".into(), "Opus 9.1".into()),
        ("other".into(), "Fable 2".into()),
    ]
}
#[test]
fn a_family_resolves_to_its_newest_model_and_a_missing_one_falls_back_then_to_the_runner_default() {
    for (models, runner, family, resolved) in [
        (list(), RunnerId::Claude, "fable", Some("claude-fable-5-2")),
        (list(), RunnerId::Claude, "opus", Some("opus")),
        (
            list(),
            RunnerId::Claude,
            "claude-fable-5-1",
            Some("claude-fable-5-1"),
        ),
        (vec![], RunnerId::Claude, "fable", None),
        (vec![], RunnerId::Codex, "gpt-x", Some("gpt-x")),
        (list(), RunnerId::Claude, "", None),
        (renamed(), RunnerId::Claude, "opus", Some("opus")),
        (renamed(), RunnerId::Claude, "Fable", Some("other")),
        (renamed(), RunnerId::Claude, "nope", None),
        (renamed(), RunnerId::Codex, "Fable", Some("fable")),
        (renamed(), RunnerId::Codex, "gpt-x", Some("gpt-x")),
        (
            renamed(),
            RunnerId::Gemini,
            "Gemini-Pro",
            Some("gemini-pro"),
        ),
        (renamed(), RunnerId::Gemini, "", None),
    ] {
        assert_eq!(
            resolve(&models, runner, family).as_deref(),
            resolved,
            "{runner:?} {family}"
        );
    }
    for (models, fallback, picked) in [
        (list(), Some("opus"), Some("claude-fable-5-2")),
        (vec![], Some("opus"), Some("opus")),
        (vec![], None, None),
    ] {
        assert_eq!(
            pick(&models, RunnerId::Claude, "fable", fallback).as_deref(),
            picked,
            "{fallback:?}"
        );
    }
    for (runner, family, fallback, needed) in [
        (RunnerId::Claude, "opus", None, false),
        (RunnerId::Claude, "fable", None, true),
        (RunnerId::Claude, "Fable", None, true),
        (RunnerId::Claude, "nope", None, true),
        (RunnerId::Codex, "gpt-x", Some("gpt-y"), false),
        (RunnerId::Codex, "Fable", None, false),
        (RunnerId::Codex, "gpt-x", None, false),
        (RunnerId::Gemini, "Gemini-Pro", None, false),
        (RunnerId::Gemini, "", None, false),
    ] {
        assert_eq!(
            needs_catalog(runner, family, fallback),
            needed,
            "{runner:?} {family}"
        );
    }
}
