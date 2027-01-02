use super::model::{Action, Result};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{Number, Value};
use std::collections::BTreeMap;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InboxNotice {
    id: i64,
    source: String,
    source_name: String,
    archived: bool,
    sender: String,
    title: String,
    body: String,
    place: String,
    timestamp: Option<i64>,
    url: Option<String>,
    bucket: Option<String>,
    score: Number,
    summary: Option<Value>,
    classification: Option<Classification>,
    adjustment: Number,
    project_match: bool,
    unread: bool,
    todo: Option<i64>,
    can_reply: bool,
    reply_state: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Classification {
    label: Option<String>,
    score: Number,
    confidence: Number,
    needs_reply: bool,
    learned: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InboxSummary {
    id: i64,
    title: String,
    bucket: String,
    count: i64,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxSourceRow {
    id: String,
    enabled: bool,
    partial_search: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    last_checked: Option<String>,
    #[serde(flatten)]
    settings: BTreeMap<String, Value>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InboxRule {
    id: i64,
    field: String,
    term: String,
    label: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WatchRule {
    id: i64,
    name: String,
    sender: String,
    subject: String,
    important_only: bool,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WatchedNotice {
    id: i64,
    title: String,
    sender: String,
    source: String,
    thread: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CalendarAgenda {
    events: Vec<CalendarEvent>,
    unavailable: Vec<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CalendarEvent {
    id: i64,
    title: String,
    place: String,
    when: String,
    source: String,
    org: String,
    starts: i64,
    ends: Option<i64>,
    #[serde(rename = "allDay")]
    all_day: Option<String>,
    read: bool,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct OriginalNotice {
    service: String,
    url: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InboxSourceCreated {
    id: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InboxTodoCreated {
    id: i64,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkedTodo {
    id: String,
    title: String,
    date: String,
    content: String,
    source_ref: Option<String>,
    place: Option<String>,
    sender: Option<String>,
    timestamp: Option<i64>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InboxHandoff {
    thread: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InboxReplyDraft {
    ticket: String,
    source: String,
    target: String,
    body: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(untagged)]
pub enum InboxResponse {
    Notices(Vec<InboxNotice>),
    Summary(Vec<InboxSummary>),
    Sources(Vec<InboxSourceRow>),
    Rules(Vec<InboxRule>),
    Watches(Vec<WatchRule>),
    Watched(Vec<WatchedNotice>),
    Calendar(CalendarAgenda),
    SourceCreated(InboxSourceCreated),
    Original(OriginalNotice),
    Handoff(InboxHandoff),
    Service(String),
    Todo(Option<LinkedTodo>),
    TodoCreated(InboxTodoCreated),
    Draft(InboxReplyDraft),
    Completed(()),
}

type Decode = fn(Value) -> Result<InboxResponse>;

fn decode<T: DeserializeOwned>(
    value: Value,
    response: impl FnOnce(T) -> InboxResponse,
) -> Result<InboxResponse> {
    serde_json::from_value(value)
        .map(response)
        .map_err(crate::err)
}

pub(super) fn response_for(action: &Action) -> Decode {
    match action {
        Action::List { .. } => |x| decode(x, InboxResponse::Notices),
        Action::Summary { .. } => |x| decode(x, InboxResponse::Summary),
        Action::Sources { .. } => |x| decode(x, InboxResponse::Sources),
        Action::Rules { .. } => |x| decode(x, InboxResponse::Rules),
        Action::Watches { .. } => |x| decode(x, InboxResponse::Watches),
        Action::Watched { .. } => |x| decode(x, InboxResponse::Watched),
        Action::CalendarAgenda { .. } => |x| decode(x, InboxResponse::Calendar),
        Action::SaveSource { .. } => |x| decode(x, InboxResponse::SourceCreated),
        Action::Original { .. } => |x| decode(x, InboxResponse::Original),
        Action::Handoff { .. } => |x| decode(x, InboxResponse::Handoff),
        Action::Service { .. } => |x| decode(x, InboxResponse::Service),
        Action::TodoLookup { .. } => |x| decode(x, InboxResponse::Todo),
        Action::Todo { .. } => |x| decode(x, InboxResponse::TodoCreated),
        Action::DraftReply { .. } => |x| decode(x, InboxResponse::Draft),
        Action::RemoveSource { .. }
        | Action::SaveWatch { .. }
        | Action::RemoveWatch { .. }
        | Action::Rule { .. }
        | Action::DeleteRule { .. }
        | Action::Mark { .. }
        | Action::SourceEnabled { .. }
        | Action::CancelReply { .. } => |x| decode(x, InboxResponse::Completed),
    }
}

#[cfg(test)]
#[test]
fn inbox_command_wire_preserves_legacy_keys_from_the_notice_query() {
    let (_profile, mut db) = crate::test_support::profile_database();
    db.execute_batch(
        "INSERT INTO inbox_sources(id,org,name,config) VALUES('s','org','Source','{\"service\":\"gmail\"}');
         INSERT INTO notices(inbox_source_id,external,sender,title,body,place,reply_target,attention,important)
         VALUES('s','n','Sender','Title','Body','Place','',0,0);",
    ).unwrap();
    let action = Action::List {
        organization: "org".into(),
        search: String::new(),
        unread: false,
        include_hidden: true,
        offset: 0,
    };
    let decoder = response_for(&action);
    let output = super::model::dispatch(&mut db, action).unwrap();
    assert_eq!(output.as_array().unwrap().len(), 1);
    let typed = decoder(output.clone()).unwrap();
    assert_eq!(serde_json::to_value(typed).unwrap(), output);
}
