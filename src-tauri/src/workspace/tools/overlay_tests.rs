use super::*;
use crate::command_bar::shortcuts::{remember, Opened};
use crate::workspace::model::{self, database};
use rusqlite::Connection;

fn setup() -> (tempfile::TempDir, Connection, String) {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let thread = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":"today","title":"Overlay"}))
            .unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    (dir, db, thread)
}

fn run(
    db: &Connection,
    root: &std::path::Path,
    thread: &str,
    read_only: bool,
    args: Value,
) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    call(
        &Context {
            db,
            root,
            thread,
            options: &options,
            notify: &|_| {},
            read_only,
        },
        &args,
    )
}

#[test]
fn a_conversation_lists_and_changes_what_the_overlay_keeps() {
    let (dir, db, thread) = setup();
    let root = ProfileRoot(dir.path().to_path_buf());
    let window = |app: &str, title: &str| json!({"appName":app,"bundleId":"example.fixture","windowTitle":title});
    root.write(
        "command-bar",
        &json!({"windows":[window("Fixture Notes","Minutes"),window("Fixture Notes","Draft"),window("Fixture Browser","")]}),
    )
    .unwrap();
    remember(&db, "open notes", &Opened::App("Fixture Notes".into()), 10).unwrap();
    remember(
        &db,
        "open plan",
        &Opened::Path("/home/fixture/plan.pdf".into()),
        20,
    )
    .unwrap();
    let go = |read_only: bool, args: Value| run(&db, dir.path(), &thread, read_only, args);

    let listed = go(true, json!({})).unwrap();
    assert_eq!(listed["settings"]["remember"], true);
    assert_eq!(listed["settings"]["windows"].as_array().unwrap().len(), 3);
    assert_eq!(listed["remembered"][0]["request"], "open plan");
    assert_eq!(listed["remembered"][1]["name"], "Fixture Notes");

    for change in [
        json!({"action":"set","remember":false}),
        json!({"action":"forget_request","all":true}),
        json!({"action":"forget_window","all":true}),
    ] {
        assert!(go(true, change).unwrap_err().contains("read-only"));
    }
    for bad in [
        json!({"action":"set"}),
        json!({"action":"set","remember":"no"}),
        json!({"action":"set","shortcut":"Cmd+Q"}),
        json!({"action":"set","hudPosition":"left"}),
        json!({"action":"forget_request"}),
        json!({"action":"forget_request","request":"never asked"}),
        json!({"action":"forget_window","appName":"Missing"}),
        json!({"action":"forget_window","appName":"Fixture Notes"}),
        json!({"action":"erase"}),
    ] {
        assert!(go(false, bad.clone()).is_err(), "{bad}");
    }

    let set = go(
        false,
        json!({"action":"set","remember":false,"shortcut":"Alt+Shift+Space","confirmToken":"t"}),
    )
    .unwrap();
    assert_eq!(set["updated"], true);
    assert_eq!(set["settings"]["remember"], false);
    assert_eq!(set["settings"]["shortcut"], "Alt+Shift+Space");
    assert_eq!(
        set["settings"]["enabled"], true,
        "fields that were not named stay"
    );
    assert_eq!(set["settings"]["windows"].as_array().unwrap().len(), 3);

    let one = go(
        false,
        json!({"action":"forget_window","appName":"Fixture Notes","windowTitle":"Draft"}),
    )
    .unwrap();
    assert_eq!(one["forgotten"], 1);
    assert_eq!(
        one["settings"]["windows"],
        json!([
            window("Fixture Notes", "Minutes"),
            window("Fixture Browser", "")
        ])
    );
    assert_eq!(
        go(
            false,
            json!({"action":"forget_window","appName":"Fixture Browser"})
        )
        .unwrap()["forgotten"],
        1
    );
    assert_eq!(
        go(false, json!({"action":"forget_window","all":true})).unwrap()["forgotten"],
        1
    );

    let request = go(
        false,
        json!({"action":"forget_request","request":" Open  PLAN "}),
    )
    .unwrap();
    assert_eq!(request["forgotten"], 1);
    assert_eq!(request["remembered"].as_array().unwrap().len(), 1);
    assert_eq!(
        go(false, json!({"action":"forget_request","all":true})).unwrap()["forgotten"],
        1
    );
    assert_eq!(
        go(false, json!({"action":"list"})).unwrap()["remembered"],
        json!([])
    );
}
