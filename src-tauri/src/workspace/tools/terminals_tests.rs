use super::*;
use crate::test_support::{conversation, folders, profile_database, project as create_project};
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

fn fixture() -> Fixture {
    let (profile, mut db) = profile_database();
    let folders = folders(2);
    let project = create_project(&mut db, folders[0].path(), "personal");
    let other = create_project(&mut db, folders[1].path(), "personal");
    let mut thread = |space: &str| conversation(&mut db, space, "Shell");
    let (thread, foreign) = (thread(&project), thread(&other));
    Fixture {
        profile,
        _folders: folders,
        db,
        project,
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
    run_at(f, thread, args, read_only, opened, &std::time::Instant::now)
}

fn run_at(
    f: &Fixture,
    thread: &str,
    args: Value,
    read_only: bool,
    opened: &Cell<u32>,
    now: &dyn Fn() -> std::time::Instant,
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
        now,
    )
}

fn read_until(f: &Fixture, id: &str, needle: &str, opened: &Cell<u32>) -> Value {
    crate::test_support::until(&format!("terminal output with {needle}"), || {
        let read = run(
            f,
            &f.thread,
            json!({"action":"read","id":id}),
            false,
            opened,
        )
        .unwrap();
        let shown = read["text"].as_str().unwrap().contains(needle);
        shown.then_some(read)
    })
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

#[cfg(unix)]
fn shell(f: &Fixture) -> String {
    f.terminals
        .start_program(std::path::Path::new("/bin/sh"), &f.project)
        .unwrap()
}

fn gate_a_command_waits_at(f: &Fixture) -> std::path::PathBuf {
    let gate = f.profile.path().join("gate");
    let made = std::process::Command::new("/usr/bin/mkfifo")
        .arg(&gate)
        .status()
        .unwrap();
    assert!(made.success());
    gate
}

fn let_the_waiting_command_go_on(gate: &std::path::Path) {
    use std::io::Write;
    std::fs::OpenOptions::new()
        .write(true)
        .open(gate)
        .unwrap()
        .write_all(b"go\n")
        .unwrap();
}

#[cfg(unix)]
#[test]
fn run_waits_for_the_command_and_returns_its_exit_code_and_output_tail() {
    let f = fixture();
    let opened = Cell::new(0);
    let id = shell(&f);
    let gate = gate_a_command_waits_at(&f);
    let released_once_the_command_is_waiting = {
        let gate = gate.clone();
        std::thread::spawn(move || let_the_waiting_command_go_on(&gate))
    };
    let done = run(
        &f,
        &f.thread,
        json!({"action":"run","id":id,"text":format!("read released < '{}'; printf 'out-%s\\n' 7; false", gate.display())}),
        false,
        &opened,
    )
    .unwrap();
    released_once_the_command_is_waiting.join().unwrap();
    assert_eq!(done["done"], true);
    assert_eq!(done["exitCode"], 1);
    assert_eq!(done["timedOut"], false);
    let output = done["tail"].as_str().unwrap();
    assert!(output.contains("out-7"), "{output}");
    assert!(
        !output.contains('\u{1e}') && !output.contains('\u{1f}'),
        "{output}"
    );
    assert!(done["next"].as_u64().unwrap() > 0);
    let ok = run(
        &f,
        &f.thread,
        json!({"action":"run","id":id,"text":"for n in 1 2; do echo loop-$n; done | tail -n 1\n"}),
        false,
        &opened,
    )
    .unwrap();
    assert_eq!(ok["exitCode"], 0);
    assert!(ok["tail"].as_str().unwrap().contains("loop-2"));
    f.terminals.shutdown();
}

#[cfg(unix)]
#[test]
fn run_returns_still_running_when_the_wait_ends_first_and_the_command_keeps_going() {
    let f = fixture();
    let opened = Cell::new(0);
    let id = shell(&f);
    let gate = gate_a_command_waits_at(&f);
    let looked = Cell::new(0);
    let start = std::time::Instant::now();
    let a_second_passes_at_each_look = || {
        let now = start + std::time::Duration::from_secs(looked.get());
        looked.set(looked.get() + 1);
        now
    };
    let waiting = run_at(
        &f,
        &f.thread,
        json!({"action":"run","id":id,"text":format!("echo begun; read released < '{}'; echo finished-late", gate.display()),"timeoutSeconds":2}),
        false,
        &opened,
        &a_second_passes_at_each_look,
    )
    .unwrap();
    assert_eq!(waiting["done"], false);
    assert_eq!(waiting["running"], true);
    assert_eq!(waiting["timedOut"], true);
    assert_eq!(looked.get(), 3, "waits for the seconds it was given");
    assert!(waiting["exitCode"].is_null());
    assert!(waiting["note"].as_str().unwrap().contains("still running"));
    let next = waiting["next"].as_u64().unwrap();
    let_the_waiting_command_go_on(&gate);
    let text = crate::test_support::until("the output that comes late", || {
        let read = run(
            &f,
            &f.thread,
            json!({"action":"read","id":id,"since":next}),
            false,
            &opened,
        )
        .unwrap();
        let shown = read["text"].as_str().unwrap().to_owned();
        shown.contains("finished-late").then_some(shown)
    });
    assert!(text.contains("finished-late"), "{text}");
    f.terminals.shutdown();
}

#[test]
fn run_needs_text_clamps_its_wait_and_is_refused_in_read_only_conversations() {
    let f = fixture();
    let opened = Cell::new(0);
    let id = run(&f, &f.thread, json!({"action":"open"}), false, &opened).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let refused = run(
        &f,
        &f.thread,
        json!({"action":"run","id":id,"text":"ls"}),
        true,
        &opened,
    )
    .unwrap_err();
    assert!(refused.contains("read-only"), "{refused}");
    let empty = run(
        &f,
        &f.thread,
        json!({"action":"run","id":id,"text":"  \n"}),
        false,
        &opened,
    )
    .unwrap_err();
    assert!(empty.contains("command"), "{empty}");
    assert_eq!(super::wait_seconds(&json!({})), 120);
    assert_eq!(super::wait_seconds(&json!({"timeoutSeconds":0})), 1);
    assert_eq!(super::wait_seconds(&json!({"timeoutSeconds":5000})), 600);
    assert_eq!(super::wait_seconds(&json!({"timeoutSeconds":30})), 30);
    f.terminals.shutdown();
}
