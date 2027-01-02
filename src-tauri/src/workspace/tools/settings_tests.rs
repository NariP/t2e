use crate::workspace::model::{self, database};
use serde_json::{json, Value};

fn run(root: &std::path::Path, args: Value) -> Value {
    let mut db = database(root).unwrap();
    let project = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"connectProject","path":root,"org":"personal"}))
            .unwrap(),
    )
    .unwrap();
    chat(&db, root, project["id"].as_str().unwrap(), args)
}

fn chat(db: &rusqlite::Connection, root: &std::path::Path, space: &str, args: Value) -> Value {
    let thread = model::new_thread(db, space, "Settings").unwrap();
    in_thread(db, root, &thread, args)
}

fn in_thread(
    db: &rusqlite::Connection,
    root: &std::path::Path,
    thread: &str,
    args: Value,
) -> Value {
    in_thread_as(db, root, thread, args, false)
}

fn in_thread_as(
    db: &rusqlite::Connection,
    root: &std::path::Path,
    thread: &str,
    args: Value,
    read_only: bool,
) -> Value {
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    crate::workspace::tools::call(
        &crate::workspace::tools::Context {
            db,
            root,
            thread,
            options: &options,
            notify: &|_| {},
            read_only,
        },
        "settings",
        &args,
    )
}
fn value(root: &std::path::Path, key: &str) -> String {
    run(root, json!({"key":key}))["settings"][0]["value"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn a_rejected_change_leaves_every_setting_in_the_batch_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let failed = run(
        dir.path(),
        json!({"changes":[{"key":"ui.theme","value":"dark"},{"key":"jobs.stall-minutes","value":"0"}]}),
    );
    assert_eq!(
        failed["error"],
        "jobs.stall-minutes: Use a number of minutes from 1 to 1440."
    );
    assert_eq!(value(dir.path(), "ui.theme"), "light");
    assert_eq!(value(dir.path(), "jobs.stall-minutes"), "30");
    assert!(crate::profile::ProfileRoot(dir.path().into())
        .read("preferences")
        .unwrap()
        .is_none());
}

#[test]
fn restore_on_launch_cannot_be_turned_on_by_chat_before_remote_access_is_enabled() {
    let dir = tempfile::tempdir().unwrap();
    let refused = run(
        dir.path(),
        json!({"changes":[{"key":"remote.restore","value":"on"}]}),
    );
    assert_eq!(
        refused["error"],
        "remote.restore: Turn on remote access before turning on automatic start."
    );
    assert_eq!(value(dir.path(), "remote.restore"), "off");
}

#[test]
fn unknown_keys_and_uninstalled_add_on_settings_are_refused_with_the_listing_hint() {
    let dir = tempfile::tempdir().unwrap();
    for key in ["nonexistent.key", "addon.missing.option"] {
        let refused = run(dir.path(), json!({"changes":[{"key":key,"value":"on"}]}));
        assert!(refused["error"]
            .as_str()
            .unwrap()
            .contains("Call settings with {}"));
    }
    let pet_enabled = run(
        dir.path(),
        json!({"changes":[{"key":"addon.pet.window","value":"on"}]}),
    );
    assert_eq!(pet_enabled["values"]["addon.pet.window"], "on");
    assert_eq!(value(dir.path(), "addon.pet.window"), "on");
}

#[test]
fn legacy_keys_change_the_same_setting_and_review_runners_stay_distinct() {
    let dir = tempfile::tempdir().unwrap();
    let changed = run(
        dir.path(),
        json!([{"key":"my-agent.theme","value":"dark"},{"key":"t2e.review.second","value":"codex"}]),
    );
    assert_eq!(changed["values"]["ui.theme"], "dark");
    assert_eq!(value(dir.path(), "review.first"), "claude");
    assert_eq!(value(dir.path(), "review.second"), "codex");
    let saved = crate::profile::ProfileRoot(dir.path().into())
        .read("preferences")
        .unwrap()
        .unwrap();
    assert_eq!(saved["theme"], "dark");
}

#[test]
fn org_name_and_color_can_be_read_and_updated_with_policy_validation() {
    let dir = tempfile::tempdir().unwrap();
    let profile = crate::profile::ProfileRoot(dir.path().into());
    profile
        .write(
            "organizations",
            &json!({
                "organizations": [
                    {"id": "personal", "name": "Personal", "color": "#487b69"},
                    {"id": "work", "name": "Work", "color": "#5971a7"}
                ],
                "accounts": [],
                "defaults": [],
                "current": "personal"
            }),
        )
        .unwrap();
    assert_eq!(value(dir.path(), "org.personal.name"), "Personal");
    assert_eq!(value(dir.path(), "org.personal.color"), "#487b69");

    let changed = run(
        dir.path(),
        json!({"changes": [
            {"key": "org.personal.name", "value": "Home"},
            {"key": "org.personal.color", "value": "#AA5500"}
        ]}),
    );
    assert_eq!(changed["values"]["org.personal.name"], "Home");
    assert_eq!(changed["values"]["org.personal.color"], "#aa5500");

    let dup = run(
        dir.path(),
        json!({"changes": [
            {"key": "org.personal.name", "value": "work"},
            {"key": "org.personal.color", "value": "#112233"}
        ]}),
    );
    assert!(dup.get("error").is_some());
    assert_eq!(value(dir.path(), "org.personal.name"), "Home");
    assert_eq!(value(dir.path(), "org.personal.color"), "#aa5500");

    let bad_color = run(
        dir.path(),
        json!({"changes": [{"key": "org.personal.color", "value": "blue"}]}),
    );
    assert!(bad_color.get("error").is_some());
    assert_eq!(value(dir.path(), "org.personal.color"), "#aa5500");

    let saved = profile.read("organizations").unwrap().unwrap();
    assert_eq!(saved["organizations"][0]["name"], "Home");
    assert_eq!(saved["organizations"][0]["color"], "#aa5500");
    assert_eq!(saved["current"], "personal");
}

#[test]
fn account_organization_scope_change_requires_approval_and_prunes_stale_defaults() {
    let dir = tempfile::tempdir().unwrap();
    let profile = crate::profile::ProfileRoot(dir.path().into());
    profile
        .write(
            "organizations",
            &json!({
                "organizations": [
                    {"id": "personal", "name": "Personal", "color": "#487b69"},
                    {"id": "work", "name": "Work", "color": "#5971a7"}
                ],
                "accounts": [
                    {"id": "acc-1", "label": "GitHub", "service": "github", "owner": "personal", "scope": ["personal"]}
                ],
                "defaults": [
                    {"org": "personal", "service": "github", "account": "acc-1"}
                ],
                "connectorBindings": [
                    {"connectorId": "c1", "organization": "work", "origin": "https://api.github.com", "service": "github", "keyId": "acc-1"}
                ]
            }),
        )
        .unwrap();

    let mut db = database(dir.path()).unwrap();
    let project = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"connectProject","path":dir.path(),"org":"personal"}))
            .unwrap(),
    )
    .unwrap();
    let thread = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":project["id"],"title":"Account"}))
            .unwrap(),
    )
    .unwrap();
    let thread_id = thread["id"].as_str().unwrap().to_owned();
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let invoke = |args: Value| {
        crate::workspace::tools::call(
            &crate::workspace::tools::Context {
                db: &db,
                root: dir.path(),
                thread: &thread_id,
                options: &options,
                notify: &|_| {},
                read_only: false,
            },
            "settings",
            &args,
        )
    };

    let unknown =
        invoke(json!({"changes": [{"key": "account.acc-1.organizations", "value": "missing"}]}));
    assert!(unknown.get("error").is_some());
    assert!(unknown.get("approvalRequired").is_none());

    let args = json!({"changes": [{"key": "account.acc-1.organizations", "value": "work"}]});
    let asked = invoke(args.clone());
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(asked["approvalRequired"]["operation"], "update");
    assert_eq!(value(dir.path(), "account.acc-1.organizations"), "personal");

    let mismatched = invoke(
        json!({"changes": [{"key": "account.acc-1.organizations", "value": "personal,work"}], "confirmToken": token}),
    );
    assert!(mismatched.get("error").is_some());
    assert_eq!(value(dir.path(), "account.acc-1.organizations"), "personal");

    let mut approved = args.clone();
    approved["confirmToken"] = json!(token);
    let done = invoke(approved.clone());
    assert_eq!(done["values"]["account.acc-1.organizations"], "work");

    let saved = profile.read("organizations").unwrap().unwrap();
    assert_eq!(saved["accounts"][0]["scope"], json!(["work"]));
    assert_eq!(saved["defaults"], json!([]));
    assert_eq!(saved["connectorBindings"][0]["keyId"], "acc-1");

    let reused = invoke(approved);
    assert!(reused.get("error").is_some());
}

