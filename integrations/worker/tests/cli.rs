use serde_json::{json, Value};
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
};
fn invoke(root: &Path, arg: &str, value: Value) -> Value {
    let mut proc = Command::new(env!("CARGO_BIN_EXE_t2e-worker"))
        .arg(arg)
        .env_clear()
        .env("T2E_WORKER_ROOT", root)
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
