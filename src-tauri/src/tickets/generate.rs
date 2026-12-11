use super::{Draft, Env, Kind, Origin, Result, AGAIN};
use crate::profile::ProfileRoot;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::path::Path;

pub(super) const GENERATE: Kind = Kind {
    name: "creative.generate",
    prepare,
    check,
    commit,
};

fn organization(root: &Path, origin: &Origin, args: &Value) -> Result<String> {
    let requested = args["org"]
        .as_str()
        .map(str::trim)
        .filter(|o| !o.is_empty());
    if !origin.org.is_empty() {
        if let Some(req) = requested {
            if req != origin.org {
                return Err("This conversation is scoped to its own organization.".into());
            }
        }
        crate::today::dialogue::privacy(root, &origin.org)?;
        return Ok(origin.org.clone());
    }
    let org = requested.ok_or("Choose the account tag (org) for this generation.")?;
    crate::workspace::tools::validate_org(root, org)?;
    Ok(org.to_owned())
}

fn prepare(root: &Path, _: &Connection, origin: &Origin, args: &Value) -> Result<Draft> {
    let org = organization(root, origin, args)?;
    let profile = ProfileRoot(root.to_path_buf());
    let mut input = args.clone();
    let fields = input
        .as_object_mut()
        .ok_or("Give the generation request as an object.")?;
    fields.remove("org");
    fields.insert("organization".into(), json!(org));
    fields.insert("thread".into(), json!(origin.thread));
    fields.entry("references").or_insert_with(|| json!([]));
    fields
        .entry("schedule")
        .or_insert_with(|| json!(chrono::Utc::now().timestamp()));
    if !fields.contains_key("revision") {
        let connector = crate::artifacts::handle(
            root,
            json!({"op":"get","id":fields.get("connector").cloned().unwrap_or(Value::Null),"context":{"organization":org}}),
        )
        .map_err(|_| "Choose a generation connector available to this organization.".to_owned())?;
        fields.insert("revision".into(), connector["revision"].clone());
    }
    let review = crate::storage::creative::draft(&profile, input)?;
    let request = &review["input"];
    let text = |key: &str| request[key].as_str().unwrap_or("").to_owned();
    let prompt: String = text("prompt").chars().take(300).collect();
    let mut rows = vec![
        (
            "서비스".to_owned(),
            review["service"].as_str().unwrap_or("").to_owned(),
        ),
        ("종류".to_owned(), text("kind")),
        ("모델".to_owned(), text("model")),
        ("설명".to_owned(), prompt),
        (
            "옵션".to_owned(),
            format!(
                "{} · {}초 · {}",
                text("ratio"),
                request["duration"],
                text("resolution")
            ),
        ),
    ];
    let references = request["references"].as_array().map_or(0, Vec::len);
    if references > 0 {
        rows.push(("참고 파일".to_owned(), format!("{references}개")));
    }
    Ok(Draft {
        title: format!("‘{}’로 생성", review["service"].as_str().unwrap_or("")),
        summary: None,
        rows,
        warnings: vec![
            "유료 생성일 수 있어요. 확정하면 생성 대기열에 들어가 공급자에게 요청을 보내요.".into(),
        ],
        confirm: "생성".into(),
        danger: false,
        payload: json!({"org": org, "job": review["id"]}),
    })
}

fn check(env: &Env, _: &Connection, _: &Origin, payload: &Value) -> Result<()> {
    let profile = ProfileRoot(env.root.to_path_buf());
    let pending = crate::storage::creative::pending(
        &profile,
        payload["org"].as_str().unwrap_or(""),
        payload["job"].as_str().unwrap_or(""),
    )?;
    if pending {
        Ok(())
    } else {
        Err(format!(
            "이 생성 요청은 더 이상 대기 중이 아니에요. {AGAIN}"
        ))
    }
}

fn commit(env: &Env, _: &mut Connection, payload: &Value) -> Result<(String, Value)> {
    let profile = ProfileRoot(env.root.to_path_buf());
    let org = payload["org"].as_str().unwrap_or("");
    let job = payload["job"].as_str().unwrap_or("");
    crate::storage::creative::enqueue(&profile, org, job)?;
    Ok((
        "생성 요청을 대기열에 넣었어요. 끝나면 이 대화에 알려 드려요.".into(),
        json!({"job": job}),
    ))
}
