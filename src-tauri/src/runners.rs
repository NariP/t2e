use crate::{
    onboarding::{auth::RunnerAuthAdapter, RunnerId},
    usage::logs::Cursor as SessionLogCursor,
    workspace::stream::Stream,
};
use rusqlite::Connection;
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    process::Command,
    str::FromStr,
};

mod claude;
mod codex;
pub(crate) mod custom;
mod gemini;
#[cfg(test)]
mod tests;

pub(crate) type Result<T> = std::result::Result<T, String>;
pub(crate) type Emit<'a> = &'a mut dyn FnMut(bool, &str);
pub(crate) type QuotaWindow<'a> = (&'a str, &'a str, Option<i64>);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Attachments {
    pub inline: bool,
    pub image_paths: bool,
    pub folder_access: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct JobSeats {
    pub direct: usize,
    pub quick: usize,
    pub long: usize,
}

pub(crate) fn is_command(request: &str) -> bool {
    request
        .split_whitespace()
        .next()
        .and_then(|word| word.strip_prefix('/'))
        .is_some_and(|name| !name.is_empty() && !name.contains('/'))
}

pub(crate) trait RunnerAdapter: Sync {
    fn id(&self) -> RunnerId;
    fn name(&self) -> &'static str {
        self.id().name()
    }
    fn label(&self) -> &'static str {
        self.id().definition().label
    }
    fn auth(&self) -> &'static dyn RunnerAuthAdapter;
    fn print_arguments(&self) -> &'static [&'static str];
    fn writes_reply_file(&self) -> bool;
    fn effort_arguments(&self, effort: &str) -> [String; 2];
    fn app_server(&self) -> bool;
    fn read_event(&self, stream: &mut Stream, event: &Value, emit: Emit);
    fn reply_is_streamed_text(&self) -> bool;
    fn attachments(&self) -> Attachments;
    fn model_family_prefix(&self) -> Option<&'static str>;
    fn models(&self, cmd: Command) -> Result<Vec<Value>>;
    fn skill_folders(&self) -> &'static [&'static str];
    fn command_folder(&self) -> (&'static str, &'static str);
    fn builtin_commands(&self) -> &'static [(&'static str, &'static str)];
    fn session_logs(&self) -> &'static [&'static str];
    fn profile_session_logs(&self) -> &'static [&'static str];
    fn supports_peer_review(&self) -> bool;
    fn supports_external_sessions(&self) -> bool;
    fn read_session_log(
        &self,
        db: &Connection,
        line: &Value,
        window: (i64, i64),
        cursor: &mut SessionLogCursor,
    ) -> Result<()>;
    fn record_receipt(&self, db: &Connection, model: &str, raw: &str, at: i64) -> Result<()>;
    fn read_quota(&self, cmd: Command) -> Result<Value>;
    fn save_quota(
        &self,
        db: &Connection,
        profile_id: &str,
        output: &Value,
        at: i64,
    ) -> Result<usize>;
    fn quota_window<'a>(&self, bucket: &'a str, output: &'a Value) -> Result<QuotaWindow<'a>>;
    fn mcp_servers(&self, profile_dir: Option<&Path>) -> Result<Value>;
    fn bridge_path_key(&self) -> &'static str;
    fn job_seats(&self) -> JobSeats;
    fn made_media(&self, remote: &str) -> Option<PathBuf>;
}

pub(crate) fn runner(id: RunnerId) -> &'static dyn RunnerAdapter {
    match id {
        RunnerId::Claude => &claude::Claude,
        RunnerId::Codex => &codex::Codex,
        RunnerId::Gemini => &gemini::Gemini,
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunnerDefinition<'a> {
    pub id: &'a str,
    pub label: &'a str,
    pub program: &'a str,
    pub login: Vec<&'a str>,
    pub reviewer: RunnerId,
    pub first_reviewer: RunnerId,
    pub tiers: Value,
}

static DEFINITIONS: std::sync::LazyLock<Vec<RunnerDefinition<'static>>> =
    std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!("../declarations/runners.json"))
            .expect("Invalid runner definitions.")
    });

impl RunnerId {
    pub(crate) fn definition(self) -> &'static RunnerDefinition<'static> {
        &DEFINITIONS[self.index()]
    }

    pub(crate) const ALL: [RunnerId; 3] = [RunnerId::Claude, RunnerId::Codex, RunnerId::Gemini];
    pub(crate) fn adapter(self) -> &'static dyn RunnerAdapter {
        runner(self)
    }
    pub(crate) fn name(self) -> &'static str {
        self.definition().id
    }
    pub(crate) fn index(self) -> usize {
        Self::ALL.iter().position(|id| *id == self).unwrap_or(0)
    }
}

impl FromStr for RunnerId {
    type Err = String;
    fn from_str(name: &str) -> Result<Self> {
        Self::ALL
            .into_iter()
            .find(|id| id.name() == name)
            .ok_or_else(|| "Unknown runner.".into())
    }
}
