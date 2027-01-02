use super::*;
use serde_json::json;
use tempfile::TempDir;

fn setup() -> (TempDir, ProfileRoot, Manager) {
    let dir = tempfile::tempdir().unwrap();
    let root = ProfileRoot(dir.path().to_owned());
    root.write(
        "onboarding",
        &json!({"runner":"codex","language":"ko","chrome":{"keep":true}}),
    )
    .unwrap();
    (dir, root, Manager::default())
}

fn data(size: usize) -> Catalog {
    (0..size)
        .map(|i| (format!("File {i} {{count}}"), vec!["count".into()]))
        .collect()
}

fn request(mode: &str) -> Request {
    Request {
        mode: mode.into(),
        code: "ja".into(),
        name: "日本語".into(),
    }
}

fn reply(ctx: RunContext, _: Options) -> Result<String, String> {
    let payload: Value = serde_json::from_str(ctx.prompt.lines().last().unwrap()).unwrap();
    assert_eq!(payload.as_object().unwrap().len(), 2);
    assert_eq!(payload["language"], "日本語");
    assert!(ctx.cwd.is_none() && ctx.agent.is_none());
    let lines = payload["sentences"].as_array().unwrap();
    let entries: BTreeMap<_, _> = lines
        .iter()
        .map(|v| (v.as_str().unwrap(), "翻訳 {count}"))
        .collect();
    Ok(json!(entries).to_string())
}

#[test]
fn batches_cover_each_screen_key_once_and_publish_only_at_the_end() {
    let (_dir, root, manager) = setup();
    let catalog = data(125);
    let work = manager
        .begin(&root, &catalog, request("create"), true)
        .unwrap();
    let mut sent = vec![];
    let mut progress = vec![];
    manager
        .process(
            &root,
            work,
            |ctx, opts| {
                assert!(active_pack(&root).is_none());
                let payload: Value =
                    serde_json::from_str(ctx.prompt.lines().last().unwrap()).unwrap();
                sent.extend(
                    payload["sentences"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|v| v.as_str().unwrap().to_owned()),
                );
                reply(ctx, opts)
            },
            |done| progress.push(done),
        )
        .unwrap();
    assert_eq!(sent, catalog.keys().cloned().collect::<Vec<_>>());
    assert_eq!(progress, [60, 120, 125]);
    assert_eq!(active_pack(&root).unwrap().entries.len(), 125);
    assert!(!unfinished(&root).exists());
    let settings = root.read("onboarding").unwrap().unwrap();
    assert_eq!(settings["chrome"]["keep"], true);
    assert_eq!(settings["language"], "en");
    manager.delete(&root, "ja").unwrap();
    assert_eq!(Language::read(&root.0), Language::English);
    assert!(root
        .read("onboarding")
        .unwrap()
        .unwrap()
        .get("languagePack")
        .is_none());
    assert!(load_pack(&root.0, "ja").is_err());
}

#[test]
fn a_reply_wrapped_in_a_code_fence_is_read_like_a_plain_one() {
    let (_dir, root, manager) = setup();
    let catalog = data(3);
    let work = manager
        .begin(&root, &catalog, request("create"), true)
        .unwrap();
    let mut calls = 0;
    manager
        .process(
            &root,
            work,
            |ctx, opts| {
                calls += 1;
                reply(ctx, opts).map(|plain| format!("```json\n{plain}\n```\n"))
            },
            |_| {},
        )
        .unwrap();
    assert_eq!(calls, 1);
    assert_eq!(load_pack(&root.0, "ja").unwrap().entries.len(), 3);
}

#[test]
fn only_sent_nonblank_strings_with_the_original_places_survive() {
    let (_dir, root, manager) = setup();
    let work = manager
        .begin(&root, &data(6), request("create"), true)
        .unwrap();
    manager
        .process(
            &root,
            work,
            |_, _| {
                Ok(json!({
                    "File 0 {count}":"{count}件","File 1 {count}":"{x}件","File 2 {count}":"  ",
                    "File 3 {count}":32,"File 4 {count}":"{count} {more}","Extra":"Other"
                })
                .to_string())
            },
            |_| {},
        )
        .unwrap();
    let pack = active_pack(&root).unwrap();
    assert_eq!(pack.entries.len(), 1);
    assert_eq!(pack.entries["File 0 {count}"], "{count}件");
    assert_eq!(
        manager.status(&root, &data(6), true).unwrap().packs[0].missing,
        5
    );
}

