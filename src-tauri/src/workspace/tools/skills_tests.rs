use super::*;
use crate::workspace::model::{self, database};
use serde_json::json;

#[test]
fn skills_are_listed_and_read_directly_and_changes_stay_in_scope() {
    let profile = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let mut act =
        |data: Value| model::mutate(&mut db, serde_json::from_value(data).unwrap()).unwrap();
    let project = act(json!({"kind":"connectProject","path":folder.path(),"org":"personal"}));
    let thread = act(json!({"kind":"newThread","space":project["id"],"title":"Skills"}))["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let call = |args: Value, read_only: bool| {
        super::super::call(
            &Context {
                db: &db,
                root: profile.path(),
                thread: &thread,
                options: &options,
                notify: &|_| {},
                read_only,
            },
            "skills",
            &args,
        )
    };
    let created = call(
        json!({"action":"create","scope":"project","folder":"release-notes","content":"---\nname: release-notes\ndescription: Write release notes\n---\nUse the changelog."}),
        false,
    );
    assert!(created.get("error").is_none(), "{created}");
    assert!(folder
        .path()
        .join(".claude/skills/release-notes/SKILL.md")
        .is_file());
    let listed = call(json!({"action":"list"}), true);
    let rows = listed["skills"].as_array().unwrap();
    let mine: Vec<_> = rows.iter().filter(|r| r["scope"] == "project").collect();
    assert_eq!(mine.len(), 1, "{listed}");
    let path = mine[0]["folder"].as_str().unwrap().to_owned();
    assert!(path.ends_with("release-notes"), "{path}");
    let read = call(
        json!({"action":"read","scope":"project","folder":path}),
        true,
    );
    assert!(
        read["content"]
            .as_str()
            .unwrap()
            .contains("Use the changelog."),
        "{read}"
    );
    let refused = call(
        json!({"action":"disable","scope":"project","folder":path}),
        true,
    );
    assert!(
        refused["error"].as_str().unwrap().contains("read-only"),
        "{refused}"
    );
    let shared = folder.path().join(".codex/skills/share-preview");
    std::fs::create_dir_all(&shared).unwrap();
    std::fs::write(
        shared.join("SKILL.md"),
        "---\nname: share-preview\n---\nShare it.",
    )
    .unwrap();
    let wide = call(json!({"action":"list"}), true);
    let found = wide["otherRunners"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == "share-preview")
        .unwrap_or_else(|| panic!("{wide}"));
    assert_eq!(found["runner"], "codex");
    for query in ["share preview", "preivew share skill"] {
        let near = call(json!({"action":"list","query":query}), true);
        assert_eq!(near["otherRunners"].as_array().unwrap().len(), 1, "{near}");
        assert_eq!(near["otherRunners"][0]["name"], "share-preview");
        assert_eq!(near["skills"], json!([]));
    }
    let none = call(json!({"action":"list","query":"unrelated"}), true);
    assert_eq!(none["otherRunners"], json!([]));
    assert!(std::path::Path::new(found["path"].as_str().unwrap())
        .join("SKILL.md")
        .is_file());
    let borrowed = call(
        json!({"action":"read","runner":"codex","scope":found["scope"],"folder":found["folder"]}),
        true,
    );
    assert!(borrowed["content"].as_str().unwrap().contains("Share it."));
    std::fs::remove_dir_all(shared).unwrap();
    let codex = call(json!({"action":"list","runner":"codex"}), true);
    assert!(codex["skills"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["scope"] != "project"));
    let unknown = call(
        json!({"action":"delete","scope":"project","folder":"release-notes"}),
        false,
    );
    assert!(unknown["error"].is_string());
}

#[test]
fn user_messages_are_observed_once_in_their_own_project() {
    let root = tempfile::tempdir().unwrap();
    let db = database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('a','project','One','one'),('b','project','Two','two');
        INSERT INTO threads(id,space_id,title) VALUES('t','a','test'),('x','b','foreign');
        INSERT INTO messages(thread_id,role,body) VALUES('t','user','Run checks'),('t','user','Run  checks'),
            ('t','assistant','Run checks'),('x','user','Run checks'),('t','user','Run checks');").unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":""})).unwrap();
    let run = |thread: &str, args: Value, read_only: bool| {
        super::super::call(
            &Context {
                db: &db,
                root: root.path(),
                thread,
                options: &opts,
                notify: &|_| {},
                read_only,
            },
            "skills",
            &args,
        )
    };
    let observe = |id| run("t", json!({"action":"observe","messageId":id}), false);
    assert!(run("t", json!({"action":"observe","messageId":1}), true)["error"].is_string());
    assert!(observe(3)["error"].is_string());
    assert!(observe(4)["error"].is_string());
    assert_eq!(observe(1)["samples"], 1);
    assert_eq!(observe(1)["samples"], 1);
    assert!(observe(2)["proposal"].is_null());
    let proposal = observe(5)["proposal"].clone();
    assert_eq!(proposal["org_scope"], "one");
    assert_eq!(proposal["target"], "skill");
    assert_eq!(proposal["state"], "proposed");
    assert_eq!(
        run("x", json!({"action":"proposals"}), true)["proposals"],
        json!([])
    );
    assert!(run("x",json!({"action":"verify","id":proposal["id"],"beforeSamples":10,"beforeSuccesses":9,"afterSamples":10,"afterSuccesses":5}),false)["error"].is_string());
}

