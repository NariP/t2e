use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

fn same_reply<T: DeserializeOwned + Serialize>(command: &str, before: Value) {
    let typed: T = serde_json::from_value(before.clone())
        .unwrap_or_else(|error| panic!("{command} could not read the existing reply: {error}"));
    assert_eq!(serde_json::to_value(typed).unwrap(), before, "{command}");
}

const ID: &str = "11111111-1111-4111-8111-111111111111";

#[test]
fn account_and_browser_replies_keep_optional_members_and_null_results() {
    use crate::{browser, chrome, onboarding, organizations, remote};
    same_reply::<browser::chrome_import::ChromeImportReply>(
        "browser_chrome_import",
        json!({"profiles":[{"id":"Default","label":"Fixture"}],"remembered":null}),
    );
    same_reply::<browser::chrome_import::ChromeImportReply>(
        "browser_chrome_import",
        json!({"imported":2,"sites":1,"skipped":0}),
    );
    same_reply::<browser::forms::BrowserFormReply>(
        "browser_form",
        json!({"ticket":ID,"url":"https://example.invalid","fields":[{"ref":7,"key":"name","value":"Fixture"}],"profile":{"name":"Fixture"}}),
    );
    same_reply::<browser::forms::BrowserFormReply>("browser_form", Value::Null);
    same_reply::<browser::login::BrowserLoginReply>(
        "browser_login",
        json!({"origin":"https://example.invalid","accounts":[{"id":"existing-login-id","label":"Fixture"}]}),
    );
    same_reply::<browser::login::BrowserLoginReply>(
        "browser_login",
        json!({"origin":"https://example.invalid","accounts":[],"ticket":ID}),
    );
    same_reply::<browser::login::BrowserLoginReply>("browser_login", json!({"filled":true}));
    same_reply::<chrome::links::ChromeLinkSettings>(
        "chrome_link_settings",
        json!({"profiles":[{"org":"personal","profileId":"Default","paused":false,"profileName":"Fixture","account":null,"label":"Fixture"}],"defaultProfile":null,"organizations":{"personal":"Default"},"defaultHidden":true}),
    );
    same_reply::<Vec<chrome::ChromeReceipt>>(
        "chrome_review_receipts",
        json!([{"origin":"https://example.invalid","step":"read","state":"allowed","at":123}]),
    );
    same_reply::<chrome::ChromeOpened>("chrome_open_url", json!({"opened":1}));
    same_reply::<chrome::ChromeOpened>(
        "chrome_open_url",
        json!({"opened":1,"org":"personal","profileId":"Default","notice":"Fixture"}),
    );
    same_reply::<remote::RemoteReply>(
        "remote_control",
        json!({"pendingCodeId":null,"url":null,"devices":[{"id":"fixture","name":"Phone fixture","organization":"personal","organizations":["personal"],"writable":false,"expires":123}],"restoreOnLaunch":true,"restoreError":null}),
    );
    same_reply::<remote::RemoteReply>(
        "remote_control",
        json!([{"id":ID,"prompt":"Fixture","state":"pending","response":null,"thread":null,"device":"Phone fixture","threadTitle":null}]),
    );
    same_reply::<remote::RemoteReply>(
        "remote_control",
        json!({"id":"fixture","code":"fixture-code","expires":123}),
    );
    same_reply::<onboarding::profiles::RunnerProfilesStatus>(
        "runner_profiles_status",
        json!({"nodeFound":false,"providers":{"codex":{"installed":false,"activeProfileId":"fixture","profiles":[{"id":"fixture","runner":"codex","label":"Fixture","accountHint":"","orgId":null,"isActive":true,"connected":false}]}}}),
    );
    same_reply::<organizations::vault::VaultStatus>(
        "vault_control",
        json!({"initialized":false,"locked":false,"count":0}),
    );
}

