use super::{
    action::Action,
    held::NotRun,
    observation,
    request::TargetScope,
    session::NamespaceData,
    words::{self, letters, Reach},
    Call,
};
use serde_json::{json, Value};

const JUDGE: &str = "Not done yet: the text field holds words the person did not say. Make this same call again with draft added; when they need to see the text first, this tool shows it to them with a send button. Pick draft by what this step does. message: it sends or posts that text to other people. other: it searches, saves, names or only moves around. approved: the person has read this exact text and said to send it.";
const JUDGE_SCRIPT: &str = "Not run yet: this script may send words the person did not say. Make this same call again with draft added, picked by what the script does. message: it sends or posts text to other people; add to (who receives it) and body (that text exactly as the script holds it), and this tool shows them with a send button when the person has not said those words. other: it searches, saves, names, moves around, only fills a field in, or only reads. approved: the person has read this exact text and said to send it; add to and body too.";
const JUDGE_AFTER: &str = "Not done yet: a script wrote words the person did not say, and this step may send them. Make this same call again with draft added, picked by what this step does. message: it sends or posts that text to other people; add body (that text exactly as the script holds it), and this tool shows it with a send button. other: it searches, saves, names or only moves around. approved: the person has read this exact text and said to send it; add body too.";
const WAITING: &str = "NOT sent yet. The overlay shows this text with its recipient and a send button, and pressing it sends the text directly. Your part is done: answer in one line that it waits for the button.";
const ANSWERS: &[&str] = &["message", "other", "approved"];

pub(super) struct Draft {
    app: String,
    window_id: Option<String>,
    to: String,
    field: Option<String>,
    typed: String,
}

struct Paused {
    args: Value,
    draft: Option<Draft>,
    body: String,
}

struct Asked {
    body: String,
    request: String,
}

struct Scripted {
    text: String,
    request: String,
}

#[derive(Default)]
pub(super) struct Sending {
    draft: Option<Draft>,
    held: Option<Paused>,
    asked: Option<Asked>,
    scripted: Option<Scripted>,
}

fn said_by_person(text: &str, said: &[String]) -> bool {
    let text = letters(text);
    text.chars().count() > 1 && said.iter().any(|line| letters(line).contains(&text))
}

