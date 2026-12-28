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
