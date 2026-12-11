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
