use serde_json::{json, Value};
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
};
fn invoke(root: &Path, arg: &str, value: Value) -> Value {
    invoke_at(root, arg, value, None)
}
fn invoke_at(root: &Path, arg: &str, value: Value, clock: Option<i64>) -> Value {
    let mut proc = Command::new(env!("CARGO_BIN_EXE_t2e-worker"))
        .arg(arg)
        .env_clear()
        .env("T2E_WORKER_ROOT", root)
        .envs(clock.map(|at| ("T2E_WORKER_CLOCK", at.to_string())))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    proc.stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(&value).unwrap())
        .unwrap();
    let out = proc.wait_with_output().unwrap();
    serde_json::from_slice(&out.stdout).unwrap()
}
#[test]
fn separate_server_process_executes_while_desktop_client_is_disconnected() {
    let root = tempfile::tempdir().unwrap();
    let org = "sample";
    let sub = json!({"kind":"submit","organization":org,"id":"request-1","operation":{"kind":"record","text":"ready"},"when":{"kind":"once"}});
    assert_eq!(invoke(root.path(), "rpc", sub)["ok"], true);
    assert_eq!(
        invoke(root.path(), "tick", Value::Null)["value"]["processed"],
        1
    );
    assert_eq!(
        invoke(root.path(), "tick", Value::Null)["value"]["processed"],
        0
    );
    assert_eq!(
        invoke(
            root.path(),
            "rpc",
            json!({"kind":"state","organization":org})
        )["value"]["results"][0]["value"],
        "ready"
    );
    assert_eq!(
        invoke(
            root.path(),
            "rpc",
            json!({"kind":"exec","organization":org,"text":"unused"})
        )["ok"],
        false
    );
}
#[test]
fn a_tick_at_a_given_time_runs_only_the_schedules_due_by_then() {
    let root = tempfile::tempdir().unwrap();
    let start = 1_781_492_400;
    let hour = 3600;
    let schedule = json!({"kind":"submit","organization":"sample","id":"hourly","operation":{"kind":"record","text":"ready"},
        "when":{"kind":"routine","at":start + hour,"everySeconds":hour}});
    let at = |clock: i64, arg: &str, value: Value| {
        let reply = invoke_at(root.path(), arg, value, Some(clock));
        assert_eq!(reply["ok"], true, "{reply}");
        reply["value"].clone()
    };
    at(start, "rpc", schedule);
    let processed = |clock: i64| at(clock, "tick", Value::Null)["processed"].clone();
    assert_eq!(processed(start + hour - 1), 0);
    assert_eq!(processed(start + hour), 1);
    assert_eq!(processed(start + hour), 0);
    assert_eq!(processed(start + 2 * hour), 1);
    let state = json!({"kind":"state","organization":"sample"});
    assert_eq!(
        at(start + 2 * hour, "rpc", state)["results"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}
