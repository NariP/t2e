use super::{bots, dialogue, open_threads, Action, Result};
use crate::{onboarding::RunnerId, workspace::query_wire::BotGate};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SuggestionCard {
    id: i64,
    message: i64,
    kind: String,
    title: String,
    state: String,
    steps: Vec<String>,
    summary: Value,
    procedure: Value,
    runner: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    open: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bot: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    script: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    id: i64,
    text: String,
    runner: String,
    done: bool,
    created: i64,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Report {
    time: String,
    enabled: bool,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snoozed {
    id: String,
    snooze_until: Option<i64>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InboxDispatch {
    session_id: String,
    queued: bool,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BotSuggestion {
    id: String,
    org: String,
    kind: String,
    title: String,
    summary: String,
    project_ids: Vec<String>,
    status: String,
    evidence: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    bot_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    field: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::present_wire_value"
    )]
    value: Option<Value>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SuggestionDraft {
    kind: String,
    name: String,
    responsibility: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SavedBotId {
    id: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SuggestionResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    bot: Option<SavedBotId>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SavedSuggestion {
    result: SuggestionResult,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BotDetails {
    id: String,
    definition: bots::Definition,
    memory: String,
    ask: Vec<String>,
    motion: bool,
    autonomous: bool,
    meta: Value,
    next: Vec<BotGate>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BotHandoff {
    bot: String,
    thread: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::present_wire_value"
    )]
    #[cfg_attr(test, ts(optional))]
    runner: Option<Value>,
    duplicate: bool,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct MemoryThread {
    kind: String,
    id: String,
    title: String,
    detail: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MemoryLimits {
    line_chars: usize,
    lessons: usize,
    lesson_chars: usize,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemoryView {
    sections: super::memory_sections::Memory,
    open_threads: Vec<MemoryThread>,
    limits: MemoryLimits,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BotLog {
    entries: Vec<bots::log::Entry>,
    next_before: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemoryMigrationPreview {
    bot: String,
    name: String,
    move_to_log: Vec<bots::migration::Judged>,
    keep: Vec<bots::migration::Judged>,
    entries: Vec<bots::migration::Planned>,
    before_chars: usize,
    after_chars: usize,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemoryMigrationResult {
    bot: String,
    moved: usize,
    kept: usize,
    entries: usize,
    before_chars: usize,
    after_chars: usize,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemoryResetPreview {
    dry_run: bool,
    mode: String,
    before_chars: usize,
    after_chars: usize,
    removed_count: usize,
    removed_lines: Vec<String>,
    kept_sections: super::memory_sections::Memory,
    project_runs_to_delete: usize,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemoryResetResult {
    dry_run: bool,
    mode: String,
    before_chars: usize,
    after_chars: usize,
    removed_count: usize,
    backup_keys: Vec<String>,
    refreshed_threads: usize,
    project_runs_deleted: usize,
    sections: super::memory_sections::Memory,
    details: BotDetails,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenBotChat {
    session_id: String,
    project_id: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BotCard {
    id: String,
    name: String,
    project_id: String,
    responsibility: String,
    skills: Vec<String>,
    provider: Option<RunnerId>,
    memory: String,
    revision: i64,
    status: String,
    reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    scope_label: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Proposal {
    id: i64,
    bot: Option<String>,
    dismissed: bool,
    reason: String,
    definition: Value,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Proposed {
    id: i64,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ProposalDecision {
    state: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::present_wire_value"
    )]
    bot: Option<Value>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(untagged)]
pub enum TodayResponse {
    Card(Option<SuggestionCard>),
    Drafts(Vec<Draft>),
    Report(Report),
    Handoff(dialogue::ProjectHandoff),
    OpenThreads(Vec<open_threads::OpenThreadItem>),
    Snoozed(Snoozed),
    InboxDispatch(InboxDispatch),
    Suggestions(Vec<BotSuggestion>),
    SuggestionDraft(SuggestionDraft),
    SavedSuggestion(SavedSuggestion),
    BotDetails(BotDetails),
    BotHandoff(Option<BotHandoff>),
    Memory(MemoryView),
    Log(BotLog),
    MigrationPreview(Vec<MemoryMigrationPreview>),
    Migration(MemoryMigrationResult),
    ResetPreview(MemoryResetPreview),
    Reset(MemoryResetResult),
    OpenBotChat(OpenBotChat),
    BotCard(BotCard),
    Dismissed(Vec<crate::workspace::query_wire::BotProposal>),
    Proposals(Vec<Proposal>),
    Proposed(Proposed),
    ProposalDecision(ProposalDecision),
    Empty,
}

fn decode<T: serde::de::DeserializeOwned>(value: Value) -> Result<T> {
    serde_json::from_value(value).map_err(crate::err)
}

pub(super) fn parser(action: &Action) -> fn(Value) -> Result<TodayResponse> {
    use TodayResponse as R;
    match action {
        Action::SelectSuggestion { .. }
        | Action::SelectedSuggestion { .. }
        | Action::DecideSuggestion { .. } => |v| Ok(R::Card(decode(v)?)),
        Action::Drafts | Action::SaveDraft { .. } | Action::DeleteDraft { .. } => {
            |v| Ok(R::Drafts(decode(v)?))
        }
        Action::Report { .. } | Action::SetReport { .. } => |v| Ok(R::Report(decode(v)?)),
        Action::ContinueInProject { .. } => |v| Ok(R::Handoff(decode(v)?)),
        Action::OpenThreads => |v| Ok(R::OpenThreads(decode(v)?)),
        Action::SnoozeOpenThread { .. } => |v| Ok(R::Snoozed(decode(v)?)),
        Action::Bot { operation } => match operation.as_ref() {
            bots::Action::WatchAlert { .. } => |v| Ok(R::InboxDispatch(decode(v)?)),
            bots::Action::Suggestions { operation, .. } => match operation.as_str() {
                "list" => |v| Ok(R::Suggestions(decode(v)?)),
                "draft" => |v| Ok(R::SuggestionDraft(decode(v)?)),
                _ => |v| Ok(R::SavedSuggestion(decode(v)?)),
            },
            bots::Action::DecideNext { .. }
            | bots::Action::Details { .. }
            | bots::Action::EditMemory { .. }
            | bots::Action::SetAsk { .. }
            | bots::Action::Motion { .. }
            | bots::Action::Autonomy { .. } => |v| Ok(R::BotDetails(decode(v)?)),
            bots::Action::Handoff { .. } => |v| Ok(R::BotHandoff(decode(v)?)),
            bots::Action::MemoryView { .. } => |v| Ok(R::Memory(decode(v)?)),
            bots::Action::LogList { .. } => |v| Ok(R::Log(decode(v)?)),
            bots::Action::MemoryMigrationPreview { .. } => |v| Ok(R::MigrationPreview(decode(v)?)),
            bots::Action::MemoryMigrationApply { .. } => |v| Ok(R::Migration(decode(v)?)),
            bots::Action::MemoryReset { dry_run: true, .. } => |v| Ok(R::ResetPreview(decode(v)?)),
            bots::Action::MemoryReset { .. } => |v| Ok(R::Reset(decode(v)?)),
            bots::Action::OpenChat { .. } => |v| Ok(R::OpenBotChat(decode(v)?)),
            bots::Action::CreationCard { .. } | bots::Action::RendererSettings { .. } => {
                |v| Ok(R::BotCard(decode(v)?))
            }
            bots::Action::DismissedCreations => |v| Ok(R::Dismissed(decode(v)?)),
            bots::Action::Proposals { .. } => |v| Ok(R::Proposals(decode(v)?)),
            bots::Action::Propose { .. } => |v| Ok(R::Proposed(decode(v)?)),
            bots::Action::Decide { .. } => |v| Ok(R::ProposalDecision(decode(v)?)),
            bots::Action::Reorder { .. } => |v| {
                decode::<()>(v)?;
                Ok(R::Empty)
            },
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn today_control_serializes_old_draft_and_bot_views_verbatim() {
        let (_profile, mut db) = crate::test_support::profile_database();
        db.execute_batch(
            "INSERT INTO spaces(id,kind,name,org) VALUES('bot','bot','Fixture bot','personal');
             INSERT INTO bot_config(bot_id,definition) VALUES('bot','{\"name\":\"Fixture bot\",\"duty\":\"Fixture duties\",\"skills\":[],\"projects\":[],\"runner\":null}');
             INSERT INTO saved_requests(org,text,runner,done,created_at) VALUES('personal','Fixture draft','codex',0,11);",
        ).unwrap();
        for action in [
            json!({"kind":"drafts"}),
            json!({"kind":"report","bot":"bot"}),
            json!({"kind":"openThreads"}),
            json!({"kind":"bot","operation":{"kind":"details","bot":"bot"}}),
            json!({"kind":"bot","operation":{"kind":"memoryView","bot":"bot"}}),
            json!({"kind":"bot","operation":{"kind":"logList","bot":"bot"}}),
            json!({"kind":"bot","operation":{"kind":"suggestions","operation":"list"}}),
        ] {
            let input = serde_json::from_value(action.clone()).unwrap();
            let parse = parser(&input);
            let legacy = super::super::dispatch(&mut db, "personal", input).unwrap();
            let typed = serde_json::to_value(parse(legacy.clone()).unwrap()).unwrap();
            assert_eq!(typed, legacy, "{action}");
        }
    }

    #[test]
    fn today_handoff_with_no_matching_bot_preserves_null() {
        let (_profile, mut db) = crate::test_support::profile_database();
        db.execute_batch(
            "INSERT INTO spaces(id,kind,name,org) VALUES('fixture-project','project','Fixture Project','personal');
             INSERT INTO threads(id,space_id,title) VALUES('fixture-source','fixture-project','Fixture Source');",
        ).unwrap();
        let request = serde_json::from_value(json!({"kind":"bot","operation":{
            "kind":"handoff","source":"fixture-source","bot":null,
            "text":"Fixture request","request":"00000000-0000-4000-8000-000000000001"
        }}))
        .unwrap();
        let parse = parser(&request);
        let value = super::super::dispatch(&mut db, "personal", request).unwrap();
        assert!(value.is_null());
        assert_eq!(
            serde_json::to_value(parse(value).unwrap()).unwrap(),
            Value::Null
        );
    }
}
