use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
};
use t2e_worker::{Capabilities, Service};
fn call(root: &Path, args: &[&str], bytes: &[u8]) -> Value {
    let mut p = Command::new(env!("CARGO_BIN_EXE_t2e-worker"))
        .args(args)
        .env_clear()
        .env("T2E_WORKER_ROOT", root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    p.stdin.take().unwrap().write_all(bytes).unwrap();
    let output = p.wait_with_output().unwrap();
    serde_json::from_slice(&output.stdout).unwrap()
}
fn rpc(root: &Path, v: Value) -> Value {
    call(root, &["rpc"], serde_json::to_vec(&v).unwrap().as_slice())
}
struct FixtureService<'a>(&'a Path);
impl Service for FixtureService<'_> {
    fn capabilities(&self, org: &str) -> Capabilities {
        Capabilities {
            journal: true,
            browser: false,
            github: t2e_worker::account::read_secret(self.0, org).is_ok(),
        }
    }
    fn github(&self, org: &str) -> Result<String, String> {
        t2e_worker::account::github_account(self.0, org, |token| {
            assert_eq!(token, "server_fixture_token");
            let mut f = fs::OpenOptions::new()
                .append(true)
                .create(true)
                .open(self.0.join("service-receipts"))
                .unwrap();
            writeln!(f, "github:server-user").unwrap();
            Ok(json!({"login":"server-user"}))
        })
    }
    fn browser(&self, _: &str, _: &str) -> Result<String, String> {
        Err("Not installed".into())
    }
}
#[test]
fn recipient_tick() {
    let Some(root) = std::env::var_os("T2E_WORKER_FIXTURE_RECIPIENT") else {
        return;
    };
    let root = Path::new(&root);
    let mut db = t2e_worker::open(root).unwrap();
    t2e_worker::tick(&mut db, &FixtureService(root), i64::MAX / 4).unwrap();
}
#[test]
fn authenticated_job_uses_only_server_account_when_client_has_exited() {
    let data = tempfile::tempdir().unwrap();
    let desktop = data.path().join("desktop");
    let server = data.path().join("server");
    assert_eq!(
        call(&desktop, &["connect-github", "org"], b"mac_fixture_token")["ok"],
        true
    );
    let job = json!({"kind":"submit","organization":"org","id":"auth-task","operation":{"kind":"githubAccount"},"when":{"kind":"once"}});
    assert_eq!(rpc(&server, job.clone())["ok"], false);
    assert!(!server.join("service-receipts").exists());
    assert_eq!(
        call(&server, &["connect-github", "org"], b"server_fixture_token")["ok"],
        true
    );
    assert_eq!(rpc(&server, job.clone())["ok"], true);
    assert_eq!(rpc(&server, job)["ok"], true);
    for _ in 0..2 {
        assert!(Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "recipient_tick"])
            .env_clear()
            .env("T2E_WORKER_FIXTURE_RECIPIENT", &server)
            .status()
            .unwrap()
            .success());
    }
    let state = rpc(&server, json!({"kind":"state","organization":"org"}));
    assert_eq!(state["value"]["results"][0]["value"], "server-user");
    assert_eq!(
        fs::read_to_string(server.join("service-receipts")).unwrap(),
        "github:server-user\n"
    );
}
