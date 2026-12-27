use super::*;
use crate::test_support::{conversation, profile_database};
use rusqlite::Connection;
use std::cell::RefCell;

struct Fixture {
    profile: tempfile::TempDir,
    db: Connection,
    thread: String,
}

fn fixture() -> Fixture {
    let (profile, mut db) = profile_database();
    let thread = conversation(&mut db, "today", "Today");
    let root = ProfileRoot(profile.path().to_path_buf());
    root.write("onboarding", &json!({"runner":"claude"}))
        .unwrap();
    root.write(
        "preferences",
        &json!({"tierRunners":{"polish":"gemini"},
            "tiers":{"polish":{"gemini":{"model":"gemini-polish","effort":"low"}}}}),
    )
    .unwrap();
    Fixture {
        profile,
        db,
        thread,
    }
}

fn run_tool(
    f: &Fixture,
    read_only: bool,
    args: Value,
    run: impl FnOnce(RunContext, Options) -> Result<(String, String)>,
) -> Result<Value> {
    let options: Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread: &f.thread,
        options: &options,
        notify: &|_| {},
        read_only,
    };
    call_with(&ctx, &args, run)
}

#[test]
fn read_only_empty_and_oversized_text_never_reach_the_ai() {
    let f = fixture();
    let refused = |read_only: bool, args: Value| {
        run_tool(&f, read_only, args, |_, _| {
            panic!("the AI must not be called")
        })
        .unwrap_err()
    };
    assert!(refused(true, json!({"text":"Hello"})).contains("read-only"));
    assert!(refused(false, json!({"text":"   "})).contains("5,000"));
    assert!(refused(false, json!({"text":"a".repeat(5001)})).contains("5,000"));
}

#[test]
fn chat_polishes_through_the_polish_row_and_names_the_model_used() {
    let f = fixture();
    let seen = RefCell::new(None);
    let res = run_tool(
        &f,
        false,
        json!({"text":"수요일 오후에 검토를 진행합니다.","style":"humanize","goal":"clarity"}),
        |ctx, options| {
            *seen.borrow_mut() = Some((ctx.prompt, options.runner, options.model().to_owned()));
            Ok(("수요일 오후에 글을 살펴봅니다.".into(), String::new()))
        },
    )
    .unwrap();
    let (prompt, runner, model) = seen.into_inner().unwrap();
    assert_eq!(runner, crate::onboarding::RunnerId::Gemini);
    assert_eq!(model, "gemini-polish");
    assert!(prompt.contains("noun-heavy phrases"));
    assert!(prompt.ends_with("수요일 오후에 검토를 진행합니다."));
    assert_eq!(res["text"], "수요일 오후에 글을 살펴봅니다.");
    assert_eq!(res["runner"], "gemini");
    assert_eq!(res["model"], "gemini-polish");
    assert_eq!(res["humanize"], true);
    assert_eq!(res["style"], "humanize");
    assert_eq!(res["goal"], "clarity");
}

#[test]
fn redacts_secrets_from_the_text_sent_the_reply_and_errors() {
    let f = fixture();
    ProfileRoot(f.profile.path().to_path_buf())
        .write(
            "organizations",
            &json!({
                "organizations": [{"id": "personal", "name": "Personal"}],
                "accounts": [{
                    "id": "acc-1",
                    "label": "Writer",
                    "scope": ["personal"],
                    "service": "openai",
                    "secretRef": "vault-ref-99887766"
                }],
                "defaults": [],
                "connectorBindings": []
            }),
        )
        .unwrap();

    let sent = RefCell::new(String::new());
    let res = run_tool(
        &f,
        false,
        json!({"text":"Send sk-inputSecret1234567890 and vault-ref-99887766"}),
        |ctx, _| {
            *sent.borrow_mut() = ctx.prompt;
            Ok((
                "Token AIzaSyntheticSecret1234567890 and sk-synthetic1234567890 and Bearer my-secret-token and vault-ref-99887766".into(),
                String::new(),
            ))
        },
    )
    .unwrap();
    assert!(!sent.borrow().contains("sk-inputSecret1234567890"));
    assert!(!sent.borrow().contains("vault-ref-99887766"));
    assert!(sent.borrow().contains("[REDACTED]"));
    let polished = res["text"].as_str().unwrap();
    for secret in [
        "AIzaSyntheticSecret1234567890",
        "sk-synthetic1234567890",
        "my-secret-token",
        "vault-ref-99887766",
    ] {
        assert!(!polished.contains(secret), "{secret}");
    }
    assert!(polished.contains("[REDACTED]"));

    let err = run_tool(&f, false, json!({"text":"Check error"}), |_, _| {
        Err("Failed with ghp_syntheticToken1234567890 and vault-ref-99887766".into())
    })
    .unwrap_err();
    assert!(!err.contains("ghp_syntheticToken1234567890"));
    assert!(!err.contains("vault-ref-99887766"));
    assert!(err.contains("[REDACTED]"));
}