#[test]
fn remote_enabled_toggle_requires_approval_and_allows_restore_on_launch() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let project = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"connectProject","path":dir.path(),"org":"personal"}))
            .unwrap(),
    )
    .unwrap();
    let thread = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":project["id"],"title":"Remote"}))
            .unwrap(),
    )
    .unwrap();
    let thread_id = thread["id"].as_str().unwrap().to_owned();
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let enabled = std::cell::Cell::new(false);
    let call_remote = |args: Value| {
        let ctx = crate::workspace::tools::Context {
            db: &db,
            root: dir.path(),
            thread: &thread_id,
            options: &options,
            notify: &|_| {},
            read_only: false,
        };
        super::call_with_remote(
            &ctx,
            &args,
            || enabled.get(),
            |_, next| {
                enabled.set(next);
                Ok(())
            },
        )
    };

    assert_eq!(
        call_remote(json!({"key": "remote.enabled"})).unwrap()["settings"][0]["value"],
        "off"
    );
    let asked =
        call_remote(json!({"changes": [{"key": "remote.enabled", "value": "on"}]})).unwrap();
    assert_eq!(asked["approvalRequired"]["title"], "Change T2E settings");
    assert_eq!(
        asked["approvalRequired"]["details"],
        "Remote access (remote.enabled): off → on"
    );
    choose_language(dir.path(), "ko");
    let asked =
        call_remote(json!({"changes": [{"key": "remote.enabled", "value": "on"}]})).unwrap();
    assert_eq!(asked["approvalRequired"]["title"], "티투이 설정 변경");
    assert_eq!(
        asked["approvalRequired"]["details"],
        "원격 연결 (remote.enabled): off → on"
    );
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(!enabled.get());

    let turned_on = call_remote(json!({
        "changes": [{"key": "remote.enabled", "value": "on"}],
        "confirmToken": token
    }))
    .unwrap();
    assert_eq!(turned_on["values"]["remote.enabled"], "on");
    assert!(enabled.get());

    let restore =
        call_remote(json!({"changes": [{"key": "remote.restore", "value": "on"}]})).unwrap();
    assert_eq!(restore["values"]["remote.restore"], "on");
}