#[test]
fn corrections_create_scoped_proposals_and_regressions_recommend_rollback() {
    let root = tempfile::tempdir().unwrap();
    let db = database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('b','bot','One','one');
        INSERT INTO threads(id,space_id,title) VALUES('t','b','test');
        INSERT INTO messages(thread_id,role,body) VALUES('t','user','Keep responses brief'),('t','user','Check the results');").unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":""})).unwrap();
    let run = |args: Value| {
        super::super::call(
            &Context {
                db: &db,
                root: root.path(),
                thread: "t",
                options: &opts,
                notify: &|_| {},
                read_only: false,
            },
            "skills",
            &args,
        )
    };
    assert_eq!(run(json!({"action":"observe","messageId":1}))["samples"], 1);
    let p = run(json!({"action":"observe","messageId":1,"correction":true,"target":"soul"}))
        ["proposal"]
        .clone();
    assert_eq!(p["target"], "soul");
    assert_eq!(p["org_scope"], "one");
    assert!(p["patch"].as_str().unwrap().contains("brief"));
    let verify = |n| {
        run(
            json!({"action":"verify","id":p["id"],"beforeSamples":10,"beforeSuccesses":9,"afterSamples":5,"afterSuccesses":n}),
        )
    };
    assert!(verify(6)["error"].is_string());
    let verified = verify(3);
    assert_eq!(verified["rollback_recommended"], true);
    assert_eq!(verified["before_rate"], 0.9);
    assert_eq!(verified["after_rate"], 0.6);
    assert_eq!(verified["after_samples"], 5);
    run(json!({"action":"observe","messageId":2,"correction":true,"target":"skill"}));
    let ranked = run(json!({"action":"rank"}));
    assert_eq!(ranked["proposals"][0]["target"], "skill");
    assert_eq!(ranked["proposals"][1]["verification"], verified);
    assert_eq!(verify(5)["rollback_recommended"], false);
}

