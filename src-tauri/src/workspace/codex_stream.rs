use crate::{runner_rpc::Client, usage::context::Meter};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
#[cfg(test)]
#[path = "codex_stream_tests.rs"]
mod tests;
#[derive(Debug)]
pub enum Error {
    BeforeTurn(String),
    Turn(String),
}
pub struct Reply {
    pub text: String,
    pub meter: Meter,
    pub receipt: String,
}
fn isolated_configs(config: &Path, cwd: &Path) -> bool {
    let absent = |p: &Path| {
        std::fs::symlink_metadata(p).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
    };
    config.is_absolute()
        && cwd.is_absolute()
        && absent(&config.join("config.toml"))
        && absent(&config.join("hooks.json"))
        && cwd
            .ancestors()
            .all(|p| absent(&p.join(".codex/config.toml")) && absent(&p.join(".codex/hooks.json")))
}
pub(super) fn try_private(
    root: &Path,
    executable: &Path,
    ctx: &super::RunContext,
    options: &super::Options,
    thread: &str,
    emit: impl FnMut(bool, &str),
) -> Result<Option<String>, String> {
    let stage = tempfile::tempdir_in(root).map_err(|e| e.to_string())?;
    let cwd = ctx.cwd.as_deref().map(Path::new).unwrap_or(stage.path());
    let profile =
        crate::onboarding::profiles::active_profile(root, crate::onboarding::RunnerId::Codex)?;
    let real_home = crate::onboarding::profiles::personal_home();
    let auth = crate::onboarding::RunnerId::Codex.adapter().auth();
    auth.prepare_profile_dir(&profile.dir, real_home.as_deref())?;
    if !isolated_configs(&profile.dir, cwd) {
        return Ok(None);
    }
    let input = crate::storage::runner_files::prepare(
        root,
        Some(thread),
        &options.attachments,
        stage.path(),
        options.runner,
        &ctx.prompt,
    )?;
    let mut cmd = Command::new(executable);
    auth.apply_profile_env(&mut cmd, &profile.dir, real_home.as_deref());
    cmd.env("TMPDIR", super::scratch::prepare(root, thread)?);
    crate::heavy_gate::apply(&mut cmd, root, thread);
    match chat(
        cmd,
        cwd,
        &input.input,
        &input.images,
        &options.model,
        options.effort.map(super::Effort::arg),
        emit,
    ) {
        Ok(reply) => {
            reply.meter.save(&super::database(root)?, thread)?;
            if !reply.receipt.is_empty() {
                crate::usage::capture(
                    root,
                    crate::onboarding::RunnerId::Codex,
                    &options.model,
                    &reply.receipt,
                )?;
            }
            Ok(Some(reply.text))
        }
        Err(Error::BeforeTurn(_reason)) => Ok(None),
        Err(Error::Turn(reason)) => Err(reason),
    }
}
pub fn chat(
    mut cmd: Command,
    cwd: &Path,
    prompt: &str,
    images: &[PathBuf],
    model: &str,
    effort: Option<&str>,
    mut emit: impl FnMut(bool, &str),
) -> Result<Reply, Error> {
    use Error::{BeforeTurn, Turn};
    cmd.current_dir(cwd).args([
        "-c",
        "features.apps=false",
        "-c",
        "features.plugins=false",
        "-c",
        "features.hooks=false",
        "-c",
        "features.multi_agent=false",
        "-c",
        "web_search=\"disabled\"",
    ]);
    let mut client = Client::codex(cmd, Duration::from_secs(600)).map_err(BeforeTurn)?;
    let mut setup = json!({"cwd":cwd,"ephemeral":true,"sandbox":"read-only","approvalPolicy":"never","modelProvider":"openai"});
    if !model.is_empty() {
        setup["model"] = json!(model);
    }
    let thread = client
        .request("thread/start", setup, |_| Ok(()))
        .map_err(BeforeTurn)?;
    let thread_id = thread["thread"]["id"]
        .as_str()
        .ok_or_else(|| BeforeTurn("Codex returned no thread ID.".into()))?;
    if thread["thread"]["ephemeral"] != true || thread["sandbox"]["type"] != "readOnly" {
        return Err(BeforeTurn(
            "This CLI did not confirm the private read-only thread.".into(),
        ));
    }
    let mut input: Vec<_> = images
        .iter()
        .map(|p| json!({"type":"localImage","path":p}))
        .collect();
    input.push(json!({"type":"text","text":prompt}));
    let mut params = json!({"threadId":thread_id,"cwd":cwd,"approvalPolicy":"never","sandboxPolicy":{"type":"readOnly","networkAccess":false},"input":input});
    if let Some(e) = effort {
        params["effort"] = json!(e);
    }
    if !model.is_empty() {
        params["model"] = json!(model);
    }
    let mut early = std::collections::VecDeque::new();
    let turn = client
        .request("turn/start", params, |event| {
            early.push_back(event);
            Ok(())
        })
        .map_err(Turn)?;
    let id = turn["turn"]["id"]
        .as_str()
        .ok_or_else(|| Turn("Codex did not return a turn ID.".into()))?;
    let mut current = String::new();
    let mut reply = String::new();
    let mut visible = false;
    let mut meter = Meter::default();
    let mut usage = Value::Null;
    loop {
        let v = if let Some(event) = early.pop_front() {
            event
        } else {
            client.event().map_err(Turn)?
        };
        let m = v["method"].as_str().unwrap_or("");
        let p = &v["params"];
        if p["threadId"] != thread_id || (p["turnId"] != id && p["turn"]["id"] != id) {
            continue;
        }
        match m {
            "item/agentMessage/delta" | "item/completed" => {
                let completed = m == "item/completed";
                if completed && p["item"]["type"] != "agentMessage" {
                    continue;
                }
                let key = if completed {
                    p["item"]["id"].as_str()
                } else {
                    p["itemId"].as_str()
                };
                let Some(key) = key else { continue };
                let value = if completed {
                    p["item"]["text"].as_str()
                } else {
                    p["delta"].as_str()
                };
                let Some(value) = value else { continue };
                if value.len() > super::stream::REPLY_CAP {
                    return Err(Turn("Reply exceeded the supported size.".into()));
                }
                let next = key != current;
                if next {
                    current = key.to_owned();
                    reply.clear();
                }
                if completed {
                    if value != reply {
                        if !next && value.starts_with(&reply) {
                            emit(false, &value[reply.len()..]);
                        } else {
                            emit(visible, value);
                        }
                        reply = value.to_owned();
                    }
                } else {
                    if reply.len().saturating_add(value.len()) > super::stream::REPLY_CAP {
                        return Err(Turn("Reply exceeded the supported size.".into()));
                    }
                    if !value.is_empty() {
                        emit(next && visible, value);
                        reply.push_str(value);
                    }
                }
                visible |= !reply.is_empty();
            }
            "thread/tokenUsage/updated" => {
                let u = &p["tokenUsage"];
                let last = &u["last"];
                meter.used = last["totalTokens"].as_i64().filter(|x| *x >= 0);
                meter.window = u["modelContextWindow"].as_i64().filter(|x| *x > 0);
                meter.input = last["inputTokens"].as_i64().filter(|x| *x >= 0);
                meter.cached = last["cachedInputTokens"].as_i64().filter(|x| *x >= 0);
                usage = json!({"input_tokens":meter.input,"cached_input_tokens":meter.cached,"output_tokens":last["outputTokens"].as_u64()});
            }
            "turn/completed" => {
                if p["turn"]["status"] != "completed" {
                    let error = &p["turn"]["error"];
                    return Err(Turn(
                        if !visible
                            && (error["codexErrorInfo"] == "usageLimitExceeded"
                                || error["code"] == "usage_limit_reached")
                        {
                            super::USAGE_LIMIT.into()
                        } else {
                            "Codex ended the requested turn without a completed reply.".into()
                        },
                    ));
                }
                if reply.trim().is_empty() {
                    return Err(Turn("Codex returned an empty reply.".into()));
                }
                let receipt = if usage.is_null() {
                    String::new()
                } else {
                    format!(
                        "{}\n{}",
                        json!({"type":"thread.started","thread_id":thread_id}),
                        json!({"type":"turn.completed","usage":usage})
                    )
                };
                return Ok(Reply {
                    text: reply,
                    meter,
                    receipt,
                });
            }
            _ => (),
        }
    }
}
