use super::{Context, Result, Scope};
use serde_json::Value;

pub(super) fn read(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if let Some(project) = args.get("targetProject") {
        let project = project.as_str().ok_or("Choose a target project.")?;
        let org = super::organization(ctx.root, scope, args)?;
        let selected: Vec<i64> = match args.get("messageIds") {
            Some(ids) => serde_json::from_value(ids.clone()).map_err(|_| "Choose message IDs.")?,
            None => vec![],
        };
        let hidden = crate::today::dialogue::privacy(ctx.root, &org)?;
        let packet = crate::today::dialogue::build_continue_in_project_handoff(
            ctx.db, &org, ctx.thread, project, &selected, &hidden,
        )?;
        return serde_json::to_value(packet).map_err(super::error);
    }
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
