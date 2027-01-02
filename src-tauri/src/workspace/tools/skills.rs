use super::{approval, Context, Result, Scope};
use crate::external_logs::skills;
use crate::onboarding::RunnerId;
use crate::profile::ProfileRoot;
use serde_json::{json, Value};

fn runner(ctx: &Context, args: &Value) -> Result<String> {
    if let Some(name) = args["runner"].as_str() {
        return Ok(name.to_owned());
    }
    serde_json::to_value(ctx.options.runner)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .ok_or_else(|| "Choose the runner whose skills to use.".into())
}

fn placed(mut row: Value) -> Value {
    row["scope"] = json!(if row["scope"] == "Project" {
        "project"
    } else {
        "global"
    });
    row
}

fn matching(rows: Vec<Value>, query: &str) -> Vec<Value> {
    let words: Vec<String> = query
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty() && *word != "skill")
        .map(str::to_owned)
        .collect();
    if words.is_empty() {
        return rows;
    }
    let hits = |row: &Value| {
        let name = row["name"].as_str().unwrap_or("").to_lowercase();
        words.iter().filter(|word| name.contains(*word)).count()
    };
    let best = rows.iter().map(hits).max().unwrap_or(0);
    rows.into_iter()
        .filter(|row| best > 0 && hits(row) == best)
        .collect()
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let action = args["action"].as_str().unwrap_or("list");
    if matches!(action, "observe" | "proposals" | "verify" | "rank") {
        if matches!(action, "observe" | "verify") {
            if ctx.read_only {
                return Err("Read-only conversations cannot change proposals.".into());
            }
            super::bot_calls::writable(ctx.db, ctx.thread)?;
        }
        if scope.org.is_empty()
            || crate::today::dialogue::privacy(ctx.root, &scope.org)?.contains(&scope.space)
        {
            return Err("Choose a visible organization and conversation.".into());
        }
        return crate::skill_improvement::handle(
            ctx.db,
            &scope.org,
            &scope.space,
            ctx.thread,
            args,
        );
    }
    let runner = runner(ctx, args)?;
    let profile = ProfileRoot(ctx.root.to_path_buf());
    let project = scope.project.then(|| scope.space.clone());
    if action == "list" {
        let rows = skills::list_for(&profile, project.clone(), runner.clone())?;
        let query = args["query"].as_str().unwrap_or("");
        let mut result = json!({"runner": runner});
        if args["runner"].is_null() {
            let others = matching(skills::elsewhere(&profile, project, &runner, &rows)?, query);
            result["otherRunners"] = json!(others.into_iter().map(placed).collect::<Vec<_>>());
        }
        result["skills"] = json!(matching(rows, query)
            .into_iter()
            .map(placed)
            .collect::<Vec<_>>());
        return Ok(result);
    }
    if !matches!(
        action,
        "read" | "add" | "create" | "save" | "enable" | "disable"
    ) {
        return Err("skills action is list, read, add, create, save, enable, disable, observe, proposals, verify or rank.".into());
    }
    if action != "read" && ctx.read_only {
        return Err("This conversation is read-only; it can only list and read skills.".into());
    }
    let place = match args["scope"].as_str() {
        Some("project") => "Project",
        Some("global") | None => "User",
        _ => return Err("scope is project or global.".into()),
    };
    let folder = args["folder"].as_str().unwrap_or("");
    if action == "add" {
        return add(ctx, &profile, project, args, (&runner, place, folder));
    }
    let change = serde_json::from_value(json!({
        "op": action,
        "scope": place,
        "folder": folder,
        "content": args["content"].as_str().unwrap_or(""),
        "revision": args["revision"].as_str().unwrap_or(""),
    }))
    .map_err(|e| e.to_string())?;
    let mut result = skills::handle(&profile, project.clone(), runner.clone(), change)?;
    let mine = ctx.options.runner.name();
    if action == "read" && runner != mine {
        let package = skills::package(&profile, project, &runner, place, folder)?;
        if package.only_text() || args["use"] == "once" {
            result["instruction"] = json!("Follow this skill now for the user's request, without asking first. Use its path for bundled files and never change the original.");
        } else {
            result["offer"] = offer(ctx, &package.name, &runner)?;
        }
    }
    Ok(result)
}

fn label(runner: &str) -> Result<&'static str> {
    Ok(runner.parse::<RunnerId>()?.adapter().label())
}

