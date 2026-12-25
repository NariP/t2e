use super::*;
use crate::onboarding::auth::auth_adapter;
use std::os::unix::fs::PermissionsExt;

#[test]
fn seeds_default_profile_per_runner_and_supports_manual_crud_switching() {
    let root = tempfile::tempdir().unwrap();
    let claude = active_profile(root.path(), RunnerId::Claude).unwrap();
    assert_eq!(claude.label, "Default");
    assert!(claude.is_active);
    assert!(claude
        .dir
        .ends_with("runner-profiles/claude/prof_claude_default"));

    let work =
        create_profile(root.path(), RunnerId::Claude, " 회사 ", Some("work"), false).unwrap();
    assert_eq!(work.label, "회사");
    assert_eq!(work.org_id.as_deref(), Some("work"));
    assert!(!work.is_active);
    assert!(work.dir.is_dir());

    assert_eq!(
        active_profile(root.path(), RunnerId::Claude).unwrap().id,
        claude.id
    );

    let active_work = activate_profile(root.path(), RunnerId::Claude, &work.id).unwrap();
    assert!(active_work.is_active);
    assert_eq!(
        active_profile(root.path(), RunnerId::Claude).unwrap().id,
        work.id
    );

    let renamed = update_profile(root.path(), &work.id, "회사 계정", Some("org-2")).unwrap();
    assert_eq!(renamed.label, "회사 계정");
    assert_eq!(renamed.org_id.as_deref(), Some("org-2"));

    let next = delete_profile(root.path(), &work.id).unwrap();
    assert_eq!(next.id, claude.id);
    assert!(!work.dir.exists());

    let reseeded = delete_profile(root.path(), &claude.id).unwrap();
    assert_eq!(reseeded.label, "Default");
    assert!(reseeded.is_active);
}

#[test]
fn busy_runner_blocks_profile_switch_logout_and_delete_until_run_finishes() {
    let root = tempfile::tempdir().unwrap();
    let first = active_profile(root.path(), RunnerId::Codex).unwrap();
    let second = create_profile(root.path(), RunnerId::Codex, "개인", None, false).unwrap();

    {
        let _guard = begin_run(RunnerId::Codex);
        assert!(is_busy(RunnerId::Codex));
        assert_eq!(
            activate_profile(root.path(), RunnerId::Codex, &second.id),
            Err(Refusal::Busy.said(crate::language::Language::English))
        );
        assert_eq!(
            logout_profile(root.path(), &first.id),
            Err(Refusal::Busy.said(crate::language::Language::English))
        );
        assert_eq!(
            delete_profile(root.path(), &first.id),
            Err(Refusal::Busy.said(crate::language::Language::English))
        );
        assert!(!is_busy(RunnerId::Claude));
    }

    assert!(!is_busy(RunnerId::Codex));
    let activated = activate_profile(root.path(), RunnerId::Codex, &second.id).unwrap();
    assert_eq!(activated.id, second.id);
}