#[test]
fn installed_addon_declared_settings_are_listed_validated_and_persisted() {
    let dir = tempfile::tempdir().unwrap();
    let bundle = json!({
        "manifest": {
            "schemaVersion": 1,
            "packageId": "monitor",
            "name": "Monitor",
            "version": "1.0.0",
            "kind": "addon",
            "panels": [],
            "headers": [],
            "scripts": [],
            "settings": [
                {"key": "enabled", "label": "Enabled", "kind": "boolean", "default": true},
                {"key": "mode", "label": "Mode", "kind": "enum", "choices": ["fast", "deep"], "default": "fast"},
                {"key": "interval", "label": "Interval", "kind": "integer", "min": 5, "max": 60, "default": 15},
                {"key": "note", "label": "Note", "kind": "string", "default": "ok"}
            ]
        },
        "files": {}
    });
    crate::artifacts::handle(
        dir.path(),
        json!({"op":"create","requestId":uuid::Uuid::new_v4(),"bundle":bundle,"context":{"organization":"personal","project":Value::Null}}),
    )
    .unwrap();

    let all = run(dir.path(), json!({}));
    let rows = all["settings"].as_array().unwrap();
    assert!(rows
        .iter()
        .any(|r| r["key"] == "addon.monitor.enabled" && r["value"] == "on"));
    assert!(rows
        .iter()
        .any(|r| r["key"] == "addon.monitor.mode" && r["value"] == "fast"));
    assert!(rows
        .iter()
        .any(|r| r["key"] == "addon.monitor.interval" && r["value"] == "15"));
    assert!(rows
        .iter()
        .any(|r| r["key"] == "addon.monitor.note" && r["value"] == "ok"));

    let bad = run(
        dir.path(),
        json!({"changes": [
            {"key": "addon.monitor.enabled", "value": "off"},
            {"key": "addon.monitor.interval", "value": "2"}
        ]}),
    );
    assert!(bad.get("error").is_some());
    assert_eq!(value(dir.path(), "addon.monitor.enabled"), "on");

    let ok = run(
        dir.path(),
        json!({"changes": [
            {"key": "addon.monitor.enabled", "value": "off"},
            {"key": "addon.monitor.mode", "value": "deep"},
            {"key": "addon.monitor.interval", "value": "30"},
            {"key": "addon.monitor.note", "value": "custom"}
        ]}),
    );
    assert_eq!(ok["values"]["addon.monitor.enabled"], "off");
    assert_eq!(ok["values"]["addon.monitor.mode"], "deep");
    assert_eq!(ok["values"]["addon.monitor.interval"], "30");
    assert_eq!(ok["values"]["addon.monitor.note"], "custom");
    let saved = crate::profile::ProfileRoot(dir.path().into())
        .read("addon-settings")
        .unwrap()
        .unwrap();
    assert_eq!(saved["monitor"]["interval"], 30);

    let missing = run(
        dir.path(),
        json!({"changes": [{"key": "addon.missing.enabled", "value": "on"}]}),
    );
    assert!(missing.get("error").is_some());
}

#[test]
fn settings_tool_lists_and_manually_switches_runner_profile_respecting_hidden_orgs() {
    let dir = tempfile::tempdir().unwrap();
    let company = crate::onboarding::profiles::create_profile(
        dir.path(),
        crate::onboarding::RunnerId::Claude,
        "회사",
        Some("company"),
        false,
    )
    .unwrap();
    let personal = crate::onboarding::profiles::create_profile(
        dir.path(),
        crate::onboarding::RunnerId::Claude,
        "개인",
        Some("personal"),
        false,
    )
    .unwrap();

    let mut db = database(dir.path()).unwrap();
    let project = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"connectProject","path":dir.path(),"org":"personal"}))
            .unwrap(),
    )
    .unwrap();
    let thread = model::mutate(
        &mut db,
        serde_json::from_value(
            json!({"kind":"newThread","space":project["id"],"title":"ProfileSwitch"}),
        )
        .unwrap(),
    )
    .unwrap();
    let thread_id = thread["id"].as_str().unwrap().to_owned();
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let invoke = |args: Value| {
        crate::workspace::tools::call(
            &crate::workspace::tools::Context {
                db: &db,
                root: dir.path(),
                thread: &thread_id,
                options: &options,
                notify: &|_| {},
                read_only: false,
            },
            "settings",
            &args,
        )
    };

    let all = invoke(json!({}));
    assert!(all["settings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["key"] == "profile.claude"));

    let preview = invoke(json!({"changes":[{"key":"profile.claude","value":personal.id}]}));
    let token = preview["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(
        crate::onboarding::profiles::active_profile(
            dir.path(),
            crate::onboarding::RunnerId::Claude
        )
        .unwrap()
        .id,
        personal.id
    );

    let switched = invoke(
        json!({"changes":[{"key":"profile.claude","value":personal.id}],"confirmToken":token}),
    );
    assert_eq!(switched["values"]["profile.claude"], personal.id);
    assert_eq!(
        crate::onboarding::profiles::active_profile(
            dir.path(),
            crate::onboarding::RunnerId::Claude
        )
        .unwrap()
        .id,
        personal.id
    );

    crate::profile::ProfileRoot(dir.path().into())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["company"]}}),
        )
        .unwrap();
    let hidden_blocked =
        invoke(json!({"changes":[{"key":"profile.claude","value":company.label}]}));
    assert!(hidden_blocked.get("error").is_some());
}

