use super::*;
use crate::language::Language;
fn normalize(value: &Value, language: Language) -> Result<Value> {
    let catalog: Vec<Value> = serde_json::from_str(include_str!(
        "../../../desktop-ui/src/lib/feedback-catalog.json"
    ))
    .unwrap();
    let keys = value["keys"]
        .as_array()
        .ok_or_else(|| language.text("Check the list of reactions.", "반응 목록을 확인하세요."))?;
    if keys.len() > catalog.len() || keys.iter().any(|k| !catalog.iter().any(|r| r["key"] == *k)) {
        return Err(language
            .text(
                "That reaction isn't supported.",
                "지원하지 않는 반응이에요.",
            )
            .into());
    }
    let note = value["note"]
        .as_str()
        .filter(|s| s.chars().count() <= 2000)
        .ok_or_else(|| {
            language.text(
                "Keep the correction note to 2,000 characters or fewer.",
                "수정 의견은 2,000자 이내로 남겨 주세요.",
            )
        })?
        .trim();
    let picked = catalog
        .iter()
        .filter(|r| keys.contains(&r["key"]))
        .collect::<Vec<_>>();
    Ok(
        json!({"keys":picked.iter().map(|r|&r["key"]).collect::<Vec<_>>(),"note":note,"score":if picked.iter().any(|r|r["good"]==false){-1}else if picked.is_empty(){0}else{1}}),
    )
}

pub(crate) fn update(
    db: &mut Connection,
    sid: &str,
    mid: Option<&str>,
    value: Option<&Value>,
    expected: Option<&Value>,
) -> Result<Value> {
    let language = Language::for_database(db);
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    if let Some(input) = value {
        let id: i64 = mid
            .ok_or_else(|| {
                language.text("Choose a reply to rate.", "평가할 답변을 선택해 주세요.")
            })?
            .parse()
            .map_err(err)?;
        let excerpt:String=tx.query_row("SELECT substr(body,1,1000) FROM messages WHERE id=? AND thread_id=? AND role='assistant'",params![id,sid],|r|r.get(0)).optional().map_err(err)?.ok_or_else(||language.text("Only saved replies can be rated.","저장된 답변만 평가할 수 있어요."))?;
        let input = normalize(input, language)?;
        let prior: Option<String> = tx
            .query_row(
                "SELECT body FROM renderer_feedback WHERE message_id=?",
                [id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        if prior
            .as_deref()
            .map(serde_json::from_str::<Value>)
            .transpose()
            .map_err(err)?
            .as_ref()
            != expected
        {
            return Err(language
                .text(
                    "The rating changed in another window. Open it again.",
                    "다른 창에서 평가가 바뀌었어요. 다시 열어 주세요.",
                )
                .into());
        }
        if input["keys"].as_array().is_some_and(Vec::is_empty) && input["note"] == "" {
            tx.execute("DELETE FROM renderer_feedback WHERE message_id=?", [id])
                .map_err(err)?;
        } else {
            let mut row = input.clone();
            row["messageId"] = json!(id.to_string());
            row["excerpt"] = json!(excerpt);
            tx.execute("INSERT INTO renderer_feedback(message_id,body) VALUES(?,?) ON CONFLICT(message_id) DO UPDATE SET body=excluded.body",params![id,row.to_string()]).map_err(err)?;
        }
        let rating = match input["score"].as_i64() {
            Some(1) => "up",
            Some(-1) => "down",
            _ => "",
        };
        tx.execute("UPDATE messages SET rating=?1, feedback=?2,edit_version=(SELECT coalesce(max(edit_version),0)+1 FROM messages WHERE thread_id=?3) WHERE id=?4",params![rating,input["note"].as_str(),sid,id]).map_err(err)?;
    }
    let data: String=tx.query_row("SELECT json_group_array(json(f.body)) FROM renderer_feedback f JOIN messages m ON f.message_id=m.id WHERE m.thread_id=? ORDER BY m.id",[sid],|r|r.get(0)).map_err(err)?;
    tx.commit().map_err(err)?;
    serde_json::from_str(&data).map_err(err)
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MessageFeedback {
    message_id: String,
    excerpt: String,
    keys: Vec<String>,
    note: String,
    score: i64,
}

#[tauri::command(async)]
pub fn message_feedback(
    root: State<ProfileRoot>,
    session_id: String,
    message_id: Option<String>,
    value: Option<Value>,
    expected: Option<Value>,
) -> Result<Vec<MessageFeedback>> {
    let values = update(
        &mut database(&root.0)?,
        &session_id,
        message_id.as_deref(),
        value.as_ref(),
        expected.as_ref(),
    )?;
    serde_json::from_value(values).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rating_errors_follow_the_display_language() {
        let refusals = |language: &str| {
            let (profile, mut db) = crate::test_support::profile_database();
            crate::profile::ProfileRoot(profile.path().to_owned())
                .write("onboarding", &json!({ "language": language }))
                .unwrap();
            [
                update(&mut db, "s", None, Some(&json!({})), None).unwrap_err(),
                normalize(&json!({"keys":["nope"]}), Language::for_database(&db)).unwrap_err(),
            ]
        };
        assert_eq!(
            refusals("en"),
            ["Choose a reply to rate.", "That reaction isn't supported."]
        );
        assert_eq!(
            refusals("ko"),
            ["평가할 답변을 선택해 주세요.", "지원하지 않는 반응이에요."]
        );
    }
}