#[test]
fn invalid_json_and_failed_calls_retry_once_and_resume_from_disk() {
    for invalid in [Ok("not json".to_owned()), Err("private error".to_owned())] {
        let (_dir, root, manager) = setup();
        let catalog = data(61);
        let work = manager
            .begin(&root, &catalog, request("create"), true)
            .unwrap();
        let mut calls = 0;
        assert!(manager
            .process(
                &root,
                work,
                |ctx, opts| {
                    calls += 1;
                    if calls == 1 {
                        reply(ctx, opts)
                    } else {
                        invalid.clone()
                    }
                },
                |_| {}
            )
            .is_err());
        assert_eq!(calls, 3);
        assert!(unfinished(&root).is_file());
        assert!(load_pack(&root.0, "ja").is_err());
        let restarted = Manager::default();
        let status = restarted.status(&root, &catalog, true).unwrap();
        assert_eq!(status.job.unwrap().done, 60);
        let work = restarted
            .begin(&root, &catalog, request("resume"), true)
            .unwrap();
        restarted
            .process(
                &root,
                work,
                |ctx, opts| {
                    let batch: Value =
                        serde_json::from_str(ctx.prompt.lines().last().unwrap()).unwrap();
                    assert_eq!(batch["sentences"].as_array().unwrap().len(), 1);
                    reply(ctx, opts)
                },
                |_| {},
            )
            .unwrap();
        assert_eq!(active_pack(&root).unwrap().entries.len(), 61);
    }
}

#[test]
fn cancel_and_concurrent_start_preserve_the_checkpoint() {
    let (_dir, root, manager) = setup();
    let catalog = data(80);
    let work = manager
        .begin(&root, &catalog, request("create"), true)
        .unwrap();
    assert!(manager
        .begin(&root, &catalog, request("create"), true)
        .is_err());
    manager
        .process(&root, work, reply, |_| manager.cancel())
        .unwrap();
    let job = manager.status(&root, &catalog, true).unwrap().job.unwrap();
    assert!(!job.running);
    assert_eq!(job.done, 60);
    assert!(load_pack(&root.0, "ja").is_err());
    manager.delete(&root, "ja").unwrap();
    assert!(!unfinished(&root).exists());
}

#[test]
fn choosing_a_language_even_round_trip_blocks_automatic_activation() {
    let (_dir, root, manager) = setup();
    let work = manager
        .begin(&root, &data(1), request("create"), true)
        .unwrap();
    manager.choose(&root, "en").unwrap();
    manager.choose(&root, "ko").unwrap();
    manager.process(&root, work, reply, |_| {}).unwrap();
    assert!(active_pack(&root).is_none());
    assert_eq!(Language::read(&root.0), Language::Korean);
    manager.choose(&root, "ja").unwrap();
    assert!(active_pack(&root).is_some());
    manager.choose(&root, "en").unwrap();
    assert!(active_pack(&root).is_none());
}

#[test]
fn updates_only_send_missing_sentences_and_merge_the_existing_pack() {
    let (_dir, root, manager) = setup();
    let work = manager
        .begin(&root, &data(1), request("create"), true)
        .unwrap();
    manager
        .process(
            &root,
            work,
            |_, _| Ok(json!({"File 0 {count}":"{count}個"}).to_string()),
            |_| {},
        )
        .unwrap();
    let work = manager
        .begin(&root, &data(2), request("update"), true)
        .unwrap();
    manager
        .process(
            &root,
            work,
            |ctx, opts| {
                let payload: Value =
                    serde_json::from_str(ctx.prompt.lines().last().unwrap()).unwrap();
                assert_eq!(payload["sentences"], json!(["File 1 {count}"]));
                reply(ctx, opts)
            },
            |_| {},
        )
        .unwrap();
    let pack = active_pack(&root).unwrap();
    assert_eq!(pack.entries["File 0 {count}"], "{count}個");
    assert_eq!(pack.entries.len(), 2);
}