#[test]
fn heavy_command_slots_and_rules_are_read_and_changed_through_settings() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(value(dir.path(), "runs.heavy-slots"), "2");
    assert!(value(dir.path(), "runs.heavy-commands").starts_with("cargo build"));
    let refused = run(
        dir.path(),
        json!({"changes":[{"key":"runs.heavy-slots","value":"9"}]}),
    );
    assert!(refused["error"].as_str().unwrap().contains("from 0 to 8"));
    let refused = run(
        dir.path(),
        json!({"changes":[{"key":"runs.heavy-commands","value":"cargo $(x)"}]}),
    );
    assert!(refused["error"].is_string());
    run(
        dir.path(),
        json!({"changes":[{"key":"runs.heavy-slots","value":"0"},{"key":"runs.heavy-commands","value":"make all; ffmpeg"}]}),
    );
    assert_eq!(value(dir.path(), "runs.heavy-slots"), "0");
    assert_eq!(value(dir.path(), "runs.heavy-commands"), "make all; ffmpeg");
    let rules = crate::heavy_gate::Rules::for_profile(dir.path());
    assert_eq!(rules.slots, 0);
    assert_eq!(
        crate::heavy_gate::rules_text(&rules.rules),
        "make all; ffmpeg"
    );
    run(
        dir.path(),
        json!({"changes":[{"key":"runs.heavy-commands","value":"default"}]}),
    );
    assert_eq!(
        crate::heavy_gate::Rules::for_profile(dir.path()).rules,
        crate::heavy_gate::Rules::declared().rules
    );
}

#[test]
fn stale_task_hours_default_to_six_and_accept_one_to_a_week() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(value(dir.path(), "tasks.stale-hours"), "6");
    let refused = run(
        dir.path(),
        json!({"changes":[{"key":"tasks.stale-hours","value":"0"}]}),
    );
    assert!(refused["error"].as_str().unwrap().contains("from 1 to 168"));
    run(
        dir.path(),
        json!({"changes":[{"key":"tasks.stale-hours","value":"12"}]}),
    );
    assert_eq!(value(dir.path(), "tasks.stale-hours"), "12");
}

#[test]
fn reaction_score_thresholds_default_to_forty_and_eighty_and_stay_ordered() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(value(dir.path(), "learning.low-score"), "40");
    assert_eq!(value(dir.path(), "learning.high-score"), "80");
    let refused = run(
        dir.path(),
        json!({"changes":[{"key":"learning.low-score","value":"85"}]}),
    );
    assert!(refused["error"]
        .as_str()
        .unwrap()
        .contains("lower than the high threshold"));
    run(
        dir.path(),
        json!({"changes":[{"key":"learning.low-score","value":"30"},{"key":"learning.high-score","value":"90"}]}),
    );
    assert_eq!(value(dir.path(), "learning.low-score"), "30");
    assert_eq!(value(dir.path(), "learning.high-score"), "90");
}

#[test]
fn chat_makes_a_preset_by_changing_its_cell_moves_a_bot_to_it_and_removes_it() {
    let dir = tempfile::tempdir().unwrap();
    choose_language(dir.path(), "ko");
    let db = database(dir.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org) VALUES('writer','bot','Writer','personal')",
        [],
    )
    .unwrap();
    drop(db);
    let listed = run(dir.path(), json!({}));
    let keys: Vec<&str> = listed["settings"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|row| row["key"].as_str())
        .collect();
    assert!(keys.contains(&"tier-preset") && keys.contains(&"bot.writer.tier-preset"));
    assert_eq!(value(dir.path(), "bot.writer.tier-preset"), "기본");

    let changed = run(
        dir.path(),
        json!({"changes":[
            {"key":"tier.build.claude.model","value":"sonnet"},
            {"key":"tier-preset.Lean.build.claude.model","value":"haiku"},
            {"key":"tier-preset.lean.build.claude.effort","value":"low"},
            {"key":"bot.writer.tier-preset","value":"lean"}
        ]}),
    );
    assert!(changed["error"].is_null(), "{changed}");
    assert_eq!(value(dir.path(), "tier-preset"), "기본, Lean");
    assert_eq!(value(dir.path(), "bot.writer.tier-preset"), "Lean");
    let saved = crate::profile::ProfileRoot(dir.path().into())
        .read("preferences")
        .unwrap()
        .unwrap();
    assert_eq!(saved["tiers"]["build"]["claude"]["model"], "sonnet");
    assert_eq!(saved["tierPresets"].as_array().unwrap().len(), 1);
    let cell = &saved["tierPresets"][0]["tiers"]["build"]["claude"];
    assert_eq!(cell, &json!({"model":"haiku","effort":"low"}));
    assert_eq!(
        saved["botTierPresets"]["writer"],
        saved["tierPresets"][0]["id"]
    );

    for refused in [
        json!({"key":"bot.writer.tier-preset","value":"missing"}),
        json!({"key":"bot.nobody.tier-preset","value":"lean"}),
        json!({"key":"tier-preset.Lean.build.claude.effort","value":"loud"}),
        json!({"key":"tier-preset.Lean","value":"rename"}),
        json!({"key":"tier-preset.기본.build.claude.model","value":"haiku"}),
    ] {
        let result = run(dir.path(), json!({"changes":[refused]}));
        assert!(result["error"].is_string(), "{result}");
    }
    let removed = run(
        dir.path(),
        json!({"changes":[{"key":"tier-preset.Lean","value":"delete"}]}),
    );
    assert!(removed["error"].is_null(), "{removed}");
    assert_eq!(value(dir.path(), "tier-preset"), "기본");
    assert_eq!(value(dir.path(), "bot.writer.tier-preset"), "기본");
}

