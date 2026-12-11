use super::*;
use crate::workspace::model::{self, database};
use rusqlite::Connection;

struct Fixture {
    profile: tempfile::TempDir,
    folder: tempfile::TempDir,
    db: Connection,
    project: String,
    thread: String,
    terminals: Terminals,
}

fn fixture() -> Fixture {
    let profile = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let mut act =
        |data: Value| model::mutate(&mut db, serde_json::from_value(data).unwrap()).unwrap();
    let project = act(json!({"kind":"connectProject","path":folder.path(),"org":"personal"}));
    let thread = act(json!({"kind":"newThread","space":project["id"],"title":"Panels"}))["id"]
        .as_str()
        .unwrap()
        .to_owned();
    Fixture {
        profile,
        folder,
        db,
        project: project["id"].as_str().unwrap().to_owned(),
        thread,
        terminals: Terminals::default(),
    }
}

fn open(f: &Fixture, args: Value) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread: &f.thread,
        options: &options,
        notify: &|_| {},
        read_only: true,
    };
    let scope = super::super::scope(&f.db, &f.thread)?;
    super::open(&ctx, &scope, &args, &f.terminals)
}

#[test]
fn every_screen_panel_opens_for_this_conversations_account_tag() {
    let f = fixture();
    for panel in PANELS {
        if panel == "media" {
            continue;
        }
        assert_eq!(
            open(&f, json!({"panel":panel})).unwrap(),
            json!({"panel":panel,"targetOrg":"personal","ui":null}),
            "{panel}"
        );
    }
    assert!(PANELS.contains(&"vault-add"));
    assert!(PANELS.contains(&"vault-import"));
    assert!(PANELS.contains(&"vault-transfer"));
    assert!(PANELS.contains(&"figma-login"));
    for panel in ["vault-import", "vault-transfer", "figma-login"] {
        assert_eq!(
            open(&f, json!({"panel":panel})).unwrap(),
            json!({"panel":panel,"targetOrg":"personal","ui":null}),
            "{panel}"
        );
    }
    for unknown in ["storage", "", "addon:missing:list", "../settings"] {
        assert!(open(&f, json!({"panel":unknown})).is_err(), "{unknown}");
    }
}

#[test]
fn an_installed_addon_panel_opens_only_when_its_declaration_has_that_panel() {
    let f = fixture();
    let bundle = json!({
        "manifest":{"schemaVersion":1,"kind":"addon","name":"Reports","packageId":"reports","version":"1.0.0",
            "panels":[{"id":"list","title":"Reports","entry":"views/list.json"}],"headers":[],"scripts":[]},
        "files":{"views/list.json":{"type":"list","items":["Weekly"]}}
    });
    let installed = crate::artifacts::handle(
        f.profile.path(),
        json!({"op":"install","origin":"local:reports-test","bundle":bundle,"context":null}),
    )
    .unwrap();
    let id = installed["id"].as_str().unwrap();
    let panel = format!("addon:{id}:list");
    assert_eq!(open(&f, json!({"panel":panel})).unwrap()["panel"], panel);
    assert!(open(&f, json!({"panel":format!("addon:{id}:missing")})).is_err());
}

#[test]
fn ui_is_checked_against_what_the_panel_shows() {
    let f = fixture();
    assert!(open(&f, json!({"panel":"settings","ui":{"preferences":[]}})).is_err());
    assert!(open(&f, json!({"panel":"media"})).is_err());
    let picture = f.folder.path().join("cover.png");
    std::fs::write(&picture, b"png").unwrap();
    let shown = open(&f, json!({"panel":"media","ui":{"media":{"path":picture}}})).unwrap();
    assert_eq!(shown["ui"]["media"]["path"], picture.to_str().unwrap());
    let outside = tempfile::tempdir().unwrap();
    let stray = outside.path().join("other.png");
    std::fs::write(&stray, b"png").unwrap();
    assert!(open(&f, json!({"panel":"media","ui":{"media":{"path":stray}}})).is_err());
    let linked = open(
        &f,
        json!({"panel":"media","ui":{"media":{"url":"https://media.example.invalid/a.mp4"}}}),
    )
    .unwrap();
    assert_eq!(
        linked["ui"]["media"]["url"],
        "https://media.example.invalid/a.mp4"
    );
    let id = f
        .terminals
        .start_program(std::path::Path::new("/bin/cat"), &f.project)
        .unwrap();
    let focused = open(
        &f,
        json!({"panel":"terminal","ui":{"projectId":f.project,"id":id}}),
    )
    .unwrap();
    assert_eq!(focused["ui"], json!({"projectId":f.project,"id":id}));
    assert!(open(
        &f,
        json!({"panel":"terminal","ui":{"projectId":f.project,"id":"unknown"}})
    )
    .is_err());
    f.terminals.shutdown();
}

#[test]
fn extended_panels_open_without_extra_ui() {
    let f = fixture();
    for name in [
        "simulator",
        "mcp",
        "remote-control",
        "status",
        "tasks",
        "bot",
    ] {
        let shown = open(&f, json!({"panel": name})).unwrap();
        assert_eq!(shown["panel"], name);
        assert_eq!(shown["targetOrg"], "personal");
        assert_eq!(shown["ui"], Value::Null);
    }
}
