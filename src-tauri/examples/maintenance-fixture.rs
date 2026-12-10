#[path = "support/creative_fixture.rs"]
mod creative_fixture;
#[path = "support/organization_fixture.rs"]
mod organization_fixture;
#[path = "support/update_fixture.rs"]
mod update_fixture;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{BufRead, Write},
    path::PathBuf,
};
use t2e::{
    artifacts, inbox,
    profile::{self, ProfileRoot},
    storage::{self, media_host, project_host},
    workspace,
};
use tauri::{
    ipc::{CallbackFn, InvokeBody, InvokeResponseBody},
    test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY},
    webview::InvokeRequest,
    WebviewWindowBuilder,
};
#[derive(Deserialize)]
struct Invocation {
    command: String,
    args: Value,
}
fn fixture_transport(root: &ProfileRoot, call: Value) -> Result<Value, String> {
    artifacts::run_with_transport(root, call, |http| {
        if http.url.host_str() != Some("fixture.example") {
            return Err("Unexpected connector host".into());
        }
        match (http.method, http.url.path()) {
            ("GET", "/notifications") => Ok(
                json!({"items":[{"id":"ticket-1","sender":"Example teammate","title":"Release review","body":"Please check the candidate?","place":"Engineering","replyTarget":"ticket-1"}]}),
            ),
            ("POST", "/reply")
                if http
                    .body
                    .as_ref()
                    .is_some_and(|b| b["target"] == "ticket-1" && b["text"] == "Looks ready") =>
            {
                Ok(json!({"ok":true}))
            }
            _ => Err("Unexpected fixture connector request".into()),
        }
    })
}
#[tauri::command]
fn inbox_sync(
    root: tauri::State<ProfileRoot>,
    organization: String,
    id: String,
) -> Result<usize, String> {
    inbox::sync_with(&root, &organization, &id, |call| {
        fixture_transport(&root, call)
    })
}
#[tauri::command]
fn inbox_reply(
    root: tauri::State<ProfileRoot>,
    organization: String,
    ticket: String,
) -> Result<(), String> {
    inbox::reply_with(&root, &organization, &ticket, |call| {
        fixture_transport(&root, call)
    })
}
#[tauri::command]
fn pick_artifact_folder(root: tauri::State<ProfileRoot>) -> Result<Value, String> {
    let preview = artifacts::preview_folder(&root.0.join("fixture-package"))?;
    serde_json::to_value(preview).map_err(|e| e.to_string())
}
#[tauri::command]
fn migration_preview(root: tauri::State<ProfileRoot>) -> Result<Value, String> {
    let source = root.0.parent().ok_or("No fixture parent")?.join("legacy");
    if !source.join("fixture-marker").is_file() {
        return Err("Missing synthetic backup marker".into());
    }
    serde_json::to_value(t2e::migration::preview_selected(&root.0, &source)?)
        .map_err(|e| e.to_string())
}
#[tauri::command]
fn simulator_control(request: Value) -> Result<Value, String> {
    if request["op"] == "list" || request["kind"] == "list" || request["op"] == "inventory" {
        Ok(json!([]))
    } else {
        Err("Simulator fixture has no connected device".into())
    }
}
#[tauri::command(async)]
fn system_status(root: tauri::State<ProfileRoot>) -> Result<storage::SystemStatus, String> {
    if cfg!(target_os = "macos") && std::env::var("T2E_TEST_READ_MAC_METRICS").as_deref() == Ok("1")
    {
        return storage::read_system(&root.0);
    }
    storage::system_status(root)
}
#[tauri::command(async)]
fn workspace_run(
    root: tauri::State<ProfileRoot>,
    request: workspace::model::Turn,
    options: Value,
) -> Result<(), String> {
    let files: Vec<&str> = options["attachments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|f| f["name"].as_str())
        .collect();
    let answer = if files.is_empty() {
        "no attachments".to_owned()
    } else {
        files.join(", ")
    };
    let opts = serde_json::from_value(options).map_err(|e| e.to_string())?;
    workspace::model::turn_with_options(
        &mut workspace::model::database(&root.0)?,
        &request,
        &opts,
        |_| Ok(format!("Fixture received {answer}")),
    )
}
fn main() -> Result<(), String> {
    let path = PathBuf::from(std::env::args_os().nth(1).ok_or("Fixture path required")?);
    if !path.join("fixture-marker").is_file() {
        return Err("Missing fixture marker".into());
    }
    std::env::set_var("T2E_PROFILE_ROOT", &path);
    let root = ProfileRoot::start(path).map_err(|e| e.to_string())?;
    t2e::simulator::install(&root.0)?;
    let maintenance = storage::Maintenance::default();
    maintenance.restore_power(&root.0);
    let app = mock_builder()
        .manage(root)
        .manage(maintenance)
        .manage(t2e::remote::Remote::default())
        .manage(t2e::organizations::process::Processes::default())
        .invoke_handler(tauri::generate_handler![
            artifacts::artifact_library,
            inbox::inbox_action,
            simulator_control,
            t2e::remote::remote_control,
            migration_preview,
            pick_artifact_folder,
            t2e::migration::migration_apply,
            t2e::migration::migration_last_report,
            t2e::migration::migration_id_page,
            t2e::migration::migration_cancel,
            t2e::youtube::youtube_library,
            storage::creative::creative_index,
            storage::creative::creative_action,
            creative_fixture::creative_fixture_tick,
            creative_fixture::store_key,
            creative_fixture::run_artifact_action,
            inbox::collector::collector_status,
            inbox_sync,
            inbox_reply,
            profile::read_profile_section,
            profile::write_profile_section,
            storage::storage_report,
            storage::storage_preview,
            storage::storage_clean,
            storage::storage_notice,
            storage::sleep_settings,
            storage::sleep_save,
            storage::sleep_manual,
            system_status,
            update_fixture::release_status,
            update_fixture::release_install,
            media_host::media_begin,
            media_host::media_append,
            media_host::media_finish,
            media_host::media_abort,
            media_host::media_selection,
            media_host::media_list,
            media_host::media_chunk,
            media_host::archived_report,
            media_host::archived_preview,
            media_host::archived_clean,
            project_host::output_list,
            project_host::output_chunk,
            project_host::output_reveal,
            project_host::output_review,
            project_host::output_trash,
            workspace_run,
            workspace::workspace_query,
            workspace::workspace_mutate
        ])
        .build(mock_context(noop_assets()))
        .map_err(|e| e.to_string())?;
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .map_err(|e| e.to_string())?;
    for line in std::io::stdin().lock().lines() {
        let invocation: Invocation =
            serde_json::from_str(&line.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        let reply = get_ipc_response(
            &webview,
            InvokeRequest {
                cmd: invocation.command,
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "tauri://localhost".parse().map_err(|_| "Bad test URL")?,
                body: InvokeBody::Json(invocation.args),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            },
        );
        let value = match reply {
            Ok(InvokeResponseBody::Json(s)) => {
                json!({"result":serde_json::from_str::<Value>(&s).map_err(|e|e.to_string())?})
            }
            Ok(InvokeResponseBody::Raw(bytes)) => json!({"result":bytes}),
            Err(e) => json!({"error":e}),
        };
        writeln!(std::io::stdout().lock(), "{value}").map_err(|e| e.to_string())?;
    }
    Ok(())
}
