use super::*;
use crate::onboarding::auth::auth_adapter;

#[test]
fn every_runner_has_one_adapter_that_answers_every_question() {
    let mut names = std::collections::HashSet::new();
    let mut labels = std::collections::HashSet::new();
    let mut keys = std::collections::HashSet::new();
    for (index, id) in RunnerId::ALL.into_iter().enumerate() {
        let adapter = runner(id);
        assert_eq!(adapter.id(), id);
        assert_eq!(id.adapter().id(), id);
        assert_eq!(id.index(), index);
        assert!(names.insert(adapter.name()));
        assert!(labels.insert(adapter.label()));
        assert!(keys.insert(adapter.bridge_path_key()));
        assert_eq!(adapter.name(), id.name());
        assert_eq!(adapter.label().to_lowercase(), adapter.name());
        assert_eq!(adapter.name().parse::<RunnerId>(), Ok(id));
        assert_eq!(
            serde_json::to_value(id).unwrap(),
            serde_json::json!(adapter.name())
        );
        assert_eq!(
            serde_json::from_value::<RunnerId>(serde_json::json!(adapter.name())).unwrap(),
            id
        );
        assert_eq!(adapter.auth().runner(), id);
        assert_eq!(auth_adapter(id).program(), adapter.auth().program());
        assert!(!adapter.print_arguments().is_empty());
        let effort = adapter.effort_arguments("high");
        assert!(effort.iter().all(|part| !part.is_empty()));
        assert!(effort[1].contains("high"));
        assert_eq!(
            adapter.writes_reply_file(),
            adapter.print_arguments().last() == Some(&"-o")
        );
        let files = adapter.attachments();
        assert!(
            [files.inline, files.image_paths, files.folder_access]
                .iter()
                .filter(|on| **on)
                .count()
                <= 1
        );
        assert!(adapter
            .model_family_prefix()
            .is_none_or(|prefix| prefix == adapter.name()));
        assert!(!adapter.skill_folders().is_empty());
        let (folder, insert) = adapter.command_folder();
        assert!(folder.starts_with('.') && insert.starts_with('/'));
        assert!(adapter
            .builtin_commands()
            .iter()
            .all(|(name, about)| !name.is_empty() && !about.is_empty()));
        assert!(adapter
            .session_logs()
            .iter()
            .chain(adapter.skill_folders())
            .all(|dir| dir.starts_with('.') && !dir.contains("..")));
        assert_eq!(
            adapter.profile_session_logs().len(),
            adapter.session_logs().len()
        );
        let _ = adapter.supports_peer_review();
        let _ = adapter.supports_external_sessions();
        let seats = adapter.job_seats();
        assert!(seats.direct > 0 && seats.quick > 0 && seats.long > 0);
        let mut stream = Stream::new(id);
        adapter.read_event(&mut stream, &serde_json::json!({}), &mut |_, _| {});
        let _ = adapter.reply_is_streamed_text();
        let _ = adapter.app_server();
        let db = Connection::open_in_memory().unwrap();
        assert!(adapter.record_receipt(&db, "", "not json", 0).is_ok());
        let _ = adapter.quota_window("five_hour", &Value::Null);
    }
    assert_eq!("unknown".parse::<RunnerId>(), Err("Unknown runner.".into()));
    assert_eq!("Claude".parse::<RunnerId>(), Err("Unknown runner.".into()));
}

#[test]
fn runner_facts_stay_the_same() {
    let facts: Vec<String> = RunnerId::ALL
        .into_iter()
        .map(|id| {
            let a = runner(id);
            let seats = a.job_seats();
            format!(
                "{} {} {} {:?} {:?} {:?} {:?} {} {} {}/{}/{}",
                a.name(),
                a.label(),
                a.bridge_path_key(),
                a.skill_folders(),
                a.command_folder(),
                a.session_logs(),
                a.model_family_prefix(),
                a.builtin_commands().len(),
                a.effort_arguments("x").join(" "),
                seats.direct,
                seats.quick,
                seats.long,
            )
        })
        .collect();
    assert_eq!(
        facts,
        [
            r#"claude Claude claudePath [".claude/skills"] (".claude/commands", "/") [".claude/projects"] Some("claude") 6 --effort x 6/3/2"#,
            r#"codex Codex codexPath [".agents/skills", ".codex/skills"] (".codex/prompts", "/prompts:") [".codex/sessions", ".codex/archived_sessions"] None 0 -c model_reasoning_effort="x" 2/2/1"#,
            r#"gemini Gemini agyPath [".gemini/skills"] (".gemini/commands", "/") [] None 0 --effort x 4/2/1"#,
        ]
    );
}

#[test]
fn shared_runner_definitions_follow_the_adapter_order() {
    assert_eq!(
        DEFINITIONS
            .iter()
            .map(|d| d.id.parse::<RunnerId>().unwrap())
            .collect::<Vec<_>>(),
        RunnerId::ALL
    );
    for (id, peer, reverse) in [
        (RunnerId::Claude, RunnerId::Codex, RunnerId::Codex),
        (RunnerId::Codex, RunnerId::Claude, RunnerId::Claude),
        (RunnerId::Gemini, RunnerId::Codex, RunnerId::Claude),
    ] {
        assert_eq!(id.definition().reviewer, peer);
        assert_eq!(id.definition().first_reviewer, reverse);
        assert_eq!(id.definition().tiers.as_object().unwrap().len(), 6);
    }
}
