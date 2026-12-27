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
            model: "example-model".into(),
            effort: Some(Effort::High),
            ..Options::builtin(runner)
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
        Options::builtin(RunnerId::Claude),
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
            model: "claude-sonnet-4-5".into(),
            effort: None,
            ..Options::builtin(RunnerId::Claude)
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
        Options::builtin(RunnerId::Claude),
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
    let _run = cancel::Run::begin("guard-test", crate::language::Language::English).unwrap();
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
        Options::builtin(RunnerId::Claude),
        cmd,
    );
    stopper.join().unwrap();
    assert!(failed.is_err());
    let child = read_pid(&temp.path().join("child"));
    let grandchild = read_pid(&temp.path().join("grandchild"));
    assert!(!alive(child));
    assert!(gone_soon(grandchild));
}

#[test]
fn fallback_design_prefers_gemini_but_respects_explicit_models_and_custom_providers() {
    let home = tempdir().unwrap();
    ProfileRoot(home.path().to_owned())
        .write(
            "preferences",
            &serde_json::json!({
                "tierRunners":{"design":"gemini"},
                "tiers":{"design":{"gemini":{"model":"gemini-design","effort":"high"}}}
            }),
        )
        .unwrap();
    let options = Options::builtin(RunnerId::Claude).with_tier(home.path(), "design");
    assert_eq!(options.runner, RunnerId::Gemini);
    assert_eq!(options.model(), "gemini-design");
    assert_eq!(options.effort_name(), Some("high"));
    for input in [
        serde_json::json!({"runner":"claude","model":"sonnet"}),
        serde_json::json!({"runner":"claude","model":"","customProviderId":"local"}),
    ] {
        let explicit = serde_json::from_value::<Options>(input.clone())
            .unwrap()
            .with_tier(home.path(), "design");
        assert_eq!(explicit.runner, RunnerId::Claude);
        assert_eq!(explicit.model(), input["model"]);
        assert_eq!(serde_json::to_value(explicit).unwrap()["tier"], "design");
    }
}

#[test]
fn a_bot_fills_models_from_the_preset_it_picked_and_everything_else_keeps_the_default_table() {
    let home = tempdir().unwrap();
    let profile = ProfileRoot(home.path().to_owned());
    let preset = serde_json::json!({
        "id":"thrifty","name":"Thrifty","tierRunners":{"build":"codex"},
        "tiers":{"build":{"codex":{"model":"codex-small","effort":"low"}}}
    });
    let saved = |assigned: serde_json::Value| {
        serde_json::json!({
            "tierRunners":{"build":"claude"},
            "tiers":{"build":{"claude":{"model":"sonnet","effort":"medium"}}},
            "tierPresets":[preset.clone()],
            "botTierPresets":assigned
        })
    };
    profile
        .write(
            "preferences",
            &saved(serde_json::json!({"writer":"thrifty","ghost":"removed"})),
        )
        .unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('writer','bot','Writer','one'),('other','bot','Other','one'),('ghost','bot','Ghost','one'),('p','project','P','one');
        INSERT INTO threads(id,space_id,title) VALUES('chat','writer','Chat'),('plain','other','Chat'),('lost','ghost','Chat'),('work','p','Work');",
    )
    .unwrap();
    let task = model::delegation::create(&db, "chat", "p", "Do", "first").unwrap();
    let task = task["id"].as_str().unwrap().to_owned();
    let pick = |thread: &str| {
        Options::builtin(RunnerId::Claude)
            .in_bot_preset(&db, home.path(), thread)
            .with_tier(home.path(), "build")
    };
    for thread in ["chat", task.as_str()] {
        let chosen = pick(thread);
        assert_eq!(chosen.runner, RunnerId::Codex, "{thread}");
        assert_eq!(chosen.model(), "codex-small", "{thread}");
        assert_eq!(chosen.effort_name(), Some("low"), "{thread}");
    }
    for thread in ["plain", "lost", "work"] {
        let chosen = pick(thread);
        assert_eq!(chosen.runner, RunnerId::Claude, "{thread}");
        assert_eq!(chosen.model(), "sonnet", "{thread}");
    }
    let carried = pick("chat");
    assert_eq!(
        serde_json::to_value(&carried).unwrap()["tierPreset"],
        "thrifty"
    );
    assert_eq!(
        carried.fresh().with_tier(home.path(), "build").model(),
        "codex-small",
        "work handed on from this run keeps the preset"
    );
    assert!(serde_json::to_value(pick("work")).unwrap()["tierPreset"].is_null());
    profile
        .write("preferences", &saved(serde_json::json!({})))
        .unwrap();
    let back = carried
        .fresh()
        .in_bot_preset(&db, home.path(), "chat")
        .with_tier(home.path(), "build");
    assert_eq!(
        back.model(),
        "sonnet",
        "a bot moved back uses the default table"
    );
}

