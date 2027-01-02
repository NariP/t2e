use super::{Draft, Env, Kind, Origin, Result};
use crate::{language::Language, profile::ProfileRoot};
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

pub(crate) fn review(root: &Path, origin: &Origin, args: &Value) -> Result<(String, Value)> {
    let org = organization(root, origin, args)?;
    let profile = ProfileRoot(root.to_path_buf());
    let mut input = args.clone();
    let fields = input
        .as_object_mut()
        .ok_or("Give the generation request as an object.")?;
    fields.remove("organization");
    fields.remove("thread");
    fields.insert("org".into(), json!(org));
    fields.insert("sessionId".into(), json!(origin.thread));
    fields.entry("references").or_insert_with(|| json!([]));
    fields
        .entry("schedule")
        .or_insert_with(|| json!(crate::clock::moment().timestamp()));
    let engines = crate::storage::creative::engines(&profile, &org)?;
    let engine = engines
        .iter()
        .find(|e| Some(&e["connector"]) == fields.get("connector"))
        .ok_or("Choose a generation connector available to this organization.")?;
    let make = engine["makes"]
        .as_array()
        .and_then(|makes| {
            makes
                .iter()
                .find(|m| Some(&m["kind"]) == fields.get("kind"))
        })
        .ok_or("Choose a kind this generation connector makes.")?;
    let first = |options: &Value| options[0].as_str().unwrap_or("").to_owned();
    for (name, value) in [
        ("revision", engine["revision"].clone()),
        ("account", json!(engine["account"].as_str().unwrap_or(""))),
        ("model", json!(first(&make["models"]))),
        ("ratio", json!("1:1")),
        (
            "duration",
            json!(make["duration"]["min"].as_i64().unwrap_or(0)),
        ),
        ("resolution", json!(first(&make["resolutions"]))),
    ] {
        fields.entry(name).or_insert(value);
    }
    let review = crate::storage::creative::draft(&profile, input)?;
    Ok((org, review))
}

fn options(request: &Value, language: Language) -> String {
    let seconds = request["duration"]
        .as_i64()
        .filter(|n| request["kind"] == "video" && *n > 0)
        .map(|n| language.fill("{n}s", "{n}초", &[("n", &n)]));
    let resolution = request["resolution"]
        .as_str()
        .filter(|r| request["kind"] == "video" && !r.is_empty());
    [request["ratio"].as_str(), seconds.as_deref(), resolution]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" · ")
}

fn prepare(root: &Path, _: &Connection, origin: &Origin, args: &Value) -> Result<Draft> {
    let (org, review) = review(root, origin, args)?;
    Ok(card(&org, &review, Language::read(root)))
}

fn card(org: &str, review: &Value, language: Language) -> Draft {
    let request = &review["input"];
    let text = |key: &str| request[key].as_str().unwrap_or("").to_owned();
    let prompt: String = text("prompt").chars().take(300).collect();
    let service = review["service"].as_str().unwrap_or("");
    let mut rows = vec![
        (
            language.text("Service", "서비스").to_owned(),
            service.to_owned(),
        ),
        (language.text("Type", "종류").to_owned(), text("kind")),
        (language.text("Model", "모델").to_owned(), text("model")),
        (language.text("Description", "설명").to_owned(), prompt),
        (
            language.text("Options", "옵션").to_owned(),
            options(request, language),
        ),
    ];
    let references = request["references"].as_array().map_or(0, Vec::len);
    if references > 0 {
        rows.push((
            language.text("Reference files", "참고 파일").to_owned(),
            language.fill(
                "{references}",
                "{references}개",
                &[("references", &references)],
            ),
        ));
    }
    Draft {
        title: language.fill(
            "Generate with ‘{service}’",
            "‘{service}’로 생성",
            &[("service", &service)],
        ),
        summary: None,
        rows,
        warnings: if review["asksFirst"] == false {
            vec![]
        } else {
            vec![language
                .text(
                    "This may be a paid generation. Once you confirm, it joins the generation queue and the request goes to the provider.",
                    "유료 생성일 수 있어요. 확정하면 생성 대기열에 들어가 공급자에게 요청을 보내요.",
                )
                .to_owned()]
        },
        confirm: language.text("Generate", "생성").to_owned(),
        danger: false,
        payload: json!({"org": org, "job": review["id"],"key":review["key"]}),
    }
}

fn check(env: &Env, _: &Connection, _: &Origin, payload: &Value) -> Result<()> {
    let profile = ProfileRoot(env.root.to_path_buf());
    crate::storage::creative::check_draft(
        &profile,
        payload["org"].as_str().unwrap_or(""),
        payload["job"].as_str().unwrap_or(""),
    )
}
fn commit(env: &Env, _: &mut Connection, payload: &Value) -> Result<(String, Value)> {
    let profile = ProfileRoot(env.root.to_path_buf());
    let org = payload["org"].as_str().unwrap_or("");
    let job = payload["job"].as_str().unwrap_or("");
    crate::storage::creative::enqueue(&profile, org, job)?;
    let language = Language::read(env.root);
    Ok((
        language
            .text(
                "The generation request is in the queue. You'll be told in this chat when it's done.",
                "생성 요청을 대기열에 넣었어요. 끝나면 이 대화에 알려 드려요.",
            )
            .into(),
        json!({"job": job}),
    ))
}

#[cfg(test)]
#[path = "generate_tests.rs"]
mod tests;
