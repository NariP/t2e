use serde::{Deserialize, Serialize};

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SavedId<T> {
    pub id: T,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DecisionState {
    state: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RelayDestination {
    target: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PreparedCardTask {
    id: String,
    request: String,
    prompt: String,
    state: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResumedTask {
    session_id: String,
    started: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub followup_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pending_ahead: Option<i64>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedEntry {
    id: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    source_ref: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(untagged)]
pub enum MutationResponse {
    Empty,
    Row(SavedId<i64>),
    Named(SavedId<String>),
    Decision(DecisionState),
    Relay(RelayDestination),
    CardTask(PreparedCardTask),
    Resumed(ResumedTask),
    Journal(SavedEntry),
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn workspace_mutate_keeps_null_numeric_and_named_id_responses() {
        let (_profile, mut db) = crate::test_support::profile_database();
        let mut apply = |value| {
            serde_json::to_value(
                crate::workspace::model::mutate_data(
                    &mut db,
                    serde_json::from_value(value).unwrap(),
                )
                .unwrap(),
            )
            .unwrap()
        };
        let thread = apply(json!({"kind":"newThread","space":"today","title":"Fixture thread"}));
        assert_eq!(thread.as_object().unwrap().len(), 1);
        assert!(thread["id"].is_string());
        assert_eq!(
            apply(json!({"kind":"draft","id":thread["id"],"text":"Fixture draft"})),
            Value::Null
        );
        let note = apply(
            json!({"kind":"saveEntry","entry":{"kind":"memo","org":"personal","day":"2026-01-01","tag":"","title":"Fixture note","body":"Fixture body"}}),
        );
        assert_eq!(note.as_object().unwrap().len(), 1);
        assert!(note["id"].is_i64());
        assert_eq!(
            serde_json::to_value(MutationResponse::Decision(DecisionState {
                state: "answered".into()
            }))
            .unwrap(),
            json!({"state":"answered"})
        );
    }
}
