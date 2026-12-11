use super::*;
use crate::workspace::model::{self, database};
use rusqlite::Connection;
use std::cell::Cell;

struct Fixture {
    profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    project: String,
    thread: String,
    foreign: String,
    terminals: Terminals,
}

fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

fn fixture() -> Fixture {
    let profile = tempfile::tempdir().unwrap();
    let folders = vec![tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    let mut db = database(profile.path()).unwrap();
    let project = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[0].path(),"org":"personal"}),
    );
    let other = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[1].path(),"org":"personal"}),
    );
    let mut thread = |space: &Value| {
        act(
            &mut db,
            json!({"kind":"newThread","space":space["id"],"title":"Shell"}),
        )["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let (thread, foreign) = (thread(&project), thread(&other));
    Fixture {
        profile,
        _folders: folders,
        db,
        project: project["id"].as_str().unwrap().to_owned(),
        thread,
        foreign,
        terminals: Terminals::default(),
    }
}

fn run(
    f: &Fixture,
    thread: &str,
    args: Value,
    read_only: bool,
    opened: &Cell<u32>,
) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread,
        options: &options,
        notify: &|_| {},
        read_only,
    };
    let scope = super::super::scope(&f.db, thread)?;
    call_with(
        &ctx,
        &scope,
        &args,
        &f.terminals,
        &|terminals, _, project, keys| {
            if !keys.is_empty() {
                let names: Vec<String> = keys
                    .iter()
                    .map(|k| format!("{}={}", k.name, k.id))
                    .collect();
                return Err(format!("keys:{}", names.join(",")));
            }
            opened.set(opened.get() + 1);
            terminals.start_program(std::path::Path::new("/bin/cat"), project)
        },
    )
}

fn read_until(f: &Fixture, id: &str, needle: &str, opened: &Cell<u32>) -> Value {
    for _ in 0..100 {
        let read = run(
            f,
            &f.thread,
            json!({"action":"read","id":id}),
            false,
            opened,
        )
        .unwrap();
        if read["text"].as_str().unwrap().contains(needle) {
            return read;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    panic!("terminal output never showed {needle}");
}

#[test]
fn a_project_conversation_opens_writes_reads_shows_and_closes_its_terminal() {
    let f = fixture();
    let opened = Cell::new(0);
    let started = run(&f, &f.thread, json!({"action":"open"}), false, &opened).unwrap();
    assert_eq!(opened.get(), 1);
    let id = started["id"].as_str().unwrap().to_owned();
    assert_eq!(started["projectId"], f.project.as_str());
    assert_eq!(started["panel"], "terminal");
    assert_eq!(started["ui"], json!({"projectId":f.project,"id":id}));
    let listed = run(&f, &f.thread, json!({"action":"list"}), false, &opened).unwrap();
    assert_eq!(listed["terminals"][0]["id"], id.as_str());
    assert_eq!(listed["terminals"][0]["running"], true);
    let written = run(
        &f,
        &f.thread,
        json!({"action":"write","id":id,"text":"ping-from-chat\n"}),
        false,
        &opened,
    )
    .unwrap();
    assert_eq!(written, json!({"written":true}));
    let read = read_until(&f, &id, "ping-from-chat", &opened);
    assert!(read["next"].as_u64().unwrap() > 0);
    assert_eq!(read["running"], true);
    let shown = run(
        &f,
        &f.thread,
        json!({"action":"show","id":id}),
        false,
        &opened,
    )
    .unwrap();
    assert_eq!(
        shown,
        json!({"panel":"terminal","targetOrg":"personal","ui":{"projectId":f.project,"id":id}})
    );
    let closed = run(
        &f,
        &f.thread,
        json!({"action":"close","id":id}),
        false,
        &opened,
    )
    .unwrap();
    assert_eq!(closed, json!({"closed":true}));
    let listed = run(&f, &f.thread, json!({"action":"list"}), false, &opened).unwrap();
    assert_eq!(listed["terminals"], json!([]));
}

#[test]
fn a_conversation_cannot_reach_another_projects_terminal() {
    let f = fixture();
    let opened = Cell::new(0);
    let id = run(&f, &f.thread, json!({"action":"open"}), false, &opened).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let listed = run(&f, &f.foreign, json!({"action":"list"}), false, &opened).unwrap();
    assert_eq!(listed["terminals"], json!([]));
    for args in [
        json!({"action":"read","id":id}),
        json!({"action":"write","id":id,"text":"exit\n"}),
        json!({"action":"show","id":id}),
        json!({"action":"close","id":id}),
    ] {
        let refused = run(&f, &f.foreign, args, false, &opened).unwrap_err();
        assert!(refused.contains("this conversation's project"), "{refused}");
    }
    let still = run(&f, &f.thread, json!({"action":"list"}), false, &opened).unwrap();
    assert_eq!(still["terminals"][0]["running"], true);
    f.terminals.shutdown();
}

#[test]
fn a_read_only_conversation_can_list_and_read_but_not_open_write_or_close() {
    let f = fixture();
    let opened = Cell::new(0);
    let id = run(&f, &f.thread, json!({"action":"open"}), false, &opened).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    for args in [
        json!({"action":"open"}),
        json!({"action":"write","id":id,"text":"ls\n"}),
        json!({"action":"close","id":id}),
    ] {
        let refused = run(&f, &f.thread, args, true, &opened).unwrap_err();
        assert!(refused.contains("read-only"), "{refused}");
    }
    assert_eq!(opened.get(), 1);
    assert!(run(&f, &f.thread, json!({"action":"list"}), true, &opened).is_ok());
    assert!(run(
        &f,
        &f.thread,
        json!({"action":"read","id":id}),
        true,
        &opened
    )
    .is_ok());
    f.terminals.shutdown();
}

#[test]
fn chosen_vault_keys_are_passed_to_the_new_shell_and_listed_without_values() {
    let f = fixture();
    let opened = Cell::new(0);
    crate::profile::ProfileRoot(f.profile.path().to_owned())
        .write(
            "organizations",
            &json!({"accounts":[
                {"id":"account-a","label":"Example","kind":"api-key","scope":["personal"],"secretRef":"hidden-ref"},
                {"id":"account-b","label":"Elsewhere","kind":"api-key","scope":["work"]}
            ]}),
        )
        .unwrap();
    let keys = run(&f, &f.thread, json!({"action":"keys"}), true, &opened).unwrap();
    assert_eq!(keys, json!({"keys":[{"id":"account-a","label":"Example"}]}));
    let passed = run(
        &f,
        &f.thread,
        json!({"action":"open","envSecrets":[{"name":"EXAMPLE_API_KEY","accountId":"account-a"}]}),
        false,
        &opened,
    )
    .unwrap_err();
    assert_eq!(passed, "keys:EXAMPLE_API_KEY=account-a");
    let malformed = run(
        &f,
        &f.thread,
        json!({"action":"open","envSecrets":[{"name":"EXAMPLE_API_KEY","value":"x"}]}),
        false,
        &opened,
    )
    .unwrap_err();
    assert!(malformed.contains("accountId"), "{malformed}");
    assert_eq!(opened.get(), 0);
    assert!(run(&f, &f.thread, json!({"action":"resize"}), false, &opened).is_err());
}