fn choose_language(root: &std::path::Path, code: &str) {
    crate::profile::ProfileRoot(root.into())
        .write("onboarding", &json!({"language": code}))
        .unwrap();
}

#[test]
fn listed_and_changed_settings_follow_the_saved_display_language() {
    let english = tempfile::tempdir().unwrap();
    choose_language(english.path(), "en");
    let listed = run(english.path(), json!({}));
    let show = listed["show"].as_str().unwrap();
    assert!(
        show.starts_with("Current settings\n- Theme (ui.theme): light"),
        "{show}"
    );
    assert!(show.contains("- Stall warning (minutes) (jobs.stall-minutes): 30"));
    assert!(show.contains("- Default Chrome profile for links (chrome.links)"));
    assert!(!show.chars().any(|c| ('가'..='힣').contains(&c)), "{show}");
    for row in listed["settings"].as_array().unwrap() {
        let choices = row["choices"].as_str().unwrap_or("");
        assert!(
            !choices.chars().any(|c| ('가'..='힣').contains(&c)),
            "{row}"
        );
    }
    let changed = run(
        english.path(),
        json!({"changes":[{"key":"ui.theme","value":"dark"},{"key":"sleep.window","value":"09:00-18:00"}]}),
    );
    let show = changed["show"].as_str().unwrap();
    assert!(show.starts_with("Changed settings\n- Theme (ui.theme): light → dark · Applies to the app screen right away"), "{show}");
    assert!(
        show.contains("off → 09:00-18:00 · Applies to keep awake within a minute"),
        "{show}"
    );

    let korean = tempfile::tempdir().unwrap();
    choose_language(korean.path(), "ko");
    let listed = run(korean.path(), json!({}));
    let show = listed["show"].as_str().unwrap();
    assert!(
        show.starts_with("현재 설정\n- 테마 (ui.theme): light"),
        "{show}"
    );
    assert!(show.contains("- 멈춤 경고 (분) (jobs.stall-minutes): 30"));
    assert!(show.contains("- Chrome 링크 기본 프로필 (chrome.links)"));
    let changed = run(
        korean.path(),
        json!({"changes":[{"key":"ui.theme","value":"dark"},{"key":"sleep.window","value":"09:00-18:00"}]}),
    );
    let show = changed["show"].as_str().unwrap();
    assert!(
        show.starts_with("바꾼 설정\n- 테마 (ui.theme): light → dark · 앱 화면에 바로 반영"),
        "{show}"
    );
    assert!(
        show.contains("off → 09:00-18:00 · 1분 안에 잠자기 방지에 반영"),
        "{show}"
    );
}

#[test]
fn preset_names_follow_the_display_language_and_refusals_speak_english_to_the_model() {
    let english = tempfile::tempdir().unwrap();
    choose_language(english.path(), "en");
    assert_eq!(value(english.path(), "tier-preset"), "Default");
    let refused = run(
        english.path(),
        json!({"changes":[{"key":"jobs.stall-minutes","value":"0"}]}),
    );
    assert_eq!(
        refused["error"],
        "jobs.stall-minutes: Use a number of minutes from 1 to 1440."
    );
    let korean = tempfile::tempdir().unwrap();
    choose_language(korean.path(), "ko");
    assert_eq!(value(korean.path(), "tier-preset"), "기본");
    let refused = run(
        korean.path(),
        json!({"changes":[{"key":"jobs.stall-minutes","value":"0"}]}),
    );
    assert_eq!(
        refused["error"],
        "jobs.stall-minutes: Use a number of minutes from 1 to 1440."
    );
}

#[test]
fn an_addon_setting_is_labelled_with_the_addon_name_in_the_display_language() {
    let dir = tempfile::tempdir().unwrap();
    let bundle = json!({
        "manifest": {
            "schemaVersion": 1,
            "packageId": "monitor",
            "name": "Monitor",
            "names": {"ko": "모니터"},
            "version": "1.0.0",
            "kind": "addon",
            "panels": [],
            "headers": [],
            "scripts": [],
            "settings": [{"key": "enabled", "label": "Enabled", "kind": "boolean", "default": true}]
        },
        "files": {}
    });
    crate::artifacts::handle(
        dir.path(),
        json!({"op":"install","origin":"local:monitor","bundle":bundle,"context":Value::Null}),
    )
    .unwrap();
    let label = |code: &str| {
        choose_language(dir.path(), code);
        run(dir.path(), json!({"key": "addon.monitor.enabled"}))["settings"][0]["label"].clone()
    };
    assert_eq!(label("ko"), "모니터 · Enabled");
    assert_eq!(label("en"), "Monitor · Enabled");
}

