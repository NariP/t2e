use super::{field, number, parse, Result, Rpc};
use crate::inbox::model::{self, Action};
use serde_json::{json, Value};
use tauri::Manager;

fn iso(timestamp: &Value) -> String {
    timestamp
        .as_i64()
        .filter(|s| *s > 0)
        .and_then(|s| chrono::DateTime::from_timestamp(s, 0))
        .map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        .unwrap_or_default()
}
fn notice(org: &str, source: &Value, row: &Value) -> Value {
    let service = &source["service"];
    let bucket = &row["bucket"];
    let important = bucket == "reply" || bucket == "important";
    let label = if important {
        "important"
    } else {
        bucket.as_str().unwrap_or_default()
    };
    let classification = if row["classification"].is_object() {
        row["classification"].clone()
    } else {
        json!({"label":label,"score":row["score"],"confidence":1,"rule":true})
    };
    let kind = if service == "gmail" {
        "mail"
    } else {
        service.as_str().unwrap_or_default()
    };
    json!({"org":org,"sourceId":source["id"],"service":service,"id":row["id"].to_string(),
        "title":row["title"],"body":row["body"],"url":row["url"].as_str().unwrap_or_default(),
        "timestamp":iso(&row["timestamp"]),"read":row["unread"]!=true,"archived":row["archived"]==true,
        "important":important,"reason":bucket,"classification":classification,"summary":row["summary"],
        "context":{"sender":row["sender"],"location":row["place"],"kind":kind,"mentionedYou":null}})
}
impl Rpc<'_> {
    fn notifications(&mut self, org: Option<&str>) -> Result<Value> {
        let organizations = match org {
            None | Some("all") => self.device.orgs.clone(),
            Some(org) => {
                self.org(org)?;
                vec![org.into()]
            }
        };
        let agenda = model::dispatch(
            self.db,
            Action::CalendarAgenda {
                organizations: organizations.clone(),
            },
        )?;
        let mut sources = Vec::new();
        let mut items = Vec::new();
        for org in organizations {
            let group = model::dispatch(
                self.db,
                Action::Sources {
                    organization: org.clone(),
                },
            )?;
            let group = group.as_array().ok_or("Invalid notification sources")?;
            for s in group {
                let service = if s["service"] == "calendar" {
                    "google-calendar"
                } else {
                    field(s, "service")?
                };
                let targets: Vec<_> = s["target"]
                    .as_str()
                    .filter(|v| !v.is_empty())
                    .into_iter()
                    .collect();
                let checked = s["lastChecked"]
                    .as_str()
                    .map(|v| format!("{}Z", v.replace(' ', "T")));
                let error = agenda["unavailable"]
                    .as_array()
                    .is_some_and(|rows| rows.contains(&s["name"]))
                    .then_some(
                        self.language()
                            .text("Check the calendar sync.", "캘린더 동기화를 확인해 주세요."),
                    );
                sources.push(json!({"org":org,"id":s["id"],"label":s["name"],"service":service,"accountId":s["account"].as_str().unwrap_or_default(),"targets":targets,"enabled":s["enabled"]!=false,"lastChecked":checked,"error":error}));
            }
            let mut offset = 0;
            loop {
                let page = model::dispatch(
                    self.db,
                    Action::List {
                        organization: org.clone(),
                        offset,
                        search: String::new(),
                        unread: false,
                        include_hidden: false,
                    },
                )?;
                let rows = page.as_array().ok_or("Invalid notification list")?;
                for row in rows {
                    if let Some(s) = group
                        .iter()
                        .find(|s| s["id"] == row["source"] && s["service"] != "calendar")
                    {
                        items.push(notice(&org, s, row));
                    }
                }
                if rows.len() < 100 {
                    break;
                }
                offset += 100;
            }
        }
        for event in agenda["events"].as_array().into_iter().flatten() {
            items.push(json!({"id":event["id"].to_string(),"sourceId":event["source"],"service":"google-calendar","org":event["org"],"title":event["title"],"body":event["when"],"calendarTiming":{"startAt":event["starts"],"endAt":event["ends"],"allDay":event["allDay"]},"url":"","timestamp":iso(&event["starts"]),"read":event["read"],"archived":false,"important":true,"reason":"calendar"}));
        }
        Ok(json!({"sources":sources,"items":items}))
    }
    pub(super) fn inbox(&mut self, cmd: &str, args: &Value) -> Result<Value> {
        if matches!(cmd, "inbox_state" | "notices" | "notices_list") {
            return self.notifications(args["org"].as_str());
        }
        if cmd != "inbox_todo" || !args["draft"].is_null() {
            self.write()?;
        }
        if cmd == "inbox_action" {
            let request = &args["request"];
            self.org(field(request, "organization")?)?;
            if request["kind"] != "draftReply" {
                return Err("Unsupported action".into());
            }
            return model::dispatch(self.db, parse(request.clone())?);
        }
        if cmd == "inbox_reply" {
            let org = field(args, "organization")?;
            self.org(org)?;
            let app = self.host.app.as_ref().ok_or("Desktop unavailable")?;
            crate::inbox::inbox_reply(app.state(), org.into(), field(args, "ticket")?.into())?;
            return Ok(Value::Null);
        }
        let org = field(args, "org")?;
        self.org(org)?;
        let id = number(args, "id")?;
        let action = match cmd {
            "inbox_mark" => {
                let mark = match (args["archived"].as_bool(), args["read"].as_bool()) {
                    (Some(true), _) => "archive",
                    (Some(false), _) => "restore",
                    (_, Some(true)) => "read",
                    (_, Some(false)) => "unread",
                    _ => return Err("Invalid request".into()),
                };
                json!({"kind":"mark","organization":org,"id":id,"action":mark})
            }
            "inbox_todo" => {
                let draft = &args["draft"];
                if !draft.is_null() {
                    model::dispatch(
                        self.db,
                        parse(
                            json!({"kind":"todo","organization":org,"id":id,"day":draft["date"],"title":draft["title"],"body":draft["content"]}),
                        )?,
                    )?;
                }
                json!({"kind":"todoLookup","organization":org,"id":id})
            }
            _ => return Err("Unsupported action".into()),
        };
        model::dispatch(self.db, parse(action)?)
    }
}
