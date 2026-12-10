use super::*;
#[test]
fn create_edit_disable_enable_and_reject_stale_or_escaping_changes() {
    let dir = tempfile::tempdir().unwrap();
    let global = dir.path().join("home");
    let project = dir.path().join("repo");
    std::fs::create_dir_all(&global).unwrap();
    std::fs::create_dir_all(&project).unwrap();
    let roots = folders("codex", Some(&global), Some(&project)).unwrap();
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
    let roots = folders("codex", None, Some(&repo)).unwrap();
    let request = serde_json::from_value(
        json!({"op":"read","folder":".agents/skills:notes","scope":"Project"}),
    )
    .unwrap();
    assert!(edit(&roots, request).is_err());
}
