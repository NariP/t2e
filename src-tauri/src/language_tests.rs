use super::*;
use serde_json::json;

fn profile(saved: Option<&str>) -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    if let Some(language) = saved {
        ProfileRoot(root.path().to_owned())
            .write("onboarding", &json!({ "language": language }))
            .unwrap();
    }
    root
}

#[test]
fn a_saved_choice_wins_over_the_system_language() {
    let english = profile(Some("en"));
    let korean = profile(Some("ko"));
    for system in [Language::English, Language::Korean] {
        pretend_system_language(system);
        assert_eq!(Language::read(english.path()), Language::English);
        assert_eq!(Language::read(korean.path()), Language::Korean);
    }
}

#[test]
fn without_a_saved_choice_the_system_language_is_used() {
    let empty = profile(None);
    let unsaved = tempfile::tempdir().unwrap();
    ProfileRoot(unsaved.path().to_owned())
        .write("onboarding", &json!({ "done": false }))
        .unwrap();
    let unknown = profile(Some("ja"));
    for system in [Language::English, Language::Korean] {
        pretend_system_language(system);
        assert_eq!(Language::read(empty.path()), system);
        assert_eq!(Language::read(unsaved.path()), system);
        assert_eq!(Language::read(unknown.path()), system);
        assert_eq!(Language::system(), system);
    }
}

#[test]
fn a_database_follows_the_language_of_its_profile() {
    let korean = profile(Some("ko"));
    let db = Connection::open(korean.path().join("work.db")).unwrap();
    pretend_system_language(Language::English);
    assert_eq!(Language::for_database(&db), Language::Korean);
    let memory = Connection::open_in_memory().unwrap();
    pretend_system_language(Language::Korean);
    assert_eq!(Language::for_database(&memory), Language::Korean);
}

#[test]
fn only_a_korean_system_language_gives_korean() {
    for tag in ["ko", "ko-KR", "KO-kr", "ko_KR"] {
        assert_eq!(
            Language::from_system_tag(Some(tag)),
            Language::Korean,
            "{tag}"
        );
    }
    for tag in ["en", "en-US", "ja-JP", "zh-Hans-KR", "", "k"] {
        assert_eq!(
            Language::from_system_tag(Some(tag)),
            Language::English,
            "{tag}"
        );
    }
    assert_eq!(Language::from_system_tag(None), Language::English);
}

#[test]
fn text_and_code_follow_the_language() {
    assert_eq!(Language::English.text("Close", "닫기"), "Close");
    assert_eq!(Language::Korean.text("Close", "닫기"), "닫기");
    assert_eq!(
        Language::Korean.text(String::from("Sent"), String::from("보냄")),
        "보냄"
    );
    assert_eq!(Language::English.code(), "en");
    assert_eq!(Language::Korean.code(), "ko");
}

#[test]
fn typed_input_lists_include_both_languages_before_a_display_is_chosen() {
    for (key, sample) in [
        ("setting_on", "켜기"),
        ("setting_off", "끄기"),
        ("setting_none", "없음"),
        ("sleep_off", "끄기"),
        ("preset_delete", "삭제"),
        ("intent_particles", "에서"),
        ("setting_auto", "자동"),
    ] {
        assert!(words(key).contains(&sample), "{key}");
    }
}

#[test]
fn language_pack_reads_the_selected_profile_and_defaults_to_english() {
    let dir = profile(None);
    let root = ProfileRoot(dir.path().to_owned());
    pretend_system_language(Language::Korean);
    root.write("onboarding", &json!({"languagePack":"ja"}))
        .unwrap();
    assert_eq!(root.read("onboarding").unwrap().unwrap()["language"], "en");
    let packs = dir.path().join("language-packs");
    std::fs::create_dir(&packs).unwrap();
    let data = json!({"code":"ja","name":"日本語","entries":{"Save":"保存"}});
    std::fs::write(packs.join("ja.json"), data.to_string()).unwrap();
    assert_eq!(Language::read(dir.path()), Language::English);
    assert_eq!(serde_json::to_value(active_pack(&root)).unwrap(), data);
}

#[test]
fn language_pack_rejects_unsafe_missing_and_invalid_files() {
    let dir = profile(None);
    let root = ProfileRoot(dir.path().to_owned());
    let packs = dir.path().join("language-packs");
    std::fs::create_dir(&packs).unwrap();
    std::fs::write(
        dir.path().join("escape.json"),
        r#"{"code":"../escape","name":"Test","entries":{}}"#,
    )
    .unwrap();
    for code in ["../escape", "missing", "ja"] {
        root.write("onboarding", &json!({"language":"en","languagePack":code}))
            .unwrap();
        for invalid in [
            r#"{"code":"ja","name":"Test","entries":{"Save":1}}"#,
            r#"{"code":"fr","name":"Test","entries":{}}"#,
            "{",
        ] {
            std::fs::write(packs.join("ja.json"), invalid).unwrap();
            assert!(active_pack(&root).is_none());
            assert_eq!(Language::read(dir.path()), Language::English);
        }
    }
}
