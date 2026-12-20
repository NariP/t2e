use super::*;
#[test]
fn create_edit_disable_enable_and_reject_stale_or_escaping_changes() {
    let dir = tempfile::tempdir().unwrap();
    let global = dir.path().join("home");
    let project = dir.path().join("repo");
    std::fs::create_dir_all(&global).unwrap();
    std::fs::create_dir_all(&project).unwrap();
    let roots = folders(RunnerId::Codex, Some(&global), Some(&project)).unwrap();
    let doc = "---\nname: notes\ndescription: Record notes\n---\nOne.";
    let run = |v: serde_json::Value| edit(&roots, serde_json::from_value(v).unwrap());
    let save = |op: &str, scope: &str, source: &str, revision: &str| json!({"op":op,"scope":scope,"folder":"notes","content":source,"revision":revision});
    run(save("create", "Project", doc, "")).unwrap();
    run(save("create", "User", doc, "")).unwrap();
    assert_eq!(list_rows(&roots).unwrap().len(), 2);
    let project_row = list_rows(&roots)
        .unwrap()
        .into_iter()
        .find(|r| r["scope"] == "Project")
        .unwrap();
    let key = project_row["folder"].as_str().unwrap();
    let current = run(json!({"op":"read","scope":"Project","folder":key})).unwrap();
    let rev = current["revision"].as_str().unwrap();
    run(json!({"op":"save","scope":"Project","folder":key,"content":doc.replace("One.","Two."),"revision":rev})).unwrap();
    assert!(run(json!({"op":"disable","scope":"Project","folder":key,"revision":rev})).is_err());
    let row = run(json!({"op":"read","scope":"Project","folder":key})).unwrap();
    run(json!({"op":"disable","scope":"Project","folder":key,"revision":row["revision"]})).unwrap();
    let row = run(json!({"op":"read","scope":"Project","folder":key})).unwrap();
    assert_eq!(row["enabled"], false);
    assert!(row["content"].as_str().unwrap().contains("Two."));
    run(json!({"op":"enable","scope":"Project","folder":key,"revision":row["revision"]})).unwrap();
    assert!(
        run(json!({"op":"create","scope":"Project","folder":"../escape","content":doc})).is_err()
    );
}

#[test]
fn a_link_cannot_read_an_unrelated_document() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("repo");
    let skill = repo.join(".agents/skills/notes");
    fs::create_dir_all(&skill).unwrap();
    let outside = dir.path().join("private-document");
    fs::write(&outside, "synthetic private value").unwrap();
    symlink(&outside, skill.join("SKILL.md")).unwrap();
    let roots = folders(RunnerId::Codex, None, Some(&repo)).unwrap();
    let request = serde_json::from_value(
        json!({"op":"read","folder":".agents/skills:notes","scope":"Project"}),
    )
    .unwrap();
    assert!(edit(&roots, request).is_err());
}

#[test]
fn claude_commands_lists_builtins_and_custom_markdown_commands_with_colon_names() {
    let dir = tempfile::tempdir().unwrap();
    let global = dir.path().join("home");
    let project = dir.path().join("repo");
    fs::create_dir_all(project.join(".claude/commands/review")).unwrap();
    fs::create_dir_all(global.join(".claude/commands")).unwrap();
    fs::write(
        project.join(".claude/commands/deploy.md"),
        "---\ndescription: Deploy staging\n---\nDeploy now.\n",
    )
    .unwrap();
    fs::write(
        project.join(".claude/commands/review/pr.md"),
        "Check PR diff\n",
    )
    .unwrap();
    fs::write(
        global.join(".claude/commands/standup.md"),
        "# Daily standup\nSummarize.\n",
    )
    .unwrap();

    let rows = list_commands(RunnerId::Claude, Some(&global), Some(&project)).unwrap();
    for builtin in [
        "init",
        "cost",
        "clear",
        "doctor",
        "pr-comments",
        "security-review",
    ] {
        assert!(
            rows.iter().any(|r| {
                r["name"] == builtin
                    && r["kind"] == "command"
                    && r["builtin"] == true
                    && r["enabled"] == true
                    && r["insert"] == format!("/{builtin}")
            }),
            "missing builtin {builtin}: {rows:?}"
        );
    }
    let deploy = rows
        .iter()
        .find(|r| r["name"] == "deploy" && r["scope"] == "Project")
        .unwrap();
    assert_eq!(deploy["description"], "Deploy staging");
    assert_eq!(deploy["insert"], "/deploy");
    assert_eq!(deploy["builtin"], false);

    let nested = rows
        .iter()
        .find(|r| r["name"] == "review:pr" && r["scope"] == "Project")
        .unwrap();
    assert_eq!(nested["insert"], "/review:pr");
    assert_eq!(nested["description"], "Check PR diff");

    let user = rows
        .iter()
        .find(|r| r["name"] == "standup" && r["scope"] == "User")
        .unwrap();
    assert_eq!(user["description"], "Daily standup");
    assert_eq!(user["builtin"], false);
}

