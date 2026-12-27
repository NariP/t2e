use super::{error, organization, scope as thread_scope, Context, Effect, Result, Scope};
use crate::workspace::model::decisions::Opening;
use crate::{
    organizations::gh_accounts::valid_login,
    profile::ProfileRoot,
    workspace::{model::decisions, Options},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;

pub(crate) fn title(db: &Connection) -> &'static str {
    crate::language::Language::for_database(db).text("Connect GitHub", "GitHub 연결")
}
pub(crate) fn requested(text: &str) -> bool {
    let normalized = text
        .trim_end_matches(['.', '!', '?'])
        .to_ascii_lowercase()
        .replace(' ', "");
    matches!(
        normalized.as_str(),
        "깃허브연결해줘"
            | "github연결해줘"
            | "깃허브연결"
            | "github연결"
            | "connectgithub"
            | "깃허브연결해주세요"
            | "github연결해주세요"
    )
}

fn rows(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

pub(crate) fn status(root: &ProfileRoot, org: &str, repository: Option<&str>) -> Result<Value> {
    let dir = root
        .read("organizations")
        .map_err(error)?
        .unwrap_or_default();
    let git = &dir["git"];
    let binding = |path: Option<&str>| {
        rows(&git["bindings"]).find(|b| b["org"] == org && b["repository"].as_str() == path)
    };
    let account = binding(repository)
        .or_else(|| binding(None))
        .and_then(|b| rows(&git["profiles"]).find(|p| p["org"] == org && p["id"] == b["profile"]))
        .and_then(|p| {
            if let Some(login) = p["cliLogin"].as_str() {
                return Some(login);
            }
            let id = p["account"].as_str()?;
            let account = rows(&dir["accounts"]).find(|a| {
                a["id"] == id
                    && a["service"] == crate::organizations::github_cli::ORIGIN
                    && a["archived"] != true
                    && a["needsReconnect"] != true
                    && rows(&a["scope"]).any(|s| s == org)
            })?;
            account["identity"].as_str()?.strip_prefix('@')
        })
        .filter(|s| valid_login(s));
    Ok(json!({"connected":account.is_some(),"account":account}))
}

pub(crate) fn show(
    db: &Connection,
    thread: &str,
    root: &str,
    title: &str,
    options: &Options,
) -> Result<()> {
    crate::workspace::transitions::immediate(db, |tx| show_in_tx(tx, thread, root, title, options))
}
pub(crate) fn show_in_tx(
    db: &rusqlite::Transaction<'_>,
    thread: &str,
    root: &str,
    title: &str,
    options: &Options,
) -> Result<()> {
    let mut resume = options.clone();
    resume.attachments.clear();
    let id = format!("git-connect:{}", uuid::Uuid::new_v4());
    decisions::open(
        db,
        Opening::GitConnection,
        params![id, thread, root, title, json!(resume).to_string()],
    )?;
    Ok(())
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let action = args["action"].as_str().unwrap_or("connect");
    let allowed = args.as_object().is_some_and(|fields| {
        fields
            .keys()
            .all(|key| matches!(key.as_str(), "action" | "org"))
    });
    if !allowed {
        return Err("Only action and org are accepted.".into());
    }
    let global = scope.org.is_empty() && args.get("org").is_none();
    if !global {
        let org = organization(ctx.root, scope, args)?;
        if matches!(action, "status" | "connect") {
            let path = if scope.project {
                ctx.db
                    .query_row("SELECT path FROM spaces WHERE id=?", [&scope.space], |r| {
                        r.get::<_, Option<String>>(0)
                    })
                    .map_err(error)?
            } else {
                None
            };
            let mut current = status(&ProfileRoot(ctx.root.into()), &org, path.as_deref())?;
            if action == "status" {
                return Ok(current);
            }
            if current["connected"] == true {
                current["note"] = json!("GitHub is already connected for this organization; no card was shown. A failing git push or gh call is not fixed by connecting again: report the exact error and the folder it ran in.");
                return Ok(current);
            }
        }
    }
    if ctx.read_only {
        return Err(
            "This conversation is read-only. Choose an organization to check GitHub status.".into(),
        );
    }
    let language = crate::language::Language::for_database(ctx.db);
    let title = match action {
        "connect" | "status" => title(ctx.db),
        "bind" => language.text(
            "Assign an account per repository",
            "GitHub 저장소별 계정 지정",
        ),
        "unbind" => language.text(
            "Clear the account for this repository",
            "GitHub 저장소별 지정 해제",
        ),
        "disconnect" => language.text("Disconnect GitHub", "GitHub 연결 해제"),
        _ => return Err("Unknown GitHub connection action.".into()),
    };
    let run: String = ctx
        .db
        .query_row(
            "SELECT request FROM thread_run_settings WHERE thread_id=?",
            [ctx.thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?
        .unwrap_or_default();
    let root = decisions::root_request(ctx.db, ctx.thread, &run)?;
    show(ctx.db, ctx.thread, &root, title, ctx.options)?;
    (ctx.notify)(Effect::Routines);
    Ok(json!({"pending":true}))
}

pub(crate) fn answer(db: &Connection, thread: &str, input: &str) -> Result<String> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Choice {
        org: String,
        repository: Option<String>,
    }
    let choice: Choice =
        serde_json::from_str(input).map_err(|_| "Invalid GitHub connection choice.")?;
    let root = db
        .path()
        .and_then(|s| Path::new(s).parent())
        .ok_or("Profile unavailable.")?;
    let scope = thread_scope(db, thread)?;
    let org = organization(root, &scope, &json!({"org":choice.org}))?;
    let result = status(
        &ProfileRoot(root.into()),
        &org,
        choice.repository.as_deref(),
    )?;
    Ok(result.to_string())
}

pub(crate) fn transcript<'a>(
    db: &Connection,
    turn: &crate::workspace::model::Turn,
    text: &'a str,
) -> Result<std::borrow::Cow<'a, str>> {
    if !text.starts_with('{') {
        return Ok(text.into());
    }
    let verified:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM thread_decisions WHERE resume=? AND thread_id=? AND kind='gitConnection' AND answer=?)",params![turn.request,turn.id,text],|r|r.get(0)).map_err(error)?;
    if !verified {
        return Ok(text.into());
    }
    let result: Value = serde_json::from_str(text).map_err(error)?;
    let language = crate::language::Language::for_database(db);
    Ok(match result["account"].as_str() {
        Some(login) => format!("{} · @{login}", language.text("Connected", "연결됨")).into(),
        None => language
            .text("GitHub disconnected", "GitHub 연결 해제됨")
            .into(),
    })
}

#[cfg(test)]
#[path = "github_connection_tests.rs"]
mod tests;

#[test]
fn remaining_copy_github_card() {
    use crate::language::{pretend_system_language, Language};
    for (lang, expected) in [
        (Language::English, "Connect GitHub"),
        (Language::Korean, "GitHub 연결"),
    ] {
        pretend_system_language(lang);
        let temp = tests::setup();
        let db = crate::workspace::model::database(temp.path()).unwrap();
        let opts =
            serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
        show(&db, "one", "id", title(&db), &opts).unwrap();
        let card = decisions::pending(&db, None, Some("one")).unwrap();
        assert_eq!(card[0]["prompt"], expected);
    }
}
