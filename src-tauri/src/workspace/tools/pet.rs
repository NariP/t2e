use super::{error, word, Context, Result};
use crate::profile::ProfileRoot;
use serde_json::{json, Value};

pub(super) fn call(ctx: &Context, args: &Value) -> Result<Value> {
    call_with(
        ctx,
        args,
        &crate::desktop_pet::require,
        &crate::desktop_pet::save_window_preference,
    )
}

pub(super) fn call_with(
    ctx: &Context,
    args: &Value,
    require_pet: &dyn Fn(&ProfileRoot) -> Result<()>,
    save: &dyn Fn(&ProfileRoot, bool) -> Result<()>,
) -> Result<Value> {
    let profile = ProfileRoot(ctx.root.to_path_buf());
    let action = word(args, "action");
    if action == "status" || (action.is_empty() && args.get("enabled").is_none_or(Value::is_null)) {
        let enabled = profile
            .read("desktop-pet")
            .map_err(error)?
            .is_some_and(|v| v["enabled"] == true);
        return Ok(json!({ "enabled": enabled }));
    }
    if !action.is_empty() && action != "set" {
        return Err("Choose action: status or provide enabled: true | false.".into());
    }
    let enabled = args["enabled"]
        .as_bool()
        .ok_or("enabled must be a boolean.")?;
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot change the desktop pet.".into());
    }
    if enabled {
        require_pet(&profile)?;
    }
    save(&profile, enabled)?;
    Ok(json!({
        "enabled": enabled,
        "updated": true,
        "panelHint": "Open Settings or relaunch the Desktop Pet window if it does not update right away.",
    }))
}

#[cfg(test)]
#[path = "pet_tests.rs"]
mod tests;
