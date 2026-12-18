use super::{Attachments, Emit, JobSeats, QuotaWindow, Result, RunnerAdapter, SessionLogCursor};
use crate::{
    onboarding::{
        auth::{CodexAuthAdapter, RunnerAuthAdapter},
        RunnerId,
    },
    runner_rpc::Client,
    usage::context::Meter,
    workspace::stream::{count, Stream, REPLY_CAP},
};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

pub(super) struct Codex;

impl RunnerAdapter for Codex {
    fn id(&self) -> RunnerId {
        RunnerId::Codex
    }
    fn name(&self) -> &'static str {
        "codex"
    }
    fn label(&self) -> &'static str {
        "Codex"
    }
    fn auth(&self) -> &'static dyn RunnerAuthAdapter {
        &CodexAuthAdapter
    }
    fn print_arguments(&self) -> &'static [&'static str] {
        &[
            "exec",
            "--json",
            "--ignore-user-config",
            "--sandbox",
            "read-only",
            "--ephemeral",
            "--skip-git-repo-check",
            "-o",
        ]
    }
    fn writes_reply_file(&self) -> bool {
        true
    }
    fn effort_arguments(&self, effort: &str) -> [String; 2] {
        ["-c".into(), format!("model_reasoning_effort=\"{effort}\"")]
    }
    fn app_server(&self) -> bool {
        true
    }
    fn read_event(&self, stream: &mut Stream, v: &Value, emit: Emit) {
        if v["method"] == "thread/tokenUsage/updated" {
            let u = &v["params"]["tokenUsage"];
            stream.meter = Meter {
                used: count(&u["last"]["totalTokens"]),
                window: count(&u["modelContextWindow"]).filter(|n| *n > 0),
                cached: count(&u["last"]["cachedInputTokens"]),
                input: count(&u["last"]["inputTokens"]),
            };
        }
        match v["type"].as_str() {
            Some("item.updated" | "item.completed") if v["item"]["type"] == "agent_message" => {
                let i = &v["item"];
                let id = i["id"].as_str().unwrap_or_default();
                if let Some(s) = i["text"].as_str().filter(|s| s.len() <= REPLY_CAP) {
                    if stream.current_item == id && s.starts_with(&stream.preview) {
                        let rest = s.get(stream.preview.len()..);
                        stream.show(rest, false, emit);
                    } else {
                        stream.show(Some(s), true, emit);
                    }
                    stream.current_item = id.to_owned();
                    stream.preview = s.to_owned();
                }
            }
            Some("thread.started" | "turn.completed") => {
                stream.receipt.push_str(
                    &json!({"type":v["type"],"thread_id":v["thread_id"],"usage":v["usage"]})
                        .to_string(),
                );
                stream.receipt.push('\n');
            }
            Some("turn.failed") => {
                stream.failed = true;
                stream.limited = v["error"]["code"] == "usage_limit_reached"
                    || v["error"]["codexErrorInfo"] == "usageLimitExceeded";
            }
            _ => (),
        }
    }
    fn reply_is_streamed_text(&self) -> bool {
        true
    }
    fn attachments(&self) -> Attachments {
        Attachments {
            inline: false,
            image_paths: true,
            folder_access: false,
        }
    }
    fn model_family_prefix(&self) -> Option<&'static str> {
        None
    }
    fn models(&self, cmd: Command) -> Result<Vec<Value>> {
        crate::usage::catalog::codex(cmd)
    }
    fn skill_folders(&self) -> &'static [&'static str] {
        &[".agents/skills", ".codex/skills"]
    }
    fn command_folder(&self) -> (&'static str, &'static str) {
        (".codex/prompts", "/prompts:")
    }
    fn builtin_commands(&self) -> &'static [(&'static str, &'static str)] {
        &[]
    }
    fn session_logs(&self) -> &'static [&'static str] {
        &[".codex/sessions", ".codex/archived_sessions"]
    }
    fn profile_session_logs(&self) -> &'static [&'static str] {
        &["sessions", "archived_sessions"]
    }
    fn supports_peer_review(&self) -> bool {
        true
    }
    fn supports_external_sessions(&self) -> bool {
        true
    }
    fn read_session_log(
        &self,
        db: &Connection,
        line: &Value,
        window: (i64, i64),
        cursor: &mut SessionLogCursor,
    ) -> Result<()> {
        crate::usage::logs::codex(db, line, self.name(), window, cursor)
    }
    fn record_receipt(&self, db: &Connection, model: &str, raw: &str, at: i64) -> Result<()> {
        crate::usage::codex_receipt(db, self.name(), model, raw, at)
    }
    fn read_quota(&self, cmd: Command) -> Result<Value> {
        let mut c = Client::codex(cmd, Duration::from_secs(20))?;
        c.request("account/rateLimits/read", json!({}), |_| Ok(()))
    }
    fn save_quota(
        &self,
        db: &Connection,
        profile_id: &str,
        output: &Value,
        at: i64,
    ) -> Result<usize> {
        crate::usage::quota::codex(db, profile_id, output, at)
    }
    fn quota_window<'a>(&self, name: &'a str, output: &'a Value) -> Result<QuotaWindow<'a>> {
        let (group, slot) = name.rsplit_once('/').unwrap_or((self.name(), name));
        let snapshots = &output["rateLimitsByLimitId"];
        let snapshot = snapshots.get(group).unwrap_or(&output["rateLimits"]);
        Ok((group, slot, snapshot[slot]["windowDurationMins"].as_i64()))
    }
    fn mcp_servers(&self, profile_dir: Option<&Path>) -> Result<Value> {
        crate::artifacts::mcp::listed(crate::artifacts::mcp::Runner::Codex, profile_dir)
    }
    fn bridge_path_key(&self) -> &'static str {
        "codexPath"
    }
    fn made_media(&self, remote: &str) -> Option<PathBuf> {
        Some(Path::new("generated_images").join(remote))
    }
    fn job_seats(&self) -> JobSeats {
        JobSeats {
            direct: 2,
            quick: 2,
            long: 1,
        }
    }
}
