pub use store::peer;
pub mod google;
pub mod mcp;
pub mod oci;
pub mod services;
mod store;
pub mod telegram;
pub(super) use telegram as phone_transport;
pub mod templates;
pub use store::execution::{
    public_host, send_http, unconfirmed, HttpAction, NEEDS_CONFIRMATION, UNCONFIRMED,
};
pub use store::git::{at_commit, at_commit_at, InstallPreview};
pub use store::weather;
pub(crate) use store::workflow_definition;
pub(crate) use store::Context as ArtifactContext;
pub use store::{engine, manifest, market, restore_addon_names, script};

pub(crate) fn require_installed(
    root: &std::path::Path,
    bundle: &serde_json::Value,
    name: &str,
) -> Result<(), String> {
    let installed = handle(root, serde_json::json!({"op":"list","context":null}))?;
    let before_per_language_names = without_per_language_names(bundle);
    if installed.as_array().is_some_and(|items| {
        items.iter().any(|item| {
            item["origin"].is_string()
                && (item["bundle"] == *bundle || item["bundle"] == before_per_language_names)
        })
    }) {
        Ok(())
    } else {
        Err(format!("Install the {name} add-on first."))
    }
}

fn without_per_language_names(bundle: &serde_json::Value) -> serde_json::Value {
    let mut bundle = bundle.clone();
    let Some(manifest) = bundle
        .get_mut("manifest")
        .and_then(serde_json::Value::as_object_mut)
    else {
        return bundle;
    };
    manifest.remove("names");
    for list in ["panels", "headers"] {
        let entries = manifest
            .get_mut(list)
            .and_then(serde_json::Value::as_array_mut);
        for entry in entries.into_iter().flatten() {
            if let Some(entry) = entry.as_object_mut() {
                entry.remove("titles");
            }
        }
    }
    bundle
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(untagged)]
pub enum ArtifactLibraryReply {
    Items(Vec<store::Item>),
    Peers(Vec<peer::PeerSummary>),
    Item(store::Item),
    Preview(manifest::Bundle),
    ExportPath(String),
}

#[tauri::command]
pub async fn artifact_library(
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    request: serde_json::Value,
) -> Result<ArtifactLibraryReply, String> {
    let path = root.0.clone();
    let value = tauri::async_runtime::spawn_blocking(move || handle(&path, request))
        .await
        .map_err(|e| e.to_string())??;
    serde_json::from_value(value).map_err(crate::err)
}

pub fn replace_retired(
    root: &std::path::Path,
    templates: &std::path::Path,
) -> Result<usize, String> {
    store::replace_retired(root, templates)
}

pub fn remove_withdrawn(root: &std::path::Path) -> Result<usize, String> {
    store::remove_withdrawn(root)
}

pub fn declare_credential_headers(root: &std::path::Path) -> Result<usize, String> {
    store::declare_credential_headers(root)
}

pub fn handle(
    root: &std::path::Path,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    store::dispatch(
        root,
        serde_json::from_value(request).map_err(|e| e.to_string())?,
    )
}

#[tauri::command]
pub async fn preview_artifact_git(url: String) -> Result<store::git::InstallPreview, String> {
    tauri::async_runtime::spawn_blocking(move || store::git::preview(&url))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn pick_artifact_folder() -> Result<Option<store::git::InstallPreview>, String> {
    let Some(folder) = rfd::AsyncFileDialog::new()
        .set_title("Open artifact package")
        .pick_folder()
        .await
    else {
        return Ok(None);
    };
    let path = folder.path().canonicalize().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || preview_folder(&path).map(Some))
        .await
        .map_err(|e| e.to_string())?
}

pub fn preview_folder(path: &std::path::Path) -> Result<store::git::InstallPreview, String> {
    let path = path.canonicalize().map_err(|e| e.to_string())?;
    let bundle = store::read_bundle(&path)?;
    Ok(store::git::InstallPreview {
        origin: format!("local:{}", path.display()),
        bundle,
        commit: None,
    })
}

pub fn run_with_transport(
    root: &crate::profile::ProfileRoot,
    call: serde_json::Value,
    send: impl FnMut(&HttpAction) -> Result<serde_json::Value, String>,
) -> Result<serde_json::Value, String> {
    store::execution::execute(
        &root.0,
        serde_json::from_value(call).map_err(|e| e.to_string())?,
        send,
    )
}

