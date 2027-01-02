use super::*;
use std::{fs, os::unix::fs::PermissionsExt, sync::mpsc, time::Duration};

struct Key;
impl vault::WrappingKey for Key {
    fn load(&self, _: &Path, _: bool) -> Result<Zeroizing<Vec<u8>>, String> {
        Ok(Zeroizing::new(vec![9; 32]))
    }
}

fn fake(root: &Path, login: &str) -> PathBuf {
    let path = root.join("gh");
    let script = r#"#!/bin/sh
set -eu
test "$HOME" = "$GH_CONFIG_DIR"
test "$GIT_CONFIG_GLOBAL" = /dev/null
test -z "${GH_TOKEN+x}${GITHUB_TOKEN+x}${GH_ENTERPRISE_TOKEN+x}${GITHUB_ENTERPRISE_TOKEN+x}"
test "$GH_BROWSER" = /usr/bin/true
test "$(command -v gh)" = "$0"
case "$1 $2" in
 "auth login")
   test "$3 $4 $5 $6 $7" = "--hostname github.com --git-protocol https --web"
   echo "$*" | grep -q -- --insecure-storage
   printf %s "$GH_CONFIG_DIR" > "$0.dir"
   echo synthetic-token > "$GH_CONFIG_DIR/hosts.yml"
   echo '! First copy your one-time code: ABCD-1234' >&2
   echo 'Open this URL to continue in your web browser: https://github.com/login/device'
   LOGIN_ACTION ;;
 "auth token") cat "$GH_CONFIG_DIR/hosts.yml" ;;
 "api user") echo '{"login":"octo","name":"Octo Cat","email":"public@example.test"}' ;;
 "api user/emails") echo '[{"primary":true,"verified":false,"email":"bad@example.test"},{"primary":false,"verified":true,"email":"secondary@example.test"},{"primary":true,"verified":true,"email":"verified@example.test"}]' ;;
 *) exit 1 ;;
esac
"#;
    fs::write(&path, script.replace("LOGIN_ACTION", login)).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    find_gh(Language::Korean, root.as_os_str()).unwrap()
}

fn assert_removed(root: &Path) {
    let config = fs::read_to_string(root.join("gh.dir")).unwrap();
    assert!(!Path::new(&config).exists());
}

#[test]
fn isolated_login_streams_only_public_metadata_and_stores_the_secret() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let global = root.join(".config/gh");
    fs::create_dir_all(&global).unwrap();
    fs::write(global.join("hosts.yml"), "untouched").unwrap();
    let program = fake(root, "exit 0");
    let session = register(Language::Korean, "team-success", "github.com").unwrap();
    let mut events = vec![];
    let mut opened = vec![];
    execute(
        &session,
        root,
        &program,
        &Key,
        |event| events.push(event),
        |org, url| {
            let dir = fs::read_to_string(root.join("gh.dir")).unwrap();
            assert_eq!(
                fs::metadata(dir).unwrap().permissions().mode() & 0o777,
                0o700
            );
            opened.push((org.to_owned(), url.to_owned()));
        },
    );
    assert_removed(root);
    assert_eq!(
        fs::read_to_string(global.join("hosts.yml")).unwrap(),
        "untouched"
    );
    assert_eq!(
        opened,
        [(
            "team-success".into(),
            "https://github.com/login/device".into()
        )]
    );
    assert_eq!(events[0]["state"], "starting");
    assert_eq!(events[1]["state"], "waiting_browser");
    assert_eq!(events[1]["code"], "ABCD-1234");
    assert_eq!(events[1]["url"], "https://github.com/login/device");
    let done = events.last().unwrap();
    assert_eq!(done["state"], "succeeded");
    assert_eq!(done["service"], "https://github.com");
    assert_eq!(done["host"], "github.com");
    assert_eq!(done["handle"], "@octo");
    assert_eq!(done["name"], "Octo Cat");
    assert_eq!(done["email"], "verified@example.test");
    let key = vault::read_secret(root, &Key, done["accountId"].as_str().unwrap()).unwrap();
    let profile = ProfileRoot(root.to_path_buf());
    profile.write("organizations",&json!({
        "accounts":[{"id":"account","kind":"oauth","scope":["team-success"],"service":done["service"],"secretRef":done["accountId"]}],
        "git":{"profiles":[{"org":"team-success","id":"author","account":"account","name":done["name"],"email":done["email"]}],
               "bindings":[{"org":"team-success","profile":"author","repository":null}]}
    })).unwrap();
    let remote = url::Url::parse("https://github.com/team/repo.git").unwrap();
    let bound =
        crate::organizations::clone::bound_key(&profile, "team-success", root, &remote, |id| {
            vault::read_secret(root, &Key, id)
        })
        .unwrap()
        .unwrap();
    assert_eq!(&**bound, &**key);
    let other = crate::organizations::clone::bound_key(&profile, "other", root, &remote, |_| {
        panic!("out-of-scope secret read")
    })
    .unwrap();
    assert!(other.is_none());
    assert_eq!(&**key, b"synthetic-token");
    assert!(!serde_json::to_string(&events)
        .unwrap()
        .contains("synthetic-token"));
}

