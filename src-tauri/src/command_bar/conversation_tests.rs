use super::decision_from;
use serde_json::json;

#[test]
fn approval_card_preserves_structured_questions() {
    let questions = json!([{"question":"Run it?","options":[{"label":"Yes"},{"label":"No"}]}]);
    let card = decision_from(&json!({
        "id": "question",
        "kind": "question",
        "prompt": "Choose",
        "state": "pending",
        "choices": [],
        "questions": questions,
    }))
    .unwrap();
    assert_eq!(json!(card.questions), questions);
}

#[test]
fn approval_card_includes_action_targets_and_details() {
    let card = decision_from(&json!({
        "id": "permission",
        "kind": "approval",
        "prompt": "Send message",
        "state": "pending",
        "choices": ["approve", "deny"],
        "options": { "presentation": {
            "targets": [{"label":"Channel","value":"fixture"}],
            "blocks": [{"label":"Message","body":"full message"}],
            "steps": [{"summary":"Deliver","target":"test","caution":"External"}]
        }}
    }))
    .unwrap();
    assert_eq!(
        card.prompt,
        "Send message\nChannel: fixture\nMessage: full message\nDeliver: test\nExternal"
    );
}