#[test]
fn codex_and_gemini_commands_scan_custom_folders_without_claude_builtins() {
    let dir = tempfile::tempdir().unwrap();
    let global = dir.path().join("home");
    let project = dir.path().join("repo");
    fs::create_dir_all(project.join(".codex/prompts")).unwrap();
    fs::create_dir_all(project.join(".gemini/commands")).unwrap();
    fs::write(project.join(".codex/prompts/ship.md"), "Ship release\n").unwrap();
    fs::write(
        project.join(".gemini/commands/audit.md"),
        "Audit codebase\n",
    )
    .unwrap();

    let codex = list_commands(RunnerId::Codex, Some(&global), Some(&project)).unwrap();
    assert!(!codex.iter().any(|r| r["builtin"] == true));
    assert_eq!(codex.len(), 1);
    assert_eq!(codex[0]["name"], "ship");
    assert_eq!(codex[0]["insert"], "/prompts:ship");
    assert_eq!(codex[0]["description"], "Ship release");

    let gemini = list_commands(RunnerId::Gemini, Some(&global), Some(&project)).unwrap();
    assert!(!gemini.iter().any(|r| r["builtin"] == true));
    assert_eq!(gemini.len(), 1);
    assert_eq!(gemini[0]["name"], "audit");
    assert_eq!(gemini[0]["insert"], "/audit");
    assert_eq!(gemini[0]["description"], "Audit codebase");

    assert!("unknown".parse::<RunnerId>().is_err());
}
#[test]
fn skill_and_command_folders_per_runner_stay_the_same() {
    let dir = tempfile::tempdir().unwrap();
    let global = dir.path().join("home");
    let project = dir.path().join("repo");
    fs::create_dir_all(&global).unwrap();
    fs::create_dir_all(&project).unwrap();
    let base = |p: &Path| p.canonicalize().unwrap();
    for (runner, rels) in [
        ("claude", vec![".claude/skills"]),
        ("codex", vec![".agents/skills", ".codex/skills"]),
        ("gemini", vec![".gemini/skills"]),
    ] {
        let seen: Vec<(String, PathBuf, String)> =
            folders(runner.parse().unwrap(), Some(&global), Some(&project))
                .unwrap()
                .into_iter()
                .map(|f| (f.kind.to_owned(), f.base, f.rel.to_owned()))
                .collect();
        let mut want = vec![];
        for (kind, root) in [("Project", base(&project)), ("User", base(&global))] {
            for rel in &rels {
                want.push((kind.to_owned(), root.clone(), (*rel).to_owned()));
            }
        }
        assert_eq!(seen, want, "{runner}");
    }
    for (runner, folder, insert, builtins) in [
        ("claude", ".claude/commands", "/go", 6),
        ("codex", ".codex/prompts", "/prompts:go", 0),
        ("gemini", ".gemini/commands", "/go", 0),
    ] {
        fs::create_dir_all(project.join(folder)).unwrap();
        fs::write(project.join(folder).join("go.md"), "Go\n").unwrap();
        let rows = list_commands(runner.parse().unwrap(), Some(&global), Some(&project)).unwrap();
        let custom: Vec<&Value> = rows.iter().filter(|r| r["builtin"] == false).collect();
        assert_eq!(custom.len(), 1, "{runner}");
        assert_eq!(custom[0]["insert"], insert, "{runner}");
        assert_eq!(rows.len() - 1, builtins, "{runner}");
    }
    let builtin: Vec<String> = list_commands(RunnerId::Claude, None, None)
        .unwrap()
        .iter()
        .map(|r| {
            format!(
                "{}={}",
                r["insert"].as_str().unwrap(),
                r["scope"].as_str().unwrap()
            )
        })
        .collect();
    assert_eq!(
        builtin.join(","),
        "/clear=Built-in,/cost=Built-in,/doctor=Built-in,/init=Built-in,/pr-comments=Built-in,/security-review=Built-in"
    );
    let root = ProfileRoot(dir.path().join("profile"));
    assert_eq!(
        list_for(&root, None, "unknown".into()).err().unwrap(),
        "Unknown runner."
    );
    assert_eq!(
        commands_for(&root, None, "unknown".into()).err().unwrap(),
        "Unknown runner."
    );
}

