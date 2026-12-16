use super::*;
use crate::profile::ProfileRoot;
use crate::workspace::model::{self, database};
use rusqlite::Connection;
use std::cell::RefCell;

struct Fixture {
    dir: tempfile::TempDir,
    _proj_a: tempfile::TempDir,
    _proj_b: tempfile::TempDir,
    _proj_hidden: tempfile::TempDir,
    db: Connection,
    today_thread: String,
    proj_a_id: String,
    proj_b_id: String,
    proj_hidden_id: String,
    proj_a_thread: String,
}

fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    ProfileRoot(dir.path().to_path_buf())
        .write(
            "preferences",
            &json!({"privacy": {"enabled": true, "organizations": ["secret"]}}),
        )
        .unwrap();
    let proj_a = tempfile::tempdir().unwrap();
    let proj_b = tempfile::tempdir().unwrap();
    let proj_hidden = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let today_thread = act(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Today"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let proj_a_id = act(
        &mut db,
        json!({"kind":"connectProject","path":proj_a.path(),"org":"work"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let proj_b_id = act(
        &mut db,
        json!({"kind":"connectProject","path":proj_b.path(),"org":"personal"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let proj_hidden_id = act(
        &mut db,
        json!({"kind":"connectProject","path":proj_hidden.path(),"org":"secret"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let proj_a_thread = act(
        &mut db,
        json!({"kind":"newThread","space":proj_a_id,"title":"Work chat"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    Fixture {
        dir,
        _proj_a: proj_a,
        _proj_b: proj_b,
        _proj_hidden: proj_hidden,
        db,
        today_thread,
        proj_a_id,
        proj_b_id,
        proj_hidden_id,
        proj_a_thread,
    }
}

fn run(
    f: &Fixture,
    thread: &str,
    read_only: bool,
    args: Value,
    events: &RefCell<Vec<(String, String, String)>>,
) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let scope = super::super::scope(&f.db, thread)?;
    let notify = |effect: Effect| match effect {
        Effect::Start {
            thread,
            request,
            text,
            ..
        } => {
            events.borrow_mut().push((
                "start".into(),
                thread.to_owned(),
                format!("{request}:{text}"),
            ));
        }
        Effect::Drain(thread) => {
            events
                .borrow_mut()
                .push(("drain".into(), thread.to_owned(), String::new()));
        }
        Effect::Routines => {}
    };
    call(
        &Context {
            db: &f.db,
            root: f.dir.path(),
            thread,
            options: &options,
            notify: &notify,
            read_only,
        },
        &scope,
        &args,
    )
}

#[test]
fn start_validates_scope_privacy_and_provider_then_emits_start_effect() {
    let f = fixture();
    let events = RefCell::new(vec![]);

    assert!(run(
        &f,
        &f.today_thread,
        true,
        json!({"projectId": f.proj_a_id, "provider": "claude", "prompt": "Build"}),
        &events,
    )
    .is_err());

    assert!(run(
        &f,
        &f.today_thread,
        false,
        json!({"projectId": f.proj_hidden_id, "provider": "claude", "prompt": "Build"}),
        &events,
    )
    .is_err());

    assert!(run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"projectId": f.proj_b_id, "provider": "codex", "prompt": "Build"}),
        &events,
    )
    .is_err());

    assert!(run(
        &f,
        &f.today_thread,
        false,
        json!({"projectId": f.proj_a_id, "provider": "unknown", "prompt": "Build"}),
        &events,
    )
    .is_err());

    assert!(events.borrow().is_empty());

    let started = run(
        &f,
        &f.today_thread,
        false,
        json!({
            "projectId": f.proj_a_id,
            "provider": "codex",
            "prompt": "Run tests and fix failures",
            "model": "gpt-5.4",
            "effort": "high"
        }),
        &events,
    )
    .unwrap();
    let sid = started["sessionId"].as_str().unwrap().to_owned();
    assert_eq!(started["started"], true);
    assert_eq!(started["queued"], false);
    assert_eq!(events.borrow().len(), 1);
    assert_eq!(events.borrow()[0].0, "start");
    assert_eq!(events.borrow()[0].1, sid);

    let reused = run(
        &f,
        &f.today_thread,
        false,
        json!({
            "projectId": f.proj_a_id,
            "sessionId": sid,
            "provider": "claude",
            "prompt": "Follow up"
        }),
        &events,
    )
    .unwrap();
    assert_eq!(reused["sessionId"], sid);
    assert_eq!(reused["started"], true);
    assert_eq!(events.borrow().len(), 2);

    f.db.execute(
        "INSERT INTO deliveries VALUES('req-busy',?,'Working','submitted')",
        [&sid],
    )
    .unwrap();
    let queued = run(
        &f,
        &f.today_thread,
        false,
        json!({
            "projectId": f.proj_a_id,
            "sessionId": sid,
            "provider": "claude",
            "prompt": "While busy"
        }),
        &events,
    )
    .unwrap();
    assert_eq!(queued["started"], false);
    assert_eq!(queued["queued"], true);
    assert_eq!(events.borrow()[2].0, "drain");
}

#[test]
fn connect_and_disconnect_require_single_use_approval_and_guard_active_or_self_projects() {
    let f = fixture();
    let events = RefCell::new(vec![]);
    let fresh = tempfile::tempdir().unwrap();
    let canonical = fresh.path().canonicalize().unwrap();

    assert!(run(
        &f,
        &f.today_thread,
        false,
        json!({"action": "connect", "path": "/nonexistent/folder", "org": "work"}),
        &events,
    )
    .is_err());

    let connect_args = json!({
        "action": "connect",
        "path": canonical,
        "name": "Custom App",
        "org": "work"
    });
    let asked = run(&f, &f.today_thread, false, connect_args.clone(), &events).unwrap();
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(asked["approvalRequired"]["operation"], "create");

    let mut approved = connect_args;
    approved["confirmToken"] = json!(token);
    let done = run(&f, &f.today_thread, false, approved.clone(), &events).unwrap();
    let new_id = done["connected"]["id"].as_str().unwrap().to_owned();
    assert_eq!(done["connected"]["name"], "Custom App");
    assert_eq!(done["connected"]["org"], "work");
    assert!(run(&f, &f.today_thread, false, approved, &events).is_err());

    assert!(run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"action": "disconnect", "projectId": f.proj_a_id}),
        &events,
    )
    .is_err());
    assert!(run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"action": "disconnect", "projectId": new_id}),
        &events,
    )
    .is_err());
    assert!(run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"projectId": new_id, "provider": "claude", "prompt": "Cross project"}),
        &events,
    )
    .is_err());

    let busy_thread = model::new_thread(&f.db, &new_id, "Busy").unwrap();
    f.db.execute(
        "INSERT INTO deliveries VALUES('req-active',?,'Running','submitted')",
        [&busy_thread],
    )
    .unwrap();
    assert!(run(
        &f,
        &f.today_thread,
        false,
        json!({"action": "disconnect", "projectId": new_id}),
        &events,
    )
    .is_err());
    f.db.execute("DELETE FROM deliveries WHERE request='req-active'", [])
        .unwrap();

    let disc_args = json!({"action": "disconnect", "projectId": new_id});
    let disc_ask = run(&f, &f.today_thread, false, disc_args.clone(), &events).unwrap();
    let disc_token = disc_ask["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(disc_ask["approvalRequired"]["operation"], "delete");

    let mut disc_ok = disc_args;
    disc_ok["confirmToken"] = json!(disc_token);
    let disconnected = run(&f, &f.today_thread, false, disc_ok.clone(), &events).unwrap();
    assert_eq!(disconnected["disconnected"]["id"], new_id);
    let connected_flag: i64 =
        f.db.query_row("SELECT connected FROM spaces WHERE id=?", [&new_id], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(connected_flag, 0);
    assert!(run(&f, &f.today_thread, false, disc_ok, &events).is_err());
}

fn manage(f: &Fixture, thread: &str, args: Value) -> Result<Value> {
    run(f, thread, false, args, &RefCell::default())
}

fn approved_create(f: &Fixture, thread: &str, mut args: Value) -> Value {
    let proposal = manage(f, thread, args.clone()).unwrap();
    args["confirmToken"] = proposal["approvalRequired"]["token"].clone();
    manage(f, thread, args).unwrap()["created"].take()
}

fn bot_chat(f: &mut Fixture, projects: Vec<String>) -> (String, String) {
    let bot = act(
        &mut f.db,
        json!({"kind":"newBot","org":"work","name":"Editor"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let thread = act(
        &mut f.db,
        json!({"kind":"newThread","space":bot,"title":"Bot chat"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let def =
        json!({"name":"Editor","duty":"Review","skills":[],"projects":projects,"runner":null});
    f.db.execute("INSERT INTO bot_config(bot,definition,revision) VALUES(?1,?2,7) ON CONFLICT(bot) DO UPDATE SET definition=?2,revision=7",params![bot,def.to_string()]).unwrap();
    (bot, thread)
}

#[test]
fn create_waits_for_approval_then_connects_once_with_the_original_name() {
    let f = fixture();
    let thread = &f.today_thread;
    let mut args = json!({"action":"create","name":"Research Notes","org":"work"});
    let root = f.dir.path().canonicalize().unwrap().join("workspaces");
    let target = root.join("work/research-notes");
    let proposal = manage(&f, thread, args.clone()).unwrap();
    let card = &proposal["approvalRequired"];
    assert_eq!(card["title"], "작업용 프로젝트 만들기 · Research Notes");
    assert_eq!(
        card["details"],
        format!("조직: work\n경로: {}", target.display())
    );
    assert_eq!(card["operation"], "create");
    let token = card["token"].as_str().unwrap();
    uuid::Uuid::parse_str(token).unwrap();
    let raw:String=f.db.query_row("SELECT call FROM project_manage_approvals WHERE token=? AND thread=? AND expires BETWEEN unixepoch()+590 AND unixepoch()+600",params![token,thread],|r|r.get(0)).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&raw).unwrap(),
        json!({"action":"create","org":"work","name":"Research Notes","targetPath":target,"botId":null})
    );
    assert!(!root.exists());
    args["confirmToken"] = json!(token);
    let result = manage(&f, thread, args.clone()).unwrap();
    assert!(target.is_dir());
    let id:String=f.db.query_row("SELECT id FROM spaces WHERE path=? AND name='Research Notes' AND org='work' AND connected=1 AND kind='project'",[target.to_str().unwrap()],|r|r.get(0)).unwrap();
    assert_eq!(
        result,
        json!({"created":{"id":id,"org":"work","path":target,"name":"Research Notes","addedToBotScope":false}})
    );
    assert!(manage(&f, thread, args).is_err());
    assert!(!target.with_file_name("research-notes-2").exists());
    assert_eq!(
        f.db.query_row(
            "SELECT count(*) FROM project_manage_approvals WHERE token=?",
            [token],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn create_rejects_tampered_mismatched_and_expired_approvals_before_writing() {
    let f = fixture();
    let thread = &f.today_thread;
    let mut args = json!({"action":"create","org":"work","name":"Draft"});
    let proposal = manage(&f, thread, args.clone()).unwrap();
    args["confirmToken"] = proposal["approvalRequired"]["token"].clone();
    for (key, value) in [
        ("confirmToken", "tampered"),
        ("name", "Draft!"),
        ("org", "personal"),
        ("path", "/tmp"),
    ] {
        let mut changed = args.clone();
        changed[key] = json!(value);
        assert!(manage(&f, thread, changed).is_err());
    }
    assert!(manage(&f, &f.proj_a_thread, args.clone()).is_err());
    f.db.execute(
        "UPDATE project_manage_approvals SET expires=unixepoch()-1",
        [],
    )
    .unwrap();
    assert!(manage(&f, thread, args).is_err());
    assert!(!f.dir.path().join("workspaces").exists());
}

#[test]
fn create_validates_names_visibility_read_only_and_forbids_a_path() {
    let f = fixture();
    let args = json!({"action":"create","name":"Draft","org":"work"});
    assert!(
        run(&f, &f.today_thread, true, args.clone(), &RefCell::default())
            .unwrap_err()
            .contains("read-only")
    );
    for (key, value) in [
        ("name", json!("   ")),
        ("name", json!("한".repeat(121))),
        ("name", Value::Null),
        ("path", json!(f.dir.path())),
        ("org", json!("secret")),
    ] {
        let mut changed = args.clone();
        changed[key] = value;
        assert!(manage(&f, &f.today_thread, changed).is_err());
    }
    assert!(!f.dir.path().join("workspaces").exists());
}

#[test]
fn create_confines_unicode_traversal_and_colliding_long_slugs() {
    let f = fixture();
    let root = f.dir.path().canonicalize().unwrap().join("workspaces");
    let long = "A".repeat(120);
    for name in [
        "리서치 작업공간",
        "../../escape",
        "..\\x/y\nz",
        &long,
        &long,
    ] {
        let created = approved_create(
            &f,
            &f.today_thread,
            json!({"action":"create","org":"../../Work","name":name}),
        );
        let target = Path::new(created["path"].as_str().unwrap());
        assert_eq!(target.parent().unwrap(), root.join("work"));
        assert!(target.is_dir());
        let slug = target.file_name().unwrap().to_str().unwrap();
        assert!((1..=64).contains(&slug.len()));
        assert!(slug
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-'));
        if name == "리서치 작업공간" {
            assert!(slug.starts_with("workspace-"));
        }
        let saved: String =
            f.db.query_row(
                "SELECT name FROM spaces WHERE id=?",
                [created["id"].as_str().unwrap()],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(saved, name);
    }
    assert_eq!(std::fs::read_dir(root.join("work")).unwrap().count(), 5);
}

#[test]
fn create_never_substitutes_a_different_target_or_reconnects_a_missing_folder() {
    let f = fixture();
    let args = json!({"action":"create","org":"work","name":"Notes"});
    let card = manage(&f, &f.today_thread, args.clone()).unwrap();
    let target = f
        .dir
        .path()
        .canonicalize()
        .unwrap()
        .join("workspaces/work/notes");
    std::fs::create_dir_all(&target).unwrap();
    let mut changed = args.clone();
    changed["confirmToken"] = card["approvalRequired"]["token"].clone();
    assert!(manage(&f, &f.today_thread, changed).is_err());
    assert!(!target.with_file_name("notes-2").exists());
    f.db.execute(
        "UPDATE spaces SET path=?,connected=0 WHERE id=?",
        params![
            target.with_file_name("notes-2").to_str().unwrap(),
            f.proj_a_id
        ],
    )
    .unwrap();
    let created = approved_create(&f, &f.today_thread, args);
    assert_eq!(created["path"], json!(target.with_file_name("notes-3")));
    assert_ne!(created["id"], f.proj_a_id);
}

#[cfg(unix)]
#[test]
fn create_does_not_follow_swapped_workspace_or_organization_symlinks() {
    for link in ["workspaces", "workspaces/work"] {
        let f = fixture();
        let outside = tempfile::tempdir().unwrap();
        let mut args = json!({"action":"create","org":"work","name":"Notes"});
        let card = manage(&f, &f.today_thread, args.clone()).unwrap();
        args["confirmToken"] = card["approvalRequired"]["token"].clone();
        let path = f.dir.path().join(link);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(outside.path(), path).unwrap();
        assert!(manage(&f, &f.today_thread, args).is_err());
        assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0);
    }
}

#[test]
fn bot_chat_can_only_create_and_delegate_through_bot_run() {
    let mut f = fixture();
    let (_, thread) = bot_chat(&mut f, vec![]);
    for action in ["", "start", "connect", "disconnect"] {
        let args = json!({"action":action,"projectId":f.proj_a_id,"prompt":"Build","provider":"claude","path":f._proj_a.path()});
        assert!(manage(&f, &thread, args).unwrap_err().contains("bot_run"));
    }
    assert!(manage(
        &f,
        &thread,
        json!({"action":"create","name":"X","org":"personal"})
    )
    .is_err());
}

#[test]
fn approved_project_extends_only_restricted_bots_and_allows_immediate_bot_run() {
    for restricted in [true, false] {
        let mut f = fixture();
        let mut projects = vec![];
        if restricted {
            projects.push(f.proj_a_id.clone());
        } else {
            f.db.execute("UPDATE spaces SET connected=0 WHERE kind='project'", [])
                .unwrap();
        }
        let (bot, thread) = bot_chat(&mut f, projects.clone());
        let mut args = json!({"action":"create","name":"Research"});
        let card = manage(&f, &thread, args.clone()).unwrap();
        assert!(card["approvalRequired"]["details"]
            .as_str()
            .unwrap()
            .contains("허용 범위"));
        args["confirmToken"] = card["approvalRequired"]["token"].clone();
        let created = manage(&f, &thread, args).unwrap()["created"].take();
        let id = created["id"].as_str().unwrap();
        assert_eq!(created["addedToBotScope"], true);
        assert!(crate::today::bots::covers(&f.db, &bot, "work", id).unwrap());
        let (raw, revision): (String, i64) =
            f.db.query_row(
                "SELECT definition,revision FROM bot_config WHERE bot=?",
                [&bot],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        if restricted {
            projects.push(id.to_owned());
        }
        assert_eq!(revision, if restricted { 8 } else { 7 });
        assert_eq!(
            serde_json::from_str::<Value>(&raw).unwrap()["projects"],
            json!(projects)
        );
        let options =
            serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
        f.db.execute(
            "INSERT OR REPLACE INTO thread_run_settings VALUES(?,'create-project','{}')",
            [&thread],
        )
        .unwrap();
        f.db.execute("INSERT INTO messages(thread,role,body,request) VALUES(?,'user','Create project and research','create-project')",[&thread]).unwrap();
        let started = RefCell::new(String::new());
        let ctx = Context {
            db: &f.db,
            root: f.dir.path(),
            thread: &thread,
            options: &options,
            notify: &|effect| {
                if let Effect::Start { thread, .. } = effect {
                    *started.borrow_mut() = thread.to_owned();
                }
            },
            read_only: false,
        };
        let result = super::super::call(
            &ctx,
            "bot_run",
            &json!({"requestId":"approved-task","projectId":id,"prompt":"Research"}),
        );
        assert_eq!(result["started"], true, "{result}");
        assert_eq!(result["sessionId"], *started.borrow());
    }
}

#[test]
fn scope_write_failure_rolls_back_the_project_but_consumes_the_approval() {
    let mut f = fixture();
    let existing = f.proj_a_id.clone();
    let (_, thread) = bot_chat(&mut f, vec![existing]);
    let mut args = json!({"action":"create","name":"Research"});
    let card = manage(&f, &thread, args.clone()).unwrap();
    args["confirmToken"] = card["approvalRequired"]["token"].clone();
    f.db.execute_batch("CREATE TEMP TRIGGER fail_scope BEFORE UPDATE OF definition ON bot_config BEGIN SELECT RAISE(ABORT,'scope write failed'); END;").unwrap();
    assert!(manage(&f, &thread, args.clone())
        .unwrap_err()
        .contains("scope write failed"));
    assert!(!f.dir.path().join("workspaces/work/research").exists());
    let count: i64 =
        f.db.query_row(
            "SELECT count(*) FROM spaces WHERE kind='project' AND name='Research'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
    f.db.execute_batch("DROP TRIGGER fail_scope").unwrap();
    assert!(manage(&f, &thread, args).is_err());
}
