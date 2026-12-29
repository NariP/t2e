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
    assert_eq!(Language::read(dir.path()).base(), Language::English);
    assert_eq!(Language::read(dir.path()).code(), "en");
    assert_eq!(
        window_language(&root),
        (Language::English, Some("ja".into()))
    );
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

fn selected_pack() -> (tempfile::TempDir, Language) {
    let dir = profile(None);
    let root = ProfileRoot(dir.path().into());
    root.write("onboarding", &json!({"languagePack":"ja"}))
        .unwrap();
    let packs = dir.path().join("language-packs");
    std::fs::create_dir(&packs).unwrap();
    let file = packs.join("ja.json");
    assert_eq!(Language::read(dir.path()).text("Save", "K"), "Save");
    PARSES.set(0);
    let data = json!({
        "code":"ja",
        "name":"Japanese",
        "entries":{
            "Save":"保存",
            "{a} and {b}":"{b}/{a}",
            "Missing {a}":"Missing",
            "Extra {a}":"{a}{b}"
        }
    });
    std::fs::write(file, data.to_string()).unwrap();
    let lang = Language::read(dir.path());
    assert_eq!(PARSES.get(), 1);
    (dir, lang)
}

#[test]
fn core_pack_lookup() {
    let (dir, lang) = selected_pack();
    let root = ProfileRoot(dir.path().into());
    let file = dir.path().join("language-packs/ja.json");
    let read = || Language::read(dir.path());
    let save = |label: &str| {
        std::fs::write(
            &file,
            json!({"code":"ja","name":"Japanese","entries":{"Save":label}}).to_string(),
        )
        .unwrap()
    };
    assert_eq!(lang.text("Save", "K"), "保存");
    assert_eq!(lang.text("Other", "K"), "Other");
    assert_eq!(Language::English.text("Save", "K"), "Save");
    assert_eq!(Language::Korean.text("Save", "K"), "K");
    let db = Connection::open(dir.path().join("work.db")).unwrap();
    assert_eq!(Language::for_database(&db).text("Save", "K"), "保存");
    assert_eq!(
        lang.fill("{a} and {b}", "K", &[("a", &"{b}"), ("b", &2)]),
        "2/{b}"
    );
    assert_eq!(lang.fill("Missing {a}", "K", &[("a", &1)]), "Missing 1");
    assert_eq!(lang.fill("Extra {a}", "K", &[("a", &1)]), "Extra 1");
    let first = PARSES.get();
    assert_eq!(first, 1);
    for _ in 0..50 {
        assert_eq!(read(), lang);
    }
    assert_eq!(PARSES.get(), first);
    save("New");
    assert_eq!(read().text("Save", "K"), "New");
    assert_eq!(lang.text("Save", "K"), "保存");
    assert_eq!(PARSES.get(), 2);
    std::fs::write(&file, "{").unwrap();
    assert_eq!(read(), Language::English);
    save("Back");
    assert_eq!(read().text("Save", "K"), "Back");
    std::fs::remove_file(&file).unwrap();
    assert_eq!(read(), Language::English);
    save("Again");
    assert_eq!(read().text("Save", "K"), "Again");
    root.write("onboarding", &json!({"language":"en"})).unwrap();
    assert_eq!(read().text("Save", "K"), "Save");
    assert_eq!(
        Language::read(profile(Some("ko")).path()).text("Save", "K"),
        "K"
    );
}

pub(crate) fn enable_pack(root: &Path, entries: serde_json::Value) {
    let packs = root.join("language-packs");
    std::fs::create_dir_all(&packs).unwrap();
    let pack = json!({"code":"ja","name":"Japanese","entries":entries});
    std::fs::write(packs.join("ja.json"), pack.to_string()).unwrap();
    ProfileRoot(root.into())
        .write("onboarding", &json!({"languagePack":"ja"}))
        .unwrap();
}
