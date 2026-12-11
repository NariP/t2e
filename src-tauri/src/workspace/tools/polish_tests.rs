use super::*;
use crate::workspace::model::{self, database};
use rusqlite::Connection;
use std::cell::RefCell;

struct Fixture {
    profile: tempfile::TempDir,
    folders: Vec<tempfile::TempDir>,
    db: Connection,
    thread: String,
    foreign: String,
    today: String,
}

fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

fn polish_manifest() -> Value {
    json!({
        "schemaVersion": 1,
        "packageId": "490aa469-bd82-4dfa-9ec8-7942e6c208d5",
        "name": "Gemini text editing",
        "version": "1.0.0",
        "kind": "connector",
        "provider": "geminiText",
        "baseUrl": "https://generativelanguage.googleapis.com",
        "requiresAuth": true,
        "actions": [{
            "id": "polish",
            "title": "Polish original text",
            "operation": "create",
            "path": "/v1beta/models/gemini-3.8-flash:generateContent"
        }]
    })
}

fn fixture(install_polish: bool) -> Fixture {
    let profile = tempfile::tempdir().unwrap();
    let folders = vec![tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    let mut db = database(profile.path()).unwrap();
    let p1 = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[0].path(),"org":"personal"}),
    );
    let p2 = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[1].path(),"org":"company"}),
    );
    let thread = act(
        &mut db,
        json!({"kind":"newThread","space":p1["id"],"title":"Write"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let foreign = act(
        &mut db,
        json!({"kind":"newThread","space":p2["id"],"title":"Company"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let today = act(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Today"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    if install_polish {
        crate::artifacts::handle(
            profile.path(),
            json!({
                "op": "create",
                "requestId": uuid::Uuid::new_v4(),
                "bundle": { "manifest": polish_manifest() },
                "context": { "organization": "personal" }
            }),
        )
        .unwrap();
    }
    Fixture {
        profile,
        folders,
        db,
        thread,
        foreign,
        today,
    }
}

fn run_tool(
    f: &Fixture,
    thread: &str,
    read_only: bool,
    args: Value,
    exec: &mut dyn FnMut(Value) -> Result<Value>,
) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread,
        options: &options,
        notify: &|_| {},
        read_only,
    };
    let scope = super::super::scope(&f.db, thread)?;
    call_with(&ctx, &scope, &args, exec)
}

#[test]
fn rejects_empty_oversized_and_missing_connector() {
    let f_missing = fixture(false);
    let calls = RefCell::new(0usize);
    let err_missing = run_tool(
        &f_missing,
        &f_missing.thread,
        true,
        json!({"text":"Hello world"}),
        &mut |_| {
            *calls.borrow_mut() += 1;
            Ok(json!({"text":"unused"}))
        },
    )
    .unwrap_err();
    assert!(err_missing.contains("polish"));
    assert_eq!(*calls.borrow(), 0);

    let f = fixture(true);
    assert!(
        run_tool(&f, &f.thread, true, json!({"text":"   "}), &mut |_| {
            *calls.borrow_mut() += 1;
            Ok(json!({"text":"unused"}))
        })
        .is_err()
    );
    assert!(run_tool(
        &f,
        &f.thread,
        true,
        json!({"text":"a".repeat(20_001)}),
        &mut |_| {
            *calls.borrow_mut() += 1;
            Ok(json!({"text":"unused"}))
        }
    )
    .is_err());
    assert_eq!(*calls.borrow(), 0);
}

#[test]
fn blocks_read_only_executes_gemini_polish_and_enforces_org_scoping() {
    let f = fixture(true);
    let root = ProfileRoot(f.profile.path().to_path_buf());
    let seen_prompts = RefCell::new(Vec::<String>::new());

    let readonly_err = run_tool(
        &f,
        &f.thread,
        true,
        json!({"text":"원문입니다."}),
        &mut |_| Ok(json!({"text":"nope"})),
    )
    .unwrap_err();
    assert!(readonly_err.contains("read-only"));

    let foreign_err = run_tool(
        &f,
        &f.foreign,
        false,
        json!({"text":"원문입니다."}),
        &mut |_| Ok(json!({"text":"nope"})),
    )
    .unwrap_err();
    assert!(foreign_err.contains("polish"));

    let today_no_org = run_tool(
        &f,
        &f.today,
        false,
        json!({"text":"원문입니다."}),
        &mut |_| Ok(json!({"text":"nope"})),
    )
    .unwrap_err();
    assert!(today_no_org.contains("org"));

    let res = run_tool(
        &f,
        &f.thread,
        false,
        json!({"text":"수요일 오후에 검토를 진행합니다.","style":"humanize","goal":"clarity"}),
        &mut |c| {
            crate::artifacts::run_with_transport(&root, c, |plan| {
                let rules = plan
                    .body
                    .as_ref()
                    .and_then(|b| b.pointer("/systemInstruction/parts/0/text"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                seen_prompts.borrow_mut().push(rules);
                Ok(json!({
                    "candidates": [{
                        "finishReason": "STOP",
                        "content": {
                            "parts": [
                                {"thought": true, "text": "internal"},
                                {"text": "수요일 오후에 글을 살펴봅니다."}
                            ]
                        }
                    }],
                    "usageMetadata": {"totalTokenCount": 42}
                }))
            })
        },
    )
    .unwrap();

    assert_eq!(res["text"], "수요일 오후에 글을 살펴봅니다.");
    assert_eq!(res["model"], "gemini-3.8-flash");
    assert_eq!(res["tokens"], 42);
    assert_eq!(res["humanize"], true);
    assert_eq!(res["style"], "humanize");
    assert_eq!(res["goal"], "clarity");
    assert_eq!(res["org"], "personal");
    assert_eq!(seen_prompts.borrow().len(), 1);
    assert!(seen_prompts.borrow()[0].contains("명사형"));
    assert_eq!(std::fs::read_dir(f.folders[0].path()).unwrap().count(), 0);

    let via_today = run_tool(
        &f,
        &f.today,
        false,
        json!({"org":"personal","text":"짧은 문장입니다."}),
        &mut |c| {
            crate::artifacts::run_with_transport(&root, c, |_| {
                Ok(json!({
                    "candidates": [{
                        "finishReason": "STOP",
                        "content": {"parts": [{"text": "간결한 문장입니다."}]}
                    }],
                    "usageMetadata": {"totalTokenCount": 12}
                }))
            })
        },
    )
    .unwrap();
    assert_eq!(via_today["text"], "간결한 문장입니다.");
}

#[test]
fn redacts_secrets_from_responses_and_errors() {
    let f = fixture(true);
    let root = ProfileRoot(f.profile.path().to_path_buf());
    root.write(
        "organizations",
        &json!({
            "organizations": [{"id": "personal", "name": "Personal"}],
            "accounts": [{
                "id": "acc-1",
                "label": "Gemini",
                "scope": ["personal"],
                "service": "gemini",
                "secretRef": "vault-ref-99887766"
            }],
            "defaults": [],
            "connectorBindings": []
        }),
    )
    .unwrap();

    let sent_text = RefCell::new(String::new());
    let res = run_tool(
        &f,
        &f.thread,
        false,
        json!({"text":"Send sk-inputSecret1234567890 and vault-ref-99887766"}),
        &mut |req| {
            *sent_text.borrow_mut() = req["body"]["text"].as_str().unwrap_or("").to_owned();
            Ok(json!({
                "text": "Token AIzaSyntheticSecret1234567890 and sk-synthetic1234567890 and Bearer my-secret-token and vault-ref-99887766"
            }))
        },
    )
    .unwrap();
    assert!(!sent_text.borrow().contains("sk-inputSecret1234567890"));
    assert!(!sent_text.borrow().contains("vault-ref-99887766"));
    assert!(sent_text.borrow().contains("[REDACTED]"));
    let polished = res["text"].as_str().unwrap();
    assert!(!polished.contains("AIzaSyntheticSecret1234567890"));
    assert!(!polished.contains("sk-synthetic1234567890"));
    assert!(!polished.contains("my-secret-token"));
    assert!(!polished.contains("vault-ref-99887766"));
    assert!(polished.contains("[REDACTED]"));

    let err = run_tool(
        &f,
        &f.thread,
        false,
        json!({"text":"Check error"}),
        &mut |_| Err("Failed with ghp_syntheticToken1234567890 and vault-ref-99887766".into()),
    )
    .unwrap_err();
    assert!(!err.contains("ghp_syntheticToken1234567890"));
    assert!(!err.contains("vault-ref-99887766"));
    assert!(err.contains("[REDACTED]"));
}
