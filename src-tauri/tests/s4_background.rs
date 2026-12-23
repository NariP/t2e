use rusqlite::params;
use std::{fs, process::Command};
use t2e::workspace::model;

#[test]
fn s4_project_job_process_commits_one_background_receipt() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let project = root.join("project");
    fs::create_dir(&project).unwrap();
    fs::write(
        project.join("package.json"),
        r#"{"scripts":{"build":"echo built-by-fixture; ulimit -Sn"}}"#,
    )
    .unwrap();
    let db = model::database(&root).unwrap();
    let path = project.to_str().unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('project','project','Project','team',?)",
        [path],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES('thread','project','Build')",
        [],
    )
    .unwrap();
    let job = "f6d1d0b2-445b-4fda-8104-a83f266879a4";
    db.execute("INSERT INTO background_commands(id,thread_id,recipe,script,cwd,state) VALUES(?,'thread','build','echo built-by-fixture; ulimit -Sn',?,'starting')", params![job,path]).unwrap();

    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name='background_receipt'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    for _ in 0..2 {
        let output = Command::new("/bin/sh")
            .args(["-c", "ulimit -Sn 256 && exec \"$0\" \"$@\""])
            .arg(env!("CARGO_BIN_EXE_t2e"))
            .arg("--t2e-project-job")
            .arg(&root)
            .arg(job)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let receipt: String = db.query_row("SELECT summary FROM async_results WHERE thread_id='thread' AND kind='background' AND target=?", [job], |row| row.get(0)).unwrap();
    let (summary, open_files) = receipt.rsplit_once('\n').unwrap();
    assert_eq!(summary, "build · complete, exit 0\nbuilt-by-fixture");
    assert!(
        open_files.parse::<u64>().unwrap() > 256,
        "the app raises the open file limit it was started with: {open_files}"
    );
    let (state, notices): (String, i64) = db.query_row(
        "SELECT state,(SELECT count(*) FROM messages WHERE thread_id='thread' AND body='build · complete') FROM background_commands WHERE id=?",
        [job], |row| Ok((row.get(0)?, row.get(1)?)),
    ).unwrap();
    assert_eq!((state.as_str(), notices), ("complete", 1));
}