#[test]
fn chat_changes_the_polish_row_of_the_default_table_but_not_of_a_bot_preset() {
    let dir = tempfile::tempdir().unwrap();
    let listed = run(dir.path(), json!({}));
    let keys: Vec<&str> = listed["settings"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|row| row["key"].as_str())
        .collect();
    for key in [
        "tier.polish.claude.model",
        "tier.polish.codex.effort",
        "tier.polish.gemini.model",
    ] {
        assert!(keys.contains(&key), "{key} listed");
    }
    let changed = run(
        dir.path(),
        json!({"changes":[
            {"key":"tier.polish.gemini.model","value":"gemini-4-neon"},
            {"key":"tier.polish.gemini.effort","value":"medium"}
        ]}),
    );
    assert!(changed["error"].is_null(), "{changed}");
    assert_eq!(
        value(dir.path(), "tier.polish.gemini.model"),
        "gemini-4-neon"
    );
    let saved = crate::profile::ProfileRoot(dir.path().into())
        .read("preferences")
        .unwrap()
        .unwrap();
    assert_eq!(
        saved["tiers"]["polish"]["gemini"],
        json!({"model":"gemini-4-neon","effort":"medium"})
    );
    let refused = run(
        dir.path(),
        json!({"changes":[{"key":"tier-preset.Lean.polish.claude.model","value":"haiku"}]}),
    );
    assert!(refused["error"].is_string(), "{refused}");
    assert!(crate::profile::ProfileRoot(dir.path().into())
        .read("preferences")
        .unwrap()
        .unwrap()["tierPresets"]
        .as_array()
        .is_none_or(Vec::is_empty));
}

#[test]
fn chat_lists_and_changes_the_preferred_ai_of_every_row_where_the_tier_table_keeps_it() {
    let dir = tempfile::tempdir().unwrap();
    choose_language(dir.path(), "en");
    let listed = run(dir.path(), json!({}));
    let rows = listed["settings"].as_array().unwrap();
    for tier in ["lead", "design", "review", "build", "light", "polish"] {
        let key = format!("tier.{tier}.preferred");
        let row = rows
            .iter()
            .find(|row| row["key"] == key.as_str())
            .unwrap_or_else(|| panic!("{key} listed"));
        assert_eq!(
            row["value"], "Not set (keeps the conversation's AI)",
            "{row}"
        );
        assert_eq!(row["choices"], "claude | codex | gemini | unset", "{row}");
        assert_eq!(row["label"], format!("{tier} tier preferred AI"));
    }
    let show = listed["show"].as_str().unwrap();
    assert!(
        show.contains("- polish tier preferred AI (tier.polish.preferred): Not set (keeps the conversation's AI)"),
        "{show}"
    );

    let changed = run(
        dir.path(),
        json!({"changes":[
            {"key":"tier.polish.preferred","value":"gemini"},
            {"key":"tier.light.preferred","value":"codex"}
        ]}),
    );
    assert!(changed["error"].is_null(), "{changed}");
    let show = changed["show"].as_str().unwrap();
    assert!(
        show.contains("- polish tier preferred AI (tier.polish.preferred): Not set (keeps the conversation's AI) → gemini · Applies to the app screen right away"),
        "{show}"
    );
    assert_eq!(value(dir.path(), "tier.polish.preferred"), "gemini");
    assert_eq!(value(dir.path(), "tier.light.preferred"), "codex");
    let saved = || {
        crate::profile::ProfileRoot(dir.path().into())
            .read("preferences")
            .unwrap()
            .unwrap()
    };
    assert_eq!(
        saved()["tierRunners"],
        json!({"polish":"gemini","light":"codex"})
    );

    let cleared = run(
        dir.path(),
        json!({"changes":[{"key":"tier.light.preferred","value":"unset"}]}),
    );
    assert_eq!(
        cleared["values"]["tier.light.preferred"],
        "Not set (keeps the conversation's AI)"
    );
    assert_eq!(saved()["tierRunners"], json!({"polish":"gemini"}));
    for refused in ["default", "", "openai", "Claude Code"] {
        let result = run(
            dir.path(),
            json!({"changes":[
                {"key":"tier.build.preferred","value":"gemini"},
                {"key":"tier.lead.preferred","value":refused}
            ]}),
        );
        assert_eq!(
            result["error"], "tier.lead.preferred: Use claude, codex or gemini.",
            "{refused}"
        );
    }
    assert_eq!(saved()["tierRunners"], json!({"polish":"gemini"}));

    choose_language(dir.path(), "ko");
    let korean = run(dir.path(), json!({"key":"tier.polish.preferred"}));
    assert_eq!(korean["settings"][0]["label"], "polish 등급 우선 AI");
    assert_eq!(korean["settings"][0]["value"], "gemini");
}