#[test]
fn creating_first_user_skill_syncs_symlink_into_existing_isolated_profiles() {
    let dir = tempfile::tempdir().unwrap();
    let profile_root = dir.path().join("app-profile");
    fs::create_dir_all(&profile_root).unwrap();

    let claude_prof =
        crate::onboarding::profiles::active_profile(&profile_root, RunnerId::Claude).unwrap();
    assert!(!claude_prof.dir.join("skills").exists());

    handle(
        &ProfileRoot(profile_root.clone()),
        None,
        "claude".into(),
        serde_json::from_value(json!({
            "op": "create",
            "scope": "User",
            "folder": "first-skill",
            "content": "---\nname: first-skill\n---\nHello.\n",
            "revision": ""
        }))
        .unwrap(),
    )
    .unwrap();

    assert!(claude_prof.dir.join("skills/first-skill/SKILL.md").exists());
}

#[test]
fn bot_and_today_conversations_list_user_skills_and_commands_without_a_project_folder() {
    let dir = tempfile::tempdir().unwrap();
    let root = ProfileRoot(dir.path().join("profile"));
    let db = model::database(&root.0).unwrap();
    let project = dir.path().join("project");
    std::fs::create_dir_all(project.join(".claude/commands")).unwrap();
    std::fs::write(project.join(".claude/commands/ship.md"), "Ship it").unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('bot-space','bot','Bot','personal',NULL),
         ('today-space','today','Today','personal',NULL),('proj-space','project','P','personal',?1),
         ('gone-space','project','Gone','personal',NULL)",
        [project.to_str().unwrap()],
    )
    .unwrap();
    db.execute("UPDATE spaces SET connected=0 WHERE id='gone-space'", [])
        .unwrap();
    drop(db);
    let names = |space: &str| -> Vec<String> {
        commands_for(&root, Some(space.into()), "claude".into())
            .unwrap()
            .iter()
            .map(|c| c["insert"].as_str().unwrap().trim().to_owned())
            .collect()
    };
    for space in ["bot-space", "today-space"] {
        assert!(names(space).contains(&"/clear".to_owned()), "{space}");
        assert!(!names(space).contains(&"/ship".to_owned()), "{space}");
        assert!(list_for(&root, Some(space.into()), "claude".into()).is_ok());
    }
    assert!(names("proj-space").contains(&"/ship".to_owned()));
    for missing in ["gone-space", "nowhere"] {
        assert_eq!(
            commands_for(&root, Some(missing.into()), "claude".into())
                .err()
                .unwrap(),
            "Choose a connected project."
        );
    }
}
