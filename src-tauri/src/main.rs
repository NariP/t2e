use std::path::PathBuf;
use t2e::{
    artifacts, chrome, dev, onboarding, organizations,
    profile::{self, ProfileRoot},
    remote, storage, workspace,
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

fn raise_file_limit() {
    use rustix::process::{getrlimit, setrlimit, Resource};
    let mut limit = getrlimit(Resource::Nofile);
    let target = limit.maximum.unwrap_or(u64::MAX).min(10240);
    if limit.current.is_some_and(|value| value < target) {
        limit.current = Some(target);
        if let Err(reason) = setrlimit(Resource::Nofile, limit) {
            eprintln!("Could not raise the file descriptor limit: {reason}");
        }
    }
}

fn context() -> tauri::Context {
    tauri::generate_context!()
}

fn show_upgrade_notice(language: String, theme: String) {
    use std::sync::{Arc, Mutex};
    use t2e::upgrade_notice::{script, PAGE, SIZE};
    let latest = Arc::new(Mutex::new(String::new()));
    let draw = {
        let latest = latest.clone();
        move |window: &tauri::WebviewWindow| {
            let line = latest.lock().map(|line| line.clone()).unwrap_or_default();
            let _ = window.eval(script(&language, &theme, &line));
        }
    };
    let started = tauri::Builder::default()
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let loaded = draw.clone();
            let window =
                WebviewWindowBuilder::new(app, "upgrade-notice", WebviewUrl::App(PAGE.into()))
                    .title(app.config().product_name.as_deref().unwrap_or("t2e"))
                    .inner_size(SIZE.0, SIZE.1)
                    .resizable(false)
                    .decorations(false)
                    .transparent(true)
                    .always_on_top(true)
                    .skip_taskbar(true)
                    .incognito(true)
                    .center()
                    .on_page_load(move |window, payload| {
                        if payload.event() == tauri::webview::PageLoadEvent::Finished {
                            loaded(&window);
                        }
                    })
                    .build()?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                for line in std::io::stdin().lines().map_while(Result::ok) {
                    if let Ok(mut latest) = latest.lock() {
                        *latest = line;
                    }
                    draw(&window);
                }
                handle.exit(0);
            });
            Ok(())
        })
        .run(context());
    if let Err(error) = started {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

fn main() {
    if let Some((language, theme)) = t2e::upgrade_notice::requested() {
        show_upgrade_notice(language, theme);
        return;
    }
    if let Some(code) = t2e::heavy_gate::headless() {
        std::process::exit(code);
    }
    raise_file_limit();
    if let Some(result) = organizations::background::headless() {
        if let Err(e) = result {
            eprintln!("{e}");
            std::process::exit(1)
        }
        return;
    }

    if let Some(outcome) = t2e::inbox::collector::headless_requested() {
        if let Err(message) = outcome {
            eprintln!("{message}");
            std::process::exit(1);
        }
        return;
    }
    if chrome::run_native_host_if_requested() {
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(t2e::renderer::replies::Replies::default())
        .manage(storage::Maintenance::default())
        .manage(t2e::simulator::Simulator::shared().clone())
        .manage(t2e::external_logs::Monitor::default())
        .manage(t2e::language::packs::manager())
        .manage(t2e::desktop_pet::Pet::default())
        .manage(t2e::command_bar::CommandBar::default())
        .manage(remote::Remote::shared().clone())
        .register_asynchronous_uri_scheme_protocol(
            organizations::pages::SCHEME,
            |host, request, responder| {
                let webview = host.webview_label().to_owned();
                tauri::async_runtime::spawn_blocking(move || {
                    responder.respond(organizations::pages::answer(&webview, &request))
                });
            },
        )
        .menu(t2e::app_menu::build)
        .on_menu_event(|app, event| t2e::app_menu::handle(app, &event))
        .setup(|app| {
            storage::attach_updater(app.handle().clone());
            let path = dev::profile_path(
                &app.path().app_data_dir()?,
                std::env::var_os("T2E_PROFILE_ROOT").map(PathBuf::from),
                dev::isolated(),
            )?;
            let notice = t2e::upgrade_notice::watch(&path);
            let started = ProfileRoot::start(path.clone());
            drop(notice);
            let root = match started {
                Ok(root) => root,
                Err(error) => {
                    eprintln!("{error}");
                    let path = path.canonicalize().unwrap_or(path);
                    workspace::migrations::show_start_failure(&path, &error);
                    std::process::exit(1);
                }
            };
            t2e::simulator::install(&root.0).map_err(std::io::Error::other)?;
            t2e::simulator::use_resources(app.path().resource_dir()?.join("simulator"));
            t2e::language::packs::attach(app.handle().clone());
            t2e::browser::attach(app.handle().clone());
            t2e::agent_desktop::use_binary(
                app.path()
                    .resource_dir()?
                    .join("agent-desktop/agent-desktop"),
            );
            t2e::chrome::engine::use_engine(
                app.path().resource_dir()?.join("browser-engine/engine.mjs"),
            );
            t2e::workspace::dev_servers::use_helper(
                app.path()
                    .resource_dir()?
                    .join("agent-bridge/dev-servers.mjs"),
            );
            let templates = app.path().resource_dir()?.join("connector-templates");
            if let Err(e) = t2e::artifacts::remove_withdrawn(&root.0) {
                eprintln!("withdrawn packages: {e}");
            }
            if let Err(e) = t2e::artifacts::restore_addon_names(&root.0) {
                eprintln!("add-on names: {e}");
            }
            if let Err(e) = t2e::artifacts::replace_retired(&root.0, &templates) {
                eprintln!("connector templates: {e}");
            }
            if let Err(e) = t2e::artifacts::declare_credential_headers(&root.0) {
                eprintln!("connector credentials: {e}");
            }
            t2e::artifacts::templates::use_folder(templates);
            let store = root.webview_id();
            if !dev::isolated() {
                if let Ok((_, true)) = t2e::clock::refresh_user_zone(&root.0) {
                    rfd::MessageDialog::new()
                        .set_title("Computer time zone unavailable")
                        .set_description(
                            "t2e is using UTC because the computer time zone could not be read.",
                        )
                        .show();
                }
                if let Err(error) = workspace::migrations::show_schedule_zone_upgrade(&root.0) {
                    eprintln!("Schedule time zone notice: {error}");
                }
            }
            if !dev::isolated() {
                chrome::resume_if_registered(&root.0).map_err(std::io::Error::other)?;
            }
            storage::creative::start(app.handle(), &root.0);
            t2e::jobs::start_wakes(app.handle(), &root.0);
            if !dev::isolated() {
                t2e::organizations::project_git::park_archived_in_background(&root.0);
            }
            t2e::routines::start(app.handle(), &root.0);
            t2e::workspace::tools::workflows::start(app.handle(), &root.0);
            t2e::changes::start(app.handle(), &root.0);
            remote::restore(app.handle(), &root.0);
            let resume_root = root.0.clone();
            app.manage(root);
            if !dev::isolated() {
                for thread in t2e::workspace::model::take_resumable() {
                    let handle = app.handle().clone();
                    let path = resume_root.clone();
                    tauri::async_runtime::spawn(async move {
                        let state = handle.state::<ProfileRoot>();
                        if let Err(reason) =
                            t2e::workspace::workspace_drain(handle.clone(), state, thread.clone())
                                .await
                        {
                            let _ = t2e::workspace::model::resume_failed(&path, &thread, &reason);
                        }
                    });
                }
            }
            if !dev::isolated() {
                t2e::external_logs::start(app.handle());
            }
            t2e::desktop_pet::restore(app.handle(), &app.state::<ProfileRoot>());
            if !dev::isolated() {
                storage::start_power_schedule(app.handle());
            }
            let builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .disable_drag_drop_handler()
                    .on_navigation(|url| {
                        t2e::browser::window_navigation(url, cfg!(debug_assertions))
                    })
                    .title(app.config().product_name.as_deref().unwrap_or("t2e"))
                    .inner_size(1380.0, 920.0)
                    .min_inner_size(780.0, 640.0)
                    .data_store_identifier(store);
            let builder = if app.config().identifier.ends_with(".dev") {
                builder.initialization_script("document.documentElement.dataset.appChannel='dev';")
            } else {
                builder
            };
            #[cfg(target_os = "macos")]
            let builder = builder
                .decorations(true)
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(14.0, 20.0));
            builder.build()?;
            t2e::command_bar::restore(app.handle(), &app.state::<ProfileRoot>());
            Ok(())
        })
        .invoke_handler({
            let dispatch: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                t2e::external_logs::skills::runner_skills,
                t2e::external_logs::skills::runner_commands,
                t2e::external_logs::skills::runner_skill_change,
                t2e::external_logs::external_choose,
                t2e::external_logs::search_external_sessions,
                t2e::external_logs::sync_external_session,
                t2e::external_logs::external_sources,
                t2e::simulator::simulator_control,
                t2e::jobs::jobs_control,
                t2e::workspace::tools::workflows::workflow_card,
                t2e::p2_commands::custom_providers_list,
                t2e::p2_commands::custom_provider_register,
                t2e::p2_commands::custom_provider_delete,
                t2e::p2_commands::custom_provider_profiles_list,
                t2e::p2_commands::custom_provider_profile_add,
                t2e::p2_commands::custom_provider_profile_switch,
                t2e::p2_commands::custom_provider_profile_delete,
                t2e::p2_commands::custom_provider_check_capabilities,
                t2e::p2_commands::workspace_build_lock_status,
                t2e::p2_commands::skill_improvement_score_candidates,
                t2e::p2_commands::skill_improvement_observe,
                t2e::p2_commands::skill_improvement_proposals,
                t2e::p2_commands::skill_improvement_list_org,
                t2e::p2_commands::skill_improvement_decide,
                t2e::p2_commands::skill_improvement_verify,
                t2e::p2_commands::swarm_board_create,
                t2e::p2_commands::swarm_board_create_task,
                t2e::p2_commands::swarm_board_claim_task,
                t2e::p2_commands::swarm_board_complete_task,
                t2e::p2_commands::swarm_board_post_message,
                t2e::p2_commands::swarm_board_unread_mentions,
                t2e::p2_commands::swarm_board_ack_mentions,
                t2e::p2_commands::swarm_board_status,
                t2e::p2_commands::codemode_batch_preflight,
                t2e::routines::routines_control,
                t2e::today::overview::today_overview,
                t2e::today::today_control,
                t2e::today::balance::usage_balances,
                t2e::usage::catalog::model_catalog,
                t2e::usage::renderer_report::get_usage,
                t2e::usage::quota::usage_refresh_quota,
                t2e::browser::billing::billing_selection,
                t2e::today::dialogue::today_dialogue,
                remote::remote_control,
                remote::previews::preview_create,
                remote::previews::preview_list,
                remote::previews::preview_open,
                artifacts::run_artifact_action,
                artifacts::artifact_library,
                t2e::workspace::tools::connector_drafts::connector_draft_review,
                t2e::workspace::tools::connector_drafts::connector_draft_decide,
                t2e::workspace::tools::addon_drafts::addon_draft_review,
                t2e::workspace::tools::addon_drafts::addon_draft_decide,
                artifacts::google::google_import_client,
                artifacts::google::google_authorize,
                artifacts::google::google_cancel,
                artifacts::google::google_receipts,
                artifacts::telegram::telegram_account,
                artifacts::mcp::mcp_connections,
                artifacts::script::artifact_script,
                t2e::flows::bot_flow,
                artifacts::market::artifact_market,
                artifacts::preview_artifact_git,
                artifacts::pick_artifact_folder,
                chrome::chrome_pair_start,
                chrome::chrome_reveal_extension,
                chrome::chrome_pair_status,
                chrome::links::chrome_link_settings,
                chrome::chrome_open_url,
                chrome::chrome_review_receipts,
                t2e::browser::browser_control,
                t2e::browser::chrome_import::browser_chrome_import,
                t2e::browser::forms::browser_form,
                t2e::browser::login::browser_login,
                t2e::browser::page::browser_page,
                t2e::browser::page_script::addon_page_script,
                chrome::chrome_pair_revoke,
                t2e::renderer::discovery::discover_connector,
                t2e::renderer::deployment::commands::deployment_dashboard,
                t2e::renderer::deployment::commands::cloud_build_regions,
                t2e::renderer::deployment::commands::cloud_build_list,
                t2e::renderer::deployment::commands::cloud_build_prepare,
                t2e::renderer::deployment::commands::cloud_build_commit,
                t2e::renderer::deployment::commands::cloud_release_list,
                t2e::renderer::deployment::commands::cloud_release_prepare,
                t2e::renderer::deployment::commands::cloud_release_commit,
                t2e::renderer::deployment::commands::github_actions_list,
                t2e::renderer::deployment::commands::github_actions_schema,
                t2e::renderer::deployment::commands::github_actions_prepare,
                t2e::renderer::deployment::commands::github_actions_commit,
                t2e::renderer::catalog::connector_catalog,
                t2e::renderer::catalog::validate_connectors,
                t2e::renderer::catalog::import_connectors,
                t2e::renderer::catalog::add_connector,
                t2e::renderer::terminals::terminal_start,
                t2e::renderer::terminals::terminal_read,
                t2e::renderer::terminals::terminal_resize,
                t2e::renderer::terminals::terminal_write,
                t2e::renderer::terminals::terminal_close,
                t2e::renderer::terminals::terminal_list,
                t2e::renderer::terminals::mcp_login,
                t2e::renderer::replies::reply_snapshot,
                t2e::renderer::replies::task_progress,
                t2e::renderer::feedback::message_feedback,
                t2e::renderer::read_app_data,
                t2e::renderer::save_app_data,
                t2e::renderer::mutate_app_record,
                onboarding::engines::engines_status,
                onboarding::profiles::runner_profiles_status,
                onboarding::profiles::runner_profile_create,
                onboarding::profiles::runner_profile_activate,
                onboarding::profiles::runner_profile_update,
                onboarding::profiles::runner_profile_logout,
                onboarding::profiles::runner_profile_delete,
                onboarding::onboarding_connect,
                onboarding::onboarding_login_start,
                onboarding::onboarding_login_cancel,
                onboarding::onboarding_login_submit_code,
                onboarding::onboarding_candidates,
                organizations::gh_accounts::gh_accounts,
                organizations::gh_login::gh_login_start,
                organizations::gh_login::gh_login_cancel,
                organizations::gh_login::gh_login_open,
                organizations::store_key,
                organizations::vault::vault_control,
                organizations::vault_transfer::choose_vault_transfer,
                organizations::vault_transfer::apply_vault_transfer,
                organizations::renderer_git::project_diff,
                organizations::renderer_git::session_git,
                organizations::renderer_git::code_view,
                organizations::project_git::project_git,
                t2e::workspace::dev_servers::dev_servers,
                organizations::git_actions::project_git_action,
                organizations::env_import::choose_env_credentials,
                organizations::env_import::choose_password_csv,
                organizations::env_import::import_env_credentials,
                storage::renderer_files::project_artifacts,
                storage::renderer_files::artifact_preview,
                storage::renderer_files::attachment_image,
                storage::renderer_files::attachment_media,
                storage::renderer_files::media_download,
                storage::media_host::media_begin,
                storage::media_host::media_append,
                storage::media_host::media_finish,
                storage::media_host::media_abort,
                storage::media_host::media_selection,
                storage::media_host::media_list,
                storage::media_host::media_chunk,
                storage::media_host::archived_preview,
                storage::media_host::archived_clean,
                t2e::tickets::ticket_review,
                t2e::tickets::ticket_commit,
                t2e::tickets::ticket_cancel,
                t2e::weather_location::weather_location,
                t2e::weather_location::weather_places,
                t2e::weather_location::weather_forecast,
                storage::creative::creative_index,
                storage::creative::creative_action,
                t2e::desktop_pet::pet_set,
                t2e::desktop_pet::pet_status,
                t2e::desktop_pet::pet_drag,
                t2e::desktop_pet::pet_motion,
                t2e::desktop_pet::pet_close,
                t2e::desktop_pet::pet_open,
                t2e::inbox::inbox_action,
                t2e::inbox::collector::collector_status,
                t2e::inbox::collector::collector_set,
                t2e::inbox::inbox_sync,
                t2e::inbox::inbox_reply,
                t2e::agent_desktop::open_accessibility_settings,
                storage::project_host::output_chunk,
                storage::project_host::output_reveal,
                storage::project_host::output_review,
                storage::project_host::output_trash,
                storage::storage_notice,
                storage::storage_review,
                storage::storage_clean_reviewed,
                storage::sleep_settings,
                storage::sleep_manual,
                storage::release_status,
                storage::release_install,
                storage::system_status,
                t2e::changes::change_events_active,
                workspace::workspace_query,
                workspace::workspace_mutate,
                workspace::workspace_pick_folder,
                workspace::tools::projects::folders::workspace_project_folder,
                workspace::stop_work,
                workspace::model::fallback::workspace_run,
                workspace::workspace_drain,
                workspace::review::workspace_review,
                t2e::command_bar::command_bar_state,
                t2e::command_bar::command_bar_submit,
                t2e::command_bar::command_bar_decide,
                t2e::command_bar::command_bar_stop,
                t2e::command_bar::command_bar_dismiss,
                t2e::command_bar::command_bar_clear,
                t2e::command_bar::command_bar_pick,
                t2e::command_bar::command_bar_prefetch,
                t2e::command_bar::overlay_settings,
                t2e::command_bar::overlay_settings_set,
                t2e::command_bar::overlay_window_forget,
                t2e::command_bar::overlay_shortcut_forget,
                t2e::command_bar::command_bar_fit,
                t2e::command_bar::command_bar_drag,
                t2e::command_bar::command_bar_draft,
                t2e::command_bar::command_bar_offer,
                t2e::command_bar::command_bar_input,
                t2e::command_bar::command_bar_reset,
                t2e::command_bar::command_bar_set,
                t2e::speech_input::speech_input_start,
                t2e::speech_input::speech_input_stop,
                t2e::language::read_language_pack,
                t2e::language::packs::language_pack_status,
                t2e::language::packs::start_language_pack,
                t2e::language::packs::cancel_language_pack,
                t2e::language::packs::delete_language_pack,
                t2e::language::packs::choose_language,
                profile::read_profile_section,
                profile::write_profile_section
            ];
            move |request: tauri::ipc::Invoke<tauri::Wry>| {
                let view = request.message.webview_ref();
                if !view.url().is_ok_and(|url| {
                    t2e::command_bar::window_permits(
                        view.label(),
                        request.message.command(),
                        &url,
                        cfg!(debug_assertions),
                    )
                }) {
                    request
                        .resolver
                        .reject("Only the desktop interface can use this command");
                    return true;
                }
                if dev::isolated() && !dev::permits(request.message.command()) {
                    request
                        .resolver
                        .reject("This action is disabled in the isolated development window.");
                    return true;
                }
                dispatch(request)
            }
        })
        .build(context())
        .expect("Could not start t2e")
        .run(|_, event| {
            if let tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } = &event
            {
                t2e::speech_input::cancel_window(label);
            }
            if matches!(event, tauri::RunEvent::Exit) {
                t2e::renderer::terminals::Terminals::shared().shutdown();
                onboarding::login::Logins::shared().shutdown();
                organizations::gh_login::shutdown();
                t2e::workspace::tools::workflows::shutdown();
                t2e::simulator::Simulator::shared().shutdown();
                t2e::remote::Remote::shared().shutdown();
            }
        });
}