fn field_text(draft: &Draft, call: &Call<'_>) -> Option<String> {
    let value = observation::validate_app_response(call(&[
        "get".into(),
        draft.field.clone()?,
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
            field: Some(field.into()),
            typed: typed.into(),
        }
    }
}

pub(super) fn typing(args: &Value, state: &NamespaceData) -> Option<Draft> {
    let is_typing = matches!(Action::of(args), Some(Action::Type | Action::SetValue));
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
        let is_added = Action::of(args) == Some(Action::Type);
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
        scope: &TargetScope,
        said: &[String],
        call: &Call<'_>,
    ) -> Result<Option<Value>, String> {
        let app = scope.app_target();
        self.forget_scripts_of_an_earlier_request(said);
        self.adopt_scripted_text(args, scope, call);
        let Some(draft) = self.draft.take_if(|draft| draft.app == app) else {
            return self.check_after_script(args, scope, said);
        };
        let body = field_text(&draft, call).unwrap_or_else(|| draft.typed.clone());
        if body.trim().is_empty() || said_by_person(&body, said) {
            return Ok(None);
        }
        let request = said.first().cloned().unwrap_or_default();
        let answer = match answered(args) {
            Ok(answer) => answer,
            Err(reason) => {
                self.draft = Some(draft);
                return Err(reason);
            }
        };
        if self.is_approved(answer, &body, &request) {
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
                if Action::of(args) == Some(Action::Press) {
                    self.scripted = None;
                } else {
                    self.draft = Some(draft);
                }
                Ok(None)
            }
            Some(_) => {
                self.scripted = None;
                let (to, app) = (draft.to.clone(), draft.app.clone());
                Ok(Some(self.hold(
                    args,
                    Some(draft),
                    (&to, &app, body),
                    request,
                )))
            }
        }
    }

    fn forget_scripts_of_an_earlier_request(&mut self, said: &[String]) {
        let request = said.first().map_or("", String::as_str);
        self.scripted.take_if(|earlier| earlier.request != request);
    }

    fn adopt_scripted_text(&mut self, args: &Value, scope: &TargetScope, call: &Call<'_>) {
        let is_typed = self
            .draft
            .as_ref()
            .is_some_and(|draft| draft.app == scope.app_target());
        let is_press = Action::of(args) == Some(Action::Press);
        if self.scripted.is_none() || is_typed || !is_press {
            return;
        }
        let mut draft = Draft::new(scope, args["ref"].as_str().unwrap_or_default(), "");
        if let Some(text) = field_text(&draft, call).filter(|text| !text.trim().is_empty()) {
            draft.typed = text;
            self.draft = Some(draft);
        }
    }

    fn check_after_script(
        &mut self,
        args: &Value,
        scope: &TargetScope,
        said: &[String],
    ) -> Result<Option<Value>, String> {
        let Some(script) = &self.scripted else {
            return Ok(None);
        };
        let answer = answered(args)?;
        match answer {
            None => {
                return Ok(Some(json!({
                    "ok":false, "command":args["action"], "actionExecuted":false, "notDone":JUDGE_AFTER
                })))
            }
            Some("other") => {
                if Action::of(args) == Some(Action::Press) {
                    self.scripted = None;
                }
                return Ok(None);
            }
            Some(_) => {}
        }
        let body = args["body"]
            .as_str()
            .filter(|body| words::holds(&script.text, body))
            .ok_or("Set body to the exact text the script types.")?
            .to_owned();
        let request = script.request.clone();
        self.scripted = None;
        if said_by_person(&body, said) || self.is_approved(answer, &body, &request) {
            return Ok(None);
        }
        let mut draft = Draft::new(scope, "", &body);
        draft.field = None;
        let (to, app) = (draft.to.clone(), draft.app.clone());
        Ok(Some(self.hold(
            args,
            Some(draft),
            (&to, &app, body),
            request,
        )))
    }

    fn is_approved(&self, answer: Option<&str>, body: &str, request: &str) -> bool {
        answer == Some("approved")
            && self
                .asked
                .as_ref()
                .is_some_and(|asked| asked.body == body && asked.request != request)
    }

    fn hold(
        &mut self,
        args: &Value,
        draft: Option<Draft>,
        (to, app, body): (&str, &str, String),
        request: String,
    ) -> Value {
        let shown = json!({
            "ok":true, "command":args["action"], "actionExecuted":false,
            "waitingMessage":{"to":to,"app":app,"body":body},
            "guidance":WAITING
        });
        self.asked = Some(Asked {
            body: body.clone(),
            request,
        });
        self.held = Some(Paused {
            args: args.clone(),
            draft,
            body,
        });
        shown
    }

    fn check_script(
        &mut self,
        args: &Value,
        said: &[String],
        call: &Call<'_>,
    ) -> Result<Option<Value>, String> {
        let script = args["script"].as_str().unwrap_or_default();
        let Some(reach) = words::reach(script) else {
            return Ok(None);
        };
        let request = said.first().cloned().unwrap_or_default();
        self.forget_scripts_of_an_earlier_request(said);
        let has_unsaid = words::written(script)
            .iter()
            .any(|text| letters(text).chars().count() > 1 && !said_by_person(text, said));
        let is_waiting = self.draft.is_some() || self.scripted.is_some();
        if reach == Reach::Types && !has_unsaid && !is_waiting {
            return Ok(None);
        }
        let answer = match answered(args)? {
            None => {
                return Ok(Some(json!({
                    "ok":false, "command":"run", "actionExecuted":false, "notDone":JUDGE_SCRIPT
                })))
            }
            Some("other") => {
                if has_unsaid {
                    let earlier = self
                        .scripted
                        .take()
                        .map_or_else(String::new, |old| old.text);
                    let text = [earlier.as_str(), script].join("\n");
                    self.scripted = Some(Scripted { text, request });
                }
                return Ok(None);
            }
            answer => answer,
        };
        let field = self
            .draft
            .as_ref()
            .map(|draft| field_text(draft, call).unwrap_or_else(|| draft.typed.clone()));
        let given = |key: &str| args[key].as_str().filter(|text| !text.trim().is_empty());
        let earlier = self.scripted.as_ref().map_or("", |old| old.text.as_str());
        let body = given("body").map(str::to_owned).or_else(|| field.clone());
        let body = body
            .filter(|body| {
                field
                    .as_ref()
                    .is_some_and(|field| letters(field) == letters(body))
                    || words::holds(script, body)
                    || words::holds(earlier, body)
            })
            .ok_or("Set body to the exact text the script sends.")?;
        let is_from_field = field.as_ref().is_some_and(|field| *field == body);
        let to = match self.draft.as_ref().filter(|_| is_from_field) {
            Some(draft) => draft.to.clone(),
            None => given("to").ok_or("Set to to the recipient.")?.to_owned(),
        };
        self.scripted = None;
        let draft = self.draft.take_if(|_| is_from_field);
        if said_by_person(&body, said) || self.is_approved(answer, &body, &request) {
            return Ok(None);
        }
        let app = draft
            .as_ref()
            .map_or_else(|| to.clone(), |draft| draft.app.clone());
        Ok(Some(self.hold(args, draft, (&to, &app, body), request)))
    }

    pub(super) fn release(&mut self, body: &str, call: &Call<'_>) -> Result<Value, NotRun> {
        let held = self
            .held
            .take_if(|held| held.body == body)
            .ok_or(NotRun::Changed)?;
        let is_unchanged = held.draft.as_ref().is_none_or(|draft| {
            field_text(draft, call).unwrap_or_else(|| draft.typed.clone()) == held.body
                && title_now(draft, call).is_none_or(|title| title == draft.to)
        });
        if !is_unchanged {
            return Err(NotRun::Changed);
        }
        Ok(held.args)
    }
}

fn answered(args: &Value) -> Result<Option<&str>, String> {
    match args["draft"].as_str() {
        Some(answer) if !ANSWERS.contains(&answer) => {
            Err(format!("draft must be one of {}.", ANSWERS.join(", ")))
        }
        answer => Ok(answer),
    }
}

pub(super) fn script(
    args: &Value,
    said: &[String],
    state: &mut NamespaceData,
    call: &Call<'_>,
) -> Result<Option<Value>, String> {
    state.sending.check_script(args, said, call)
}

pub(super) fn guard(
    args: &Value,
    said: &[String],
    state: &mut NamespaceData,
    call: &Call<'_>,
) -> Result<Option<Value>, String> {
    if !Action::of(args).is_some_and(|action| action.may_send(args)) {
        return Ok(None);
    }
    let Some(scope) = args["ref"]
        .as_str()
        .and_then(|field| state.scope(field).ok())
        .cloned()
    else {
        return Ok(None);
    };
    state.sending.check(args, &scope, said, call)
}
