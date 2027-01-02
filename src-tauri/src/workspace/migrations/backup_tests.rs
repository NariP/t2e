use super::ensure_room;
use crate::language::{Language, LanguagePack};

#[test]
fn a_backup_needs_room_for_the_whole_file_and_says_so_in_the_display_language_and_pack() {
    assert!(ensure_room(10, 1 << 30, Language::English).is_ok());
    for (language, expected) in [
        (Language::English, "not enough space"),
        (Language::Korean, "공간"),
    ] {
        let reason = ensure_room(1 << 30, 1 << 20, language).unwrap_err();
        assert!(reason.contains(expected), "{reason}");
    }
    let french = Language::Pack(Box::leak(Box::new(
        serde_json::from_value::<LanguagePack>(serde_json::json!({"code":"fr","name":"French","entries":{
            "There is not enough space to back up the workspace before upgrading. Free {missing} MB and open the app again.":"FR {missing}"
        }}))
        .unwrap(),
    )));
    assert!(ensure_room(1, 0, french).unwrap_err().starts_with("FR "));
}
