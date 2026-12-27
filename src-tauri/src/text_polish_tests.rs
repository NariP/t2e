use super::*;
use serde_json::{json, Value};
use std::cell::RefCell;

fn profile(preferences: Value) -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    let root = ProfileRoot(home.path().to_owned());
    root.write("onboarding", &json!({"runner":"claude"}))
        .unwrap();
    root.write("preferences", &preferences).unwrap();
    home
}

fn chosen_route(root: &Path) -> (RunnerId, String, Option<String>) {
    let mut chosen = None;
    polish_with(root, "Text.", false, |_, options| {
        chosen = Some((
            options.runner,
            options.model().to_owned(),
            options.effort_name().map(str::to_owned),
        ));
        Ok(("Text.".into(), String::new()))
    })
    .unwrap();
    chosen.unwrap()
}

#[test]
fn polishing_runs_once_with_the_ai_and_model_of_the_polish_row() {
    let home = profile(json!({
        "tierRunners":{"polish":"gemini","light":"codex"},
        "tiers":{
            "polish":{"gemini":{"model":"gemini-polish","effort":"high"}},
            "light":{"codex":{"model":"codex-light","effort":"low"}}
        }
    }));
    let seen = RefCell::new(None);
    let done = polish_with(
        home.path(),
        "Wednesday review happens.",
        false,
        |ctx, options| {
            *seen.borrow_mut() = Some((
                ctx.prompt.clone(),
                ctx.cwd.is_none() && ctx.agent.is_none(),
                options.runner,
                options.model().to_owned(),
                options.effort_name(),
                options.tier.clone(),
            ));
            Ok((
                " We review on Wednesday. ".into(),
                "gemini-polish-002".into(),
            ))
        },
    )
    .unwrap();
    let (prompt, plain, runner, model, effort, tier) = seen.into_inner().unwrap();
    assert!(plain, "one call without a folder or tools");
    assert!(RULES.is_ascii() && HUMANIZER.is_ascii());
    assert_eq!(runner, RunnerId::Gemini);
    assert_eq!(model, "gemini-polish");
    assert_eq!(effort, Some("high"));
    assert_eq!(tier.as_deref(), Some("polish"));
    assert!(
        prompt.starts_with("You are an editor. Edit the text in the language it is written in.\n")
    );
    assert!(prompt.contains("Reply with the edited text only."));
    assert!(!prompt.contains("noun-heavy"));
    assert!(prompt.ends_with("\n\nWednesday review happens."));
    assert_eq!(done.text, "We review on Wednesday.");
    assert_eq!(done.runner, RunnerId::Gemini);
    assert_eq!(done.model, "gemini-polish-002");
}

#[test]
fn the_humanizer_adds_its_rules_and_an_unreported_model_falls_back_to_the_chosen_one() {
    let home = profile(json!({
        "tierRunners":{"polish":"codex"},
        "tiers":{"polish":{"codex":{"model":"codex-polish","effort":"medium"}}}
    }));
    let mut prompt = String::new();
    let done = polish_with(home.path(), "Some text.", true, |ctx, _| {
        prompt = ctx.prompt;
        Ok(("Edited.".into(), String::new()))
    })
    .unwrap();
    assert!(prompt.contains("\nTurn noun-heavy phrases into verbs,"));
    assert!(prompt.contains(
        "\nBefore finishing, check the facts, tone and numbers against the original again."
    ));
    assert_eq!(done.runner, RunnerId::Codex);
    assert_eq!(done.model, "codex-polish");
}

#[test]
fn only_the_default_preset_decides_polishing_even_for_a_bot_preset() {
    let home = profile(json!({
        "tierRunners":{"polish":"claude"},
        "tiers":{"polish":{"claude":{"model":"sonnet","effort":"low"}}},
        "tierPresets":[{"id":"lean","name":"Lean","tierRunners":{"polish":"gemini"},
            "tiers":{"polish":{"gemini":{"model":"bot-polish","effort":"low"}}}}],
        "botTierPresets":{"writer":"lean"}
    }));
    let chosen = chosen_route(home.path());
    assert_eq!(
        chosen,
        (
            RunnerId::Claude,
            "sonnet".to_owned(),
            Some("low".to_owned())
        )
    );
}

#[test]
fn an_empty_profile_uses_the_polish_defaults_which_match_the_light_row() {
    let defaults: Value =
        serde_json::from_str(include_str!("../../desktop-ui/src/lib/tier-defaults.json")).unwrap();
    assert_eq!(defaults["polish"], defaults["light"]);
    let home = profile(json!({}));
    let (runner, model, _) = chosen_route(home.path());
    assert_eq!(runner, RunnerId::Claude);
    assert_eq!(model, "haiku");
}

#[test]
fn text_outside_one_to_five_thousand_characters_never_reaches_the_ai() {
    let home = profile(json!({}));
    for text in ["", "   \n", &"가".repeat(5001)] {
        let err = polish_with(home.path(), text, false, |_, _| {
            panic!("the AI must not be called")
        })
        .unwrap_err();
        assert!(err.contains("5,000"), "{err}");
    }
    let edge = "가".repeat(5000);
    assert!(polish_with(home.path(), &edge, false, |_, _| Ok((
        "ok".into(),
        String::new()
    )))
    .is_ok());
}

#[test]
fn an_empty_or_failed_reply_is_an_error_and_not_a_result() {
    let home = profile(json!({}));
    assert!(polish_with(home.path(), "Text.", false, |_, _| Ok((
        "  ".into(),
        String::new()
    )))
    .is_err());
    assert_eq!(
        polish_with(home.path(), "Text.", false, |_, _| Err(
            "runner stopped".into()
        ))
        .unwrap_err(),
        "runner stopped"
    );
}