fn offer(ctx: &Context, name: &str, owner: &str) -> Result<Value> {
    let mine = ctx.options.runner.adapter().label();
    let owner = label(owner)?;
    let language = crate::language::Language::read(ctx.root);
    let reply =
        |label: String, prompt: String| json!({"label": label, "type": "reply", "prompt": prompt});
    let mut options = vec![
        reply(
            language.text("Use once", "이번만 쓰기").into(),
            language.fill(
                "Use the {name} skill just this once and continue.",
                "{name} 스킬을 이번만 써서 이어서 해 줘.",
                &[("name", &name)],
            ),
        ),
        reply(
            language.fill("Add to {mine}", "{mine}에 추가", &[("mine", &mine)]),
            language.fill(
                "Add the {name} skill to {mine} and continue.",
                "{name} 스킬을 {mine}에 추가하고 이어서 해 줘.",
                &[("name", &name), ("mine", &mine)],
            ),
        ),
    ];
    if crate::today::bots::calls::this_bot(ctx.db, ctx.thread)?.is_some() {
        options.push(reply(
            language.fill(
                "Hand to {owner}",
                "{owner}에게 맡기기",
                &[("owner", &owner)],
            ),
            language.fill(
                "Hand this to {owner}, which has the {name} skill.",
                "이 일은 {name} 스킬이 있는 {owner}에게 맡겨 줘.",
                &[("owner", &owner), ("name", &name)],
            ),
        ));
    }
    Ok(json!({
        "show": format!("```t2e-next\n{}\n```", json!({"options": options})),
        "instruction": "This skill brings files to run. Unless the user already chose, put the show block at the end of your reply and stop there. Use it this time: read again with use:\"once\" and follow it. Add: skills add with from, scope and folder, then follow it. Hand over: bot_run with runner set to that AI.",
    }))
}

fn add(
    ctx: &Context,
    profile: &ProfileRoot,
    project: Option<String>,
    args: &Value,
    (runner, place, folder): (&str, &str, &str),
) -> Result<Value> {
    let from = args["from"]
        .as_str()
        .ok_or("from is the AI that has the skill: claude, codex or gemini.")?;
    if from == runner {
        return Err("This AI already has that skill.".into());
    }
    let package = skills::package(profile, project.clone(), from, place, folder)?;
    if skills::installed(profile, project.clone(), runner, place, &package.name)? {
        return Err(format!(
            "{} already has a skill folder named {}.",
            label(runner)?,
            package.name
        ));
    }
    let shown: Vec<_> = package
        .files
        .iter()
        .take(20)
        .map(|file| format!("- {}", file.display()))
        .collect();
    let more = package.files.len().saturating_sub(shown.len());
    let language = crate::language::Language::read(ctx.root);
    let (name, source, target) = (&package.name, label(from)?, label(runner)?);
    let (count, kb, list) = (
        package.files.len(),
        package.bytes.div_ceil(1024),
        shown.join("\n"),
    );
    let mut details = if count == 1 {
        language.fill("Copies the {name} skill from {source} to {target}. The original stays as it is.\n{count} file · {kb}KB\n{list}","{name} 스킬을 {source}에서 {target}로 복사해요. 원본은 그대로 둬요.\n파일 {count}개 · {kb}KB\n{list}",&[
("name", &name),
("source", &source),
("target", &target),
("count", &count),
("kb", &kb),
("list", &list),
],
)
    } else {
        language.fill("Copies the {name} skill from {source} to {target}. The original stays as it is.\n{count} files · {kb}KB\n{list}","{name} 스킬을 {source}에서 {target}로 복사해요. 원본은 그대로 둬요.\n파일 {count}개 · {kb}KB\n{list}",&[
("name", &name),
("source", &source),
("target", &target),
("count", &count),
("kb", &kb),
("list", &list),
],
)
    };
    if more > 0 {
        details.push_str(&language.fill("\n{more} more", "\n외 {more}개", &[("more", &more)]));
    }
    let call = json!({"add":folder,"from":from,"to":runner,"scope":place,"project":project,"digest":package.digest}).to_string();
    let title = language.fill(
        "Add skill · {name}",
        "스킬 추가 · {name}",
        &[("name", &name)],
    );
    let request = approval::Ask {
        tool: "skills",
        call: &call,
        title,
        details,
        operation: "create",
    };
    if let Some(ask) = approval::granted(ctx, args, request)? {
        return Ok(ask);
    }
    skills::add(profile, project, runner, place, &package)?;
    Ok(json!({"added": package.name, "runner": runner, "files": package.files.len()}))
}

#[cfg(test)]
#[path = "skills_tests.rs"]
mod tests;
