use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
    thread::sleep,
    time::{Duration, Instant},
};
use t2e::{organizations::process::Processes, workspace::model};

fn until(mut work: impl FnMut() -> bool) {
    let start = Instant::now();
    while !work() {
        assert!(
            start.elapsed() < Duration::from_secs(8),
            "Timed out waiting for project process"
        );
        sleep(Duration::from_millis(25));
    }
}
fn input(value: Value) -> t2e::organizations::process::Action {
    serde_json::from_value(value).unwrap()
}
#[test]
fn project_processes_reuse_the_thread_pty_keep_servers_and_reap_on_stop_and_drop() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("profile");
    let repo = dir.path().join("project");
    fs::create_dir(&repo).unwrap();
    let db = model::database(&root).unwrap();
    let id = "0123456789abcdef0123456789abcdef";
    let other = "0123456789abcdef0123456789abcdee";
    db.execute(
        "INSERT INTO spaces(id,name,kind,org,path) VALUES('p','P','project','personal',?1)",
        [repo.to_str().unwrap()],
    )
    .unwrap();
    for thread in [id, other] {
        db.execute(
            "INSERT INTO threads(id,space,title) VALUES(?1,'p','Thread')",
            [thread],
        )
        .unwrap();
    }
    let script = "node fixture.cjs";
    fs::write(
        repo.join("package.json"),
        json!({"name":"fixture","version":"1.0.0","scripts":{"dev":script}}).to_string(),
    )
    .unwrap();
    fs::write(repo.join("fixture.cjs"),"const fs=require('node:fs'); fs.writeFileSync('server.pid',String(process.pid)); console.log('synthetic server ready');setInterval(()=>{},60000);").unwrap();
    let processes = Processes::default();
    let call = |thread: &str, action| processes.handle(&root, thread, input(action));
    let status = |thread: &str| call(thread, json!({"op":"status"})).unwrap();
    let slot = |slot: &str, list: &Value| {
        list["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["slot"] == slot)
            .cloned()
            .unwrap_or(Value::Null)
    };
    assert_eq!(status(id)["recipes"]["dev"], script);
    assert!(call(
        id,
        json!({"op":"start","slot":"dev","expected":"old recipe"})
    )
    .is_err());
    call(id, json!({"op":"start","slot":"terminal"})).unwrap();
    call(id, json!({"op":"start","slot":"terminal"})).unwrap();
    assert_eq!(status(id)["sessions"].as_array().unwrap().len(), 1);
    assert!(call(other, json!({"op":"input","text":"pwd\n"})).is_err());
    call(
        id,
        json!({"op":"input","text":"test -t 0 && printf 'tty=%s;cwd=%s\\n' 'active' \"$PWD\"\n"}),
    )
    .unwrap();
    until(|| {
        let s = slot("terminal", &status(id));
        assert_eq!(s["running"], true, "{s}");
        s["output"].as_str().unwrap_or("").contains(&format!(
            "tty=active;cwd={}",
            repo.canonicalize().unwrap().display()
        ))
    });
    call(id, json!({"op":"start","slot":"dev","expected":script})).unwrap();
    until(|| {
        let s = slot("dev", &status(id));
        assert_eq!(s["running"], true, "{s}");
        s["output"]
            .as_str()
            .unwrap_or("")
            .contains("synthetic server ready")
    });
    assert!(status(other)["sessions"].as_array().unwrap().is_empty());
    assert!(call(other, json!({"op":"stop","slot":"dev"})).is_err());
    let written = || {
        fs::read_to_string(repo.join("server.pid"))
            .ok()
            .and_then(|pid| pid.parse::<i32>().ok())
    };
    let server_pid = || {
        until(|| written().is_some());
        written().unwrap()
    };
    let first_pid = server_pid();
    let alive = |pid: i32| {
        std::process::Command::new("/bin/kill")
            .args(["-0", &pid.to_string()])
            .output()
            .unwrap()
            .status
            .success()
    };
    assert!(alive(first_pid));
    call(id, json!({"op":"stop","slot":"dev"})).unwrap();
    until(|| !alive(first_pid));
    call(id, json!({"op":"remove","slot":"dev"})).unwrap();
    assert!(slot("dev", &status(id)).is_null());
    fs::remove_file(repo.join("server.pid")).unwrap();
    call(id, json!({"op":"start","slot":"dev","expected":script})).unwrap();
    until(|| Path::new(&repo.join("server.pid")).exists());
    let second_pid = server_pid();
    let mut persist = model::database(&root).unwrap();
    processes
        .mutate(
            &mut persist,
            model::Mutation::ArchiveThread {
                id: id.into(),
                archived: true,
            },
        )
        .unwrap();
    until(|| !alive(second_pid));
    assert!(status(other)["sessions"].as_array().unwrap().is_empty());
    processes
        .mutate(
            &mut persist,
            model::Mutation::ArchiveThread {
                id: id.into(),
                archived: false,
            },
        )
        .unwrap();
    fs::remove_file(repo.join("server.pid")).unwrap();
    call(id, json!({"op":"start","slot":"dev","expected":script})).unwrap();
    until(|| repo.join("server.pid").exists());
    let third_pid = server_pid();
    drop(processes);
    until(|| !alive(third_pid));
}

#[test]
fn streaming_redaction_waits_for_overlapping_secret_prefixes_across_pty_reads() {
    use t2e::organizations::terminal_keys::Mask;
    use zeroize::Zeroizing;
    let mut mask = Mask::new(vec![
        Zeroizing::new(b"synthetic".to_vec()),
        Zeroizing::new(b"synthetic-token".to_vec()),
    ]);
    let mut result = Vec::new();
    mask.append(b"prefix synthe", &mut |b| result.extend_from_slice(b));
    assert_eq!(result, b"prefix ");
    mask.append(b"tic-", &mut |b| result.extend_from_slice(b));
    assert_eq!(result, b"prefix ");
    mask.append(b"token suffix\n", &mut |b| result.extend_from_slice(b));
    assert_eq!(result, b"prefix [REDACTED] suffix\n");
}
