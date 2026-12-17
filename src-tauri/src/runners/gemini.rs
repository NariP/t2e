use super::{Attachments, Emit, JobSeats, QuotaWindow, Result, RunnerAdapter, SessionLogCursor};
use crate::{
    onboarding::{
        auth::{GeminiAuthAdapter, RunnerAuthAdapter},
        RunnerId,
    },
    usage::context::Meter,
    workspace::stream::{count, Stream},
};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

pub(super) struct Gemini;

impl RunnerAdapter for Gemini {
    fn id(&self) -> RunnerId {
        RunnerId::Gemini
    }
    fn name(&self) -> &'static str {
        "gemini"
    }
    fn label(&self) -> &'static str {
        "Gemini"
    }
    fn auth(&self) -> &'static dyn RunnerAuthAdapter {
        &GeminiAuthAdapter
    }
    fn print_arguments(&self) -> &'static [&'static str] {
        &[
            "--print",
            "--mode",
            "plan",
            "--disable-slash-commands",
            "--sandbox",
            "--output-format",
            "stream-json",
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
        match v["event"].as_str() {
            Some("step_update") if v["step_update"]["step_type"] == "agent_response" => {
                let step = &v["step_update"];
                stream.show(step["text_delta"].as_str(), false, emit);
                if let Some(input) = count(&step["usage"]["input_tokens"]) {
                    let cached = count(&step["usage"]["cache_read_tokens"]);
                    let used = input + cached.unwrap_or_default();
                    stream.meter = Meter {
                        used: Some(used),
                        input: Some(used),
                        cached,
                        window: None,
                    };
                }
            }
            Some("result") => {
                let r = &v["result"];
                stream.failed = r["status"]
                    .as_str()
                    .is_some_and(|s| !s.eq_ignore_ascii_case("success"))
                    || r["error"].as_str().is_some_and(|s| !s.is_empty());
                stream.result = r["response"].as_str().map(str::to_owned);
            }
            _ => (),
        }
    }
    fn reply_is_streamed_text(&self) -> bool {
        false
    }
    fn attachments(&self) -> Attachments {
        Attachments {
            inline: false,
            image_paths: false,
            folder_access: true,
        }
    }
    fn model_family_prefix(&self) -> Option<&'static str> {
        None
    }
    fn models(&self, cmd: Command) -> Result<Vec<Value>> {
        crate::usage::catalog::gemini(cmd)
    }
    fn skill_folders(&self) -> &'static [&'static str] {
        &[".gemini/skills"]
    }
    fn command_folder(&self) -> (&'static str, &'static str) {
        (".gemini/commands", "/")
    }
    fn builtin_commands(&self) -> &'static [(&'static str, &'static str)] {
        &[]
    }
    fn session_logs(&self) -> &'static [&'static str] {
        &[]
    }
    fn profile_session_logs(&self) -> &'static [&'static str] {
        &[]
    }
    fn supports_peer_review(&self) -> bool {
        false
    }
    fn supports_external_sessions(&self) -> bool {
        false
    }
    fn read_session_log(
        &self,
        _: &Connection,
        _: &Value,
        _: (i64, i64),
        _: &mut SessionLogCursor,
    ) -> Result<()> {
        Ok(())
    }
    fn record_receipt(&self, _: &Connection, _: &str, _: &str, _: i64) -> Result<()> {
        Ok(())
    }
    fn read_quota(&self, mut cmd: Command) -> Result<Value> {
        Ok(Value::String(crate::runner_rpc::status_text(
            cmd.arg("usage"),
            false,
            Duration::from_secs(20),
        )?))
    }
    fn save_quota(
        &self,
        db: &Connection,
        profile_id: &str,
        output: &Value,
        at: i64,
    ) -> Result<usize> {
        crate::usage::quota::gemini(db, profile_id, output.as_str().unwrap_or(""), at)
    }
    fn quota_window<'a>(&self, name: &'a str, _: &'a Value) -> Result<QuotaWindow<'a>> {
        let (group, frequency) = name
            .rsplit_once('/')
            .ok_or("Missing Gemini usage frequency")?;
        Ok((
            group,
            if frequency == "weekly" {
                "secondary"
            } else {
                "primary"
            },
            Some(if frequency == "weekly" { 10080 } else { 300 }),
        ))
    }
    fn mcp_servers(&self, _profile_dir: Option<&Path>) -> Result<Value> {
        Ok(json!([]))
    }
    fn bridge_path_key(&self) -> &'static str {
        "agyPath"
    }
    fn made_media(&self, remote: &str) -> Option<PathBuf> {
        Some(Path::new(".gemini/antigravity-cli/brain").join(remote))
    }
    fn job_seats(&self) -> JobSeats {
        JobSeats {
            direct: 4,
            quick: 2,
            long: 1,
        }
    }
}