pub fn run_local_action(
    root: &crate::profile::ProfileRoot,
    call: serde_json::Value,
) -> Result<serde_json::Value, String> {
    run_with_transport(root, call, |action| {
        if action.public_no_credentials {
            return store::execution::send_http(action, None);
        }
        let credential = crate::organizations::connector::connector_secret(
            root,
            &action.organization,
            &action.connector_id,
            &action.url,
            action.account.as_deref(),
            action.requires_auth,
        )?;
        if action.method.starts_with("CLI-") {
            let (_, bytes) = credential.ok_or("Bind the selected service account first.")?;
            return store::resources::cli(action, &bytes).map_err(store::execution::unconfirmed);
        }
        if action.auth == store::manifest::Auth::Basic {
            let (_, raw) = credential.ok_or("Connect the service account first.")?;
            let encoded = store::execution::basic(&raw)?;
            let secret = std::str::from_utf8(&raw)
                .ok()
                .and_then(|v| v.split_once(':'))
                .map(|(_, s)| s.to_owned())
                .unwrap_or_default();
            return store::execution::send_authenticated(action, Some(&encoded), &[&secret]);
        }
        if action.method == "MTPROTO" {
            let (_, bytes) = credential.ok_or("Connect the messaging account first.")?;
            return telegram::collect(&bytes, action);
        }
        if action.oracle_cli {
            let (_, profile) = credential.ok_or("Connect an Oracle CLI profile.")?;
            return oci::invoke(action, &profile).map_err(store::execution::unconfirmed);
        }
        let bearer = credential
            .map(|(id, bytes)| {
                if bytes.first() == Some(&b'{') {
                    google::resolve(&root.0, &id, &bytes, &action.url, action.method)
                } else {
                    let value =
                        std::str::from_utf8(&bytes).map_err(|_| "Invalid bearer credential")?;
                    Ok(zeroize::Zeroizing::new(value.to_owned()))
                }
            })
            .transpose()?;
        store::execution::send_http(action, bearer.as_deref().map(String::as_str))
    })
}

pub struct ResultSource {
    pub connector: String,
    pub organization: String,
    pub account: Option<String>,
}
pub fn fetch_result(
    root: &crate::profile::ProfileRoot,
    source: &ResultSource,
    location: &str,
    out: std::fs::File,
) -> Result<(), String> {
    let item = handle(
        &root.0,
        serde_json::json!({"op":"get","id":source.connector,"context":{"organization":source.organization}}),
    )?;
    let bundle: manifest::Bundle =
        serde_json::from_value(item["bundle"].clone()).map_err(|e| e.to_string())?;
    let manifest::Content::Connector {
        base_url,
        requires_auth,
        auth,
        engine: Some(engine),
        ..
    } = bundle.manifest.content
    else {
        return Err("Choose a generation connector".into());
    };
    let url = url::Url::parse(location).map_err(|_| "Invalid generation result URL")?;
    let home = url::Url::parse(&base_url).map_err(|_| "Invalid endpoint")?;
    if !engine.own_server || url.origin() != home.origin() {
        return Err("This result is not on the registered server".into());
    }
    let action = HttpAction {
        own_server: true,
        organization: source.organization.clone(),
        connector_id: source.connector.clone(),
        account: source.account.clone(),
        requires_auth,
        auth,
        ..HttpAction::public_endpoint(url)
    };
    let credential = crate::organizations::connector::connector_secret(
        root,
        &action.organization,
        &action.connector_id,
        &action.url,
        action.account.as_deref(),
        requires_auth,
    )?;
    let bearer = credential
        .map(|(_, raw)| {
            if action.auth == store::manifest::Auth::Basic {
                return store::execution::basic(&raw);
            }
            std::str::from_utf8(&raw)
                .map(|value| zeroize::Zeroizing::new(value.to_owned()))
                .map_err(|_| "Invalid bearer credential".to_owned())
        })
        .transpose()?;
    store::execution::download(&action, bearer.as_deref().map(String::as_str), out)
}

#[tauri::command]
pub async fn run_artifact_action(
    app: tauri::AppHandle,
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    call: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let path = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let origin = call["threadId"].is_string();
        let root = crate::profile::ProfileRoot(path);
        let result = run_local_action(&root, call);
        if origin && result.is_ok() {
            crate::routines::start(&app, &root.0);
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

impl HttpAction {
    pub(super) fn public_endpoint(url: url::Url) -> Self {
        Self {
            own_server: false,
            oracle_cli: false,
            public_no_credentials: false,
            url,
            organization: String::new(),
            connector_id: String::new(),
            account: None,
            requires_auth: false,
            method: "GET",
            etag: None,
            body: None,
            auth: manifest::Auth::Bearer,
            response: Default::default(),
            headers: vec![],
        }
    }
}
