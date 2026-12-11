use super::{Context, Result, Scope};
use serde_json::Value;

pub(super) fn read(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let requested = args["org"].as_str().filter(|o| !o.is_empty());
    let org = if scope.org.is_empty() {
        requested
    } else if requested.is_some_and(|o| o != scope.org) {
        return Err("This conversation can only read its own organization's overview.".into());
    } else {
        Some(scope.org.as_str())
    };
    let root = crate::profile::ProfileRoot(ctx.root.to_path_buf());
    crate::today::overview::summary(&root, org)
}
