use serde_json::{json, Value};
use std::{fs, path::Path};
use t2e::artifacts::HttpAction;
pub fn handle(root: &Path, r: &HttpAction) -> Result<Value, String> {
    let path = root.join("fixture-deploy.json");
    let mut state: Value = serde_json::from_slice(&fs::read(&path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let build = json!({"id":"build-1","status":"PENDING","createTime":"fixture-date","approval":{"state":if state["pending"]==true{"PENDING"}else{"REJECTED"}}});
    let workflow = json!({"id":3,"name":"Weekly build","state":"active"});
    let run =
        json!({"id":6,"display_title":"Release","status":"waiting","head_sha":"a".repeat(40)});
    let project = json!({"id":"proj_1","name":"My Vercel app","accountId":"demo"});
    let pipeline = json!({"id":"ocid1.pipeline.fixture","display-name":"Release pipeline","lifecycle-state":"ACTIVE"});
    let op = (r.url.host_str().unwrap_or(""), r.method, r.url.path());
    match op {
        ("cloudbuild.googleapis.com", "GET", "/v1/projects/studio/locations/global/builds") => {
            Ok(json!({"builds":[build]}))
        }
        (
            "cloudbuild.googleapis.com",
            "GET",
            "/v1/projects/studio/locations/global/builds/build-1",
        ) => Ok(build),
        (
            "cloudbuild.googleapis.com",
            "POST",
            "/v1/projects/studio/locations/global/builds/build-1:approve",
        ) => {
            state["pending"] = json!(false);
            fs::write(path, state.to_string()).map_err(|e| e.to_string())?;
            Ok(json!({"done":true}))
        }
        ("api.github.com", "GET", "/repos/demo/example/actions/workflows") => {
            Ok(json!({"workflows":[workflow]}))
        }
        ("api.github.com", "GET", "/repos/demo/example/actions/workflows/3") => Ok(workflow),
        ("api.github.com", "GET", "/repos/demo/example/actions/runs") => {
            Ok(json!({"workflow_runs":[run]}))
        }
        ("api.github.com", "GET", "/repos/demo/example/actions/runs/6") => Ok(run),
        ("api.github.com", "GET", "/repos/demo/example/actions/runs/6/pending_deployments") => Ok(
            json!([{"current_user_can_approve":true,"environment":{"id":9,"name":"Production"}}]),
        ),
        (
            "api.github.com",
            "POST",
            "/repos/demo/example/actions/runs/6/pending_deployments"
            | "/repos/demo/example/actions/workflows/3/dispatches",
        ) => Ok(json!({})),
        ("api.vercel.com", "GET", "/v9/projects/demo") => Ok(project),
        ("api.vercel.com", "GET", "/v6/deployments") => Ok(
            json!({"deployments":[{"uid":"deploy_1","name":"My Vercel app","state":"READY","created":42}]}),
        ),
        ("api.vercel.com", "GET", "/v13/deployments/deploy_1") => {
            Ok(json!({"id":"deploy_1","projectId":"proj_1","createdAt":42,"target":"production"}))
        }
        (
            "api.vercel.com",
            "POST",
            "/v13/deployments" | "/v10/projects/proj_1/promote/deploy_1",
        ) => Ok(json!({"id":"deployed"})),
        ("run.googleapis.com", "GET", "/v2/projects/studio/locations/us-east1/services") => {
            Ok(json!({"services":[{"name":"demo-service","terminalCondition":{"state":"READY"}}]}))
        }
        ("compute.googleapis.com", "GET", "/compute/v1/projects/studio/aggregated/instances") => {
            Ok(
                json!({"items":{"zone":{"instances":[{"id":"4","name":"small-vm","status":"RUNNING"}]}}}),
            )
        }
        (
            "iaas.us-ashburn-1.oraclecloud.com",
            "GET",
            "/20160918/instances/ocid1.compartment.fixture",
        ) => Ok(
            json!({"data":[{"id":"vm","display-name":"Oracle sandbox","lifecycle-state":"RUNNING"}]}),
        ),
        (
            "devops.us-ashburn-1.oci.oraclecloud.com",
            "GET",
            "/20210630/deployPipelines/ocid1.pipeline.fixture",
        ) => Ok(json!({"data":pipeline})),
        (
            "devops.us-ashburn-1.oci.oraclecloud.com",
            "POST",
            "/20210630/deployPipelines/ocid1.pipeline.fixture",
        ) => Ok(json!({"data":{"id":"started"}})),
        _ => Err(format!("Unrecognized fixture deployment request {op:?}")),
    }
}