#[test]
fn editing_and_execution_replies_keep_success_and_review_variants() {
    use crate::{artifacts, organizations, p2_commands, usage};
    same_reply::<artifacts::market::MarketplaceReply>(
        "artifact_market",
        json!({"schemaVersion":1,"name":"Fixture","packages":[]}),
    );
    same_reply::<Vec<artifacts::mcp::Server>>(
        "mcp_connections",
        json!([{"name":"fixture","status":"configured","url":null}]),
    );
    same_reply::<artifacts::script::ScriptReply>(
        "artifact_script",
        json!({"completed":0,"total":1,"failedStep":1,"error":"Fixture failure","results":[]}),
    );
    same_reply::<Option<artifacts::telegram::TelegramProgress>>(
        "telegram_account",
        json!({"id":ID,"stage":"consent","label":"Fixture","choices":[{"peer":"fixture:1","title":"Fixture"}]}),
    );
    same_reply::<artifacts::ArtifactLibraryReply>("artifact_library", json!("/tmp/fixture"));
    same_reply::<Vec<usage::catalog::RunnerModel>>(
        "model_catalog",
        json!([{"id":"fixture","name":"Fixture","description":"","efforts":["medium"]}]),
    );
    same_reply::<organizations::project_git::ProjectGitReply>(
        "project_git",
        json!({"active":false,"path":"/tmp/fixture"}),
    );
    same_reply::<organizations::project_git::ProjectGitReply>(
        "project_git",
        json!([{"path":"fixture.txt","status":" M"}]),
    );
    same_reply::<organizations::git_actions::GitActionReply>(
        "project_git_action",
        json!({"operation":"amend","head":"fixture","conflict":false}),
    );
    same_reply::<organizations::renderer_git::CodeViewReply>(
        "code_view",
        json!({"path":"fixture.txt","location":"/tmp/fixture.txt","from":null,"before":{"text":""},"after":{"skipped":"binary"}}),
    );
    same_reply::<organizations::renderer_git::CodeViewReply>(
        "code_view",
        json!({"base":null,"from":null,"files":[],"git":false}),
    );
    same_reply::<BTreeMap<String, Option<organizations::renderer_git::SessionGitState>>>(
        "session_git",
        json!({"deleted":null,"fixture":{"repo":"/tmp","branch":"main","worktree":null,"changed":0,"upstream":null,"mergeInto":null,"base":null,"ahead":null,"behind":null,"inProgress":null,"conflicts":[],"undo":null,"pr":null}}),
    );
    same_reply::<p2_commands::RankedCandidates>(
        "skill_improvement_score_candidates",
        json!({"candidates":[{"id":"fixture","org_scope":"personal","target":"skill","samples":1,"successes":1,"score":1.0}]}),
    );
    same_reply::<p2_commands::ImprovementObservation>(
        "skill_improvement_observe",
        json!({"samples":1,"proposal":null}),
    );
    same_reply::<p2_commands::ImprovementProposals>(
        "skill_improvement_proposals",
        json!({"proposals":[{"id":1,"target":"skill","patch":"fixture","reason":"fixture","org_scope":"personal","space":"fixture","message_ids":[2],"verification":null,"state":"proposed"}]}),
    );
    same_reply::<p2_commands::ImprovementProposals>(
        "skill_improvement_list_org",
        json!({"proposals":[]}),
    );
    same_reply::<p2_commands::ImprovementProposal>(
        "skill_improvement_decide",
        json!({"id":1,"target":"skill","patch":"fixture","reason":"fixture","org_scope":"personal","space":"fixture","space_name":"Site","message_ids":[2],"verification":null,"state":"rolled_back","applied_runner":"claude","applied_skill":"repeat-1","applied_at":1}),
    );
    same_reply::<p2_commands::VerificationMetrics>(
        "skill_improvement_verify",
        json!({"before_samples":1,"after_samples":1,"before_successes":1,"after_successes":1,"before_rate":1.0,"after_rate":1.0,"before_correction_rate":0.0,"after_correction_rate":0.0,"rollback_recommended":false}),
    );

    same_reply::<usage::quota::UsageQuota>(
        "usage_refresh_quota",
        json!({"since":1,"through":2,"rows":[],"limits":[],"insights":{},"subscription":{"profileId":"fixture","profileLabel":"Fixture","accountHint":"","rateLimitsByLimitId":{"fixture":{"limitName":"fixture","primary":{"usedPercent":11.0,"resetsAt":12,"windowDurationMins":null}}}}}),
    );
}

#[test]
fn presentation_replies_keep_distinct_ids_and_optional_payloads() {
    use crate::{desktop_pet, external_logs, flows, renderer, storage, today, workspace};
    same_reply::<desktop_pet::PetStatus>(
        "pet_status",
        json!({"working":0,"waiting":[{"id":"fixture","space":"today","org":"personal","title":"Fixture"}],"motion":null,"enabled":true,"language":"en","languagePack":null}),
    );
    same_reply::<Vec<external_logs::ExternalSource>>(
        "external_sources",
        json!([{"thread":"fixture","runner":"claude","file":null,"error":""}]),
    );
    same_reply::<external_logs::ExternalSearch>(
        "search_external_sessions",
        json!({"sessions":[{"id":"fixture","provider":"claude","title":"Fixture","cwd":"/tmp","updatedAt":null}],"cursor":null}),
    );
    same_reply::<external_logs::ExternalSync>("sync_external_session", json!({"status":"updated"}));
    same_reply::<Vec<external_logs::skills::RunnerSkill>>(
        "runner_skills",
        json!([{"folder":"fixture","name":"Fixture","scope":"Project","enabled":true,"editable":true}]),
    );
    same_reply::<external_logs::skills::SkillChange>(
        "runner_skill_change",
        json!({"content":"fixture","enabled":true,"revision":"fixture"}),
    );
    same_reply::<Vec<external_logs::skills::RunnerCommand>>(
        "runner_commands",
        json!([{"name":"fixture","description":"","insert":"/fixture","kind":"command","enabled":true,"scope":"Built-in","builtin":true}]),
    );
    same_reply::<flows::BotFlows>(
        "bot_flow",
        json!({"flows":[{"id":ID,"rev":1,"state":"draft","extension":{"enabled":true}}],"templates":[{"id":ID,"title":null}]}),
    );
    same_reply::<Vec<renderer::feedback::MessageFeedback>>(
        "message_feedback",
        json!([{"messageId":"42","excerpt":"Fixture","keys":[],"note":"Fixture","score":0}]),
    );
    same_reply::<storage::creative::CreativeIndex>(
        "creative_index",
        json!({"items":[{"name":"fixture.png","bytes":1,"digest":"fixture","category":"attachment","thread":"fixture"}],"threads":[],"total":1,"unavailable":[]}),
    );
    same_reply::<storage::creative::CreativeReply>(
        "creative_action",
        json!([{"id":"fixture","sessionId":"fixture","state":"running","created":1,"prompt":"Fixture","model":"fixture","engine":"Fixture","saved":false,"title":"Fixture","org":"personal"}]),
    );
    same_reply::<Vec<today::balance::ServiceBalance>>(
        "usage_balances",
        json!([{"service":"fixture","value":"1.25","unit":"USD","binding":null}]),
    );
    same_reply::<today::overview::TodayOverview>(
        "today_overview",
        json!({"projects":0,"waiting":0,"running":0,"cards":[],"openThreads":[],"openThreadBuckets":{},"openThreadsSnapshot":"","suggestions":[]}),
    );
    same_reply::<workspace::tools::workflows::WorkflowReply>(
        "workflow_card",
        json!({"id":ID,"title":"Fixture","steps":[],"org":"personal"}),
    );
}

