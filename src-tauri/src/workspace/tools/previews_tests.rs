use super::*;
use crate::test_support::{conversation, folders, profile_database, project as create_project};
use rusqlite::Connection;
use std::cell::RefCell;

struct Fixture {
    profile: tempfile::TempDir,
    folders: Vec<tempfile::TempDir>,
    db: Connection,
    thread: String,
    foreign: String,
}

fn fixture() -> Fixture {
    let (profile, mut db) = profile_database();
    let folders = folders(2);
    let p1 = create_project(&mut db, folders[0].path(), "personal");
    let p2 = create_project(&mut db, folders[1].path(), "company");
    let thread = conversation(&mut db, &p1, "Previews");
    let foreign = conversation(&mut db, &p2, "Foreign");
    Fixture {
        profile,
        folders,
        db,
        thread,
        foreign,
    }
}

#[derive(Default)]
struct FakeHost {
    shared: RefCell<Vec<(String, String, u16)>>,
    revoked: RefCell<Vec<String>>,
}

impl Host for FakeHost {
    fn share(
        &self,
        _ctx: &Context,
        org: &str,
        preview: &PreviewRow,
        minutes: u16,
    ) -> Result<(String, i64)> {
        self.shared
            .borrow_mut()
            .push((org.to_owned(), preview.id.clone(), minutes));
        Ok((
            format!("https://device.tailnet.invalid/api/preview/{}", preview.id),
            9999999999,
        ))
    }

    fn revoke(&self, _ctx: &Context, id: &str) -> Result<()> {
        self.revoked.borrow_mut().push(id.to_owned());
        Ok(())
    }
}

fn run(f: &Fixture, thread: &str, read_only: bool, args: Value, host: &FakeHost) -> Result<Value> {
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
    call_with(&ctx, &scope, &args, host)
}

#[test]
fn preview_creates_lists_opens_and_enforces_path_and_org_isolation() {
    let f = fixture();
    let host = FakeHost::default();
    let report = f.folders[0].path().join("summary.md");
    std::fs::write(&report, "# Summary\nAll good.\n").unwrap();
    std::fs::write(f.folders[0].path().join(".env"), "API_KEY=secret").unwrap();
    std::fs::write(f.folders[0].path().join("secret_notes.txt"), "top secret").unwrap();
    #[cfg(unix)]
    {
        let linked = f.folders[0].path().join("linked.md");
        std::os::unix::fs::symlink(&report, &linked).unwrap();
        assert!(run(
            &f,
            &f.thread,
            false,
            json!({"action":"create","path":"linked.md"}),
            &host
        )
        .is_err());
    }
    assert!(run(
        &f,
        &f.thread,
        false,
        json!({"action":"create","path":"../escape.md"}),
        &host
    )
    .is_err());
    assert!(run(
        &f,
        &f.thread,
        false,
        json!({"action":"create","path":".env"}),
        &host
    )
    .is_err());
    assert!(run(
        &f,
        &f.thread,
        false,
        json!({"action":"create","path":"secret_notes.txt"}),
        &host
    )
    .is_err());
    assert!(run(
        &f,
        &f.thread,
        true,
        json!({"action":"create","path":"summary.md"}),
        &host
    )
    .unwrap_err()
    .contains("read-only"));

    let created = run(
        &f,
        &f.thread,
        false,
        json!({"action":"create","path":"summary.md"}),
        &host,
    )
    .unwrap();
    let id = created["preview"]["id"].as_str().unwrap().to_owned();
    assert_eq!(created["preview"]["name"], "summary.md");
    assert_eq!(created["preview"]["kind"], "document");

    let listed = run(&f, &f.thread, true, json!({}), &host).unwrap();
    assert_eq!(listed["previews"].as_array().unwrap().len(), 1);

    let opened = run(&f, &f.thread, true, json!({"action":"open","id":id}), &host).unwrap();
    assert_eq!(opened["preview"]["content"], "# Summary\nAll good.\n");

    let foreign_list = run(&f, &f.foreign, true, json!({"action":"list"}), &host).unwrap();
    assert_eq!(foreign_list["previews"], json!([]));
    assert!(run(
        &f,
        &f.foreign,
        true,
        json!({"action":"open","id":id}),
        &host
    )
    .is_err());
}

