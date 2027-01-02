use serde_json::Value;

pub(super) fn bundled_addons() -> Result<Vec<Value>, String> {
    macro_rules! addon {
        ($folder:literal, $panel:literal) => {{
            let manifest: Value = serde_json::from_str(include_str!(concat!($folder, "/artifact.json"))).map_err(crate::err)?;
            let panel: Value = serde_json::from_str(include_str!(concat!($folder, "/", $panel))).map_err(crate::err)?;
            serde_json::json!({"manifest": manifest, "files": {$panel: panel}})
        }};
    }
    Ok(vec![
        addon!("billing-console", "panels/balance.json"),
        addon!("creative-studio", "panels/materials.json"),
        addon!("deployment-dashboard", "panels/deployments.json"),
        addon!("desktop-pet", "panels/pet.json"),
        addon!("simulator", "panels/devices.json"),
        addon!("youtube-player", "panels/player.json"),
    ])
}
