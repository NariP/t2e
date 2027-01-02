use super::{approval, word, Context, Result};
use serde_json::{json, Value};

pub(super) fn call(ctx: &Context, args: &Value) -> Result<Value> {
    let isolated = crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some();
    call_with(
        ctx,
        args,
        isolated,
        &crate::storage::release_status_for_tool,
        &crate::storage::install_release,
    )
}

pub(super) fn call_with(
    ctx: &Context,
    args: &Value,
    isolated: bool,
    status_check: &dyn Fn() -> Result<Option<String>>,
    installer: &dyn Fn(&str) -> Result<()>,
) -> Result<Value> {
    match word(args, "action").as_str() {
        "" | "status" => {
            let version = status_check()?;
            Ok(json!({
                "available": version.is_some(),
                "version": version,
                "isolated": isolated,
            }))
        }
        "install" => install(ctx, args, isolated, status_check, installer),
        _ => Err("Choose action: status or install.".into()),
    }
}

fn install(
    ctx: &Context,
    args: &Value,
    isolated: bool,
    status_check: &dyn Fn() -> Result<Option<String>>,
    installer: &dyn Fn(&str) -> Result<()>,
) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot install updates.".into());
    }
    if isolated {
        return Err("Updates are disabled for isolated profiles.".into());
    }
    let version = args["version"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify the update version to install.")?;
    if let Some(latest) = status_check()? {
        if latest != version {
            return Err("The available version changed. Check update status again.".into());
        }
    }
    let call_key = json!({
        "action": "install",
        "version": version,
    })
    .to_string();
    if let Some(token) = args["confirmToken"].as_str() {
        approval::check(ctx, "releases", token, &call_key)?;
        installer(version)?;
        return Ok(json!({
            "installed": true,
            "version": version,
        }));
    }
    let language = crate::language::Language::read(ctx.root);
    approval::ask(
        ctx,
        approval::Ask {
            tool: "releases",
            call: &call_key,
            title: language.fill(
                "Install app update · v{version}",
                "앱 업데이트 설치 · v{version}",
                &[("version", &version)],
            ),
            details: language.fill(
                "Version to install: {version}",
                "설치할 버전: {version}",
                &[("version", &version)],
            ),
            operation: "update",
        },
        None,
    )
}

#[cfg(test)]
#[path = "releases_tests.rs"]
mod tests;
