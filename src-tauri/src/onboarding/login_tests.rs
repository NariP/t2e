use super::*;
use crate::onboarding::auth::auth_adapter;
use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};

type Events = Arc<Mutex<Vec<LoginEvent>>>;

fn logins() -> &'static Logins {
    Box::leak(Box::new(Logins::default()))
}

fn recorder() -> (Events, Publish) {
    let events: Events = Arc::default();
    let sink = events.clone();
    (
        events,
        Arc::new(move |event: &LoginEvent| sink.lock().unwrap().push(event.clone())),
    )
}

fn cli(dir: &Path, status: &str, login: &str) -> PathBuf {
    let path = dir.join("runner cli");
    fs::write(
        &path,
        format!(
            "#!/bin/sh\nD=\"$(dirname \"$0\")\"\nif [ \"$*\" = '{status}' ]; then\n{}\nfi\necho \"$*\" >> \"$D/spawns\"\n{login}\n",
            match status {
                "auth status --json" => "[ -f \"$D/done\" ] || exit 1\nprintf '%s\\n' '{\"loggedIn\":true,\"authMethod\":\"claude.ai\",\"apiProvider\":\"firstParty\"}'\nexit 0",
                "login status" => "[ -f \"$D/done\" ] || exit 1\necho 'Logged in using ChatGPT' >&2\nexit 0",
                _ => "[ -f \"$D/done\" ]\nexit $?",
            }
        ),
    )
    .unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    path
}

fn states(events: &Events) -> Vec<LoginState> {
    events.lock().unwrap().iter().map(|e| e.state).collect()
}