#[test]
fn chat_changes_the_preferred_ai_of_a_bot_preset_row_but_not_its_polish_row() {
    let dir = tempfile::tempdir().unwrap();
    let changed = run(
        dir.path(),
        json!({"changes":[
            {"key":"tier.design.preferred","value":"gemini"},
            {"key":"tier-preset.Lean.build.preferred","value":"codex"}
        ]}),
    );
    assert!(changed["error"].is_null(), "{changed}");
    assert_eq!(
        changed["values"]["tier-preset.Lean.build.preferred"],
        "codex"
    );
    assert_eq!(
        changed["changed"][1]["before"],
        "Not set (keeps the conversation's AI)"
    );
    assert_eq!(
        changed["changed"][1]["label"],
        "Lean preset build tier preferred AI"
    );
    let saved = crate::profile::ProfileRoot(dir.path().into())
        .read("preferences")
        .unwrap()
        .unwrap();
    assert_eq!(saved["tierRunners"], json!({"design":"gemini"}));
    assert_eq!(
        saved["tierPresets"][0]["tierRunners"],
        json!({"design":"gemini","build":"codex"})
    );
    choose_language(dir.path(), "ko");
    let key = "tier-preset.Lean.build.preferred";
    let cleared = run(dir.path(), json!({"changes":[{"key":key,"value":"unset"}]}));
    assert!(cleared["error"].is_null(), "{cleared}");
    assert_eq!(value(dir.path(), key), "지정 안 함 (대화의 AI 그대로)");
    let after = crate::profile::ProfileRoot(dir.path().into())
        .read("preferences")
        .unwrap()
        .unwrap();
    assert_eq!(
        after["tierPresets"][0]["tierRunners"],
        json!({"design":"gemini"})
    );
    for refused in [
        json!({"key":"tier-preset.Lean.build.preferred","value":"default"}),
        json!({"key":"tier-preset.Lean.polish.preferred","value":"codex"}),
        json!({"key":"tier-preset.기본.build.preferred","value":"codex"}),
    ] {
        let result = run(dir.path(), json!({"changes":[refused]}));
        assert!(result["error"].is_string(), "{result}");
    }
}

#[test]
fn git_authors_stay_in_the_conversation_organization_across_chats() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let profile = crate::profile::ProfileRoot(root.into());
    profile.write("organizations",&json!({"organizations":[{"id":"personal","name":"Home"},{"id":"work","name":"Work"}],"current":"work","accounts":[],"defaults":[]})).unwrap();
    let db = database(root).unwrap();
    let add = json!({"changes":[{"key":"git.authors","value":{"action":"add","name":"Alex","email":"alex@example.test"}}]});
    choose_language(root, "en");
    let refused = chat(&db, root, "today", add.clone());
    assert_eq!(refused["error"], "Choose an organization first.");
    let space = "today:personal";
    let invoke = |args: Value| chat(&db, root, space, args);
    let write = |mut args: Value| {
        let thread = model::new_thread(&db, space, "Author").unwrap();
        let asked = in_thread(&db, root, &thread, args.clone());
        assert!(asked["approvalRequired"]["token"].is_string(), "{asked}");
        args["confirmToken"] = asked["approvalRequired"]["token"].clone();
        let result = in_thread(&db, root, &thread, args);
        assert!(result["changed"].is_array(), "{result}");
    };
    let pending = invoke(add.clone());
    assert!(pending["approvalRequired"].is_object(), "{pending}");
    assert_eq!(invoke(json!({"key":"git.authors"}))["authors"], json!([]));
    write(add);
    let first = invoke(json!({"key":"git.authors"}));
    assert_eq!(first["authors"][0]["name"], "Alex");
    assert_eq!(first["authors"][0]["email"], "alex@example.test");
    assert_eq!(first["default"], Value::Null);
    let id = &first["authors"][0]["id"];
    assert!(id.is_string());
    write(json!({"changes":[{"key":"git.default","value":id}]}));
    choose_language(root, "ko");
    let later = invoke(json!({"key":"git.default"}));
    assert_eq!(later["default"], *id);
    assert!(later["show"]
        .as_str()
        .unwrap()
        .contains("기본 Git 작성자: Alex <alex@example.test>"));
    let elsewhere = chat(&db, root, "today:work", json!({"key":"git.authors"}));
    let foreign = chat(
        &db,
        root,
        "today:work",
        json!({"changes":[{"key":"git.default","value":id}]}),
    );
    assert!(foreign["error"].is_string());
    assert_eq!(elsewhere["authors"], json!([]));
    assert_eq!(elsewhere["default"], Value::Null);
    write(json!({"changes":[{"key":"git.authors","value":{"action":"remove","id":id}}]}));
    let empty = invoke(json!({"key":"git.authors"}));
    assert_eq!(empty["authors"], json!([]));
    assert_eq!(empty["default"], Value::Null);
    assert_eq!(
        profile.read("organizations").unwrap().unwrap()["git"]["bindings"],
        json!([])
    );
}

