use super::phone_reason;
use crate::language::{Language, LanguagePack};

#[test]
fn c11_plain_reasons_in_the_display_language_reach_the_phone_but_paths_keys_and_technical_ones_do_not(
) {
    let japanese = Language::Pack(Box::leak(Box::new(
        serde_json::from_value::<LanguagePack>(
            serde_json::json!({"code":"ja","name":"Japanese","entries":{"Failed.":"失敗しました。"}}),
        )
        .unwrap(),
    )));
    for (language, shown, hidden) in [
        (
            Language::Korean,
            "커밋 안 한 변경이 있어서 되돌리지 않았어요.",
            vec![
                "파일을 열지 못했어요: /Users/example/a.txt",
                "private /tmp/example token-123",
                "키 sk-abcdef1234567890을 확인해 주세요.",
                "열지 못했어요: ~/secret",
            ],
        ),
        (
            Language::English,
            "This chat can't be found.",
            vec![
                "커밋 안 한 변경이 있어서 되돌리지 않았어요.",
                "Couldn't open /Users/example/a.txt.",
                "no such table: threads",
                "Invalid value for field_name.",
                "Failed {code: 3}.",
                "Check sk-abcdef1234567890 again.",
            ],
        ),
        (
            japanese,
            "失敗しました。",
            vec![
                "失敗 /private/file。",
                "失敗 abcdefghijklmnop。",
                "SQLITE_ERROR: 失敗。",
            ],
        ),
    ] {
        assert_eq!(phone_reason(shown, language), Some(shown));
        for error in hidden {
            assert_eq!(phone_reason(error, language), None, "{error}");
        }
    }
}