fn until(events: &Events, state: LoginState) -> LoginEvent {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(event) = events.lock().unwrap().iter().find(|e| e.state == state) {
            return event.clone();
        }
        assert!(
            Instant::now() < deadline,
            "missing {state:?}: {:?}",
            states(events)
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn gone(pid: i32) -> bool {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if rustix::process::test_kill_process(Pid::from_raw(pid).unwrap()).is_err() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

#[test]
fn n01_already_signed_in_succeeds_immediately_without_spawning_a_login() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("done"), "").unwrap();
    for (runner, status) in [
        (RunnerId::Claude, "auth status --json"),
        (RunnerId::Codex, "login status"),
        (RunnerId::Gemini, "login --status"),
    ] {
        let exe = cli(dir.path(), status, "exit 0");
        let (events, publish) = recorder();
        let logins = logins();
        let reply = logins
            .start(auth_adapter(runner), &exe, publish.clone(), LOGIN_TIMEOUT)
            .unwrap();
        assert_eq!(
            reply,
            LoginStart {
                id: None,
                state: LoginState::Succeeded
            }
        );
        assert_eq!(
            logins.connect(auth_adapter(runner), &exe, publish, LOGIN_TIMEOUT),
            Ok(())
        );
        assert!(events.lock().unwrap().is_empty());
        assert!(!dir.path().join("spawns").exists(), "{runner:?}");
    }
}

#[test]
fn n01_login_runs_the_adapter_command_and_reports_browser_then_success() {
    for (runner, status, args) in [
        (RunnerId::Gemini, "login --status", "login"),
        (RunnerId::Codex, "login status", "login"),
        (RunnerId::Claude, "auth status --json", "auth login"),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let exe = cli(
            dir.path(),
            status,
            "[ \"$*\" = 'login' ] || [ \"$*\" = 'auth login' ] || exit 5\necho 'Starting local login server on http://localhost:1455.'\nprintf '\\033[1mOpen https://auth.example.test/authorize?client=t2e&state=a1\\033[0m\\n' >&2\nwhile [ ! -f \"$D/go\" ]; do sleep 0.05; done\ntouch \"$D/done\"\nexit 0",
        );
        let (events, publish) = recorder();
        let logins = logins();
        let reply = logins
            .start(auth_adapter(runner), &exe, publish, LOGIN_TIMEOUT)
            .unwrap();
        assert_eq!(reply.state, LoginState::Starting);
        let id = reply.id.unwrap();
        let browser = until(&events, LoginState::WaitingBrowser);
        assert_eq!(
            browser,
            LoginEvent {
                id: id.clone(),
                runner,
                profile_id: None,
                state: LoginState::WaitingBrowser,
                url: Some("https://auth.example.test/authorize?client=t2e&state=a1".into()),
                message: None,
                account_hint: None,
            }
        );
        assert_eq!(logins.submit_code(&id, "123456"), Err(NOT_WAITING.into()));
        fs::write(dir.path().join("go"), "").unwrap();
        until(&events, LoginState::Succeeded);
        assert_eq!(
            states(&events),
            [
                LoginState::Starting,
                LoginState::WaitingBrowser,
                LoginState::Succeeded
            ]
        );
        assert_eq!(
            fs::read_to_string(dir.path().join("spawns")).unwrap(),
            format!("{args}\n")
        );
        assert_eq!(
            serde_json::to_value(events.lock().unwrap().last().unwrap()).unwrap(),
            serde_json::json!({"id": id, "runner": serde_json::to_value(runner).unwrap(), "state": "succeeded", "url": "https://auth.example.test/authorize?client=t2e&state=a1"})
        );
    }
}

#[test]
fn n01_code_prompt_accepts_one_code_on_stdin_and_never_publishes_it() {
    let dir = tempfile::tempdir().unwrap();
    let exe = cli(
        dir.path(),
        "auth status --json",
        "echo 'Opening https://claude.example.test/oauth?x=1'\nprintf 'Paste code here if prompted > '\nIFS= read -r code\nprintf '%s' \"$code\" > \"$D/received\"\nif IFS= read -r -t 1 extra; then printf '%s' \"$extra\" > \"$D/extra\"; fi\ntouch \"$D/done\"\nexit 0",
    );
    let (events, publish) = recorder();
    let logins = logins();
    let id = logins
        .start(auth_adapter(RunnerId::Claude), &exe, publish, LOGIN_TIMEOUT)
        .unwrap()
        .id
        .unwrap();
    until(&events, LoginState::NeedsCode);
    assert_eq!(logins.submit_code(&id, "  "), Err(INVALID_CODE.into()));
    assert_eq!(logins.submit_code(&id, "a\nb"), Err(INVALID_CODE.into()));
    let secret = "s3cret-Code_42";
    assert_eq!(logins.submit_code(&id, &format!(" {secret} ")), Ok(()));
    assert_eq!(logins.submit_code(&id, secret), Err(NOT_WAITING.into()));
    until(&events, LoginState::Succeeded);
    assert_eq!(
        fs::read_to_string(dir.path().join("received")).unwrap(),
        secret
    );
    assert!(!dir.path().join("extra").exists());
    assert_eq!(
        states(&events),
        [
            LoginState::Starting,
            LoginState::WaitingBrowser,
            LoginState::NeedsCode,
            LoginState::WaitingBrowser,
            LoginState::Succeeded
        ]
    );
    let published = serde_json::to_string(&*events.lock().unwrap()).unwrap();
    assert!(!published.contains(secret));
    assert_eq!(logins.submit_code(&id, secret), Err(NOT_RUNNING.into()));
}

#[test]
fn n01_cancel_kills_the_whole_process_group_and_reports_cancelled() {
    let dir = tempfile::tempdir().unwrap();
    let exe = cli(
        dir.path(),
        "login status",
        "sleep 60 &\necho $! > \"$D/grandchild\"\necho $$ > \"$D/child\"\necho 'Visit https://auth.example.test/device'\nwait",
    );
    let (events, publish) = recorder();
    let logins = logins();
    let id = logins
        .start(auth_adapter(RunnerId::Codex), &exe, publish, LOGIN_TIMEOUT)
        .unwrap()
        .id
        .unwrap();
    until(&events, LoginState::WaitingBrowser);
    let pid = |name: &str| -> i32 {
        fs::read_to_string(dir.path().join(name))
            .unwrap()
            .trim()
            .parse()
            .unwrap()
    };
    let (child, grandchild) = (pid("child"), pid("grandchild"));
    assert_eq!(logins.cancel(&id), Ok(()));
    let last = events.lock().unwrap().last().cloned().unwrap();
    assert_eq!(last.state, LoginState::Cancelled);
    assert_eq!(last.message.as_deref(), Some(CANCELLED));
    assert!(gone(child), "login process survived");
    assert!(gone(grandchild), "process group member survived");
    let deadline = Instant::now() + Duration::from_secs(5);
    while logins.cancel(&id).is_ok() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(logins.cancel(&id), Err(NOT_RUNNING.into()));
}

#[test]
fn n01_failures_report_plain_reasons_without_cli_output() {
    let dir = tempfile::tempdir().unwrap();
    let gemini = auth_adapter(RunnerId::Gemini);
    let exe = cli(
        dir.path(),
        "login --status",
        "echo 'internal trace token=abc' >&2\nexit 3",
    );
    let (events, publish) = recorder();
    assert_eq!(
        logins().connect(gemini, &exe, publish, LOGIN_TIMEOUT),
        Err(CLI_FAILED.into())
    );
    let last = events.lock().unwrap().last().cloned().unwrap();
    assert_eq!(
        (last.state, last.message.as_deref()),
        (LoginState::Failed, Some(CLI_FAILED))
    );
    assert!(!serde_json::to_string(&*events.lock().unwrap())
        .unwrap()
        .contains("token=abc"));

    let exe = cli(dir.path(), "login --status", "exit 0");
    let (_, publish) = recorder();
    assert_eq!(
        logins().connect(gemini, &exe, publish, LOGIN_TIMEOUT),
        Err(NOT_CONNECTED.into())
    );

    let exe = cli(dir.path(), "login --status", "sleep 30");
    let (_, publish) = recorder();
    assert_eq!(
        logins().connect(gemini, &exe, publish, Duration::from_millis(300)),
        Err(TIMED_OUT.into())
    );

    let (events, publish) = recorder();
    assert_eq!(
        logins().start(gemini, &dir.path().join("missing"), publish, LOGIN_TIMEOUT),
        Err("Install the agy CLI, then try again.".into())
    );
    assert_eq!(states(&events), [LoginState::Failed]);
}

#[test]
fn n01_only_one_login_per_runner_runs_at_a_time() {
    let dir = tempfile::tempdir().unwrap();
    let exe = cli(
        dir.path(),
        "login status",
        "while [ ! -f \"$D/go\" ]; do sleep 0.05; done\nexit 0",
    );
    let logins = logins();
    let codex = auth_adapter(RunnerId::Codex);
    let (_, publish) = recorder();
    let id = logins
        .start(codex, &exe, publish.clone(), LOGIN_TIMEOUT)
        .unwrap()
        .id
        .unwrap();
    assert_eq!(
        logins.start(codex, &exe, publish.clone(), LOGIN_TIMEOUT),
        Err(IN_PROGRESS.into())
    );
    let spawns = dir.path().join("spawns");
    let deadline = Instant::now() + Duration::from_secs(10);
    while !spawns.exists() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    }
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(fs::read_to_string(&spawns).unwrap().lines().count(), 1);
    assert_eq!(logins.cancel(&id), Ok(()));
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match logins.start(codex, &exe, publish.clone(), LOGIN_TIMEOUT) {
            Ok(reply) => {
                logins.cancel(&reply.id.unwrap()).unwrap();
                break;
            }
            Err(e) => {
                assert_eq!(e, IN_PROGRESS);
                assert!(Instant::now() < deadline);
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
}

#[test]
fn n01_shutdown_kills_running_logins() {
    let dir = tempfile::tempdir().unwrap();
    let exe = cli(
        dir.path(),
        "login status",
        "echo $$ > \"$D/child\"\necho 'Visit https://auth.example.test/device'\nsleep 60",
    );
    let (events, publish) = recorder();
    let logins = logins();
    logins
        .start(auth_adapter(RunnerId::Codex), &exe, publish, LOGIN_TIMEOUT)
        .unwrap();
    until(&events, LoginState::WaitingBrowser);
    let child: i32 = fs::read_to_string(dir.path().join("child"))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    logins.shutdown();
    assert!(gone(child));
    until(&events, LoginState::Cancelled);
}