#[test]
fn fallback_design_checks_readiness_in_order_and_keeps_bot_when_none_are_ready() {
    use RunnerId::{Claude, Codex, Gemini};
    struct Ready(&'static [RunnerId]);
    impl model::fallback::RunnerReadiness for Ready {
        fn is_ready(&self, root: Option<&Path>, candidate: RunnerId) -> bool {
            assert!(root.is_some());
            self.0.contains(&candidate)
        }
    }
    let home = tempdir().unwrap();
    ProfileRoot(home.path().to_owned())
        .write(
            "preferences",
            &serde_json::json!({
                "tierRunners":{"design":"gemini"},
                "tiers":{"design":{
                    "claude":{"model":"haiku","effort":"low"},
                    "codex":{"model":"codex-design","effort":"medium"},
                    "gemini":{"model":"gemini-design","effort":"high"}
                }}
            }),
        )
        .unwrap();
    let unset = Options::builtin(Codex).with_tier_with_readiness(
        home.path(),
        "build",
        &Ready(&[Claude, Codex, Gemini]),
    );
    assert_eq!(unset.runner, Codex);
    for (ready, runner, model) in [
        (Ready(&[Claude, Codex, Gemini]), Gemini, "gemini-design"),
        (Ready(&[Claude, Codex]), Claude, "haiku"),
        (Ready(&[Codex]), Codex, "codex-design"),
        (Ready(&[]), Claude, "haiku"),
    ] {
        let options =
            Options::builtin(Claude).with_tier_with_readiness(home.path(), "design", &ready);
        assert_eq!(options.runner, runner);
        assert_eq!(options.model(), model);
    }
}

#[test]
fn a_one_shot_reply_names_the_model_the_runner_reported_or_nothing_when_it_did_not() {
    let root = tempdir().unwrap();
    let fake = root.path().join("runner");
    fs::write(&fake, "#!/bin/sh\nprintf '%s\\n' '{\"type\":\"assistant\",\"message\":{\"model\":\"claude-haiku-9-1\",\"usage\":{}}}' '{\"type\":\"result\",\"is_error\":false,\"result\":\"Edited\"}'\n").unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
    let silent = root.path().join("silent");
    fs::write(&silent, "#!/bin/sh\nprintf '%s\\n' '{\"type\":\"result\",\"is_error\":false,\"result\":\"Edited\"}'\n").unwrap();
    fs::set_permissions(&silent, fs::Permissions::from_mode(0o700)).unwrap();
    for (program, reported) in [(fake, "claude-haiku-9-1"), (silent, "")] {
        let mut cmd = Command::new(program);
        cmd.env_clear();
        let reply = execute_stream_reporting(
            root.path(),
            RunContext {
                prompt: "test".into(),
                cwd: None,
                agent: None,
            },
            Options {
                model: "haiku".into(),
                ..Options::builtin(RunnerId::Claude)
            },
            cmd,
            None,
            |_, _| {},
        )
        .unwrap();
        assert_eq!(reply, ("Edited".to_owned(), reported.to_owned()));
    }
}
