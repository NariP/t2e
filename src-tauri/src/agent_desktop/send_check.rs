use super::{
    observation,
    request::{is_send_key, TargetScope},
    session::NamespaceData,
    Call,
};
use serde_json::{json, Value};

const JUDGE: &str = "Not done yet: the text field holds words the person did not say. Make this same call again with draft added; when they need to see the text first, this tool shows it to them with a send button. Pick draft by what this step does. message: it sends or posts that text to other people. other: it searches, saves, names or only moves around. approved: the person has read this exact text and said to send it.";
const WAITING: &str = "NOT sent yet. The overlay shows this text with its recipient and a send button, and pressing it sends the text directly. Your part is done: answer in one line that it waits for the button.";
const ANSWERS: &[&str] = &["message", "other", "approved"];

pub(super) struct Draft {
    app: String,
    window_id: Option<String>,
    to: String,
    field: String,
    typed: String,
}

pub(super) struct Held {
    args: Value,
    draft: Draft,
    body: String,
}

struct Asked {
    body: String,
    request: String,
}

#[derive(Default)]
pub(super) struct Sending {
    draft: Option<Draft>,
    held: Option<Held>,
    asked: Option<Asked>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Unsent {
    Changed,
    Failed(String),
}

fn letters(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn said_by_person(text: &str, said: &[String]) -> bool {
    let text = letters(text);
    text.chars().count() > 1 && said.iter().any(|line| letters(line).contains(&text))
}

fn field_text(draft: &Draft, call: &Call<'_>) -> Option<String> {
    let value = observation::validate_app_response(call(&[
        "get".into(),
        draft.field.clone(),
        "--property=value".into(),
    ]));
    (value["ok"] == true)
        .then(|| value["data"]["value"].as_str().map(str::to_owned))
        .flatten()
}

fn title_now(draft: &Draft, call: &Call<'_>) -> Option<String> {
    let id = draft.window_id.as_deref()?;
    let listed = observation::validate_app_response(call(&[
        "list-windows".into(),
        format!("--app={}", draft.app),
    ]));
    let data = &listed["data"];
    data.as_array()
        .or_else(|| data["windows"].as_array())?
        .iter()
        .find(|window| window["id"] == id)?["title"]
        .as_str()
        .map(str::to_owned)
}

impl Draft {
    fn new(scope: &TargetScope, field: &str, typed: &str) -> Self {
        Self {
            app: scope.app_target().into(),
            window_id: scope.window_id.clone(),
            to: scope
                .title
                .clone()
                .filter(|title| !title.trim().is_empty())
                .unwrap_or_else(|| scope.app.clone()),
            field: field.into(),
            typed: typed.into(),
        }
    }
}

fn can_send(args: &Value) -> bool {
    match args["action"].as_str() {
        Some("click" | "double_click") => true,
        Some("press") => args["keys"].as_str().is_some_and(is_send_key),
        _ => false,
    }
}

pub(super) fn typing(args: &Value, state: &NamespaceData) -> Option<Draft> {
    let is_typing = matches!(args["action"].as_str(), Some("type" | "set_value"));
    let field = args["ref"].as_str().filter(|_| is_typing)?;
    Some(Draft::new(
        state.scope(field).ok()?,
        field,
        args["text"].as_str()?,
    ))
}

impl Sending {
    pub(super) fn typed(&mut self, mut new: Draft, args: &Value, result: &Value, said: &[String]) {
        if result["error"]["disposition"]["delivery"] == "not_delivered" {
            return;
        }
        let is_added = args["action"] == "type";
        let earlier = self
            .draft
            .take_if(|old| old.app == new.app && old.window_id == new.window_id);
        match earlier {
            Some(old) if is_added => {
                new.typed = old.typed + &new.typed;
                self.draft = Some(new);
            }
            _ if !said_by_person(&new.typed, said) => self.draft = Some(new),
            _ => {}
        }
    }

    pub(super) fn check(
        &mut self,
        args: &Value,
        app: &str,
        said: &[String],
        call: &Call<'_>,
    ) -> Result<Option<Value>, String> {
        let Some(draft) = self.draft.take_if(|draft| draft.app == app) else {
            return Ok(None);
        };
        let body = field_text(&draft, call).unwrap_or_else(|| draft.typed.clone());
        if body.trim().is_empty() || said_by_person(&body, said) {
            return Ok(None);
        }
        let request = said.first().cloned().unwrap_or_default();
        let answer = args["draft"].as_str();
        if answer.is_some_and(|answer| !ANSWERS.contains(&answer)) {
            self.draft = Some(draft);
            return Err(format!("draft는 {} 중 하나여야 해요.", ANSWERS.join(", ")));
        }
        let is_approved = answer == Some("approved")
            && self
                .asked
                .as_ref()
                .is_some_and(|asked| asked.body == body && asked.request != request);
        if is_approved {
            return Ok(None);
        }
        let action = args["action"].clone();
        match answer {
            None => {
                self.draft = Some(draft);
                Ok(Some(json!({
                    "ok":false, "command":action, "actionExecuted":false, "notDone":JUDGE
                })))
            }
            Some("other") => {
                if action != "press" {
                    self.draft = Some(draft);
                }
                Ok(None)
            }
            Some(_) => {
                let shown = json!({
                    "ok":true, "command":action, "actionExecuted":false,
                    "waitingMessage":{"to":draft.to,"app":draft.app,"body":body},
                    "guidance":WAITING
                });
                self.asked = Some(Asked {
                    body: body.clone(),
                    request,
                });
                self.held = Some(Held {
                    args: args.clone(),
                    draft,
                    body,
                });
                Ok(Some(shown))
            }
        }
    }

    pub(super) fn release(&mut self, body: &str, call: &Call<'_>) -> Result<Value, Unsent> {
        let held = self
            .held
            .take_if(|held| held.body == body)
            .ok_or(Unsent::Changed)?;
        let is_same_text =
            field_text(&held.draft, call).unwrap_or_else(|| held.draft.typed.clone()) == held.body;
        let is_same_window =
            title_now(&held.draft, call).is_none_or(|title| title == held.draft.to);
        if !is_same_text || !is_same_window {
            return Err(Unsent::Changed);
        }
        Ok(held.args)
    }
}

pub(super) fn guard(
    args: &Value,
    said: &[String],
    state: &mut NamespaceData,
    call: &Call<'_>,
) -> Result<Option<Value>, String> {
    if !can_send(args) {
        return Ok(None);
    }
    let Some(app) = args["ref"]
        .as_str()
        .and_then(|field| state.scope(field).ok())
        .map(|scope| scope.app_target().to_owned())
    else {
        return Ok(None);
    };
    state.sending.check(args, &app, said, call)
}
