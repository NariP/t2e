use super::*;
use crate::profile::ProfileRoot;
use crate::test_support::{conversation, project as create_project};
use crate::workspace::model;
use rusqlite::Connection;
use std::cell::RefCell;

struct Fixture {
    dir: tempfile::TempDir,
    home: tempfile::TempDir,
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
    let home = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir_in(home.path()).unwrap();
    ProfileRoot(dir.path().to_path_buf())
        .write(
            "preferences",
            &json!({"privacy": {"enabled": true, "organizations": ["secret"]}}),
        )
        .unwrap();
    let proj_a = tempfile::tempdir().unwrap();
    let proj_b = tempfile::tempdir().unwrap();
    let proj_hidden = tempfile::tempdir().unwrap();
    let mut db = crate::test_support::database_at(dir.path());
    let today_thread = conversation(&mut db, "today", "Today");
    let proj_a_id = create_project(&mut db, proj_a.path(), "work");
    let proj_b_id = create_project(&mut db, proj_b.path(), "personal");
    let proj_hidden_id = create_project(&mut db, proj_hidden.path(), "secret");
    let proj_a_thread = conversation(&mut db, &proj_a_id, "Work chat");
    Fixture {
        dir,
        home,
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
        Effect::Routines | Effect::Workflows => {}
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
    f.db.execute("INSERT INTO bot_config(bot_id,definition,revision) VALUES(?1,?2,7) ON CONFLICT(bot_id) DO UPDATE SET definition=?2,revision=7",params![bot,def.to_string()]).unwrap();
    (bot, thread)
}

#[test]
fn create_approval_carries_its_purpose_and_an_english_title() {
    crate::language::pretend_system_language(crate::language::Language::English);
    let f = fixture();
    let proposal = manage(
        &f,
        &f.today_thread,
        json!({"action":"create","name":"Research Notes","org":"work"}),
    )
    .unwrap();
    let card = &proposal["approvalRequired"];
    assert_eq!(card["title"], "Create work project · Research Notes");
    assert_eq!(card["purpose"], "createProject");
    assert!(card["projectDecision"].is_string());
}

#[test]
fn create_waits_for_approval_then_connects_once_with_the_original_name() {
    crate::language::pretend_system_language(crate::language::Language::Korean);
    let f = fixture();
    let thread = &f.today_thread;
    let mut args = json!({"action":"create","name":"Research Notes","org":"work"});
    let root = f.home.path().canonicalize().unwrap().join("T2E");
    let target = root.join("work/research-notes");
    let proposal = manage(&f, thread, args.clone()).unwrap();
    let card = &proposal["approvalRequired"];
    assert_eq!(card["title"], "작업용 프로젝트 만들기 · Research Notes");
    assert_eq!(card["purpose"], "createProject");
    assert_eq!(
        card["details"],
        format!("조직: work\n경로: {}", target.display())
    );
    assert_eq!(card["operation"], "create");
    let token = card["token"].as_str().unwrap();
    uuid::Uuid::parse_str(token).unwrap();
    let raw:String=f.db.query_row("SELECT call FROM tool_approvals WHERE token=? AND thread_id=? AND expires BETWEEN unixepoch()+590 AND unixepoch()+600",params![token,thread],|r|r.get(0)).unwrap();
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
            "SELECT count(*) FROM tool_approvals WHERE token=?",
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
    f.db.execute("UPDATE tool_approvals SET expires=unixepoch()-1", [])
        .unwrap();
    assert!(manage(&f, thread, args).is_err());
    assert!(!f.home.path().join("T2E").exists());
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
    assert!(!f.home.path().join("T2E").exists());
}

#[test]
fn create_confines_unicode_traversal_and_colliding_long_slugs() {
    let f = fixture();
    let root = f.home.path().canonicalize().unwrap().join("T2E");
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
    let target = f.home.path().canonicalize().unwrap().join("T2E/work/notes");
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
    for link in ["T2E", "T2E/work"] {
        let f = fixture();
        let outside = tempfile::tempdir().unwrap();
        let mut args = json!({"action":"create","org":"work","name":"Notes"});
        let card = manage(&f, &f.today_thread, args.clone()).unwrap();
        args["confirmToken"] = card["approvalRequired"]["token"].clone();
        let path = f.home.path().join(link);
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
fn bot_chat_creates_the_project_at_once_under_the_default_folder_without_a_card() {
    let mut f = fixture();
    let existing = f.proj_a_id.clone();
    let (bot, thread) = bot_chat(&mut f, vec![existing]);
    let parent = f.home.path().canonicalize().unwrap().join("T2E/work");
    std::fs::create_dir_all(parent.join("notes")).unwrap();
    std::fs::write(parent.join("notes/keep.txt"), b"keep").unwrap();
    let args = json!({"action":"create","name":"Notes","requestId":"first"});
    let created = manage(&f, &thread, args.clone()).unwrap();
    assert!(created.get("approvalRequired").is_none(), "{created}");
    let created = &created["created"];
    let id = created["id"].as_str().unwrap();
    let target = parent.join("notes-2");
    assert_eq!(
        created,
        &json!({"id":id,"name":"Notes","org":"work","path":target,"addedToBotScope":true})
    );
    assert!(target.is_dir());
    assert_eq!(
        std::fs::read(parent.join("notes/keep.txt")).unwrap(),
        b"keep"
    );
    let connected: bool =
        f.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM spaces WHERE id=? AND kind='project' AND org='work' AND connected=1 AND path=?)",
            params![id, target.to_str().unwrap()],
            |r| r.get(0),
        )
        .unwrap();
    assert!(connected);
    assert!(crate::today::bots::covers(&f.db, &bot, "work", id).unwrap());
    let cards: i64 =
        f.db.query_row("SELECT count(*) FROM tool_approvals", [], |r| r.get(0))
            .unwrap();
    assert_eq!(cards, 0);
    let again = manage(&f, &thread, args).unwrap();
    assert_eq!(again["created"]["id"], id);
    assert!(!parent.join("notes-3").exists());
    let other = manage(
        &f,
        &thread,
        json!({"action":"create","name":"Notes","requestId":"second"}),
    )
    .unwrap();
    assert_eq!(other["created"]["path"], json!(parent.join("notes-3")));
}

#[test]
fn bot_chat_create_refuses_paths_other_organizations_read_only_and_missing_requests() {
    let mut f = fixture();
    let (_, thread) = bot_chat(&mut f, vec![]);
    let args = json!({"action":"create","name":"Draft","requestId":"draft"});
    assert!(run(&f, &thread, true, args.clone(), &RefCell::default())
        .unwrap_err()
        .contains("read-only"));
    for (key, value) in [
        ("path", json!(f.dir.path())),
        ("org", json!("personal")),
        ("org", json!("secret")),
        ("requestId", Value::Null),
        ("requestId", json!("  ")),
    ] {
        let mut changed = args.clone();
        changed[key] = value;
        assert!(manage(&f, &thread, changed).is_err(), "{key}");
    }
    let projects: i64 =
        f.db.query_row(
            "SELECT count(*) FROM spaces WHERE kind='project' AND name='Draft'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(projects, 0);
    assert!(!f.home.path().join("T2E").exists());
}

#[test]
fn bot_project_extends_only_restricted_bots_and_allows_immediate_bot_run() {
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
        let args = json!({"action":"create","name":"Research","requestId":"research"});
        let created = manage(&f, &thread, args).unwrap()["created"].take();
        let id = created["id"].as_str().unwrap();
        assert_eq!(created["addedToBotScope"], true);
        assert!(crate::today::bots::covers(&f.db, &bot, "work", id).unwrap());
        let (raw, revision): (String, i64) =
            f.db.query_row(
                "SELECT definition,revision FROM bot_config WHERE bot_id=?",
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
        f.db.execute("INSERT INTO messages(thread_id,role,body,request) VALUES(?,'user','Create project and research','create-project')",[&thread]).unwrap();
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
fn scope_write_failure_rolls_back_the_project_and_lets_the_same_request_retry() {
    let mut f = fixture();
    let existing = f.proj_a_id.clone();
    let (_, thread) = bot_chat(&mut f, vec![existing]);
    let args = json!({"action":"create","name":"Research","requestId":"retry"});
    f.db.execute_batch("CREATE TEMP TRIGGER fail_scope BEFORE UPDATE OF definition ON bot_config BEGIN SELECT RAISE(ABORT,'scope write failed'); END;").unwrap();
    assert!(manage(&f, &thread, args.clone())
        .unwrap_err()
        .contains("scope write failed"));
    assert!(!f.home.path().join("T2E/work/research").exists());
    let count: i64 =
        f.db.query_row(
            "SELECT count(*) FROM spaces WHERE kind='project' AND name='Research'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
    f.db.execute_batch("DROP TRIGGER fail_scope").unwrap();
    let created = manage(&f, &thread, args).unwrap()["created"].take();
    assert_eq!(
        created["path"],
        json!(f
            .home
            .path()
            .canonicalize()
            .unwrap()
            .join("T2E/work/research"))
    );
}

#[test]
fn project_folder_prefers_the_organizations_common_parent_and_respects_a_confirmed_change() {
    let mut f = fixture();
    let base = f.home.path().canonicalize().unwrap().join("team");
    for name in ["web", "api"] {
        let path = base.join(name);
        std::fs::create_dir_all(&path).unwrap();
        act(
            &mut f.db,
            json!({"kind":"connectProject","path":path,"org":"work"}),
        );
    }
    let args = json!({"action":"create","org":"work","name":"Draft"});
    let first = manage(&f, &f.today_thread, args.clone()).unwrap();
    assert!(first["approvalRequired"]["details"]
        .as_str()
        .unwrap()
        .contains(base.join("draft").to_str().unwrap()));
    let preferred = base.join("next");
    std::fs::create_dir(&preferred).unwrap();
    let mut change = json!({"action":"folder","org":"work","path":preferred});
    let card = manage(&f, &f.today_thread, change.clone()).unwrap();
    assert_eq!(
        manage(&f, &f.today_thread, args.clone()).unwrap()["approvalRequired"]["details"],
        first["approvalRequired"]["details"]
    );
    change["confirmToken"] = card["approvalRequired"]["token"].clone();
    manage(&f, &f.today_thread, change).unwrap();
    let created = approved_create(&f, &f.today_thread, args);
    assert_eq!(created["path"], json!(preferred.join("draft")));
    assert!(base.join("web").is_dir());
    for path in [f.home.path(), f.dir.path(), f._proj_b.path()] {
        assert!(manage(
            &f,
            &f.today_thread,
            json!({"action":"folder","org":"work","path":path})
        )
        .is_err());
    }
}

#[test]
fn project_folder_card_describes_files_and_does_not_move_by_default() {
    let f = fixture();
    let thread = f.today_thread.clone();
    let source = f.dir.path().join("agent-home").join(&thread).join("clips");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::write(source.join("a.png"), b"image").unwrap();
    let mut args = json!({"action":"create","name":"Film","org":"work"});
    let card = manage(&f, &thread, args.clone()).unwrap();
    let details = card["approvalRequired"]["details"].as_str().unwrap();
    assert!(
        details.contains("clips") && details.contains("5 B"),
        "{details}"
    );
    args["confirmToken"] = card["approvalRequired"]["token"].clone();
    let made = manage(&f, &thread, args).unwrap();
    assert!(source.join("a.png").is_file());
    assert!(!Path::new(made["created"]["path"].as_str().unwrap())
        .join("clips")
        .exists());
}

#[test]
fn project_folder_move_keeps_links_and_thumbnails_and_rolls_back_failures() {
    use std::fs;
    crate::language::pretend_system_language(crate::language::Language::Korean);
    for fail in [true, false] {
        let mut f = fixture();
        let bot = "today:work".to_owned();
        let thread = conversation(&mut f.db, &bot, "Today");
        let old = f.dir.path().join("agent-home").join(&thread).join("clips");
        fs::create_dir_all(&old).unwrap();
        let link = old.join("frame.png");
        fs::write(&link, b"frame").unwrap();
        fs::write(old.join("cut.mp4"), b"clip").unwrap();
        let image = old.parent().unwrap().join("poster.png");
        fs::write(&image, b"poster").unwrap();
        std::os::unix::fs::symlink("frame.png", old.join("current.png")).unwrap();
        std::os::unix::fs::symlink("/usr/bin/env", old.join("tool")).unwrap();
        let escape = old.join("escape");
        std::os::unix::fs::symlink("../../other", &escape).unwrap();
        let mut args = json!({"action":"create","name":"Film","org":"work"});
        let card = manage(&f, &thread, args.clone()).unwrap();
        let meta = &card["approvalRequired"];
        args["confirmToken"] = meta["token"].clone();
        let prompt = format!(
            "{}\n{}",
            meta["title"].as_str().unwrap(),
            meta["details"].as_str().unwrap()
        );
        f.db.execute("INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES(?,?,'live:d','run','approval',?,'[]','{}')",params![meta["projectDecision"].as_str(),thread,prompt]).unwrap();
        let parent = f.home.path().canonicalize().unwrap().join("chosen");
        fs::create_dir_all(parent.join("film")).unwrap();
        let data = json!({"decision":meta["projectDecision"],"parent":parent});
        let preview = folders::request(f.dir.path(), &f.db, &data).unwrap();
        assert_eq!(preview["target"], json!(parent.join("film-2")));
        assert!(preview["warning"].as_str().unwrap().contains("링크"));
        fs::remove_file(escape).unwrap();
        let reader = std::process::Command::new("/bin/sleep")
            .arg("30")
            .current_dir(&old)
            .spawn();
        let mut reader = reader.unwrap();
        let used = folders::request(f.dir.path(), &f.db, &data).unwrap();
        reader.kill().unwrap();
        reader.wait().unwrap();
        assert!(used["warning"].as_str().unwrap().contains("프로그램"));
        let preview = folders::request(f.dir.path(), &f.db, &data).unwrap();
        assert!(preview["warning"].is_null(), "{preview}");
        assert_eq!(preview["count"], 5);
        assert_eq!(preview["bytes"], 15);
        let mut select = data.clone();
        select["target"] = preview["target"].clone();
        select["moveFiles"] = json!(true);
        select["stamp"] = preview["stamp"].clone();
        f.db.execute(
            "INSERT INTO routines(id,org,definition,enabled) VALUES('schedule','work',?,1)",
            [json!({"path":old}).to_string()],
        )
        .unwrap();
        assert!(folders::request(f.dir.path(), &f.db, &select)
            .unwrap_err()
            .contains("예약"));
        f.db.execute("DELETE FROM routines WHERE id='schedule'", [])
            .unwrap();
        let servers = f.dir.path().join("dev-servers");
        fs::create_dir_all(&servers).unwrap();
        fs::write(
            servers.join("a.json"),
            json!({"cwd":old,"pid":std::process::id()}).to_string(),
        )
        .unwrap();
        assert!(folders::request(f.dir.path(), &f.db, &select)
            .unwrap_err()
            .contains("서버"));
        fs::remove_file(servers.join("a.json")).unwrap();
        let mut stale = select.clone();
        stale["stamp"] = json!("outdated");
        assert!(folders::request(f.dir.path(), &f.db, &stale).is_err());
        folders::request(f.dir.path(), &f.db, &select).unwrap();
        if fail {
            f.db.execute_batch("CREATE TEMP TRIGGER fail_after_copy BEFORE INSERT ON project_transfers WHEN NEW.entry='poster.png' BEGIN SELECT RAISE(ABORT,'connection failed'); END;").unwrap();
        }
        let made = manage(&f, &thread, args);
        assert_eq!(fs::read(&link).unwrap(), b"frame");
        if fail {
            assert!(made.unwrap_err().contains("connection failed"));
            assert!(!old.is_symlink());
            assert_eq!(fs::read(&image).unwrap(), b"poster");
            assert!(!parent.join("film-2").exists());
        } else {
            let created = made.unwrap();
            assert_eq!(created["created"]["org"], "work");
            let output = parent.join("film-2/clips/frame.png");
            assert_eq!(link.canonicalize().unwrap(), output);
            let clips = parent.join("film-2/clips");
            assert_eq!(
                fs::read_link(clips.join("current.png")).unwrap(),
                Path::new("frame.png")
            );
            assert_eq!(
                fs::read_link(clips.join("tool")).unwrap(),
                Path::new("/usr/bin/env")
            );
            let media = crate::storage::renderer_files::conversation_media(
                f.dir.path(),
                &bot,
                Some(&thread),
                link.to_str().unwrap(),
            )
            .unwrap();
            assert_eq!(media.0, b"frame");
            let preview = crate::storage::renderer_files::conversation_media(
                f.dir.path(),
                &bot,
                Some(&thread),
                image.to_str().unwrap(),
            )
            .unwrap();
            assert_eq!(preview.0, b"poster");
        }
    }
}

#[test]
fn project_folder_two_consecutive_delegations_share_the_created_working_directory() {
    let mut f = fixture();
    f.db.execute("UPDATE spaces SET connected=0 WHERE kind='project'", [])
        .unwrap();
    let (_, thread) = bot_chat(&mut f, vec![]);
    f.db.execute(
        "INSERT INTO thread_run_settings VALUES(?,'request','{}')",
        [&thread],
    )
    .unwrap();
    f.db.execute("INSERT INTO messages(thread_id,role,body,request) VALUES(?,'user','Make two scenes','request')",[&thread]).unwrap();
    let project = manage(
        &f,
        &thread,
        json!({"action":"create","name":"Scenes","requestId":"scenes"}),
    )
    .unwrap()["created"]
        .take();
    let target = Path::new(project["path"].as_str().unwrap());
    let options = crate::workspace::Options::builtin(crate::onboarding::RunnerId::Codex);
    for key in ["first", "second"] {
        let started = RefCell::new(None);
        let result = super::super::call(
            &Context {
                db: &f.db,
                root: f.dir.path(),
                thread: &thread,
                read_only: false,
                options: &options,
                notify: &|effect| {
                    if let Effect::Start {
                        thread,
                        text,
                        request,
                        ..
                    } = effect
                    {
                        started.replace(Some(model::Turn {
                            id: thread.into(),
                            text: text.into(),
                            request: request.into(),
                        }));
                    }
                },
            },
            "bot_run",
            &json!({"requestId":key,"projectId":project["id"],"prompt":format!("Make {key} scene")}),
        );
        assert_eq!(result["started"], true, "{result}");
        model::turn(&mut f.db, &started.into_inner().unwrap(), |ctx| {
            let cwd = Path::new(ctx.cwd.as_deref().unwrap());
            assert_eq!(cwd, target);
            for ext in ["txt", "png"] {
                std::fs::write(cwd.join(format!("{key}.{ext}")), key).unwrap();
            }
            Ok("ready".into())
        })
        .unwrap();
    }
    assert_eq!(std::fs::read_dir(target).unwrap().count(), 4);
    assert!(!f.dir.path().join("agent-home").exists());
    assert_eq!(
        std::fs::read_dir(target.parent().unwrap()).unwrap().count(),
        1
    );
}

#[test]
fn project_cards_folder_warnings_and_refusals_follow_the_display_language() {
    use crate::language::{pretend_system_language, Language};
    let cases = [
        (
            Language::English,
            "Connect project · Custom App",
            "Organization: work\nFolder: ",
            "Disconnect project · Custom App",
            "Change the default project folder",
            "Organization: work\nPath: ",
            "\nCurrent files: clips · 2 items · 5 B",
            "There is a link pointing outside the folder, so it can't be moved automatically.",
            "Choose a work folder without spaces, other than your home or the app data folder.",
            "Choose an existing folder.",
            "Create work project · Film",
        ),
        (
            Language::Korean,
            "프로젝트 연결 · Custom App",
            "조직: work\n폴더: ",
            "프로젝트 연결 해제 · Custom App",
            "기본 프로젝트 폴더 변경",
            "조직: work\n경로: ",
            "\n현재 파일: clips · 2개 · 5 B",
            "폴더 밖을 가리키는 링크가 있어 자동으로 옮길 수 없어요.",
            "홈이나 앱 데이터 폴더를 제외하고 공백 없는 작업 폴더를 선택해 주세요.",
            "기존 폴더를 선택해 주세요.",
            "작업용 프로젝트 만들기 · Film",
        ),
    ];
    for (
        language,
        connect,
        place,
        disconnect,
        folder,
        path,
        files,
        link,
        refused,
        missing,
        created,
    ) in cases
    {
        pretend_system_language(language);
        let mut f = fixture();
        let events = RefCell::new(vec![]);
        let fresh = tempfile::tempdir().unwrap();
        let canonical = fresh.path().canonicalize().unwrap();
        let args = json!({"action":"connect","path":canonical,"name":"Custom App","org":"work"});
        let asked = run(&f, &f.today_thread, false, args.clone(), &events).unwrap();
        assert_eq!(asked["approvalRequired"]["title"], connect);
        assert_eq!(
            asked["approvalRequired"]["details"],
            format!("{place}{}", canonical.display())
        );
        let mut approved = args;
        approved["confirmToken"] = asked["approvalRequired"]["token"].clone();
        let done = run(&f, &f.today_thread, false, approved, &events).unwrap();
        let id = done["connected"]["id"].clone();
        let asked = run(
            &f,
            &f.today_thread,
            false,
            json!({"action":"disconnect","projectId":id}),
            &events,
        )
        .unwrap();
        assert_eq!(asked["approvalRequired"]["title"], disconnect);

        let chosen = f.home.path().canonicalize().unwrap().join("chosen");
        std::fs::create_dir_all(&chosen).unwrap();
        let card = manage(
            &f,
            &f.today_thread,
            json!({"action":"folder","org":"work","path":chosen}),
        )
        .unwrap();
        assert_eq!(card["approvalRequired"]["title"], folder);
        assert_eq!(
            manage(
                &f,
                &f.today_thread,
                json!({"action":"folder","org":"work","path":f.home.path()})
            )
            .unwrap_err(),
            refused
        );
        assert_eq!(
            manage(
                &f,
                &f.today_thread,
                json!({"action":"folder","org":"work","path":"/nonexistent/place"})
            )
            .unwrap_err(),
            missing
        );

        let thread = conversation(&mut f.db, "today:work", "Today");
        let clips = f.dir.path().join("agent-home").join(&thread).join("clips");
        std::fs::create_dir_all(&clips).unwrap();
        std::fs::write(clips.join("a.png"), b"image").unwrap();
        std::os::unix::fs::symlink("../../other", clips.join("escape")).unwrap();
        let card = manage(
            &f,
            &thread,
            json!({"action":"create","name":"Film","org":"work"}),
        )
        .unwrap();
        let meta = &card["approvalRequired"];
        assert_eq!(meta["title"], created);
        let details = meta["details"].as_str().unwrap();
        assert!(details.starts_with(path), "{details}");
        assert!(details.contains(files), "{details}");
        assert!(details.ends_with(&format!("\n{link}")), "{details}");
        f.db.execute("INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES(?,?,'live:d','run','approval','card','[]','{}')",params![meta["projectDecision"].as_str(),thread]).unwrap();
        let preview = folders::request(
            f.dir.path(),
            &f.db,
            &json!({"decision":meta["projectDecision"]}),
        )
        .unwrap();
        assert_eq!(preview["warning"], link);
    }
}

#[test]
fn code_graph_scopes_and_children() {
    let mut f = fixture();
    let ids = vec![f.proj_a_id.clone()];
    let (bot_id, bot) = bot_chat(&mut f, ids);
    for repo in ["repo-a", "repo-b"] {
        let dir = f._proj_a.path().join(repo);
        std::fs::create_dir(&dir).unwrap();
        assert!(crate::git_pool::command()
            .current_dir(&dir)
            .arg("init")
            .status()
            .unwrap()
            .success());
        std::fs::write(dir.join("main.rs"), "fn main(){}").unwrap();
    }
    let run = |thread: &str, id: &str| {
        super::super::tests::call_noting(
            &f.db,
            thread,
            "code_map",
            &json!({"projectId":id}),
            &|_| {},
        )
    };
    for thread in [&bot, &f.today_thread] {
        let map = run(thread, &f.proj_a_id);
        assert_eq!(map["repositoryCount"], 2, "{map}");
        assert_eq!(map["files"][1]["path"], "repo-b/main.rs");
        assert!(run(thread, &f.proj_hidden_id)["error"].is_string());
    }
    assert!(run(&bot, &f.proj_b_id)["error"].is_string());
    ProfileRoot(f.dir.path().to_path_buf())
        .write(
            "preferences",
            &json!({"privacy": {"enabled": true, "bots": [bot_id], "organizations": ["secret"]}}),
        )
        .unwrap();
    assert!(run(&bot, &f.proj_a_id)["error"].is_string());
}
