use super::*;
use crate::{jobs::with_slot, onboarding::RunnerId, workspace::model::Turn};
use serde_json::json;

#[test]
fn queue_and_decisions_count_unique_visible_conversations() {
    let tmp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(tmp.path().to_owned()).unwrap();
    let db = database(&root.0).unwrap();
    for (space, kind, org) in [
        ("p", "project", "a"),
        ("q", "project", "b"),
        ("bot", "bot", "a"),
    ] {
        db.execute(
            "INSERT INTO spaces(id,kind,name,org) VALUES(?,?,?,?)",
            params![space, kind, space, org],
        )
        .unwrap();
        db.execute(
            "INSERT INTO threads(id,space,title) VALUES(?,?,?)",
            params![space, space, format!("Task {space}")],
        )
        .unwrap();
    }
    for (thread, id) in [("q", "ask1"), ("q", "ask2"), ("bot", "ask3")] {
        db.execute("INSERT INTO thread_decisions(id,thread,source,root,kind,prompt,choices,options) VALUES(?1,?2,?1,?1,'approval','Review','[]','{}')",params![id,thread]).unwrap();
    }
    let turn = Turn {
        id: "p".into(),
        request: "overview-active".into(),
        text: "Synthetic task".into(),
    };
    with_slot(&root.0, &turn, RunnerId::Claude, false, || {
        let all = summary(&root, None)?;
        assert_eq!(
            (
                all["projects"].as_i64(),
                all["waiting"].as_i64(),
                all["running"].as_i64()
            ),
            (Some(2), Some(2), Some(1))
        );
        let a = summary(&root, Some("a"))?;
        assert_eq!(
            (a["waiting"].as_i64(), a["running"].as_i64()),
            (Some(1), Some(1))
        );
        root.write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["b"],"bots":["bot"]}}),
        )
        .unwrap();
        let all = summary(&root, None)?;
        assert_eq!(all["projects"], 1);
        assert_eq!(all["waiting"], 0);
        assert_eq!(all["running"], 1);
        assert_eq!(all["cards"][0]["thread"], "p");
        assert!(summary(&root, Some("b")).is_err());
        Ok(())
    })
    .unwrap();
    assert_eq!(summary(&root, None).unwrap()["running"], 0);
}
