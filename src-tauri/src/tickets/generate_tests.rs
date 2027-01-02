use super::card;
use crate::language::Language;
use serde_json::json;

#[test]
fn the_generation_card_follows_the_display_language() {
    let review = json!({
        "service": "Sample Studio",
        "id": "job",
        "key": null,
        "input": {
            "kind": "video",
            "model": "fast",
            "prompt": "River at dawn",
            "ratio": "16:9",
            "duration": 6,
            "resolution": "720p",
            "references": ["a.png", "b.png"],
        },
    });
    let shown = |language| {
        let draft = card("personal", &review, language);
        (draft.title, draft.rows, draft.warnings, draft.confirm)
    };
    let pairs = |rows: &[(&str, &str)]| {
        rows.iter()
            .map(|(label, value)| ((*label).to_owned(), (*value).to_owned()))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        shown(Language::English),
        (
            "Generate with ‘Sample Studio’".to_owned(),
            pairs(&[
                ("Service", "Sample Studio"),
                ("Type", "video"),
                ("Model", "fast"),
                ("Description", "River at dawn"),
                ("Options", "16:9 · 6s · 720p"),
                ("Reference files", "2"),
            ]),
            vec!["This may be a paid generation. Once you confirm, it joins the generation queue and the request goes to the provider.".to_owned()],
            "Generate".to_owned(),
        )
    );
    assert_eq!(
        shown(Language::Korean),
        (
            "‘Sample Studio’로 생성".to_owned(),
            pairs(&[
                ("서비스", "Sample Studio"),
                ("종류", "video"),
                ("모델", "fast"),
                ("설명", "River at dawn"),
                ("옵션", "16:9 · 6초 · 720p"),
                ("참고 파일", "2개"),
            ]),
            vec![
                "유료 생성일 수 있어요. 확정하면 생성 대기열에 들어가 공급자에게 요청을 보내요."
                    .to_owned()
            ],
            "생성".to_owned(),
        )
    );
}
