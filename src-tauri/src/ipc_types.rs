use std::future::Future;
use std::{
    any::TypeId,
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};
use ts_rs::{Config, TypeVisitor, TS};

struct Bindings {
    config: Config,
    types: BTreeMap<String, (TypeId, String)>,
    seen: BTreeSet<TypeId>,
}
impl TypeVisitor for Bindings {
    fn visit<T: TS + 'static + ?Sized>(&mut self) {
        if !self.seen.insert(TypeId::of::<T>()) {
            return;
        }
        if T::output_path().is_some() {
            let id = TypeId::of::<T::WithoutGenerics>();
            let name = T::ident(&self.config);
            if let Some((previous, _)) = self.types.get(&name) {
                assert_eq!(*previous, id, "two Rust types export the same name: {name}");
            } else {
                self.types.insert(name, (id, T::decl(&self.config)));
            }
        }
        T::visit_dependencies(self);
        T::visit_generics(self);
    }
}

#[test]
fn rust_ipc_types_match_the_generated_typescript() {
    let mut bindings = Bindings {
        config: Config::new().with_large_int("number"),
        types: BTreeMap::new(),
        seen: BTreeSet::new(),
    };
    bindings.visit::<crate::routines::model::Definition>();
    bindings.visit::<crate::flows::Step>();
    let mut commands = BTreeMap::new();
    fn missing<T>() -> T {
        unreachable!("used only to infer command response types")
    }
    fn direct<T: TS + 'static, E>(
        bindings: &mut Bindings,
        _: impl FnOnce() -> Result<T, E>,
    ) -> String {
        bindings.visit::<T>();
        T::name(&bindings.config)
    }
    fn suspended<T: TS + 'static, E>(
        bindings: &mut Bindings,
        _: impl Future<Output = Result<T, E>>,
    ) -> String {
        bindings.visit::<T>();
        T::name(&bindings.config)
    }

    commands.insert(
        "language_pack_status",
        direct(&mut bindings, || {
            crate::language::packs::language_pack_status(missing(), missing())
        }),
    );
    commands.insert(
        "start_language_pack",
        direct(&mut bindings, || {
            crate::language::packs::start_language_pack(missing(), missing(), missing(), missing())
        }),
    );
    commands.insert(
        "cancel_language_pack",
        direct(&mut bindings, || {
            crate::language::packs::cancel_language_pack(missing())
        }),
    );
    commands.insert(
        "delete_language_pack",
        direct(&mut bindings, || {
            crate::language::packs::delete_language_pack(missing(), missing(), missing(), missing())
        }),
    );
    commands.insert(
        "choose_language",
        direct(&mut bindings, || {
            crate::language::packs::choose_language(missing(), missing(), missing(), missing())
        }),
    );
    commands.insert(
        "read_language_pack",
        direct(&mut bindings, || {
            crate::language::read_language_pack(missing())
        }),
    );
    commands.insert(
        "command_bar_state",
        direct(&mut bindings, || {
            crate::command_bar::command_bar_state(missing(), missing(), missing(), missing())
        }),
    );
    commands.insert(
        "command_bar_submit",
        suspended(&mut bindings, async {
            crate::command_bar::command_bar_submit(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "command_bar_decide",
        direct(&mut bindings, || {
            crate::command_bar::command_bar_decide(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "command_bar_stop",
        direct(&mut bindings, || {
            crate::command_bar::command_bar_stop(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "command_bar_dismiss",
        direct(&mut bindings, || {
            crate::command_bar::command_bar_dismiss(missing(), missing())
        }),
    );
    commands.insert(
        "command_bar_clear",
        direct(&mut bindings, || {
            crate::command_bar::command_bar_clear(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "command_bar_pick",
        direct(&mut bindings, || {
            crate::command_bar::command_bar_pick(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "command_bar_prefetch",
        suspended(&mut bindings, async {
            crate::command_bar::command_bar_prefetch(missing(), missing()).await
        }),
    );
    commands.insert(
        "overlay_settings",
        direct(&mut bindings, || {
            crate::command_bar::overlay_settings(missing())
        }),
    );
    commands.insert(
        "overlay_settings_set",
        direct(&mut bindings, || {
            crate::command_bar::overlay_settings_set(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "overlay_window_forget",
        direct(&mut bindings, || {
            crate::command_bar::overlay_window_forget(missing(), missing())
        }),
    );
    commands.insert(
        "overlay_shortcut_forget",
        direct(&mut bindings, || {
            crate::command_bar::overlay_shortcut_forget(missing(), missing())
        }),
    );
    commands.insert(
        "command_bar_fit",
        direct(&mut bindings, || {
            crate::command_bar::command_bar_fit(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "command_bar_drag",
        direct(&mut bindings, || {
            crate::command_bar::command_bar_drag(missing(), missing())
        }),
    );
    commands.insert(
        "command_bar_input",
        direct(&mut bindings, || {
            crate::command_bar::command_bar_input(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "command_bar_offer",
        direct(&mut bindings, || {
            crate::command_bar::command_bar_offer(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "command_bar_draft",
        direct(&mut bindings, || {
            crate::command_bar::command_bar_draft(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "command_bar_reset",
        direct(&mut bindings, || {
            crate::command_bar::command_bar_reset(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "command_bar_set",
        direct(&mut bindings, || {
            crate::command_bar::command_bar_set(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "addon_draft_decide",
        suspended(&mut bindings, async {
            crate::workspace::tools::addon_drafts::addon_draft_decide(
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "addon_draft_review",
        suspended(&mut bindings, async {
            crate::workspace::tools::addon_drafts::addon_draft_review(missing(), missing()).await
        }),
    );
    commands.insert(
        "artifact_library",
        suspended(&mut bindings, async {
            crate::artifacts::artifact_library(missing(), missing()).await
        }),
    );
    commands.insert(
        "artifact_market",
        suspended(&mut bindings, async {
            crate::artifacts::market::artifact_market(missing()).await
        }),
    );
    commands.insert(
        "artifact_script",
        suspended(&mut bindings, async {
            crate::artifacts::script::artifact_script(missing(), missing()).await
        }),
    );
    commands.insert(
        "bot_flow",
        suspended(&mut bindings, async {
            crate::flows::bot_flow(missing(), missing(), missing(), missing()).await
        }),
    );
    commands.insert(
        "browser_chrome_import",
        suspended(&mut bindings, async {
            crate::browser::chrome_import::browser_chrome_import(
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "browser_form",
        suspended(&mut bindings, async {
            crate::browser::forms::browser_form(missing(), missing(), missing()).await
        }),
    );
    commands.insert(
        "browser_login",
        suspended(&mut bindings, async {
            crate::browser::login::browser_login(missing(), missing(), missing(), missing()).await
        }),
    );
    commands.insert(
        "choose_vault_transfer",
        suspended(&mut bindings, async {
            crate::organizations::vault_transfer::choose_vault_transfer(missing()).await
        }),
    );
    commands.insert(
        "chrome_link_settings",
        direct(&mut bindings, || {
            crate::chrome::links::chrome_link_settings(missing(), missing())
        }),
    );
    commands.insert(
        "chrome_open_url",
        suspended(&mut bindings, async {
            crate::chrome::chrome_open_url(missing(), missing(), missing(), missing(), missing())
                .await
        }),
    );
    commands.insert(
        "chrome_review_receipts",
        direct(&mut bindings, || {
            crate::chrome::chrome_review_receipts(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "cloud_build_commit",
        suspended(&mut bindings, async {
            crate::renderer::deployment::commands::cloud_build_commit::<tauri::Wry>(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "cloud_build_list",
        suspended(&mut bindings, async {
            crate::renderer::deployment::commands::cloud_build_list(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "cloud_build_prepare",
        suspended(&mut bindings, async {
            crate::renderer::deployment::commands::cloud_build_prepare::<tauri::Wry>(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "cloud_build_regions",
        suspended(&mut bindings, async {
            crate::renderer::deployment::commands::cloud_build_regions(
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "cloud_release_commit",
        suspended(&mut bindings, async {
            crate::renderer::deployment::commands::cloud_release_commit::<tauri::Wry>(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "cloud_release_list",
        suspended(&mut bindings, async {
            crate::renderer::deployment::commands::cloud_release_list(
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "cloud_release_prepare",
        suspended(&mut bindings, async {
            crate::renderer::deployment::commands::cloud_release_prepare::<tauri::Wry>(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "code_view",
        direct(&mut bindings, || {
            crate::organizations::renderer_git::code_view(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "collector_set",
        direct(&mut bindings, || {
            crate::inbox::collector::collector_set(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "collector_status",
        direct(&mut bindings, || {
            crate::inbox::collector::collector_status(missing(), missing())
        }),
    );
    commands.insert(
        "connector_draft_decide",
        suspended(&mut bindings, async {
            crate::workspace::tools::connector_drafts::connector_draft_decide(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "connector_draft_review",
        suspended(&mut bindings, async {
            crate::workspace::tools::connector_drafts::connector_draft_review(missing(), missing())
                .await
        }),
    );
    commands.insert(
        "creative_action",
        direct(&mut bindings, || {
            crate::storage::creative::creative_action(missing(), missing())
        }),
    );
    commands.insert(
        "creative_index",
        direct(&mut bindings, || {
            crate::storage::creative::creative_index(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "deployment_dashboard",
        suspended(&mut bindings, async {
            crate::renderer::deployment::commands::deployment_dashboard(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "engines_status",
        suspended(&mut bindings, async {
            crate::onboarding::engines::engines_status(missing()).await
        }),
    );
    commands.insert(
        "external_sources",
        direct(&mut bindings, || {
            crate::external_logs::external_sources(missing(), missing())
        }),
    );
    commands.insert(
        "gh_login_start",
        direct(&mut bindings, || {
            crate::organizations::gh_login::gh_login_start(
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "github_actions_commit",
        suspended(&mut bindings, async {
            crate::renderer::deployment::commands::github_actions_commit::<tauri::Wry>(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "github_actions_list",
        suspended(&mut bindings, async {
            crate::renderer::deployment::commands::github_actions_list(
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "github_actions_prepare",
        suspended(&mut bindings, async {
            crate::renderer::deployment::commands::github_actions_prepare::<tauri::Wry>(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "github_actions_schema",
        suspended(&mut bindings, async {
            crate::renderer::deployment::commands::github_actions_schema(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "inbox_action",
        direct(&mut bindings, || {
            crate::inbox::inbox_action(missing(), missing())
        }),
    );
    commands.insert(
        "jobs_control",
        suspended(&mut bindings, async {
            crate::jobs::jobs_control(missing(), missing(), missing()).await
        }),
    );
    commands.insert(
        "mcp_connections",
        suspended(&mut bindings, async {
            crate::artifacts::mcp::mcp_connections(missing(), missing(), missing()).await
        }),
    );
    commands.insert(
        "message_feedback",
        direct(&mut bindings, || {
            crate::renderer::feedback::message_feedback(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "model_catalog",
        suspended(&mut bindings, async {
            crate::usage::catalog::model_catalog(missing(), missing()).await
        }),
    );
    commands.insert(
        "pet_status",
        direct(&mut bindings, || {
            crate::desktop_pet::pet_status(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "preview_create",
        direct(&mut bindings, || {
            crate::remote::previews::preview_create(missing(), missing(), missing(), missing())
        }),
    );
    commands.insert(
        "preview_list",
        direct(&mut bindings, || {
            crate::remote::previews::preview_list(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "preview_open",
        direct(&mut bindings, || {
            crate::remote::previews::preview_open(missing(), missing(), missing(), missing())
        }),
    );
    commands.insert(
        "project_artifacts",
        direct(&mut bindings, || {
            crate::storage::renderer_files::project_artifacts(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "project_diff",
        direct(&mut bindings, || {
            crate::organizations::renderer_git::project_diff(missing(), missing())
        }),
    );
    commands.insert(
        "project_git",
        suspended(&mut bindings, async {
            crate::organizations::project_git::project_git(
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    commands.insert(
        "project_git_action",
        suspended(&mut bindings, async {
            crate::organizations::git_actions::project_git_action(missing(), missing(), missing())
                .await
        }),
    );
    commands.insert(
        "remote_control",
        suspended(&mut bindings, async {
            crate::remote::remote_control(missing(), missing(), missing()).await
        }),
    );
    commands.insert(
        "reply_snapshot",
        direct(&mut bindings, || {
            crate::renderer::replies::reply_snapshot(missing(), missing())
        }),
    );
    commands.insert(
        "routines_control",
        suspended(&mut bindings, async {
            crate::routines::routines_control(missing(), missing(), missing(), missing()).await
        }),
    );
    commands.insert(
        "runner_commands",
        direct(&mut bindings, || {
            crate::external_logs::skills::runner_commands(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "runner_profiles_status",
        suspended(&mut bindings, async {
            crate::onboarding::profiles::runner_profiles_status(missing()).await
        }),
    );
    commands.insert(
        "runner_skill_change",
        direct(&mut bindings, || {
            crate::external_logs::skills::runner_skill_change(
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "runner_skills",
        direct(&mut bindings, || {
            crate::external_logs::skills::runner_skills(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "search_external_sessions",
        direct(&mut bindings, || {
            crate::external_logs::search_external_sessions(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "session_git",
        direct(&mut bindings, || {
            crate::organizations::renderer_git::session_git(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "skill_improvement_observe",
        direct(&mut bindings, || {
            crate::p2_commands::skill_improvement_observe(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "skill_improvement_proposals",
        direct(&mut bindings, || {
            crate::p2_commands::skill_improvement_proposals(missing(), missing())
        }),
    );
    commands.insert(
        "skill_improvement_score_candidates",
        direct(&mut bindings, || {
            crate::p2_commands::skill_improvement_score_candidates(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "skill_improvement_list_org",
        direct(&mut bindings, || {
            crate::p2_commands::skill_improvement_list_org(missing(), missing())
        }),
    );
    commands.insert(
        "skill_improvement_decide",
        direct(&mut bindings, || {
            crate::p2_commands::skill_improvement_decide(missing(), missing(), missing(), missing())
        }),
    );
    commands.insert(
        "skill_improvement_verify",
        direct(&mut bindings, || {
            crate::p2_commands::skill_improvement_verify(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "storage_review",
        direct(&mut bindings, || {
            crate::storage::storage_review(missing(), missing())
        }),
    );
    commands.insert(
        "swarm_board_status",
        direct(&mut bindings, || {
            crate::p2_commands::swarm_board_status(missing(), missing(), missing(), missing())
        }),
    );
    commands.insert(
        "sync_external_session",
        direct(&mut bindings, || {
            crate::external_logs::sync_external_session(missing(), missing())
        }),
    );
    commands.insert(
        "task_progress",
        direct(&mut bindings, || {
            crate::renderer::replies::task_progress(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "telegram_account",
        suspended(&mut bindings, async {
            crate::artifacts::telegram::telegram_account(missing(), missing(), missing(), missing())
                .await
        }),
    );
    commands.insert(
        "terminal_list",
        direct(&mut bindings, || {
            crate::renderer::terminals::terminal_list(missing(), missing())
        }),
    );
    commands.insert(
        "terminal_read",
        direct(&mut bindings, || {
            crate::renderer::terminals::terminal_read(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "ticket_cancel",
        direct(&mut bindings, || {
            crate::tickets::ticket_cancel(missing(), missing())
        }),
    );
    commands.insert(
        "ticket_commit",
        direct(&mut bindings, || {
            crate::tickets::ticket_commit(missing(), missing())
        }),
    );
    commands.insert(
        "ticket_review",
        direct(&mut bindings, || {
            crate::tickets::ticket_review(missing(), missing())
        }),
    );
    commands.insert(
        "today_control",
        direct(&mut bindings, || {
            crate::today::today_control(missing(), missing(), missing(), missing())
        }),
    );
    commands.insert(
        "today_overview",
        direct(&mut bindings, || {
            crate::today::overview::today_overview(missing(), missing())
        }),
    );
    commands.insert(
        "usage_balances",
        direct(&mut bindings, || {
            crate::today::balance::usage_balances(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "usage_refresh_quota",
        suspended(&mut bindings, async {
            crate::usage::quota::usage_refresh_quota(missing(), missing()).await
        }),
    );
    commands.insert(
        "vault_control",
        suspended(&mut bindings, async {
            crate::organizations::vault::vault_control(missing(), missing()).await
        }),
    );
    commands.insert(
        "weather_location",
        suspended(&mut bindings, async {
            crate::weather_location::weather_location(missing()).await
        }),
    );
    commands.insert(
        "workflow_card",
        direct(&mut bindings, || {
            crate::workspace::tools::workflows::workflow_card(
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "workspace_mutate",
        direct(&mut bindings, || {
            crate::workspace::workspace_mutate(missing(), missing())
        }),
    );
    commands.insert(
        "workspace_project_folder",
        direct(&mut bindings, || {
            crate::workspace::tools::projects::folders::workspace_project_folder(
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "workspace_query",
        direct(&mut bindings, || {
            crate::workspace::workspace_query(missing(), missing(), missing(), missing())
        }),
    );
    commands.insert(
        "add_connector",
        direct(&mut bindings, || {
            crate::renderer::catalog::add_connector(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "attachment_image",
        direct(&mut bindings, || {
            crate::storage::renderer_files::attachment_image(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "attachment_media",
        direct(&mut bindings, || {
            crate::storage::renderer_files::attachment_media(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "media_download",
        direct(&mut bindings, || {
            crate::storage::renderer_files::media_download(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "chrome_reveal_extension",
        direct(&mut bindings, || {
            crate::chrome::chrome_reveal_extension(missing())
        }),
    );
    commands.insert(
        "open_accessibility_settings",
        direct(&mut bindings, || {
            crate::agent_desktop::open_accessibility_settings()
        }),
    );
    commands.insert(
        "connector_catalog",
        direct(&mut bindings, || {
            crate::renderer::catalog::connector_catalog(missing())
        }),
    );
    commands.insert(
        "discover_connector",
        direct(&mut bindings, || {
            crate::renderer::discovery::discover_connector(missing(), missing())
        }),
    );
    commands.insert(
        "external_choose",
        suspended(&mut bindings, async {
            crate::external_logs::external_choose(missing(), missing(), missing()).await
        }),
    );
    commands.insert(
        "import_connectors",
        direct(&mut bindings, || {
            crate::renderer::catalog::import_connectors(missing(), missing())
        }),
    );
    commands.insert(
        "mcp_login",
        direct(&mut bindings, || {
            crate::renderer::terminals::mcp_login(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "mutate_app_record",
        direct(&mut bindings, || {
            crate::renderer::mutate_app_record(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "pet_set",
        suspended(&mut bindings, async {
            crate::desktop_pet::pet_set(missing(), missing(), missing()).await
        }),
    );
    commands.insert(
        "read_app_data",
        direct(&mut bindings, || {
            crate::renderer::read_app_data(missing(), missing())
        }),
    );
    commands.insert(
        "sleep_manual",
        direct(&mut bindings, || {
            crate::storage::sleep_manual(missing(), missing(), missing(), missing())
        }),
    );
    commands.insert(
        "sleep_settings",
        direct(&mut bindings, || {
            crate::storage::sleep_settings(missing(), missing())
        }),
    );
    commands.insert(
        "storage_notice",
        direct(&mut bindings, || {
            crate::storage::storage_notice(missing(), missing())
        }),
    );
    commands.insert(
        "system_status",
        direct(&mut bindings, || crate::storage::system_status(missing())),
    );
    commands.insert(
        "terminal_close",
        direct(&mut bindings, || {
            crate::renderer::terminals::terminal_close(missing(), missing())
        }),
    );
    commands.insert(
        "terminal_resize",
        direct(&mut bindings, || {
            crate::renderer::terminals::terminal_resize(missing(), missing(), missing(), missing())
        }),
    );
    commands.insert(
        "terminal_start",
        direct(&mut bindings, || {
            crate::renderer::terminals::terminal_start(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
        }),
    );
    commands.insert(
        "terminal_write",
        direct(&mut bindings, || {
            crate::renderer::terminals::terminal_write(missing(), missing(), missing())
        }),
    );
    commands.insert(
        "validate_connectors",
        direct(&mut bindings, || {
            crate::renderer::catalog::validate_connectors(missing(), missing())
        }),
    );
    commands.insert(
        "weather_forecast",
        direct(&mut bindings, || {
            crate::weather_location::weather_forecast(missing(), missing())
        }),
    );
    commands.insert(
        "weather_places",
        direct(&mut bindings, || {
            crate::weather_location::weather_places(missing(), missing())
        }),
    );
    commands.insert(
        "google_receipts",
        direct(&mut bindings, || {
            crate::artifacts::google::google_receipts(missing(), missing(), missing(), missing())
        }),
    );
    commands.insert(
        "google_authorize",
        suspended(&mut bindings, async {
            crate::artifacts::google::google_authorize(
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
                missing(),
            )
            .await
        }),
    );
    let mut output = String::new();
    for (_, definition) in bindings.types.values() {
        output.push_str("export ");
        output.push_str(definition);
        output.push('\n');
    }
    output.push_str(
        "
export type NativeCommandReplies = {
",
    );
    for (command, ty) in commands {
        output.push_str(&format!(
            "  {command}: {ty};
"
        ));
    }
    output.push_str(
        "};
",
    );
    let target =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../desktop-ui/src/lib/ipc.generated.ts");
    if std::env::var_os("T2E_UPDATE_IPC_TYPES").is_some() {
        fs::write(target, output).unwrap();
    } else {
        assert!(
            fs::read_to_string(target).unwrap() == output,
            "IPC declarations are stale. Run with T2E_UPDATE_IPC_TYPES=1 to regenerate."
        );
    }
}
