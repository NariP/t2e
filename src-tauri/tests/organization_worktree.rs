use serde_json::json;
use std::{fs, path::Path, process::Command};
use t2e::{organizations::project_git, workspace::model};

fn git(root: &Path, args: &[&str]) {
    let run = Command::new("/usr/bin/git")
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .current_dir(root)
        .args(args)
        .output()
        .unwrap();
    assert!(
        run.status.success(),
        "{}",
        String::from_utf8_lossy(&run.stderr)
    );
}
#[test]
fn changes_and_isolation_are_scoped_to_project_subfolder_and_thread_across_reopen() {
    let temp = tempfile::tempdir().unwrap();
    let repo = temp.path().join("repository");
    let sub = repo.join("site");
    let profile = temp.path().join("profile");
    fs::create_dir_all(&sub).unwrap();
    git(&repo, &["init", "-q"]);
    fs::write(sub.join("sample.txt"), "baseline\n").unwrap();
    fs::write(repo.join("outside.txt"), "private sibling\n").unwrap();
    git(&repo, &["add", "."]);
    git(
        &repo,
        &[
            "-c",
            "user.name=Dev",
            "-c",
            "user.email=a@example.invalid",
            "commit",
            "-qm",
            "baseline",
        ],
    );
    fs::write(sub.join("sample.txt"), "modified project file\n").unwrap();
    fs::write(repo.join("outside.txt"), "modified sibling\n").unwrap();
    let mut db = model::database(&profile).unwrap();
    let thread = "0123456789abcdef0123456789abcdef";
    db.execute(
        "INSERT INTO spaces (id,kind,name,org,path) VALUES('p','project','P','personal',?1)",
        [sub.to_str().unwrap()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads (id,space,title) VALUES(?1,'p','Work')",
        [thread],
    )
    .unwrap();
    let call = |op: &str, path: Option<&str>| project_git::handle(&profile, thread, op, path);
    let changes = call("changes", None).unwrap();
    assert!(changes.to_string().contains("sample.txt"));
    assert!(!changes.to_string().contains("outside.txt"));
    assert!(call("file", Some("sample.txt")).unwrap()["diff"]
        .as_str()
        .unwrap()
        .contains("modified project file"));
    assert!(call("file", Some("../outside.txt")).is_err());
    std::os::unix::fs::symlink(repo.join("outside.txt"), sub.join("external")).unwrap();
    assert!(call("file", Some("external")).is_err());
    let first = call("isolate", None).unwrap();
    let processes = t2e::organizations::process::Processes::default();
    processes
        .handle(
            &profile,
            thread,
            serde_json::from_value(json!({"op":"start","slot":"terminal"})).unwrap(),
        )
        .unwrap();
    assert!(processes.git(&profile, thread, "remove", None).is_err());
    processes
        .handle(
            &profile,
            thread,
            serde_json::from_value(json!({"op":"stop","slot":"terminal"})).unwrap(),
        )
        .unwrap();
    let second = call("isolate", None).unwrap();
    assert_eq!(first["path"], second["path"]);
    let work = std::path::PathBuf::from(first["path"].as_str().unwrap());
    assert_eq!(
        fs::read_to_string(work.join("sample.txt")).unwrap(),
        "baseline\n"
    );
    let turn =
        serde_json::from_value(json!({"id":thread,"text":"cwd","request":"synthetic"})).unwrap();
    model::turn(&mut db, &turn, |context| {
        assert_eq!(context.cwd.as_deref().map(Path::new), Some(work.as_path()));
        Ok("ok".to_owned())
    })
    .unwrap();
    fs::write(work.join("sample.txt"), "isolated").unwrap();
    assert!(call("remove", None).is_err());
    assert!(work.is_dir());
    assert_eq!(
        fs::read_to_string(sub.join("sample.txt")).unwrap(),
        "modified project file\n"
    );
    assert_eq!(call("source", None).unwrap()["active"], false);
    assert_eq!(call("isolate", None).unwrap()["active"], true);
    assert_eq!(
        fs::read_to_string(work.join("sample.txt")).unwrap(),
        "isolated"
    );
    fs::write(work.join("sample.txt"), "baseline\n").unwrap();
    db.execute("INSERT INTO deliveries(request,thread,text,state) VALUES('in-flight',?1,'fixture','submitted')",[thread]).unwrap();
    assert!(call("remove", None).is_err());
    assert!(work.exists());
    db.execute("DELETE FROM deliveries WHERE request='in-flight'", [])
        .unwrap();
    t2e::organizations::background::handle(
        &profile,
        thread,
        serde_json::from_value(json!({"op":"list"})).unwrap(),
        Path::new("/usr/bin/false"),
    )
    .unwrap();
    db.execute("INSERT INTO background_commands(id,thread,recipe,script,cwd,state)VALUES('test-job',?1,'render','true',?2,'queued')",rusqlite::params![thread,work.to_str().unwrap()]).unwrap();
    assert!(call("remove", None).is_err());
    assert!(work.is_dir());
    db.execute(
        "UPDATE background_commands SET state='complete' WHERE id='test-job'",
        [],
    )
    .unwrap();
    call("remove", None).unwrap();
    assert!(!work.exists());
}
