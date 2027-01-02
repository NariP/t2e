use super::{
    execution::HttpAction,
    manifest::{Action, Operation},
};
pub use crate::artifacts::oci::RegionalCli;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use url::Url;

type Result<T> = std::result::Result<T, String>;
type Fields = BTreeMap<String, String>;
type Matches = BTreeMap<String, Value>;
type Query = Vec<(String, String)>;

const STATUS: &str = "status";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Deployment {
    path: Vec<String>,
    pub cli: Option<RegionalCli>,
    lookup: Option<Lookup>,
    status: Vec<Listing>,
    #[serde(default)]
    actions: BTreeMap<String, Decision>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Lookup {
    take: BTreeMap<String, Take>,
    error: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Take {
    at: String,
    #[serde(default)]
    segment: bool,
    #[serde(default)]
    prefix: String,
    fallback: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Listing {
    path: String,
    #[serde(default)]
    query: Query,
    #[serde(default)]
    checks: Vec<Check>,
    each: String,
    #[serde(default)]
    single: bool,
    #[serde(default)]
    when: Matches,
    #[serde(default)]
    numeric_id: bool,
    row: Row,
    #[serde(default)]
    actions: Vec<String>,
    nested: Option<Box<Nested>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Nested {
    when: Matches,
    carry: Fields,
    list: Listing,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Row {
    text: Fields,
    copy: Fields,
    fill: Fields,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    #[serde(default)]
    inputs: BTreeMap<String, Input>,
    review: Vec<Review>,
    send: Vec<Write>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Input {
    Exact,
    Digits { error: String },
    Integer { error: String },
    Ref { error: String },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Review {
    path: String,
    #[serde(default)]
    query: Query,
    checks: Vec<Check>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Check {
    any_of: Option<String>,
    fields: Matches,
    error: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Write {
    #[serde(default)]
    when: Matches,
    path: String,
    #[serde(default)]
    query: Query,
    body: Value,
}

pub fn atom(v: &str) -> bool {
    !v.is_empty()
        && v.len() <= 160
        && v.as_bytes()[0].is_ascii_alphanumeric()
        && v.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
}

fn text(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(v) => v.as_u64().map(|n| n.to_string()).unwrap_or_default(),
        None => String::new(),
    }
}

fn items<'a>(source: &'a Value, pointer: &str) -> Vec<&'a Value> {
    let Some((before, after)) = pointer.split_once("/*") else {
        return source
            .pointer(pointer)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .collect();
    };
    source
        .pointer(before)
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(Map::values)
        .flat_map(|group| items(group, after))
        .collect()
}

struct Scope<'a> {
    args: &'a Value,
    inputs: Option<&'a BTreeMap<String, Input>>,
    values: BTreeMap<String, Value>,
}

impl Scope<'_> {
    fn selected(&self) -> Result<&str> {
        self.args["id"]
            .as_str()
            .filter(|s| atom(s))
            .ok_or_else(|| "Select a deployment resource.".into())
    }

    fn value(&self, name: &str) -> Result<Value> {
        if let Some(value) = self.values.get(name) {
            return Ok(value.clone());
        }
        let given = &self.args[name];
        match self.inputs.and_then(|inputs| inputs.get(name)) {
            Some(Input::Exact) => Ok(given.clone()),
            Some(Input::Digits { error }) => self
                .selected()?
                .parse::<u64>()
                .map(Value::from)
                .map_err(|_| error.clone()),
            Some(Input::Integer { error }) => {
                given.as_u64().map(Value::from).ok_or_else(|| error.clone())
            }
            Some(Input::Ref { error }) => given
                .as_str()
                .filter(|s| s.len() < 256 && s.split('/').all(atom))
                .map(Value::from)
                .ok_or_else(|| error.clone()),
            None if name == "id" => self.selected().map(Value::from),
            None => Err("Unknown deployment value.".into()),
        }
    }

    fn text(&self, template: &str) -> Result<String> {
        let mut out = String::new();
        let mut rest = template;
        while let Some((before, tail)) = rest.split_once("{{") {
            let (name, after) = tail
                .split_once("}}")
                .ok_or("Invalid deployment template.")?;
            out.push_str(before);
            out.push_str(&text(Some(&self.value(name)?)));
            rest = after;
        }
        out.push_str(rest);
        Ok(out)
    }

    fn fill(&self, template: &Value) -> Result<Value> {
        Ok(match template {
            Value::String(s) => match s.strip_prefix("{{").and_then(|s| s.strip_suffix("}}")) {
                Some(name) if !name.contains("{{") => self.value(name)?,
                _ => Value::String(self.text(s)?),
            },
            Value::Array(list) => list.iter().map(|v| self.fill(v)).collect::<Result<_>>()?,
            Value::Object(map) => Value::Object(
                map.iter()
                    .map(|(k, v)| Ok((k.clone(), self.fill(v)?)))
                    .collect::<Result<_>>()?,
            ),
            _ => template.clone(),
        })
    }

    fn expected<'m>(&self, fields: &'m Matches) -> Result<Vec<(&'m str, Value)>> {
        fields
            .iter()
            .map(|(pointer, value)| Ok((pointer.as_str(), self.fill(value)?)))
            .collect()
    }

    fn check(&self, checks: &[Check], live: &Value) -> Result<()> {
        for check in checks {
            let expected = self.expected(&check.fields)?;
            let holds = match &check.any_of {
                Some(pointer) => items(live, pointer).iter().any(|v| matches(v, &expected)),
                None => matches(live, &expected),
            };
            if !holds {
                return Err(check.error.clone());
            }
        }
        Ok(())
    }
}

fn matches(live: &Value, expected: &[(&str, Value)]) -> bool {
    expected
        .iter()
        .all(|(pointer, value)| !value.is_null() && live.pointer(pointer) == Some(value))
}

struct Client<F> {
    call: HttpAction,
    send: F,
}

impl<F: FnMut(&HttpAction) -> Result<Value>> Client<F> {
    fn request(
        &mut self,
        scope: &Scope,
        path: &str,
        query: &Query,
        body: Option<Value>,
    ) -> Result<Value> {
        let mut call = self.call.clone();
        let mut target = Url::parse(&format!(
            "{}{}",
            call.url.origin().ascii_serialization(),
            scope.text(path)?
        ))
        .map_err(|_| "Invalid service path.")?;
        if target.origin() != call.url.origin() {
            return Err("Wrong deployment origin.".into());
        }
        for (key, value) in query {
            let value = scope.text(value)?;
            if !value.is_empty() {
                target.query_pairs_mut().append_pair(key, &value);
            }
        }
        call.url = target;
        call.method = if body.is_some() { "POST" } else { "GET" };
        call.body = body;
        (self.send)(&call)
    }

    fn list(&mut self, scope: &mut Scope, listing: &Listing, out: &mut Vec<Value>) -> Result<()> {
        let live = self.request(scope, &listing.path, &listing.query, None)?;
        scope.check(&listing.checks, &live)?;
        let found = if listing.single {
            live.pointer(&listing.each).into_iter().collect()
        } else {
            items(&live, &listing.each)
        };
        let when = scope.expected(&listing.when)?;
        for item in found {
            if !matches(item, &when) {
                continue;
            }
            let row = listing.row.read(scope, item, &listing.actions)?;
            let id = text(row.get("id"));
            if listing.numeric_id && (id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit())) {
                continue;
            }
            out.push(row);
            let Some(nested) = &listing.nested else {
                continue;
            };
            if !matches(item, &scope.expected(&nested.when)?) {
                continue;
            }
            scope.values.insert("parentId".into(), Value::from(id));
            let start = out.len();
            self.list(scope, &nested.list, out)?;
            for child in &mut out[start..] {
                for (key, pointer) in &nested.carry {
                    child[key] = if key == "id" {
                        Value::from(text(item.pointer(pointer)))
                    } else {
                        item.pointer(pointer).cloned().unwrap_or_default()
                    };
                }
            }
        }
        Ok(())
    }

    fn decide(&mut self, scope: &Scope, decision: &Decision) -> Result<Value> {
        let mut live = Value::Null;
        for review in &decision.review {
            live = self.request(scope, &review.path, &review.query, None)?;
            scope.check(&review.checks, &live)?;
        }
        for write in &decision.send {
            if matches(&live, &scope.expected(&write.when)?) {
                let body = scope.fill(&write.body)?;
                return self.request(scope, &write.path, &write.query, Some(body));
            }
        }
        Err("This deployment action is unavailable.".into())
    }
}

impl Row {
    fn read(&self, scope: &Scope, item: &Value, actions: &[String]) -> Result<Value> {
        let mut row = json!({ "actions": actions });
        for (key, pointer) in &self.text {
            row[key] = Value::from(text(item.pointer(pointer)));
        }
        for (key, pointer) in &self.copy {
            row[key] = item.pointer(pointer).cloned().unwrap_or_default();
        }
        for (key, template) in &self.fill {
            row[key] = Value::from(scope.text(template)?);
        }
        Ok(row)
    }
}

impl Deployment {
    pub fn validate(&self) -> Result<()> {
        let decided = self.actions.iter().all(|(id, action)| {
            id != STATUS
                && !action.review.is_empty()
                && action
                    .review
                    .iter()
                    .all(|r| !r.checks.is_empty() && r.checks.iter().all(|c| !c.fields.is_empty()))
                && action.send.last().is_some_and(|w| w.when.is_empty())
        });
        let offered = self
            .status
            .iter()
            .flat_map(|l| &l.actions)
            .all(|id| self.actions.contains_key(id));
        if self.path.is_empty() || self.status.is_empty() || !decided || !offered {
            return Err("Invalid deployment declaration".into());
        }
        Ok(())
    }

    pub fn target<'a>(&self, path: &'a str) -> Option<&'a str> {
        let segments: Vec<_> = path.strip_prefix('/')?.split('/').collect();
        let fits = segments.len() == self.path.len()
            && segments
                .iter()
                .zip(&self.path)
                .all(|(given, declared)| atom(given) && (declared == "_" || declared == given));
        segments.last().copied().filter(|_| fits)
    }

    pub fn allowed(&self, a: &Action) -> bool {
        let operation = if a.id == STATUS {
            Operation::Read
        } else if self.actions.contains_key(&a.id) {
            Operation::Create
        } else {
            return false;
        };
        a.operation == operation && self.target(&a.path).is_some()
    }

    pub fn run(
        &self,
        mut call: HttpAction,
        op: &str,
        send: impl FnMut(&HttpAction) -> Result<Value>,
    ) -> Result<Value> {
        let args = call.body.take().unwrap_or(Value::Null);
        let path = call.url.path().to_owned();
        let target = self.target(&path).ok_or("Unsupported deployment scope.")?;
        let decision = self.actions.get(op);
        let mut scope = Scope {
            args: &args,
            inputs: decision.map(|d| &d.inputs),
            values: BTreeMap::from([
                ("path".into(), Value::from(path.as_str())),
                ("target".into(), Value::from(target)),
            ]),
        };
        let mut client = Client { call, send };
        if let Some(lookup) = &self.lookup {
            let live = client.request(&scope, "{{path}}", &vec![], None)?;
            for (name, take) in &lookup.take {
                let found = live
                    .pointer(&take.at)
                    .and_then(Value::as_str)
                    .filter(|s| s.starts_with(&take.prefix) && (!take.segment || atom(s)));
                let value = match (found, &take.fallback) {
                    (Some(value), _) => value.to_owned(),
                    (None, Some(fallback)) => scope.text(fallback)?,
                    (None, None) => return Err(lookup.error.clone()),
                };
                scope.values.insert(name.clone(), Value::from(value));
            }
        }
        if op == STATUS {
            let mut out = vec![];
            for listing in &self.status {
                client.list(&mut scope, listing, &mut out)?;
            }
            return Ok(Value::Array(out));
        }
        client.decide(&scope, decision.ok_or("Unsupported deployment action.")?)
    }
}