#[test]
fn operations_keep_existing_jobs_diffs_tickets_and_readiness_keys() {
    use crate::{inbox, onboarding, organizations, renderer, tickets};
    let (_folder, mut db) = crate::test_support::profile_database();
    assert_eq!(
        serde_json::to_value(inbox::collector::status(&db, "personal").unwrap()).unwrap(),
        json!({"enabled":false,"lastAttempt":null,"failed":0}),
    );
    let folder = tempfile::tempdir().unwrap();
    db.execute("INSERT INTO spaces(id,kind,name,path,org) VALUES('fixture','project','Fixture',?,'personal')",[folder.path().to_str().unwrap()]).unwrap();
    let profile = crate::profile::ProfileRoot(_folder.path().to_path_buf());
    let diff = organizations::renderer_git::diff_for(&profile, "fixture").unwrap();
    assert_eq!(
        serde_json::to_value(diff).unwrap(),
        json!({"git":false,"status":"Not a Git repository.","diff":""})
    );
    same_reply::<BTreeMap<String, renderer::replies::TaskProgress>>("task_progress", json!({}));
    let origin = crate::test_support::conversation(&mut db, "fixture", "Origin");
    let target = crate::test_support::conversation(&mut db, "fixture", "Target");
    let prepared = tickets::prepare(
        &profile.0,
        &db,
        &tickets::Origin {
            thread: origin,
            org: "personal".into(),
            space: "fixture".into(),
            project: true,
        },
        "session.archive",
        &json!({"ids":[target]}),
    )
    .unwrap();
    let review = tickets::review(&profile.0, prepared["ticket"].as_str().unwrap()).unwrap();
    assert_eq!(review["state"], "pending");
    assert_eq!(review["rows"][0]["value"], "Target");
    same_reply::<tickets::TicketReview>("ticket_review", review);
    same_reply::<tickets::TicketReview>(
        "ticket_review",
        json!({"ticket":"token","kind":"tool","state":"pending","expires":42,
        "title":"Fixture","rows":[{"label":"Name","value":"Example"}],"confirmLabel":"Confirm","danger":false,
        "generationKey":{"connectorId":"fixture","org":"personal","origin":"https://example.invalid"}}),
    );
    same_reply::<tickets::TicketOutcome>(
        "ticket_commit",
        json!({"state":"done","message":"Fixture"}),
    );
    same_reply::<tickets::TicketOutcome>("ticket_cancel", json!({"state":"cancelled"}));
    let engine = json!({"installed":false,"subscription":false,"activeProfileId":"fixture","activeProfileLabel":"Fixture","accountHint":""});
    same_reply::<onboarding::engines::EnginesStatus>(
        "engines_status",
        json!({"nodeFound":false,"nodeNotice":null,"claude":engine,"codex":engine,"gemini":engine}),
    );
}

#[test]
fn project_folder_responses_keep_the_missing_organization_distinct() {
    use crate::workspace::tools::projects::folders::ProjectFolderReply;
    same_reply::<ProjectFolderReply>("workspace_project_folder", json!({"path":null}));
    same_reply::<ProjectFolderReply>(
        "workspace_project_folder",
        json!({"path":"fixture","org":"personal"}),
    );
    same_reply::<ProjectFolderReply>(
        "workspace_project_folder",
        json!({"parent":"fixtures","target":"fixtures/new","org":"personal","count":2,"bytes":10,"names":["file"],"warning":null,"stamp":"review","bot":false}),
    );
    same_reply::<ProjectFolderReply>("workspace_project_folder", Value::Null);
}

#[test]
fn workflow_result_keeps_explicit_null_and_absent_members() {
    use crate::workspace::tools::workflows::WorkflowReply;
    same_reply::<WorkflowReply>(
        "workflow_card",
        json!({"rows":[{"input":{},"result":null},{"input":{}},{"input":{},"plan":null}]}),
    );
}
