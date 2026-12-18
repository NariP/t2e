use super::{Attachments, Emit, JobSeats, QuotaWindow, Result, RunnerAdapter, SessionLogCursor};
use crate::{
    onboarding::{
        auth::{ClaudeAuthAdapter, RunnerAuthAdapter},
        RunnerId,
    },
    usage::context::Meter,
    workspace::stream::{count, Stream},
};
use rusqlite::Connection;
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    process::Command,
};

pub(super) struct Claude;

const BUILTINS: [(&str, &str); 6] = [
    ("init", "Initialize project instructions"),
    ("cost", "Show session token usage and cost"),
    ("clear", "Clear the current runner session"),
    ("doctor", "Check runner health and setup"),
    (
        "pr-comments",
        "Address comments on the current pull request",
    ),
    (
        "security-review",
        "Review pending changes for security issues",
    ),
];

impl RunnerAdapter for Claude {
    fn id(&self) -> RunnerId {
        RunnerId::Claude
    }
    fn name(&self) -> &'static str {
        "claude"
    }
    fn label(&self) -> &'static str {
        "Claude"
    }
    fn auth(&self) -> &'static dyn RunnerAuthAdapter {
        &ClaudeAuthAdapter
    }
    fn print_arguments(&self) -> &'static [&'static str] {
        &[
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--no-session-persistence",
            "--tools",
            "",
            "--strict-mcp-config",
        ]
    }
    fn writes_reply_file(&self) -> bool {
        false
    }
    fn effort_arguments(&self, effort: &str) -> [String; 2] {
        ["--effort".into(), effort.into()]
    }
    fn app_server(&self) -> bool {
        false
    }
    fn read_event(&self, stream: &mut Stream, v: &Value, emit: Emit) {
        if !v["parent_tool_use_id"].is_null() {
            return;
        }
        match v["type"].as_str() {
            Some("stream_event") if v["event"]["delta"]["type"] == "text_delta" => {
                stream.show(v["event"]["delta"]["text"].as_str(), false, emit)
            }
            Some("assistant") => {
                stream.model = v["message"]["model"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned();
                let u = &v["message"]["usage"];
                let cached = count(&u["cache_read_input_tokens"]);
                let input = count(&u["input_tokens"]).map(|n| {
                    n + cached.unwrap_or_default()
                        + count(&u["cache_creation_input_tokens"]).unwrap_or_default()
                });
                stream.meter = Meter {
                    used: input,
                    input,
                    cached,
                    window: None,
                };
                if v["error"] == "rate_limit" {
                    stream.limited = true;
                }
            }
            Some("rate_limit_event") if v["rate_limit_info"]["status"] == "rejected" => {
                stream.limited = true
            }
            Some("result") => {
                stream.failed = v["is_error"] == true;
                stream.result = v["result"].as_str().map(str::to_owned);
                stream.meter.window =
                    count(&v["modelUsage"][&stream.model]["contextWindow"]).filter(|n| *n > 0);
                stream.receipt=serde_json::json!({"session_id":v["session_id"],"usage":v["usage"],"modelUsage":v["modelUsage"],"total_cost_usd":v["total_cost_usd"]}).to_string();
            }
            _ => (),
        }
    }
    fn reply_is_streamed_text(&self) -> bool {
        false
    }
    fn attachments(&self) -> Attachments {
        Attachments {
            inline: true,
            image_paths: false,
            folder_access: false,
        }
    }
    fn model_family_prefix(&self) -> Option<&'static str> {
        Some("claude")
    }
    fn models(&self, cmd: Command) -> Result<Vec<Value>> {
        crate::usage::catalog::claude(cmd)
    }
    fn skill_folders(&self) -> &'static [&'static str] {
        &[".claude/skills"]
    }
    fn command_folder(&self) -> (&'static str, &'static str) {
        (".claude/commands", "/")
    }
    fn builtin_commands(&self) -> &'static [(&'static str, &'static str)] {
        &BUILTINS
    }
    fn session_logs(&self) -> &'static [&'static str] {
        &[".claude/projects"]
    }
    fn profile_session_logs(&self) -> &'static [&'static str] {
        &["projects"]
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
        crate::usage::logs::claude(db, line, self.name(), window, cursor)
    }
    fn record_receipt(&self, db: &Connection, model: &str, raw: &str, at: i64) -> Result<()> {
        crate::usage::claude_receipt(db, self.name(), model, raw, at)
    }
    fn read_quota(&self, cmd: Command) -> Result<Value> {
        crate::usage::quota::claude_control(cmd, false)
    }
    fn save_quota(
        &self,
        db: &Connection,
        profile_id: &str,
        output: &Value,
        at: i64,
    ) -> Result<usize> {
        crate::usage::quota::claude_quota(db, profile_id, output, at)
    }
    fn quota_window<'a>(&self, name: &'a str, _: &'a Value) -> Result<QuotaWindow<'a>> {
        Ok((
            if matches!(name, "five_hour" | "seven_day") {
                self.name()
            } else {
                name
            },
            if name == "seven_day" {
                "secondary"
            } else {
                "primary"
            },
            if name == "five_hour" {
                Some(300)
            } else if name.starts_with("seven_day") {
                Some(10080)
            } else {
                None
            },
        ))
    }
    fn mcp_servers(&self, profile_dir: Option<&Path>) -> Result<Value> {
        crate::artifacts::mcp::listed(crate::artifacts::mcp::Runner::Claude, profile_dir)
    }
    fn bridge_path_key(&self) -> &'static str {
        "claudePath"
    }
    fn made_media(&self, _remote: &str) -> Option<PathBuf> {
        None
    }
    fn job_seats(&self) -> JobSeats {
        JobSeats {
            direct: 6,
            quick: 3,
            long: 2,
        }
    }
}
