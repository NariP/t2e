use super::*;
use std::{ffi::OsStr, fs, os::unix::fs::PermissionsExt};
use tempfile::tempdir;

#[test]
fn all_subscription_runners_receive_model_effort_and_stdin_with_api_keys_removed() {
    let temp = tempdir().unwrap();
    let fake = temp.path().join("runner");
    fs::write(
        &fake,
        r#"#!/bin/sh
set -eu
if [ -n "${OPENAI_API_KEY:-}${ANTHROPIC_API_KEY:-}${GEMINI_API_KEY:-}" ]; then exit 7; fi
printf '%s\n' "$@" > args
message=$(/bin/cat)
provider="$1"
while [ "$#" -gt 0 ]; do
  if [ "$1" = '-o' ]; then /usr/bin/printf 'Reply to %s' "$message" > "$2"; exit 0; fi
  shift
done
case "$provider" in
-p) /usr/bin/printf '{"type":"result","is_error":false,"result":"Reply to %s"}\n' "$message";;
*) /usr/bin/printf '{"event":"result","result":{"status":"SUCCESS","response":"Reply to %s"}}\n' "$message";;
esac
"#,
    )
    .unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
    for runner in [RunnerId::Claude, RunnerId::Codex, RunnerId::Gemini] {
        let mut command = Command::new(&fake);
        command.env_clear().env("PATH", "/usr/bin:/bin");
        for key in ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY"] {
            command.env(key, "synthetic-key");
        }
        let options = Options {
            attachments: vec![],
            runner,
            model: "example-model".into(),
            effort: Some(Effort::High),
        };
        let ctx = RunContext {
            prompt: "one turn".into(),
            cwd: Some(temp.path().to_string_lossy().into_owned()),
            agent: None,
        };
        assert_eq!(
            execute_with(temp.path(), ctx, options, command).unwrap(),
            "Reply to one turn"
        );
        let args = fs::read_to_string(temp.path().join("args")).unwrap();
        assert!(args.lines().any(|arg| arg == "example-model"));
        assert!(args.contains("high"));
        assert!(!args.lines().any(|arg| arg == "one turn"));
    }
}
#[test]
fn nonzero_runner_exit_is_visible_and_cli_diagnostics_are_not_persisted() {
    let temp = tempdir().unwrap();
    let mut cmd = Command::new(OsStr::new("/usr/bin/false"));
    cmd.env_clear();
    assert!(execute_with(
        temp.path(),
        RunContext {
            prompt: "test".into(),
            cwd: None,
            agent: None,
        },
        Options {
            attachments: vec![],
            runner: RunnerId::Claude,
            model: "".into(),
            effort: None
        },
        cmd
    )
    .unwrap_err()
    .contains("exit status"));
}

#[test]
fn claude_structured_reply_records_only_token_receipt_and_returns_the_reply() {
    let root = tempdir().unwrap();
    let fake = root.path().join("runner");
    fs::write(&fake,"#!/bin/sh\nprintf '%s' '{\"type\":\"result\",\"session_id\":\"example\",\"result\":\"Short answer\",\"usage\":{\"input_tokens\":4,\"output_tokens\":2}}'\n").unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
    let mut cmd = Command::new(fake);
    cmd.env_clear();
    let text = execute_with(
        root.path(),
        RunContext {
            prompt: "test".into(),
            cwd: None,
            agent: None,
        },
        Options {
            attachments: vec![],
            runner: RunnerId::Claude,
            model: "claude-sonnet-4-5".into(),
            effort: None,
        },
        cmd,
    )
    .unwrap();
    assert_eq!(text, "Short answer");
    let snapshot = crate::usage::read(root.path(), None, chrono::Utc::now().timestamp()).unwrap();
    assert_eq!(snapshot["rows"][0]["tokens"], 6);
    assert!(!snapshot.to_string().contains("Short answer"));
}

#[test]
fn actual_child_streams_before_termination_and_stores_only_last_usage_in_its_thread() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let conversation = model::mutate(
        &mut db,
        serde_json::from_value(
            serde_json::json!({"kind":"newThread","space":"today","title":"Meter fixture"}),
        )
        .unwrap(),
    )
    .unwrap();
    let id = conversation["id"].as_str().unwrap();
    let fake = root.path().join("streamer");
    fs::write(&fake,r#"#!/bin/sh
set -eu
printf '%s\n' '{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"Initial"}}}'
count=0
while [ ! -f released ]; do
  count=$((count+1))
  if [ "$count" -gt 100 ]; then exit 7; fi
  /bin/sleep .02
done
printf '%s\n' '{"type":"assistant","message":{"model":"local","usage":{"input_tokens":40,"cache_read_input_tokens":60}}}' '{"type":"result","session_id":"test","is_error":false,"result":"Initial final","modelUsage":{"local":{"contextWindow":1000,"inputTokens":9000}}}'
"#).unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
    let mut command = Command::new(fake);
    command.env_clear();
    let mut text_chunks = Vec::new();
    let result = execute_stream(
        root.path(),
        RunContext {
            prompt: "test".into(),
            cwd: Some(root.path().to_string_lossy().into_owned()),
            agent: None,
        },
        Options {
            attachments: vec![],
            runner: RunnerId::Claude,
            model: String::new(),
            effort: None,
        },
        command,
        Some(id),
        |_, piece| {
            text_chunks.push(piece.to_owned());
            fs::write(root.path().join("released"), b"ok").unwrap();
        },
    )
    .unwrap();
    assert_eq!(text_chunks, ["Initial"]);
    assert_eq!(result, "Initial final");
    let view = model::query(
        &db,
        serde_json::from_value(serde_json::json!({"kind":"messageFeed","id":id})).unwrap(),
    )
    .unwrap();
    assert_eq!(
        view["context"],
        serde_json::json!({"used":100,"window":1000,"input":100,"cached":60})
    );
    assert!(crate::usage::context::get(&db, "another")
        .unwrap()
        .is_none());
}

