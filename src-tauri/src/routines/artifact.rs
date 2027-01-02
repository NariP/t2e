use serde::{Deserialize, Serialize};
use std::path::Path;
use uuid::Uuid;
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "RoutineArtifact"))]
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Reference {
    pub id: Uuid,
    #[serde(alias = "organization")]
    pub org: String,
    #[serde(default, alias = "project")]
    pub project_id: Option<String>,
}
pub fn resolve(
    root: &Path,
    organization: &str,
    project: Option<&str>,
    reference: &Reference,
) -> Result<String, String> {
    if reference.org != organization || reference.project_id.as_deref() != project {
        return Err("Scheduled artifact scope does not match this routine".into());
    }
    let row = crate::artifacts::handle(
        root,
        serde_json::json!({"op":"get","id":reference.id,"context":{"organization":organization,"project":project}}),
    )?;
    let m = &row["bundle"]["manifest"];
    if !matches!(m["kind"].as_str(), Some("workflow" | "script")) {
        return Err("Choose a workflow or script for this routine".into());
    }
    serde_json::to_string(&serde_json::json!({"artifactId":reference.id,"revision":row["revision"],"name":m["name"],"kind":m["kind"],"steps":m["steps"]})).map_err(|e|e.to_string())
}
#[cfg(test)]
#[path = "artifact_tests.rs"]
mod tests;