#[test]
fn typed_settings_use_both_languages_and_reject_similar_values() {
    for lang in ["ko", "en"] {
        let root = tempfile::tempdir().unwrap();
        choose_language(root.path(), lang);
        for (raw, expected) in [("켜짐", true), ("ON", true), ("꺼짐", false), ("no", false)] {
            assert_eq!(super::truth(raw).unwrap(), expected);
        }
        assert!(super::truth("only").is_err());
        for (key, input) in [
            ("privacy.organizations", "없음"),
            ("privacy.bots", "none"),
            ("sleep.window", "끄기"),
            ("runs.heavy-commands", "자동"),
            ("sleep.window", "없음"),
            ("sleep.window", "off"),
            ("runs.heavy-commands", "기본값"),
            ("runs.heavy-commands", "default"),
            ("tier-preset.Small.build.claude.effort", "자동"),
            ("tier-preset.Small.build.claude.effort", "default"),
            ("tier-preset.Small", "삭제"),
        ] {
            let result = run(root.path(), json!({"changes":[{"key":key,"value":input}]}));
            assert!(result["error"].is_null(), "{result}");
        }
    }
}

struct PackChat {
    dir: tempfile::TempDir,
    db: rusqlite::Connection,
    thread: String,
    read_only: bool,
}

impl PackChat {
    fn new(read_only: bool) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        crate::profile::ProfileRoot(root.into())
            .write("onboarding", &json!({"runner":"codex","language":"en"}))
            .unwrap();
        std::fs::create_dir(root.join("language-packs")).unwrap();
        std::fs::write(
            root.join("language-packs/ja.json"),
            json!({"code":"ja","name":"Japanese","entries":{"Language":"Lang"}}).to_string(),
        )
        .unwrap();
        let mut db = database(root).unwrap();
        let space = model::mutate(
            &mut db,
            serde_json::from_value(json!({"kind":"connectProject","path":root,"org":"personal"}))
                .unwrap(),
        )
        .unwrap();
        let thread = model::new_thread(&db, space["id"].as_str().unwrap(), "Packs").unwrap();
        Self {
            dir,
            db,
            thread,
            read_only,
        }
    }

    fn pack_file(&self) -> std::path::PathBuf {
        self.dir.path().join("language-packs/ja.json")
    }

    fn invoke(&self, args: Value) -> Value {
        in_thread_as(
            &self.db,
            self.dir.path(),
            &self.thread,
            args,
            self.read_only,
        )
    }

    fn set(&self, value: &str) -> Value {
        self.invoke(json!({"changes":[{"key":"language","value":value}]}))
    }

    fn list(&self) -> Value {
        self.invoke(json!({"key":"language"}))
    }

    fn approve(&self, value: &str) -> Value {
        let mut args = json!({"changes":[{"key":"language","value":value}]});
        let ask = self.invoke(args.clone());
        assert!(ask["approvalRequired"]["token"].is_string(), "{ask}");
        assert!(self.pack_file().exists());
        args["confirmToken"] = ask["approvalRequired"]["token"].clone();
        self.invoke(args)
    }
}

#[test]
fn the_language_setting_lists_english_korean_and_finished_packs() {
    let chat = PackChat::new(false);
    let row = chat.list()["settings"][0].clone();
    for code in ["en", "ko", "ja", "Japanese"] {
        assert!(row["choices"].as_str().unwrap().contains(code), "{row}");
    }
    assert_eq!(row["value"], "en");
}

#[test]
fn choosing_a_finished_pack_switches_and_an_unknown_code_is_refused() {
    let chat = PackChat::new(false);
    assert_eq!(chat.set("ja")["values"]["language"], "ja");
    assert!(chat.list()["show"].as_str().unwrap().contains("Japanese"));
    let profile = crate::profile::ProfileRoot(chat.dir.path().into());
    assert_eq!(
        profile.read("onboarding").unwrap().unwrap()["languagePack"],
        "ja"
    );
    assert!(chat.set("xx")["error"].as_str().unwrap().contains("ja"));
    for code in ["ko", "en"] {
        assert_eq!(chat.set(code)["values"]["language"], code);
    }
}

#[test]
fn creating_a_pack_asks_first_and_a_running_creation_can_be_cancelled() {
    let chat = PackChat::new(false);
    let ask = chat.set("create:French");
    assert!(
        ask["approvalRequired"]["details"]
            .as_str()
            .is_some_and(|s| s.contains("AI usage")),
        "{ask}"
    );
    assert!(chat.list()["job"].is_null());
    assert!(chat.approve("create:French")["show"].is_string());
    let state = chat.list();
    assert_eq!(state["job"]["code"], "fr");
    assert_eq!(state["job"]["running"], true);
    assert!(!state["settings"][0]["choices"]
        .as_str()
        .unwrap()
        .contains("fr"));
    assert!(chat.set("cancel")["show"].is_string());
    assert_eq!(chat.list()["job"]["running"], false);
}

#[test]
fn deleting_a_pack_asks_first_and_returns_to_english_when_it_was_in_use() {
    let chat = PackChat::new(false);
    chat.set("ja");
    assert_eq!(chat.approve("delete:ja")["values"]["language"], "en");
    assert!(!chat.pack_file().exists());
}

#[test]
fn a_read_only_chat_can_only_look_at_the_language_and_packs() {
    let chat = PackChat::new(true);
    let row = chat.list()["settings"][0].clone();
    assert_eq!(row["value"], "en", "{row}");
    assert!(row["choices"].as_str().unwrap().contains("ja"), "{row}");
    for value in ["ko", "ja", "create:French", "delete:ja", "cancel"] {
        let result = chat.set(value);
        assert!(
            result["error"]
                .as_str()
                .is_some_and(|s| s.contains("read-only")),
            "{result}"
        );
    }
    assert!(chat.pack_file().exists());
}
