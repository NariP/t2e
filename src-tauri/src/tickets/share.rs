use super::{error, Draft, Env, Kind, Origin, Result, AGAIN};
use crate::profile::ProfileRoot;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::path::Path;

pub(super) const SHARE: Kind = Kind {
    name: "artifact.share",
    prepare,
    check,
    commit,
};

fn here(origin: &Origin) -> Value {
    json!({"org": origin.org, "projectId": origin.project.then(|| origin.space.clone())})
}

fn kind_label(kind: &str) -> &'static str {
    match kind {
        "workflow" => "워크플로",
        "script" => "스크립트",
        "connector" => "커넥터",
        _ => "제작물",
    }
}

fn organizations(root: &Path) -> Result<Vec<(String, String)>> {
    let settings = ProfileRoot(root.to_path_buf())
        .read("organizations")
        .map_err(error)?
        .unwrap_or_else(|| json!({}));
    Ok(settings["organizations"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|o| {
            let id = o["id"].as_str()?.to_owned();
            let name = o["name"].as_str().unwrap_or(&id).to_owned();
            Some((id, name))
        })
        .collect())
}

fn project(db: &Connection, org: &str, wanted: &str) -> Result<(String, String)> {
    let mut found: Vec<(String, String)> = db
        .prepare("SELECT id,name FROM spaces WHERE kind='project' AND org=?1 AND connected=1 AND (id=?2 OR name=?2)")
        .and_then(|mut s| {
            s.query_map(params![org, wanted], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect()
        })
        .map_err(error)?;
    match found.len() {
        1 => Ok(found.remove(0)),
        0 => Err(format!(
            "No connected project “{wanted}” in that organization."
        )),
        _ => Err(format!(
            "Several projects are named “{wanted}”; give the project id instead."
        )),
    }
}

fn prepare(root: &Path, db: &Connection, origin: &Origin, args: &Value) -> Result<Draft> {
    crate::today::dialogue::privacy(root, &origin.org)?;
    let id = args["artifactId"]
        .as_str()
        .ok_or("Name the artifactId to share.")?;
    let item = crate::artifacts::handle(root, json!({"op":"get","id":id,"context":here(origin)}))
        .map_err(|_| "That original is not available in this conversation.".to_owned())?;
    let manifest = &item["bundle"]["manifest"];
    let kind = manifest["kind"].as_str().unwrap_or("");
    if kind == "addon" {
        return Err("Add-ons are already available to every organization.".into());
    }
    if item["owner"] != origin.org.as_str() {
        return Err("Only the organization that owns this original can share it.".into());
    }
    let orgs = organizations(root)?;
    let targets = args["targets"]
        .as_array()
        .filter(|t| !t.is_empty() && t.len() <= 20)
        .ok_or("Give 1–20 targets as [{org, projectId?}].")?;
    let mut grants: Vec<Value> = item["grants"].as_array().cloned().unwrap_or_default();
    let mut rows = vec![
        (
            "항목".to_owned(),
            manifest["name"].as_str().unwrap_or("").to_owned(),
        ),
        ("종류".to_owned(), kind_label(kind).to_owned()),
    ];
    let mut added = 0;
    for target in targets {
        let org = target["org"].as_str().unwrap_or("").trim();
        crate::today::dialogue::privacy(root, org)?;
        let (_, org_name) = orgs
            .iter()
            .find(|(o, _)| o == org)
            .ok_or_else(|| format!("Unknown organization “{org}”."))?;
        let (grant, place) = match target
            .get("projectId")
            .or_else(|| target.get("project"))
            .and_then(Value::as_str)
            .filter(|p| !p.trim().is_empty())
        {
            Some(wanted) => {
                let (pid, pname) = project(db, org, wanted.trim())?;
                (
                    json!({"org": org, "projectId": pid}),
                    format!("{org_name} · {pname}"),
                )
            }
            None => (
                json!({"org": org, "projectId": null}),
                format!("{org_name} 전체"),
            ),
        };
        if grants.contains(&grant) {
            continue;
        }
        grants.push(grant);
        rows.push(("공유 대상".to_owned(), place));
        added += 1;
    }
    if added == 0 {
        return Err("It is already shared with every target given.".into());
    }
    Ok(Draft {
        title: format!("‘{}’ 공유", manifest["name"].as_str().unwrap_or("")),
        summary: Some(
            "공유 대상은 같은 원본을 그대로 쓰고 고칠 수 있어요. 복사본은 만들지 않아요.".into(),
        ),
        rows,
        warnings: vec![],
        confirm: "공유".into(),
        danger: false,
        payload: json!({
            "id": id,
            "name": manifest["name"],
            "revision": item["revision"],
            "context": here(origin),
            "grants": grants,
            "added": added,
        }),
    })
}

fn check(env: &Env, _: &Connection, _: &Origin, payload: &Value) -> Result<()> {
    let item = crate::artifacts::handle(
        env.root,
        json!({"op":"get","id":payload["id"],"context":payload["context"]}),
    )
    .map_err(|_| format!("공유할 원본을 찾을 수 없어요. {AGAIN}"))?;
    if item["revision"] != payload["revision"] {
        return Err(format!("그사이 원본이 바뀌었어요. {AGAIN}"));
    }
    Ok(())
}

fn commit(env: &Env, _: &mut Connection, payload: &Value) -> Result<(String, Value)> {
    let shared = crate::artifacts::handle(
        env.root,
        json!({"op":"share","id":payload["id"],"revision":payload["revision"],"grants":payload["grants"],"context":payload["context"]}),
    )?;
    Ok((
        format!(
            "‘{}’을(를) {}곳에 더 공유했어요.",
            payload["name"].as_str().unwrap_or(""),
            payload["added"]
        ),
        json!({"artifactId": payload["id"], "grants": shared["grants"], "revision": shared["revision"]}),
    ))
}

#[cfg(test)]
#[path = "share_tests.rs"]
mod tests;