#[test]
fn a_skill_from_another_ai_is_followed_offered_or_added_with_its_files() {
    crate::language::pretend_system_language(crate::language::Language::Korean);
    let profile = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let mut act =
        |data: Value| model::mutate(&mut db, serde_json::from_value(data).unwrap()).unwrap();
    let project = act(json!({"kind":"connectProject","path":folder.path(),"org":"personal"}));
    let thread = act(json!({"kind":"newThread","space":project["id"],"title":"Skills"}))["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let options =
        serde_json::from_value(json!({"runner":"gemini","model":"","effort":null})).unwrap();
    let call = |args: Value, read_only: bool| {
        super::super::call(
            &Context {
                db: &db,
                root: profile.path(),
                thread: &thread,
                options: &options,
                notify: &|_| {},
                read_only,
            },
            "skills",
            &args,
        )
    };
    let source = folder.path().join(".claude/skills");
    let write = |name: &str, file: &str, text: &str| {
        let path = source.join(name).join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    for name in ["guide", "share-preview", "linked"] {
        write(
            name,
            "SKILL.md",
            &format!("---\nname: {name}\n---\nShare it."),
        );
    }
    write("guide", "references/more.md", "More");
    write("share-preview", "scripts/preview.py", "print('ok')");
    std::fs::write(folder.path().join("private.txt"), "private").unwrap();
    std::os::unix::fs::symlink(
        folder.path().join("private.txt"),
        source.join("linked/notes.txt"),
    )
    .unwrap();
    let read = |name: &str, extra: Value| {
        let mut args = json!({"action":"read","runner":"claude","scope":"project","folder":format!(".claude/skills:{name}")});
        for (key, value) in extra.as_object().unwrap() {
            args[key] = value.clone();
        }
        call(args, true)
    };
    let guide = read("guide", json!({}));
    assert!(guide["offer"].is_null(), "{guide}");
    assert!(guide["instruction"]
        .as_str()
        .unwrap()
        .contains("without asking"));
    let preview = read("share-preview", json!({}));
    let block = preview["offer"]["show"].as_str().unwrap();
    let options_shown: Value = serde_json::from_str(block.lines().nth(1).unwrap()).unwrap();
    let labels: Vec<_> = options_shown["options"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| (o["type"].as_str().unwrap(), o["label"].as_str().unwrap()))
        .collect();
    assert_eq!(
        labels,
        [("reply", "이번만 쓰기"), ("reply", "Gemini에 추가")]
    );
    assert_eq!(
        options_shown["options"][0]["prompt"],
        "share-preview 스킬을 이번만 써서 이어서 해 줘."
    );
    assert!(read("share-preview", json!({"use":"once"}))["offer"].is_null());

    let add = |name: &str, token: Value| {
        call(
            json!({"action":"add","from":"claude","scope":"project","folder":format!(".claude/skills:{name}"),"confirmToken":token}),
            false,
        )
    };
    let asked = add("share-preview", Value::Null);
    let approval = &asked["approvalRequired"];
    let details = approval["details"].as_str().unwrap();
    assert!(
        details.contains("scripts/preview.py") && details.contains("Gemini"),
        "{asked}"
    );
    assert_eq!(approval["title"], "스킬 추가 · share-preview");
    assert!(
        details.starts_with(
            "share-preview 스킬을 Claude에서 Gemini로 복사해요. 원본은 그대로 둬요.\n파일 2개 · "
        ),
        "{details}"
    );
    let target = folder.path().join(".gemini/skills/share-preview");
    assert!(!target.exists());
    let token = approval["token"].clone();
    write("share-preview", "scripts/preview.py", "print('changed')");
    assert!(add("share-preview", token)["error"].is_string());
    let token = add("share-preview", Value::Null)["approvalRequired"]["token"].clone();
    let added = add("share-preview", token.clone());
    assert_eq!(added["added"], "share-preview", "{added}");
    for file in ["SKILL.md", "scripts/preview.py"] {
        assert_eq!(
            std::fs::read(target.join(file)).unwrap(),
            std::fs::read(source.join("share-preview").join(file)).unwrap()
        );
    }
    assert!(add("share-preview", token)["error"].is_string());
    assert!(add("share-preview", Value::Null)["error"]
        .as_str()
        .unwrap()
        .contains("already"));
    assert!(add("linked", Value::Null)["error"].is_string());
    assert!(!folder.path().join(".gemini/skills/linked").exists());
    for n in 0..201 {
        write("guide", &format!("references/{n}.md"), "x");
    }
    assert!(add("guide", Value::Null)["error"]
        .as_str()
        .unwrap()
        .contains("200"));
    let refused = call(
        json!({"action":"add","from":"claude","scope":"project","folder":".claude/skills:guide"}),
        true,
    );
    assert!(refused["error"].as_str().unwrap().contains("read-only"));
}

#[test]
fn skill_offers_and_add_cards_follow_the_display_language() {
    let profile = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let mut act =
        |data: Value| model::mutate(&mut db, serde_json::from_value(data).unwrap()).unwrap();
    let project = act(json!({"kind":"connectProject","path":folder.path(),"org":"personal"}));
    let thread = act(json!({"kind":"newThread","space":project["id"],"title":"Skills"}))["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let options =
        serde_json::from_value(json!({"runner":"gemini","model":"","effort":null})).unwrap();
    let call = |args: Value| {
        super::super::call(
            &Context {
                db: &db,
                root: profile.path(),
                thread: &thread,
                options: &options,
                notify: &|_| {},
                read_only: false,
            },
            "skills",
            &args,
        )
    };
    let skill = folder.path().join(".claude/skills/share-preview");
    std::fs::create_dir_all(skill.join("scripts")).unwrap();
    std::fs::write(
        skill.join("SKILL.md"),
        "---\nname: share-preview\n---\nShare it.",
    )
    .unwrap();
    std::fs::write(skill.join("scripts/preview.py"), "print('ok')").unwrap();
    let read = call(
        json!({"action":"read","runner":"claude","scope":"project","folder":".claude/skills:share-preview"}),
    );
    let block = read["offer"]["show"].as_str().unwrap();
    let shown: Value = serde_json::from_str(block.lines().nth(1).unwrap()).unwrap();
    assert_eq!(shown["options"][0]["label"], "Use once");
    assert_eq!(
        shown["options"][0]["prompt"],
        "Use the share-preview skill just this once and continue."
    );
    assert_eq!(shown["options"][1]["label"], "Add to Gemini");
    assert_eq!(
        shown["options"][1]["prompt"],
        "Add the share-preview skill to Gemini and continue."
    );
    let asked = call(
        json!({"action":"add","from":"claude","scope":"project","folder":".claude/skills:share-preview"}),
    );
    let approval = &asked["approvalRequired"];
    assert_eq!(approval["title"], "Add skill · share-preview");
    let details = approval["details"].as_str().unwrap();
    assert!(
        details.starts_with("Copies the share-preview skill from Claude to Gemini. The original stays as it is.\n2 files · "),
        "{details}"
    );
}