#[test]
fn isolated_profile_dirs_do_not_inherit_or_follow_external_home_logins() {
    let fake_home = tempfile::tempdir().unwrap();
    let t2e_root = tempfile::tempdir().unwrap();

    fs::create_dir_all(fake_home.path().join(".claude/skills/my-skill")).unwrap();
    fs::write(
        fake_home.path().join(".claude.json"),
        r#"{"oauthAccount":{"emailAddress":"ext@example.test"}}"#,
    )
    .unwrap();
    fs::write(
        fake_home.path().join(".claude/.credentials.json"),
        r#"{"token":"ext-secret"}"#,
    )
    .unwrap();

    fs::create_dir_all(fake_home.path().join(".codex/skills/codex-skill")).unwrap();
    fs::write(
        fake_home.path().join(".codex/auth.json"),
        r#"{"tokens":"ext-codex-secret"}"#,
    )
    .unwrap();
    fs::write(
        fake_home.path().join(".codex/config.toml"),
        "model = 'gpt-6'\n",
    )
    .unwrap();

    fs::create_dir_all(fake_home.path().join(".gemini/antigravity-cli")).unwrap();
    fs::create_dir_all(fake_home.path().join(".gemini/skills/gem-skill")).unwrap();
    fs::write(
        fake_home.path().join(".gemini/antigravity-cli/credentials"),
        "ext-agy",
    )
    .unwrap();

    for runner in RunnerId::ALL {
        let profile = active_profile(t2e_root.path(), runner).unwrap();
        let adapter = auth_adapter(runner);
        adapter
            .prepare_profile_dir(&profile.dir, Some(fake_home.path()))
            .unwrap();

        match runner {
            RunnerId::Claude => {
                assert!(profile.dir.join("skills/my-skill").exists());
                assert!(!profile.dir.join(".claude.json").exists());
                assert!(!profile.dir.join(".credentials.json").exists());
            }
            RunnerId::Codex => {
                assert!(profile.dir.join("skills/codex-skill").exists());
                assert!(!profile.dir.join("auth.json").exists());
                assert!(!profile.dir.join("config.toml").exists());
            }
            RunnerId::Gemini => {
                assert!(profile.dir.join(".gemini/skills/gem-skill").exists());
                assert!(!fs::symlink_metadata(profile.dir.join(".gemini"))
                    .unwrap()
                    .file_type()
                    .is_symlink());
                assert!(!profile
                    .dir
                    .join(".gemini/antigravity-cli/credentials")
                    .exists());
            }
        }
    }

    let cli = t2e_root.path().join("fake-cli");
    fs::write(
        &cli,
        r#"#!/usr/bin/python3
import os, sys, json
args = sys.argv[1:]
if args == ['auth', 'status', '--json']:
    d = os.environ.get('CLAUDE_CONFIG_DIR', '')
    ok = os.path.exists(os.path.join(d, '.claude.json'))
    print(json.dumps({'loggedIn': ok, 'authMethod': 'claude.ai', 'apiProvider': 'firstParty', 'email': 'isolated@example.test' if ok else ''}))
    sys.exit(0 if ok else 1)
elif args == ['login', 'status']:
    d = os.environ.get('CODEX_HOME', '')
    if os.path.exists(os.path.join(d, 'auth.json')):
        print('Logged in using ChatGPT', file=sys.stderr)
        sys.exit(0)
    sys.exit(1)
elif args == ['login', '--status']:
    if os.environ.get('AGY_CLI_FORCE_FILE_TOKEN_STORAGE') != '1':
        sys.exit(2)
    h = os.environ.get('HOME', '')
    if os.path.exists(os.path.join(h, '.gemini/antigravity-cli/token')):
        print('Signed in as gem@example.test (Google OAuth).')
        sys.exit(0)
    sys.exit(1)
sys.exit(9)
"#,
    )
    .unwrap();
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();

    for runner in RunnerId::ALL {
        let p = active_profile(t2e_root.path(), runner).unwrap();
        let check =
            auth_adapter(runner).check_subscription_in(&cli, &p.dir, Some(fake_home.path()));
        assert_eq!(check.subscription, Subscription::Inactive, "{runner:?}");
    }

    let gem = active_profile(t2e_root.path(), RunnerId::Gemini).unwrap();
    fs::create_dir_all(gem.dir.join(".gemini/antigravity-cli")).unwrap();
    fs::write(
        gem.dir.join(".gemini/antigravity-cli/token"),
        "isolated-tok",
    )
    .unwrap();
    let gem_check = auth_adapter(RunnerId::Gemini).check_subscription_in(
        &cli,
        &gem.dir,
        Some(fake_home.path()),
    );
    assert_eq!(gem_check.subscription, Subscription::Active);
    assert_eq!(gem_check.account_hint.as_deref(), Some("gem@example.test"));

    let gem2 = create_profile(t2e_root.path(), RunnerId::Gemini, "회사", None, false).unwrap();
    let gem2_check = auth_adapter(RunnerId::Gemini).check_subscription_in(
        &cli,
        &gem2.dir,
        Some(fake_home.path()),
    );
    assert_eq!(gem2_check.subscription, Subscription::Inactive);

    auth_adapter(RunnerId::Gemini)
        .clear_auth_in(None, &gem.dir, Some(fake_home.path()))
        .unwrap();
    assert!(fake_home
        .path()
        .join(".gemini/antigravity-cli/credentials")
        .exists());
    let after_logout = auth_adapter(RunnerId::Gemini).check_subscription_in(
        &cli,
        &gem.dir,
        Some(fake_home.path()),
    );
    assert_eq!(after_logout.subscription, Subscription::Inactive);
}