#[test]
fn missing_connections_speak_both_languages_and_typed_names_get_safe_codes() {
    let (_dir, root, manager) = setup();
    for (language, expected) in [
        ("ko", "먼저 AI를 연결해 주세요."),
        ("en", "Connect an AI first."),
    ] {
        root.write("onboarding", &json!({"language":language}))
            .unwrap();
        assert_eq!(
            manager
                .begin(&root, &data(1), request("create"), false)
                .err()
                .unwrap(),
            expected
        );
    }
    root.write("onboarding", &json!({"runner":"codex","language":"en"}))
        .unwrap();
    let mut custom = request("create");
    custom.code = String::new();
    custom.name = "Esperanto".into();
    let work = manager.begin(&root, &data(1), custom, true).unwrap();
    manager
        .process(&root, work, |_, _| Ok("{}".into()), |_| {})
        .unwrap();
    let pack = active_pack(&root).unwrap();
    assert_eq!(pack.name, "Esperanto");
    assert!(pack.code.starts_with("xx-"));
    assert!(manager.delete(&root, "../settings/onboarding").is_err());
}

#[test]
fn rebuild_keeps_the_previous_version_visible_and_discards_only_the_partial_file() {
    let (_dir, root, manager) = setup();
    let catalog = data(65);
    let work = manager
        .begin(&root, &catalog, request("create"), true)
        .unwrap();
    manager.process(&root, work, reply, |_| {}).unwrap();
    let work = manager
        .begin(&root, &catalog, request("rebuild"), true)
        .unwrap();
    manager
        .process(
            &root,
            work,
            |_, _| Ok("{}".to_owned()),
            |_| manager.cancel(),
        )
        .unwrap();
    assert_eq!(active_pack(&root).unwrap().entries.len(), 65);
    manager.delete(&root, "ja").unwrap();
    assert!(!unfinished(&root).exists());
    assert_eq!(active_pack(&root).unwrap().entries.len(), 65);
}

#[test]
fn unsafe_or_right_to_left_targets_are_declined_before_a_file_is_created() {
    let (_dir, root, manager) = setup();
    for (code, name) in [
        ("../ja", "Japanese"),
        ("", "Arabic"),
        ("", "فارسی"),
        ("", "  "),
        ("ar", "Arabic"),
        ("", "Hebrew"),
    ] {
        let mut ask = request("create");
        ask.code = code.into();
        ask.name = name.into();
        assert!(manager.begin(&root, &data(1), ask, true).is_err());
        assert!(!unfinished(&root).exists());
    }
}

#[test]
fn screen_pack_updates_once_per_new_sentence_and_filters_bridge_messages() {
    let (_dir, root, manager) = setup();
    let mut start = json!({});
    attach_bridge_pack(&root.0, &mut start);
    assert!(start.get("languagePack").is_none());
    let screens = data(1);
    let work = manager
        .begin(&root, &screens, request("create"), true)
        .unwrap();
    manager
        .process(
            &root,
            work,
            |_, _| Ok(json!({"File 0 {count}":"{count}個"}).to_string()),
            |_| {},
        )
        .unwrap();
    let catalog = Source {
        screens,
        bridge: data(2),
        core: data(3),
    }
    .combined();
    assert_eq!(list(&root, &catalog).unwrap()[0].missing, 2);
    let work = manager
        .begin(&root, &catalog, request("update"), true)
        .unwrap();
    manager
        .process(
            &root,
            work,
            |ctx, opts| {
                let payload: Value =
                    serde_json::from_str(ctx.prompt.lines().last().unwrap()).unwrap();
                assert_eq!(
                    payload["sentences"],
                    json!(["File 1 {count}", "File 2 {count}"])
                );
                reply(ctx, opts)
            },
            |_| {},
        )
        .unwrap();
    assert_eq!(
        active_pack(&root).unwrap().entries["File 0 {count}"],
        "{count}個"
    );
    assert_eq!(list(&root, &catalog).unwrap()[0].missing, 0);
    attach_bridge_pack(&root.0, &mut start);
    assert_eq!(start["languagePack"], json!({}));
    let mut pack = active_pack(&root).unwrap();
    pack.entries
        .insert("Needs your review".into(), "確認".into());
    pack.entries
        .insert("Deploys.".into(), "不正 {extra}".into());
    atomic(&root.0.join("language-packs/ja.json"), &pack).unwrap();
    attach_bridge_pack(&root.0, &mut start);
    assert_eq!(start["languagePack"], json!({"Needs your review":"確認"}));
}

#[test]
fn stored_markers_are_absent_from_all_areas() {
    for sentence in SENTENCES.keys() {
        assert!(
            ![
                "Early answer ·",
                "{HANDOFF}",
                "[Assigned notification]",
                "[Bot report]",
                "[Wake]"
            ]
            .iter()
            .any(|prefix| sentence.starts_with(prefix)),
            "{sentence}"
        );
    }
}