#[test]
fn selected_files_only_reach_a_single_runner_turn_and_leave_no_staged_files() {
    let test = tempdir().unwrap();
    let root = test.path();
    let mut db = database(root).unwrap();
    let create = |db: &mut rusqlite::Connection, name: &str| -> String {
        let op = |v| serde_json::from_value(v).unwrap();
        let space = model::mutate(
            db,
            op(serde_json::json!({"kind":"newBot","org":"personal","name":name})),
        )
        .unwrap();
        model::mutate(
            db,
            op(serde_json::json!({"kind":"newThread","space":space["id"],"title":"Files"})),
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .into()
    };
    let thread = create(&mut db, "Attachment reader");
    let other = create(&mut db, "Other");
    crate::storage::media::setup(&db).unwrap();
    let raw = include_bytes!("../../../tests/creative/fixtures/slide.png");
    let pic =
        crate::storage::media::store(&mut db, &thread, "slide.png", std::io::Cursor::new(raw))
            .unwrap();
    let text = crate::storage::media::store(
        &mut db,
        &thread,
        "brief.txt",
        std::io::Cursor::new(b"selected fixture words"),
    )
    .unwrap();
    crate::storage::media::store(
        &mut db,
        &thread,
        "other.txt",
        std::io::Cursor::new(b"PRIVATE UNSELECTED"),
    )
    .unwrap();
    let fake = root.join("test-runner");
    fs::write(&fake,r#"#!/bin/sh
/bin/cat > input
/usr/bin/printf '%s\n' "$@" > arguments
case "$1" in
exec) while [ "$#" -gt 0 ]; do if [ "$1" = "--image" ]; then /bin/cp "$2" image-copy; fi; shift; done; /usr/bin/printf '{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"OK"}}\n';;
-p) /usr/bin/printf '{"type":"result","is_error":false,"result":"OK"}\n';;
*) /usr/bin/printf '{"event":"result","result":{"status":"SUCCESS","response":"OK"}}\n';;
esac
"#).unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
    for id in ["claude", "codex", "gemini"] {
        let options:Options=serde_json::from_value(serde_json::json!({"runner":id,"model":"","effort":null,"attachments":[{"name":"slide.png","digest":pic.digest},{"name":"brief.txt","digest":text.digest}]})).unwrap();
        let ctx = || RunContext {
            prompt: "Read these".into(),
            cwd: Some(root.to_string_lossy().into()),
            agent: None,
        };
        assert!(execute_stream(
            root,
            ctx(),
            options.clone(),
            Command::new(&fake),
            Some(&other),
            |_, _| {}
        )
        .is_err());
        assert_eq!(
            execute_stream(
                root,
                ctx(),
                options,
                Command::new(&fake),
                Some(&thread),
                |_, _| {}
            )
            .unwrap(),
            "OK"
        );
        let input = fs::read_to_string(root.join("input")).unwrap();
        assert!(input.contains("selected fixture words"));
        assert!(!input.contains("PRIVATE UNSELECTED"));
        if id == "claude" {
            assert!(input.contains("image/png"));
            assert!(input.contains("iVBORw0KGgo"));
        }
        let flags = fs::read_to_string(root.join("arguments")).unwrap();
        if id == "codex" {
            assert_eq!(fs::read(root.join("image-copy")).unwrap(), raw);
            let staged = flags
                .lines()
                .skip_while(|v| *v != "--image")
                .nth(1)
                .unwrap();
            assert!(!std::path::Path::new(staged).exists());
        }
        if id == "gemini" {
            assert!(flags.contains("--add-dir"));
            assert!(input.contains("slide.png"));
        }
    }
}
#[test]
fn stopping_a_runner_stops_and_reaps_the_cli_and_its_grandchild() {
    use crate::process_guard::tests::{alive, gone_soon, read_pid, FAMILY};
    let temp = tempdir().unwrap();
    let mut cmd = Command::new("/bin/sh");
    cmd.env_clear()
        .env("T2E_GUARD_DIR", temp.path())
        .args(["-c", FAMILY]);
    let _run = cancel::Run::begin("guard-test").unwrap();
    let stopper = std::thread::spawn({
        let dir = temp.path().to_owned();
        move || {
            read_pid(&dir.join("child"));
            cancel::stop_work("guard-test".into()).unwrap();
        }
    });
    let failed = execute_with(
        temp.path(),
        RunContext {
            prompt: "test".into(),
            cwd: None,
            agent: None,
        },
        Options {
            attachments: vec![],
            runner: RunnerId::Claude,
            model: "".into(),
            effort: None,
        },
        cmd,
    );
    stopper.join().unwrap();
    assert!(failed.is_err());
    let child = read_pid(&temp.path().join("child"));
    let grandchild = read_pid(&temp.path().join("grandchild"));
    assert!(!alive(child));
    assert!(gone_soon(grandchild));
}