#[test]
fn preview_share_and_remove_require_single_use_matching_approval_and_refuse_read_only() {
    let f = fixture();
    let host = FakeHost::default();
    let file = f.folders[0].path().join("page.html");
    std::fs::write(&file, "<p>hello</p>").unwrap();
    let id = run(
        &f,
        &f.thread,
        false,
        json!({"action":"create","path":"page.html"}),
        &host,
    )
    .unwrap()["preview"]["id"]
        .as_str()
        .unwrap()
        .to_owned();

    assert!(run(
        &f,
        &f.thread,
        true,
        json!({"action":"share","id":id,"minutes":10}),
        &host
    )
    .unwrap_err()
    .contains("read-only"));
    assert!(run(
        &f,
        &f.thread,
        true,
        json!({"action":"remove","id":id}),
        &host
    )
    .unwrap_err()
    .contains("read-only"));

    let ask_share = run(
        &f,
        &f.thread,
        false,
        json!({"action":"share","id":id,"minutes":10}),
        &host,
    )
    .unwrap();
    let token = ask_share["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(host.shared.borrow().is_empty());
    let title = ask_share["approvalRequired"]["title"].as_str().unwrap();
    assert!(title.starts_with("Share preview · "), "{title}");
    let details = ask_share["approvalRequired"]["details"].as_str().unwrap();
    assert!(
        details.starts_with("Organization: ") && details.ends_with("\nValid for: 10 min"),
        "{details}"
    );
    crate::language::pretend_system_language(crate::language::Language::Korean);
    let korean = run(
        &f,
        &f.thread,
        false,
        json!({"action":"share","id":id,"minutes":10}),
        &host,
    )
    .unwrap();
    let title = korean["approvalRequired"]["title"].as_str().unwrap();
    assert!(title.starts_with("미리보기 공유 · "), "{title}");
    let details = korean["approvalRequired"]["details"].as_str().unwrap();
    assert!(
        details.starts_with("조직: ") && details.ends_with("\n유효 시간: 10분"),
        "{details}"
    );
    crate::language::pretend_system_language(crate::language::Language::English);

    assert!(run(
        &f,
        &f.thread,
        false,
        json!({"action":"share","id":id,"minutes":20,"confirmToken":token}),
        &host
    )
    .is_err());
    assert!(host.shared.borrow().is_empty());

    assert!(run(
        &f,
        &f.foreign,
        false,
        json!({"action":"share","id":id,"minutes":10,"confirmToken":token}),
        &host
    )
    .is_err());

    f.db.execute(
        "UPDATE tool_approvals SET expires=unixepoch()-5 WHERE token=?",
        [&token],
    )
    .unwrap();
    assert!(run(
        &f,
        &f.thread,
        false,
        json!({"action":"share","id":id,"minutes":10,"confirmToken":token}),
        &host
    )
    .is_err());
    assert!(host.shared.borrow().is_empty());

    let ask_share2 = run(
        &f,
        &f.thread,
        false,
        json!({"action":"share","id":id,"minutes":10}),
        &host,
    )
    .unwrap();
    let token2 = ask_share2["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let shared = run(
        &f,
        &f.thread,
        false,
        json!({"action":"share","id":id,"minutes":10,"confirmToken":token2}),
        &host,
    )
    .unwrap();
    assert_eq!(shared["shared"]["id"], id);
    assert_eq!(host.shared.borrow().len(), 1);
    assert!(run(
        &f,
        &f.thread,
        false,
        json!({"action":"share","id":id,"minutes":10,"confirmToken":token2}),
        &host
    )
    .is_err());

    let ask_remove = run(
        &f,
        &f.thread,
        false,
        json!({"action":"remove","id":id}),
        &host,
    )
    .unwrap();
    let title = ask_remove["approvalRequired"]["title"].as_str().unwrap();
    assert!(title.starts_with("Delete preview · "), "{title}");
    let remove_token = ask_remove["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(host.revoked.borrow().is_empty());
    let removed = run(
        &f,
        &f.thread,
        false,
        json!({"action":"remove","id":id,"confirmToken":remove_token}),
        &host,
    )
    .unwrap();
    assert_eq!(removed["removed"], id);
    assert_eq!(*host.revoked.borrow(), vec![id.clone()]);
    assert!(run(
        &f,
        &f.thread,
        false,
        json!({"action":"remove","id":id,"confirmToken":remove_token}),
        &host
    )
    .is_err());
    let after = run(&f, &f.thread, true, json!({"action":"list"}), &host).unwrap();
    assert_eq!(after["previews"], json!([]));
}
