use serde_json::{json, Value};
use std::{
    env, fs,
    io::{self, IsTerminal, Read, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use t2e_worker::{Capabilities, Input, Service};

#[cfg(debug_assertions)]
fn clock_given_by_a_test() -> Option<i64> {
    let at = env::var("T2E_WORKER_CLOCK").ok()?;
    Some(
        at.parse()
            .expect("T2E_WORKER_CLOCK must be whole seconds since 1970"),
    )
}
#[cfg(not(debug_assertions))]
fn clock_given_by_a_test() -> Option<i64> {
    None
}
fn now() -> i64 {
    if let Some(at) = clock_given_by_a_test() {
        return at;
    }
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
fn root() -> Result<PathBuf, String> {
    let path = env::var_os("T2E_WORKER_ROOT")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share/t2e-worker")))
        .ok_or("A worker data directory is required")?;
    if !path.is_absolute() {
        return Err("Use an absolute worker data directory".into());
    }
    fs::DirBuilder::new()
        .mode(0o700)
        .recursive(true)
        .create(&path)
        .map_err(|e| e.to_string())?;
    Ok(path)
}
use t2e_worker::account::{read_secret, secret_path};
struct Linux(PathBuf);
impl Service for Linux {
    fn compose(&self, org: &str, recipe: &str, revision: Option<&str>) -> Result<Value, String> {
        let db = t2e_worker::open(&self.0)?;
        t2e_worker::compose::execute_with(
            &db,
            org,
            recipe,
            revision,
            &mut t2e_worker::compose::docker,
        )
    }
    fn capabilities(&self, organization: &str) -> Capabilities {
        Capabilities {
            journal: true,
            browser: false,
            github: read_secret(&self.0, organization).is_ok(),
        }
    }
    fn github(&self, organization: &str) -> Result<String, String> {
        t2e_worker::account::github_account(&self.0, organization, |secret| {
            let mut curl = Command::new("/usr/bin/curl")
                .env_clear()
                .args([
                    "--disable",
                    "--fail",
                    "--silent",
                    "--max-time",
                    "12",
                    "--max-filesize",
                    "1048576",
                    "--proto",
                    "=https",
                    "--tlsv1.2",
                    "--header",
                    "@-",
                    "--user-agent",
                    "t2e-worker",
                    "https://api.github.com/user",
                ])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|_| "GitHub transport unavailable")?;
            let mut stdin = curl.stdin.take().ok_or("GitHub transport unavailable")?;
            writeln!(stdin, "Authorization: Bearer {secret}")
                .map_err(|_| "GitHub transport unavailable")?;
            drop(stdin);
            let reply = curl
                .wait_with_output()
                .map_err(|_| "GitHub transport unavailable")?;
            if !reply.status.success() {
                return Err("GitHub did not accept the server account".into());
            }
            serde_json::from_slice(&reply.stdout).map_err(|_| "Invalid GitHub reply".into())
        })
    }
    fn browser(&self, _: &str, _: &str) -> Result<String, String> {
        Err("Browser profile requires this Mac".into())
    }
}
fn run() -> Result<Value, String> {
    let root = root()?;
    let args = env::args().skip(1).collect::<Vec<_>>();
    let service = Linux(root.clone());
    let mut db = t2e_worker::open(&root)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS service_status(id INTEGER PRIMARY KEY,seen INTEGER NOT NULL)",
    )
    .map_err(|e| e.to_string())?;
    match args.as_slice(){
        [arg,org,recipe,path] if arg=="link-compose"=>t2e_worker::compose::register(&db,org,recipe,Path::new(path)),
        [arg,org,recipe] if arg=="unlink-compose"=>t2e_worker::compose::unregister(&db,org,recipe),
        [arg] if arg=="rpc"=>{
            let mut raw=Vec::new();io::stdin().take(65537).read_to_end(&mut raw).map_err(|e|e.to_string())?;
            if raw.len()>65536{return Err("Worker request exceeds limit".into());}
            let request:Input=serde_json::from_slice(&raw).map_err(|_|"Invalid worker request")?;
            let mut data=t2e_worker::command(&mut db,&service,now(),request)?;
            let alive:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM service_status WHERE id=1 AND seen>=?)",[now()-60],|r|r.get(0)).map_err(|e|e.to_string())?;
            data["serviceRunning"]=json!(alive);Ok(data)
        }
        [arg] if arg=="serve"=>loop{
            db.execute("INSERT INTO service_status VALUES(1,?) ON CONFLICT(id) DO UPDATE SET seen=excluded.seen",[now()]).map_err(|e|e.to_string())?;
            t2e_worker::tick(&mut db,&service,now())?;
            thread::sleep(Duration::from_secs(2));
        },
        [arg] if arg=="tick"=>Ok(json!({"processed":t2e_worker::tick(&mut db,&service,now())?})),
        [arg,org] if arg=="connect-github"=>{
            t2e_worker::validate_id(org)?;
            if io::stdin().is_terminal(){return Err("Provide the token on stdin from your secret manager".into());}
            let mut token=String::new();io::stdin().take(4097).read_to_string(&mut token).map_err(|_|"Invalid token input")?;
            let secret=token.trim();
            if secret.is_empty()||token.len()>4096||!secret.bytes().all(|b|b.is_ascii_alphanumeric()||matches!(b,b'_'|b'-'|b'.')){return Err("Invalid GitHub credential format".into())}
            let path=secret_path(&root,org);let tmp=path.with_extension(format!("{}.tmp",std::process::id()));
            let mut f=fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp).map_err(|e|e.to_string())?;
            let result=f.write_all(secret.as_bytes()).and_then(|_|f.sync_all()).and_then(|_|fs::rename(&tmp,&path));
            if result.is_err(){let _=fs::remove_file(tmp);}
            result.map_err(|_|"Could not save worker account")?;Ok(json!({"connected":true}))
        }
        [arg,org] if arg=="disconnect-github"=>{
            t2e_worker::validate_id(org)?;match fs::remove_file(secret_path(&root,org)){Ok(())=>(),Err(err) if err.kind()==io::ErrorKind::NotFound=>(),Err(err)=>return Err(err.to_string())};Ok(json!({"connected":false}))
        }
        _=>Err("Use rpc, serve, tick, connect-github <organization>, or disconnect-github <organization>".into()),
    }
}
fn main() {
    match run() {
        Ok(value) => println!("{}", json!({"ok":true,"value":value})),
        Err(error) => {
            println!("{}", json!({"ok":false,"error":error}));
            std::process::exit(1);
        }
    }
}