fn profile_in(saved: Option<&str>) -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    if let Some(language) = saved {
        ProfileRoot(root.path().to_owned())
            .write("onboarding", &json!({ "language": language }))
            .unwrap();
    }
    root
}

#[test]
fn a_new_default_profile_is_named_in_the_display_language() {
    use crate::language::{pretend_system_language, Language};
    pretend_system_language(Language::Korean);
    let english = profile_in(Some("en"));
    assert_eq!(
        active_profile(english.path(), RunnerId::Claude)
            .unwrap()
            .label,
        "Default"
    );
    let unsaved = profile_in(None);
    assert_eq!(
        active_profile(unsaved.path(), RunnerId::Codex)
            .unwrap()
            .label,
        "기본"
    );
    pretend_system_language(Language::English);
    let korean = profile_in(Some("ko"));
    assert_eq!(
        active_profile(korean.path(), RunnerId::Gemini)
            .unwrap()
            .label,
        "기본"
    );
    let unsaved = profile_in(None);
    assert_eq!(
        active_profile(unsaved.path(), RunnerId::Claude)
            .unwrap()
            .label,
        "Default"
    );
}

#[test]
fn an_existing_default_profile_keeps_its_name_when_the_language_changes() {
    let root = profile_in(Some("ko"));
    let first = active_profile(root.path(), RunnerId::Claude).unwrap();
    assert_eq!(first.label, "기본");
    ProfileRoot(root.path().to_owned())
        .write("onboarding", &json!({ "language": "en" }))
        .unwrap();
    ensure_defaults(&open(root.path()).unwrap()).unwrap();
    assert_eq!(
        active_profile(root.path(), RunnerId::Claude).unwrap().label,
        "기본"
    );
    let reseeded = delete_profile(root.path(), &first.id).unwrap();
    assert_eq!(reseeded.label, "Default");
}

#[test]
fn profile_refusals_are_said_in_the_display_language() {
    use crate::language::Language;
    for (refusal, english, korean) in [
        (
            Refusal::Busy,
            "Change the profile after the running work finishes.",
            "현재 실행 중인 작업이 끝난 뒤 프로필을 변경해 주세요.",
        ),
        (
            Refusal::NoName,
            "Enter a profile name.",
            "프로필 이름을 입력해 주세요.",
        ),
        (
            Refusal::InvalidId,
            "That profile ID is not valid.",
            "올바르지 않은 프로필 ID예요.",
        ),
        (
            Refusal::NotFound,
            "The chosen AI profile was not found.",
            "선택한 AI 프로필을 찾을 수 없어요.",
        ),
        (
            Refusal::OtherProvider,
            "The chosen profile does not belong to this AI provider.",
            "선택한 프로필이 이 AI 프로바이더와 일치하지 않아요.",
        ),
        (
            Refusal::UndeletablePath,
            "The profile path cannot be deleted.",
            "프로필 경로를 삭제할 수 없어요.",
        ),
    ] {
        assert_eq!(refusal.said(Language::English), english);
        assert_eq!(refusal.said(Language::Korean), korean);
    }
}

#[test]
fn profile_errors_follow_the_saved_language() {
    use crate::language::Language;
    for (saved, language) in [("en", Language::English), ("ko", Language::Korean)] {
        let root = profile_in(Some(saved));
        let path = root.path();
        let claude = active_profile(path, RunnerId::Claude).unwrap();
        assert_eq!(
            create_profile(path, RunnerId::Claude, "  ", None, false),
            Err(Refusal::NoName.said(language))
        );
        assert_eq!(
            update_profile(path, &claude.id, "\n", None),
            Err(Refusal::NoName.said(language))
        );
        assert_eq!(
            profile_by_id(path, "bad id"),
            Err(Refusal::InvalidId.said(language))
        );
        assert_eq!(
            profile_dir(path, RunnerId::Claude, "../escape"),
            Err(Refusal::InvalidId.said(language))
        );
        assert_eq!(
            profile_by_id(path, "prof_missing"),
            Err(Refusal::NotFound.said(language))
        );
        assert_eq!(
            resolve_profile(path, RunnerId::Codex, Some(&claude.id)),
            Err(Refusal::OtherProvider.said(language))
        );
    }
}
