use super::{
    execution::HttpAction,
    manifest::{Action, Operation},
};
use serde_json::{json, Value};
use url::Url;
type Result<T> = std::result::Result<T, String>;
#[derive(PartialEq, Eq, Clone, Copy)]
enum Service {
    Run,
    Compute,
    Build,
    Actions,
    Vercel,
    Oracle,
    Pipeline,
}
fn atom(v: &str) -> bool {
    !v.is_empty()
        && v.len() <= 160
        && v.as_bytes()[0].is_ascii_alphanumeric()
        && v.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
}
fn service(base: &str, path: &str) -> Option<Service> {
    let segs: Vec<_> = path.strip_prefix('/')?.split('/').collect();
    if !segs.iter().all(|v| atom(v)) {
        return None;
    }
    match (base, segs.as_slice()) {
        ("https://run.googleapis.com", ["v2", "projects", _, "locations", _, "services"]) => {
            Some(Service::Run)
        }
        (
            "https://compute.googleapis.com",
            ["compute", "v1", "projects", _, "aggregated", "instances"],
        ) => Some(Service::Compute),
        ("https://cloudbuild.googleapis.com", ["v1", "projects", _, "locations", _, "builds"]) => {
            Some(Service::Build)
        }
        ("https://api.github.com", ["repos", _, _, "actions"]) => Some(Service::Actions),
        ("https://api.vercel.com", ["v9", "projects", _]) => Some(Service::Vercel),
        (x, ["20160918", "instances", _]) if region(x, "iaas.", ".oraclecloud.com").is_some() => {
            Some(Service::Oracle)
        }
        (x, ["20210630", "deployPipelines", _])
            if region(x, "devops.", ".oci.oraclecloud.com").is_some() =>
        {
            Some(Service::Pipeline)
        }
        _ => None,
    }
}
pub(super) fn uses_cli(url: &Url) -> bool {
    url.host_str()
        .is_some_and(|h| h.ends_with(".oraclecloud.com"))
}
pub fn region<'a>(origin: &'a str, prefix: &str, suffix: &str) -> Option<&'a str> {
    origin
        .strip_prefix("https://")?
        .strip_prefix(prefix)?
        .strip_suffix(suffix)
        .filter(|s| {
            !s.is_empty()
                && s.len() < 50
                && s.bytes()
                    .all(|b| b.is_ascii_lowercase() || b == b'-' || b.is_ascii_digit())
        })
}
pub fn allowed(base: &str, a: &Action) -> bool {
    let Some(s) = service(base, &a.path) else {
        return false;
    };
    if a.id == "status" {
        return a.operation == Operation::Read;
    }
    a.operation == Operation::Create
        && matches!(
            (s, a.id.as_str()),
            (Service::Build, "approve" | "reject")
                | (
                    Service::Actions,
                    "dispatch" | "approve-environment" | "reject-environment"
                )
                | (Service::Vercel, "redeploy" | "promote")
                | (Service::Pipeline, "release")
        )
}
fn value(v: &Value, k: &str) -> String {
    let item = &v[k];
    if let Some(s) = item.as_str() {
        s.to_owned()
    } else {
        item.as_u64().map(|i| i.to_string()).unwrap_or_default()
    }
}
fn rows(v: &Value, k: &str) -> Vec<Value> {
    v[k].as_array().cloned().unwrap_or_default()
}
fn one(r: &Value, id: &str, name: &str, state: &str, actions: &[&str]) -> Value {
    json!({"id":value(r,id),"title":value(r,name),"state":value(r,state),"actions":actions})
}
fn id(args: &Value) -> Result<&str> {
    args["id"]
        .as_str()
        .filter(|s| atom(s))
        .ok_or("Select a deployment resource.".into())
}
struct Client<F> {
    call: HttpAction,
    send: F,
}
impl<F: FnMut(&HttpAction) -> Result<Value>> Client<F> {
    fn request(&mut self, path: &str, body: Option<Value>) -> Result<Value> {
        let mut call = self.call.clone();
        let target = Url::parse(&format!(
            "{}{path}",
            call.url.origin().ascii_serialization()
        ))
        .map_err(|_| "Invalid service path.")?;
        if target.origin() != call.url.origin() {
            return Err("Wrong deployment origin.".into());
        }
        call.url = target;
        call.method = if body.is_some() { "POST" } else { "GET" };
        call.body = body;
        (self.send)(&call)
    }
}
pub fn run(
    mut call: HttpAction,
    op: &str,
    send: impl FnMut(&HttpAction) -> Result<Value>,
) -> Result<Value> {
    let args = call.body.take().unwrap_or(Value::Null);
    let base = call.url.origin().ascii_serialization();
    let path = call.url.path().to_owned();
    let kind = service(&base, &path).ok_or("Unsupported deployment scope.")?;
    let mut c = Client { call, send };
    match kind {
        Service::Run => {
            let result = c.request(&path, None)?;
            Ok(json!(rows(&result,"services").iter().map(|r|json!({"id":r["name"],"title":r["name"],"state":r["terminalCondition"]["state"],"actions":[]})).collect::<Vec<_>>()))
        }
        Service::Compute => {
            let result = c.request(&path, None)?;
            let mut list = vec![];
            if let Some(zones) = result["items"].as_object() {
                for zone in zones.values() {
                    for r in rows(zone, "instances") {
                        list.push(one(&r, "id", "name", "status", &[]));
                    }
                }
            }
            Ok(json!(list))
        }
        Service::Build => {
            if op == "status" {
                let result = c.request(
                    &format!("{path}?filter=status%3DPENDING&pageSize=100"),
                    None,
                )?;
                return Ok(json!(rows(&result, "builds")
                    .iter()
                    .filter(|r| r["approval"]["state"] == "PENDING")
                    .map(|r| {
                        let mut v = one(r, "id", "id", "status", &["approve", "reject"]);
                        v["version"] = r["createTime"].clone();
                        v
                    })
                    .collect::<Vec<_>>()));
            }
            let item = id(&args)?;
            let endpoint = format!("{path}/{item}");
            let live = c.request(&endpoint, None)?;
            if live["id"] != item
                || live["approval"]["state"] != "PENDING"
                || live["createTime"] != args["version"]
            {
                return Err("The build is no longer awaiting this decision.".into());
            }
            c.request(&format!("{endpoint}:approve"),Some(json!({"approvalResult":{"decision":if op=="approve"{"APPROVED"}else{"REJECTED"}}})))
        }
        Service::Actions => actions(&mut c, &path, op, &args),
        Service::Vercel => vercel(&mut c, &path, op, &args),
        Service::Oracle => {
            let result = c.request(&path, None)?;
            Ok(json!(rows(&result, "data")
                .iter()
                .map(|r| one(r, "id", "display-name", "lifecycle-state", &[]))
                .collect::<Vec<_>>()))
        }
        Service::Pipeline => {
            let result = c.request(&path, None)?;
            let r = &result["data"];
            if r["id"].as_str() != path.rsplit('/').next() {
                return Err("Oracle pipeline is unavailable.".into());
            }
            if op == "status" {
                return Ok(json!([one(
                    r,
                    "id",
                    "display-name",
                    "lifecycle-state",
                    &["release"]
                )]));
            }
            if r["id"] != id(&args)? || r["lifecycle-state"] != "ACTIVE" {
                return Err("Oracle pipeline is not active.".into());
            }
            c.request(&path, Some(json!({"pipelineId":r["id"]})))
        }
    }
}
fn actions(
    c: &mut Client<impl FnMut(&HttpAction) -> Result<Value>>,
    path: &str,
    op: &str,
    a: &Value,
) -> Result<Value> {
    if op == "status" {
        let workflows = c.request(&format!("{path}/workflows?per_page=100"), None)?;
        let mut data: Vec<Value> = rows(&workflows, "workflows")
            .iter()
            .filter(|r| r["state"] == "active")
            .map(|r| one(r, "id", "name", "state", &["dispatch"]))
            .collect();
        let runs = c.request(&format!("{path}/runs?per_page=30"), None)?;
        for r in rows(&runs, "workflow_runs") {
            let run = value(&r, "id");
            if !run.bytes().all(|b| b.is_ascii_digit()) || run.is_empty() {
                continue;
            }
            data.push(one(&r, "id", "display_title", "status", &[]));
            if r["status"] == "waiting" {
                let waiting = c.request(&format!("{path}/runs/{run}/pending_deployments"), None)?;
                for env in waiting
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|e| e["current_user_can_approve"] == true)
                {
                    data.push(json!({"id":run,"title":env["environment"]["name"],"state":"waiting","environment":env["environment"]["id"],"version":r["head_sha"],"actions":["approve-environment","reject-environment"]}));
                }
            }
        }
        return Ok(json!(data));
    }
    let number = id(a)?
        .parse::<u64>()
        .map_err(|_| "Select a GitHub Actions item.")?;
    if op == "dispatch" {
        let w = c.request(&format!("{path}/workflows/{number}"), None)?;
        if w["id"] != number || w["state"] != "active" {
            return Err("Workflow is no longer active.".into());
        }
        let r = a["branch"]
            .as_str()
            .filter(|s| {
                !s.is_empty() && s.len() < 256 && !s.starts_with('-') && s.split('/').all(atom)
            })
            .ok_or("Choose a valid workflow branch or tag.")?;
        return c.request(
            &format!("{path}/workflows/{number}/dispatches"),
            Some(json!({"ref":r})),
        );
    }
    let run = c.request(&format!("{path}/runs/{number}"), None)?;
    if run["head_sha"] != a["version"] || run["status"] != "waiting" {
        return Err("The workflow run changed after review.".into());
    }
    let pending = format!("{path}/runs/{number}/pending_deployments");
    let items = c.request(&pending, None)?;
    let environment = a["environment"].as_u64().ok_or("Choose an environment.")?;
    if !items.as_array().is_some_and(|e| {
        e.iter()
            .any(|x| x["environment"]["id"] == environment && x["current_user_can_approve"] == true)
    }) {
        return Err("This environment is no longer awaiting your review.".into());
    }
    c.request(&pending,Some(json!({"environment_ids":[environment],"state":if op=="approve-environment"{"approved"}else{"rejected"},"comment":"Reviewed in t2e"})))
}
fn vercel(
    c: &mut Client<impl FnMut(&HttpAction) -> Result<Value>>,
    path: &str,
    op: &str,
    a: &Value,
) -> Result<Value> {
    let scope = path.rsplit('/').next().ok_or("Project required.")?;
    let project = c.request(path, None)?;
    let project_id = project["id"]
        .as_str()
        .filter(|p| atom(p))
        .ok_or("Vercel project is unavailable.")?;
    let team = project["accountId"]
        .as_str()
        .filter(|s| s.starts_with("team_") && atom(s));
    let suffix = team.map(|s| format!("?teamId={s}")).unwrap_or_default();
    if op == "status" {
        let mut query = format!("/v6/deployments?projectId={project_id}&limit=30");
        if let Some(team) = team {
            query.push_str(&format!("&teamId={team}"));
        }
        let rows = c.request(&query, None)?;
        return Ok(json!(self::rows(&rows, "deployments")
            .iter()
            .map(|r| {
                let mut v = one(r, "uid", "name", "state", &["redeploy", "promote"]);
                v["version"] = r["created"].clone();
                v["project"] = json!(project_id);
                v
            })
            .collect::<Vec<_>>()));
    }
    let deployment = id(a)?;
    let r = c.request(&format!("/v13/deployments/{deployment}{suffix}"), None)?;
    if r["id"] != deployment
        || r["projectId"] != project_id
        || project_id != a["project"]
        || r["createdAt"] != a["version"]
    {
        return Err("Vercel deployment changed after review.".into());
    }
    if op == "promote" && r["target"] == "production" {
        return c.request(
            &format!("/v10/projects/{project_id}/promote/{deployment}{suffix}"),
            Some(json!({})),
        );
    }
    let mut body = json!({"deploymentId":deployment,"name":project["name"].as_str().unwrap_or(scope),"meta":{"action":op}});
    if op == "promote" || r["target"] == "production" {
        body["target"] = json!("production");
    }
    c.request(&format!("/v13/deployments{suffix}"), Some(body))
}