#[test]
fn cancel_kills_waiting_login_and_removes_temporary_configuration() {
    let tmp = tempfile::tempdir().unwrap();
    let program = fake(tmp.path(), "sleep 45");
    let session = register(Language::Korean, "team-cancel", "github.com").unwrap();
    let id = session.id.clone();
    let (tx, rx) = mpsc::channel();
    std::thread::scope(|scope| {
        scope.spawn(|| {
            execute(
                &session,
                tmp.path(),
                &program,
                &Key,
                |event| tx.send(event).unwrap(),
                |_, _| {},
            )
        });
        let next = || rx.recv_timeout(crate::test_support::PATIENCE).unwrap();
        assert_eq!(next()["state"], "starting");
        assert_eq!(next()["state"], "waiting_browser");
        cancel(Language::Korean, id).unwrap();
        assert_eq!(next()["state"], "cancelled");
    });
    assert_removed(tmp.path());
    assert!(!tmp.path().join("vault.sqlite").exists());
}

#[test]
fn missing_gh_and_untrusted_hosts_fail_in_the_display_language_before_opening_a_browser() {
    let tmp = tempfile::tempdir().unwrap();
    assert!(find_gh(Language::Korean, tmp.path().as_os_str())
        .unwrap_err()
        .contains("brew install gh"));
    for host in [
        "github.com@evil.test",
        "https://github.com",
        "github.com/path",
        "-other",
        "127.0.0.1",
    ] {
        assert!(register(Language::Korean, "invalid", host).is_err());
    }
    for (language, expected) in [
        (Language::English, "Check the host name."),
        (Language::Korean, "GitHub 호스트 이름을 확인해 주세요."),
    ] {
        assert_eq!(register(language, "test", "bad").err().unwrap(), expected);
    }
}

#[test]
fn failed_gh_discards_diagnostics_and_removes_temporary_configuration() {
    let tmp = tempfile::tempdir().unwrap();
    let program = fake(tmp.path(), "echo synthetic-token >&2; exit 1");
    let session = register(Language::Korean, "team-fail", "github.com").unwrap();
    let mut events = vec![];
    execute(
        &session,
        tmp.path(),
        &program,
        &Key,
        |event| events.push(event),
        |_, _| {},
    );
    assert_removed(tmp.path());
    assert_eq!(events.last().unwrap()["state"], "failed");
    assert!(!serde_json::to_string(&events)
        .unwrap()
        .contains("synthetic-token"));
    assert!(!tmp.path().join("vault.sqlite").exists());
}

#[test]
fn browser_choice_is_scoped_to_the_org_and_skips_paused_profiles() {
    use t2e_chrome_host as chrome;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let now = chrome::now();
    let pair = |org, profile| {
        let code = chrome::issue(root, org, profile, now).unwrap();
        chrome::exchange(root, json!({"protocol":1,"action":"pair","code":code}), now).unwrap()
    };
    pair("other", "Other");
    assert_eq!(paired_profile(root, "work").unwrap(), None);
    let work = pair("work", "Work");
    assert_eq!(
        paired_profile(root, "work").unwrap().as_deref(),
        Some("Work")
    );
    chrome::exchange(
        root,
        json!({"protocol":1,"action":"pause","token":work["token"]}),
        now,
    )
    .unwrap();
    assert_eq!(paired_profile(root, "work").unwrap(), None);
}

#[test]
fn a_token_echoed_in_account_metadata_is_never_published() {
    let tmp = tempfile::tempdir().unwrap();
    let program = fake(tmp.path(), "exit 0");
    let script = fs::read_to_string(&program)
        .unwrap()
        .replace("Octo Cat", "synthetic-token");
    fs::write(&program, script).unwrap();
    let session = register(Language::Korean, "metadata", "github.com").unwrap();
    let mut events = vec![];
    execute(
        &session,
        tmp.path(),
        &program,
        &Key,
        |e| events.push(e),
        |_, _| {},
    );
    assert_removed(tmp.path());
    assert!(!serde_json::to_string(&events)
        .unwrap()
        .contains("synthetic-token"));
    assert_eq!(events.last().unwrap()["state"], "failed");
    assert!(!tmp.path().join("vault.sqlite").exists());
}

#[test]
fn device_login_expires_without_exposing_diagnostics() {
    let tmp = tempfile::tempdir().unwrap();
    let program = fake(tmp.path(), "sleep 10");
    let session = register(Language::Korean, "team-expiry", "github.com").unwrap();
    let dir = tempfile::tempdir().unwrap();
    static CODE_SHOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    fn time_passes_once_the_code_is_shown() -> Instant {
        let now = Instant::now();
        if CODE_SHOWN.load(std::sync::atomic::Ordering::SeqCst) {
            now + Duration::from_secs(3600)
        } else {
            now
        }
    }
    let cli = Cli {
        session: &session,
        dir: dir.path(),
        program: &program,
        deadline: Instant::now() + Duration::from_secs(600),
        now: time_passes_once_the_code_is_shown,
    };
    let mut displayed = false;
    let failure = cli
        .login(|_, code| {
            displayed = code == "ABCD-1234";
            CODE_SHOWN.store(true, std::sync::atomic::Ordering::SeqCst);
        })
        .unwrap_err();
    assert!(displayed);
    assert!(failure.contains("만료"));
    sessions().lock().unwrap().remove(&session.id);
}

#[test]
fn an_unknown_organization_is_refused_in_the_display_language() {
    let dir = tempfile::tempdir().unwrap();
    let root = ProfileRoot(dir.path().to_path_buf());
    assert!(known_organization(&root, "personal").is_ok());
    assert_eq!(
        known_organization(&root, "elsewhere").unwrap_err(),
        "Check the organization."
    );
    root.write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    assert_eq!(
        known_organization(&root, "elsewhere").unwrap_err(),
        "조직을 확인해 주세요."
    );
}
