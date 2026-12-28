use super::*;
use crate::{
    onboarding::RunnerId,
    organizations::vault::{read_secret, write_secret, WrappingKey},
    workspace::bridge::{self, Agent, Request},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read},
    net::{TcpListener, TcpStream},
    sync::{Arc, Mutex},
};

const TOKEN: &str = "synthetic-routing-token-7f3a91c2";
const OTHER_TOKEN: &str = "synthetic-studio-token-0b6e44d8";
const WORK_ACCOUNT: &str = "6f1d2b8e-1c55-4f0e-9a51-0d3c8b2a7e11";
const STUDIO_ACCOUNT: &str = "8a7c3e90-55b2-4d61-8f0e-2b9a4c1d6e22";
const THREAD: &str = "0123456789abcdef0123456789abcdef";

struct TestKey;
impl WrappingKey for TestKey {
    fn load(&self, _: &Path, _: bool) -> Result<Zeroizing<Vec<u8>>> {
        Ok(Zeroizing::new(vec![61; 32]))
    }
}

#[derive(Default)]
struct Seen {
    token: Option<&'static str>,
    requests: usize,
    authorized: Vec<String>,
}

struct Double {
    origin: String,
    seen: Arc<Mutex<Seen>>,
}

fn serve(stream: TcpStream, project_root: &Path, seen: &Mutex<Seen>) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("").to_owned();
    let target = parts.next().unwrap_or("").to_owned();
    let mut headers = HashMap::new();
    loop {
        let mut header = String::new();
        reader.read_line(&mut header)?;
        let header = header.trim_end();
        if header.is_empty() {
            break;
        }
        if let Some((name, value)) = header.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_owned());
        }
    }
    let mut body = Vec::new();
    if let Some(length) = headers.get("content-length") {
        let mut chunk = vec![0; length.parse().unwrap_or(0)];
        reader.read_exact(&mut chunk)?;
        body = chunk;
    } else if headers.get("transfer-encoding").map(String::as_str) == Some("chunked") {
        loop {
            let mut size = String::new();
            reader.read_line(&mut size)?;
            let size = usize::from_str_radix(size.trim(), 16).unwrap_or(0);
            let mut chunk = vec![0; size + 2];
            reader.read_exact(&mut chunk)?;
            if size == 0 {
                break;
            }
            body.extend_from_slice(&chunk[..size]);
        }
    }
    let token = seen.lock().unwrap().token.unwrap_or(TOKEN);
    let expected = format!(
        "Basic {}",
        STANDARD.encode(format!("x-access-token:{token}"))
    );
    let mut out = stream;
    {
        let mut seen = seen.lock().unwrap();
        seen.requests += 1;
        if let Some(value) = headers.get("authorization") {
            seen.authorized.push(value.clone());
        }
    }
    if headers.get("authorization") != Some(&expected) {
        out.write_all(b"HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm=\"double\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")?;
        return Ok(());
    }
    let (path, query) = target.split_once('?').unwrap_or((&target, ""));
    let mut cgi = Command::new("/usr/bin/git")
        .arg("http-backend")
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_PROJECT_ROOT", project_root)
        .env("GIT_HTTP_EXPORT_ALL", "1")
        .env("REMOTE_USER", "double")
        .env("REMOTE_ADDR", "127.0.0.1")
        .env("REQUEST_METHOD", &method)
        .env("PATH_INFO", path)
        .env("QUERY_STRING", query)
        .env(
            "CONTENT_TYPE",
            headers.get("content-type").cloned().unwrap_or_default(),
        )
        .env("CONTENT_LENGTH", body.len().to_string())
        .env(
            "HTTP_CONTENT_ENCODING",
            headers.get("content-encoding").cloned().unwrap_or_default(),
        )
        .env(
            "GIT_PROTOCOL",
            headers.get("git-protocol").cloned().unwrap_or_default(),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    cgi.stdin.take().unwrap().write_all(&body)?;
    let mut response = Vec::new();
    cgi.stdout.take().unwrap().read_to_end(&mut response)?;
    cgi.wait()?;
    let split = response
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|i| (i, 4))
        .or_else(|| {
            response
                .windows(2)
                .position(|w| w == b"\n\n")
                .map(|i| (i, 2))
        })
        .unwrap_or((response.len(), 0));
    let head = String::from_utf8_lossy(&response[..split.0]).to_string();
    let payload = &response[split.0 + split.1..];
    let mut status = "200 OK".to_owned();
    let mut lines = Vec::new();
    for header in head.lines() {
        match header.strip_prefix("Status:") {
            Some(value) => status = value.trim().to_owned(),
            None => lines.push(header.to_owned()),
        }
    }
    write!(out, "HTTP/1.1 {status}\r\n")?;
    for header in lines {
        write!(out, "{header}\r\n")?;
    }
    write!(
        out,
        "Content-Length: {}\r\nConnection: close\r\n\r\n",
        payload.len()
    )?;
    out.write_all(payload)
}

fn double(project_root: PathBuf) -> Double {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Seen::default()));
    let record = Arc::clone(&seen);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let _ = serve(stream, &project_root, &record);
        }
    });
    Double { origin, seen }
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("/usr/bin/git")
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .current_dir(dir)
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

struct Fixture {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    repo: PathBuf,
    remote: PathBuf,
    home: PathBuf,
    out: PathBuf,
    server: Double,
}

fn fixture() -> Fixture {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("profile");
    let repo = tmp.path().join("project");
    let served = tmp.path().join("served");
    let remote = served.join("acme/app.git");
    let home = tmp.path().join("home");
    let out = tmp.path().join("out");
    for dir in [&repo, &remote, &home, &out] {
        fs::create_dir_all(dir).unwrap();
    }
    fs::write(
        home.join(".gitconfig"),
        "[user]\n\tname = Global Person\n\temail = global@example.invalid\n",
    )
    .unwrap();
    git(&remote, &["init", "--bare", "-q", "-b", "main"]);
    git(&repo, &["init", "-q", "-b", "main"]);
    git(
        &repo,
        &[
            "-c",
            "user.name=Seed",
            "-c",
            "user.email=seed@example.invalid",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "seed",
        ],
    );
    let server = double(served);
    git(
        &repo,
        &[
            "remote",
            "add",
            "origin",
            &format!("{}/acme/app.git", server.origin),
        ],
    );
    let db = model::database(&root).unwrap();
    db.execute(
        "INSERT INTO spaces(id,name,kind,org,path) VALUES('p','Project','project','work',?1)",
        [repo.to_str().unwrap()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES(?1,'p','Routing')",
        [THREAD],
    )
    .unwrap();
    write_secret(&root, &TestKey, WORK_ACCOUNT, TOKEN.as_bytes()).unwrap();
    write_secret(&root, &TestKey, STUDIO_ACCOUNT, OTHER_TOKEN.as_bytes()).unwrap();
    let fixture = Fixture {
        _tmp: tmp,
        root,
        repo,
        remote,
        home,
        out,
        server,
    };
    settings(
        &fixture,
        json!([{"org":"work","repository":null,"profile":"work-profile"}]),
    );
    fixture
}

fn settings(f: &Fixture, bindings: Value) {
    let service = &f.server.origin;
    ProfileRoot(f.root.clone())
        .write(
            "organizations",
            &json!({
                "organizations":[{"id":"work","name":"Work"},{"id":"studio","name":"Studio"},{"id":"bare","name":"Bare"}],
                "accounts":[
                    {"id":WORK_ACCOUNT,"service":service,"scope":["work"]},
                    {"id":STUDIO_ACCOUNT,"service":service,"scope":["studio"]}
                ],
                "git":{
                    "profiles":[
                        {"id":"work-profile","org":"work","name":"Work Author","email":"work@example.invalid","account":WORK_ACCOUNT},
                        {"id":"repo-profile","org":"work","name":"Repo Author","email":"repo@example.invalid","account":WORK_ACCOUNT},
                        {"id":"studio-profile","org":"studio","name":"Studio Author","email":"studio@example.invalid","account":STUDIO_ACCOUNT}
                    ],
                    "bindings":bindings
                }
            }),
        )
        .unwrap();
}

fn secret(f: &Fixture) -> impl Fn(&str) -> Result<Zeroizing<Vec<u8>>> + '_ {
    |id| read_secret(&f.root, &TestKey, id)
}

struct Outcome {
    reply: std::result::Result<String, String>,
    args: Vec<String>,
    env: Vec<String>,
    files: HashMap<String, String>,
}

fn run(f: &Fixture, script: &str) -> Outcome {
    run_in(f, &f.repo, script)
}
fn run_in(f: &Fixture, cwd: &Path, script: &str) -> Outcome {
    for entry in fs::read_dir(&f.out).unwrap() {
        fs::remove_file(entry.unwrap().path()).unwrap();
    }
    let bridge_path = f.out.parent().unwrap().join("bridge");
    fs::write(
        &bridge_path,
        format!(
            "#!/bin/sh\nIFS= read -r start\nprintf '%s' \"$start\" > \"$OUT/start\"\n{script}\nprintf '%s\\n' '{{\"type\":\"message\",\"id\":\"a\",\"text\":\"Finished the routing check\"}}'\nprintf '%s\\n' '{{\"type\":\"done\",\"status\":\"completed\"}}'\n"
        ),
    )
    .unwrap();
    fs::set_permissions(&bridge_path, fs::Permissions::from_mode(0o700)).unwrap();
    let base: HashMap<&str, OsString> = HashMap::from([
        ("PATH", OsString::from("/usr/bin:/bin")),
        ("HOME", f.home.clone().into_os_string()),
        ("OUT", f.out.clone().into_os_string()),
        ("GIT_CONFIG_NOSYSTEM", OsString::from("1")),
        ("GIT_TERMINAL_PROMPT", OsString::from("0")),
        ("GH_TOKEN", OsString::from("inherited-synthetic-gh")),
    ]);
    let mut cmd = Command::new(&bridge_path);
    cmd.env_clear();
    for (name, value) in &base {
        cmd.env(name, value);
    }
    let lookup = |name: &str| base.get(name).cloned();
    let read = secret(f);
    let routing = bridge::route_git(&mut cmd, &f.root, THREAD, &read, &lookup).unwrap();
    let args = std::iter::once(cmd.get_program())
        .chain(cmd.get_args())
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let env = cmd
        .get_envs()
        .map(|(k, v)| {
            format!(
                "{}={}",
                k.to_string_lossy(),
                v.map(|v| v.to_string_lossy().into_owned())
                    .unwrap_or_default()
            )
        })
        .collect();
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let agent = Agent {
        overlay: false,
        all_organizations: false,
        message: "Commit and push".into(),
        preface: String::new(),
        memory: vec![],
        history: String::new(),
        permission: "allow".into(),
        org: "work".into(),
        bot: false,
        allow: vec![],
        read_only: false,
        task: String::new(),
    };
    let reply = bridge::run(
        cmd,
        &Request {
            root: &f.root,
            thread: THREAD,
            request: "request-1",
            runner: RunnerId::Claude,
            model: "",
            effort: None,
            cwd,
            agent: &agent,
            attachments: vec![],
            options: &options,
            notify: &|_| {},
        },
        |_, _| {},
    )
    .map(|finished| finished.reply);
    drop(routing);
    let files = fs::read_dir(&f.out)
        .unwrap()
        .map(|e| {
            let e = e.unwrap();
            (
                e.file_name().to_string_lossy().into_owned(),
                fs::read_to_string(e.path()).unwrap_or_default(),
            )
        })
        .collect();
    Outcome {
        reply,
        args,
        env,
        files,
    }
}

const COMMIT: &str = "cd \"$PWD\" && git commit -q --allow-empty -m routed && git log -1 --format='%an|%ae|%cn|%ce' > \"$OUT/identity\"";

#[test]
fn localized_shape_git_notice() {
    let f = fixture();
    let profile = ProfileRoot(f.root.clone());
    let db = model::database(&f.root).unwrap();
    for (code, expected) in [
        ("en", "This organization has no Git profile."),
        ("ko", "이 조직의 Git 프로필이 없어요"),
    ] {
        profile
            .write("onboarding", &json!({"language":code}))
            .unwrap();
        notify(&f.root, THREAD).unwrap();
        let body: String = db
            .query_row(
                "SELECT body FROM messages WHERE thread_id=?1 AND role='system'",
                [THREAD],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(body, expected);
        profile
            .write("onboarding", &json!({"language":"ko"}))
            .unwrap();
        notify(&f.root, THREAD).unwrap();
        assert_eq!(notices(&f), 1);
        db.execute(
            "DELETE FROM messages WHERE thread_id=?1 AND role='system'",
            [THREAD],
        )
        .unwrap();
    }
}

fn notices(f: &Fixture) -> i64 {
    model::database(&f.root)
        .unwrap()
        .query_row(
            "SELECT count(*) FROM messages WHERE thread_id=?1 AND role='system' AND body IN (?2,?3)",
            params![THREAD, "This organization has no Git profile.", "이 조직의 Git 프로필이 없어요"],
            |r| r.get(0),
        )
        .unwrap()
}

#[test]
fn a_project_run_commits_as_the_org_profile_and_leaves_the_repository_config_unchanged() {
    let f = fixture();
    let before = fs::read(f.repo.join(".git/config")).unwrap();
    let outcome = run(&f, COMMIT);
    assert!(outcome.reply.is_ok(), "{:?}", outcome.reply);
    assert_eq!(
        outcome.files["identity"].trim(),
        "Work Author|work@example.invalid|Work Author|work@example.invalid"
    );
    assert_eq!(fs::read(f.repo.join(".git/config")).unwrap(), before);
    assert_eq!(notices(&f), 0);
}

#[test]
fn git_push_authenticates_with_the_profile_credential_and_the_token_never_leaks() {
    let f = fixture();
    let outcome = run(
        &f,
        &format!(
            "{COMMIT}\ngit push origin HEAD:main > \"$OUT/push\" 2>&1; printf '%s' \"$?\" > \"$OUT/push-status\"\nenv > \"$OUT/env\"\nps -o args= -p $$ > \"$OUT/argv\"\ntest -n \"$GH_CONFIG_DIR\" && grep -c oauth_token \"$GH_CONFIG_DIR/hosts.yml\" > \"$OUT/gh\"\nprintf '%s' \"${{GH_TOKEN:-unset}}\" > \"$OUT/gh-token\""
        ),
    );
    assert!(outcome.reply.is_ok(), "{:?}", outcome.reply);
    assert_eq!(
        outcome.files["push-status"], "0",
        "{}",
        outcome.files["push"]
    );
    let pushed = git(&f.remote, &["log", "-1", "--format=%an|%s", "main"]);
    assert_eq!(pushed, "Work Author|routed");
    let expected = format!(
        "Basic {}",
        STANDARD.encode(format!("x-access-token:{TOKEN}"))
    );
    let seen = f.server.seen.lock().unwrap();
    assert!(seen.requests >= 2);
    assert!(!seen.authorized.is_empty());
    assert!(seen.authorized.iter().all(|value| value == &expected));
    drop(seen);
    assert_eq!(outcome.files["gh"].trim(), "1");
    assert_eq!(outcome.files["gh-token"], "unset");
    let db = model::database(&f.root).unwrap();
    let stored: Vec<String> = db
        .prepare("SELECT body FROM messages")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    let encoded = STANDARD.encode(format!("x-access-token:{TOKEN}"));
    let mut places: Vec<(&str, String)> = vec![
        ("argv", outcome.args.join(" ")),
        ("command env", outcome.env.join("\n")),
        ("reply", outcome.reply.clone().unwrap()),
        ("messages", stored.join("\n")),
        (
            "repository config",
            fs::read_to_string(f.repo.join(".git/config")).unwrap(),
        ),
    ];
    for (name, body) in &outcome.files {
        places.push((name.as_str(), body.clone()));
    }
    for (name, body) in places {
        assert!(!body.contains(TOKEN), "token leaked into {name}");
        assert!(!body.contains(&encoded), "encoded token leaked into {name}");
    }
    let leftovers = fs::read_dir(f.root.join("git-routing")).unwrap().count();
    assert_eq!(leftovers, 0, "run credential files must be removed");
}

#[test]
fn changing_the_project_org_or_repository_binding_changes_the_identity_on_the_next_run() {
    let f = fixture();
    assert!(run(&f, COMMIT).files["identity"].starts_with("Work Author|"));
    settings(
        &f,
        json!([
            {"org":"work","repository":null,"profile":"work-profile"},
            {"org":"work","repository":f.repo.canonicalize().unwrap(),"profile":"repo-profile"},
            {"org":"studio","repository":null,"profile":"studio-profile"}
        ]),
    );
    assert!(run(&f, COMMIT).files["identity"].starts_with("Repo Author|repo@example.invalid"));
    model::database(&f.root)
        .unwrap()
        .execute("UPDATE spaces SET org='studio' WHERE id='p'", [])
        .unwrap();
    assert_eq!(
        run(&f, COMMIT).files["identity"].trim(),
        "Studio Author|studio@example.invalid|Studio Author|studio@example.invalid"
    );
}

#[test]
fn without_a_profile_the_global_identity_is_used_and_the_conversation_is_told_once() {
    let f = fixture();
    model::database(&f.root)
        .unwrap()
        .execute("UPDATE spaces SET org='bare' WHERE id='p'", [])
        .unwrap();
    let first = run(&f, &format!("{COMMIT}\nenv > \"$OUT/env\""));
    assert!(first.reply.is_ok(), "{:?}", first.reply);
    assert_eq!(
        first.files["identity"].trim(),
        "Global Person|global@example.invalid|Global Person|global@example.invalid"
    );
    assert!(!first.files["env"].contains("GIT_AUTHOR_NAME"));
    assert!(!first.files["env"].contains("GIT_CONFIG_GLOBAL"));
    assert_eq!(notices(&f), 1);
    run(&f, COMMIT);
    assert_eq!(notices(&f), 1);
}

#[test]
fn a_remote_outside_the_profile_account_or_a_revoked_account_is_refused_before_any_request() {
    let f = fixture();
    git(
        &f.repo,
        &[
            "remote",
            "add",
            "elsewhere",
            "https://elsewhere.example.invalid/acme/app.git",
        ],
    );
    let push = "git push elsewhere HEAD:main > \"$OUT/push\" 2>&1; printf '%s' \"$?\" > \"$OUT/status\"\ngh pr create > \"$OUT/gh\" 2>&1; printf '%s' \"$?\" > \"$OUT/gh-status\"";
    let outcome = run(&f, push);
    assert_ne!(outcome.files["status"], "0");
    assert!(
        outcome.files["push"].contains("does not match the account service"),
        "{}",
        outcome.files["push"]
    );
    assert_eq!(f.server.seen.lock().unwrap().requests, 0);
    git(&f.repo, &["remote", "remove", "elsewhere"]);
    let mut revoked: Value = ProfileRoot(f.root.clone())
        .read("organizations")
        .unwrap()
        .unwrap();
    revoked["accounts"][0]["needsReconnect"] = json!(true);
    ProfileRoot(f.root.clone())
        .write("organizations", &revoked)
        .unwrap();
    let outcome = run(
        &f,
        "git push origin HEAD:main > \"$OUT/push\" 2>&1; printf '%s' \"$?\" > \"$OUT/status\"\ngh pr create > \"$OUT/gh\" 2>&1; printf '%s' \"$?\" > \"$OUT/gh-status\"",
    );
    assert_ne!(outcome.files["status"], "0");
    assert!(
        outcome.files["push"].contains("outside this organization"),
        "{}",
        outcome.files["push"]
    );
    assert_ne!(outcome.files["gh-status"], "0");
    assert!(outcome.files["gh"].contains("outside this organization"));
    assert_eq!(f.server.seen.lock().unwrap().requests, 0);
}

#[test]
fn the_project_terminal_gets_the_same_identity_and_credential() {
    let f = fixture();
    let terminals = crate::renderer::terminals::Terminals::default();
    let id = terminals
        .open_shell(
            &f.root,
            "p",
            Path::new("/bin/sh"),
            &["-c", "git commit -q --allow-empty -m terminal && git --no-pager log -1 --format='who=%an|%ce' && git push -q origin HEAD:main; printf 'pushed=%s\\n' \"$?\"; exec cat"],
            &TestKey,
            &[],
            crate::language::Language::English,
        )
        .unwrap();
    let output = crate::test_support::until("the push to be reported", || {
        let read = terminals.read(&id, 0).unwrap();
        let text = String::from_utf8_lossy(&read.bytes).into_owned();
        let pushed = text.lines().any(|l| {
            l.trim()
                .strip_prefix("pushed=")
                .is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit()))
        });
        pushed.then_some(text)
    });
    assert!(
        output.contains("who=Work Author|work@example.invalid"),
        "{output}"
    );
    assert!(output.contains("pushed=0"), "{output}");
    assert!(!output.contains(TOKEN));
    assert_eq!(
        git(&f.remote, &["log", "-1", "--format=%an|%s", "main"]),
        "Work Author|terminal"
    );
    assert!(f
        .server
        .seen
        .lock()
        .unwrap()
        .authorized
        .iter()
        .all(|v| v.ends_with(&STANDARD.encode(format!("x-access-token:{TOKEN}")))));
    terminals.shutdown();
}

#[test]
fn starting_a_profile_removes_run_folders_left_by_a_crash_and_nothing_else() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("profile");
    let stale = path.join("git-routing/run-crashed");
    fs::create_dir_all(stale.join("gh")).unwrap();
    fs::write(stale.join("credential"), format!("password={TOKEN}\n")).unwrap();
    fs::write(stale.join("gh/hosts.yml"), TOKEN).unwrap();
    let kept = [
        path.join("settings/organizations.json"),
        path.join("git-routing/notes.txt"),
        path.join("git-routing-other/run-keep/file"),
        path.join("process-home/run-keep"),
    ];
    for file in &kept {
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, "synthetic").unwrap();
    }
    let root = ProfileRoot::start(path.clone()).unwrap();
    assert!(!root.0.join("git-routing/run-crashed").exists());
    for file in &kept {
        assert_eq!(fs::read_to_string(file).unwrap(), "synthetic");
    }
    ProfileRoot::start(path).unwrap();
}

#[test]
fn local_author_and_credentials_win_until_an_explicit_repository_binding() {
    let f = fixture();
    git(&f.repo, &["config", "user.name", "Local"]);
    git(&f.repo, &["config", "user.email", "local@example.invalid"]);
    git(&f.repo, &["config", "credential.helper", "store"]);
    let before = fs::read(f.repo.join(".git/config")).unwrap();
    let outcome = run(&f, COMMIT);
    assert!(outcome.files["identity"].starts_with("Local|local@example.invalid"));
    assert!(!outcome.env.iter().any(|v| v.starts_with("GH_CONFIG_DIR=")));
    settings(
        &f,
        json!([{"org":"work","repository":f.repo.canonicalize().unwrap(),"profile":"work-profile"}]),
    );
    assert!(run(&f, COMMIT).files["identity"].starts_with("Work Author|"));
    assert_eq!(before, fs::read(f.repo.join(".git/config")).unwrap());
}

#[test]
fn cli_logins_route_two_projects_and_never_fallback_to_the_active_account() {
    use crate::organizations::gh_accounts::{accounts, FAKE};
    use crate::workspace::tools::login_code_tests::no_secret;
    let f = fixture();
    let gh = f.home.join("gh");
    fs::write(
        &gh,
        format!(
            r#"#!/bin/sh
set -eu
case "$1 $2" in
 "auth status") echo active; echo chosen;;
 "auth token")
 test "$3" = --user
 test "$5 $6" = "--hostname github.com"
 case "$4" in
 chosen) echo {TOKEN};;
 active) echo {OTHER_TOKEN};;
 *) echo {OTHER_TOKEN} >&2; exit 1;;
 esac;;
 *) exit 1;;
esac
"#
        ),
    )
    .unwrap();
    fs::set_permissions(&gh, fs::Permissions::from_mode(0o700)).unwrap();
    FAKE.set(Some((gh, f.server.origin.clone())));
    assert_eq!(
        accounts(crate::language::Language::English).unwrap(),
        ["active", "chosen"]
    );
    let profile = ProfileRoot(f.root.clone());
    let mut doc = profile.read("organizations").unwrap().unwrap();
    doc["accounts"] = json!([]);
    doc["git"] = json!({"profiles":[
 {"id":"a","org":"work","name":"A","email":"a@example.test","cliLogin":"chosen"},
 {"id":"b","org":"studio","name":"B","email":"b@example.test","cliLogin":"active"}],
 "bindings":[{"org":"work","repository":null,"profile":"a"},{"org":"studio","repository":null,"profile":"b"}]});
    profile.write("organizations", &doc).unwrap();
    let db = model::database(&f.root).unwrap();
    let push = format!(
        r#"{COMMIT}
git push origin HEAD:main > "$OUT/push" 2>&1; printf '%s' "$?" > "$OUT/status""#
    );
    let second = f.home.join("project-two");
    git(
        &f.home,
        &["clone", "-q", f.repo.to_str().unwrap(), "project-two"],
    );
    git(
        &second,
        &[
            "remote",
            "set-url",
            "origin",
            &format!("{}/acme/app.git", f.server.origin),
        ],
    );
    for (org, path, expected) in [("work", &f.repo, TOKEN), ("studio", &second, OTHER_TOKEN)] {
        db.execute(
            "UPDATE spaces SET org=?,path=? WHERE id='p'",
            params![org, path.to_str()],
        )
        .unwrap();
        f.server.seen.lock().unwrap().token = Some(expected);
        let result = run_in(&f, path, &push.replace("HEAD:main", &format!("HEAD:{org}")));
        assert_eq!(result.files["status"], "0", "{}", result.files["push"]);
        let mut seen = f.server.seen.lock().unwrap();
        let auth = format!(
            "Basic {}",
            STANDARD.encode(format!("x-access-token:{expected}"))
        );
        assert!(!seen.authorized.is_empty() && seen.authorized.iter().all(|v| v == &auth));
        seen.authorized.clear();
        for token in [TOKEN, OTHER_TOKEN] {
            assert!(!result.files["start"].contains(token));
            no_secret(&f.root, token);
        }
    }
    git(
        &second,
        &[
            "config",
            "credential.helper",
            "!echo username=other; echo password=unselected",
        ],
    );
    git(
        &second,
        &["config", "http.extraHeader", "Authorization: Basic invalid"],
    );
    let before = fs::read(second.join(".git/config")).unwrap();
    doc["git"]["bindings"][1]["repository"] = json!(second.canonicalize().unwrap());
    profile.write("organizations", &doc).unwrap();
    let explicit = run_in(&f, &second, &push.replace("HEAD:main", "HEAD:override"));
    assert_eq!(explicit.files["status"], "0", "{}", explicit.files["push"]);
    assert_eq!(before, fs::read(second.join(".git/config")).unwrap());
    doc["git"]["profiles"][1]["cliLogin"] = json!("revoked");
    profile.write("organizations", &doc).unwrap();
    let requests = f.server.seen.lock().unwrap().requests;
    profile
        .write("onboarding", &json!({"language":"ko"}))
        .unwrap();
    let failed = run_in(&f, &second, &push);
    assert_ne!(failed.files["status"], "0");
    assert!(failed.files["push"].contains("다시 연결"));
    assert!(!failed.files["push"].contains(OTHER_TOKEN));
    profile
        .write("onboarding", &json!({"language":"en"}))
        .unwrap();
    let english = run_in(&f, &second, &push);
    assert_ne!(english.files["status"], "0");
    assert!(english.files["push"]
        .contains("Reconnect the selected GitHub account to verify its credentials."));
    assert!(!english.files["push"].contains(OTHER_TOKEN));
    assert_eq!(requests, f.server.seen.lock().unwrap().requests);
    FAKE.set(None);
}

fn child(f: &Fixture, folder: &Path, rel: &str, origin: &str) -> PathBuf {
    let dir = folder.join(rel);
    let parent = dir.parent().unwrap();
    fs::create_dir_all(parent).unwrap();
    git(
        parent,
        &[
            "clone",
            "-q",
            f.repo.to_str().unwrap(),
            dir.file_name().unwrap().to_str().unwrap(),
        ],
    );
    git(&dir, &["remote", "set-url", "origin", origin]);
    dir
}

fn use_folder(f: &Fixture, folder: &Path) {
    model::database(&f.root)
        .unwrap()
        .execute(
            "UPDATE spaces SET path=?1 WHERE id='p'",
            [folder.to_str().unwrap()],
        )
        .unwrap();
}

#[test]
fn a_project_folder_of_repositories_routes_each_child_repository_and_its_worktrees() {
    let f = fixture();
    let folder = f.home.join("workspace");
    let origin = format!("{}/acme/app.git", f.server.origin);
    let first = child(&f, &folder, "repo-a", &origin);
    let nested = child(&f, &folder, "group/repo-b", &origin);
    git(&nested, &["config", "user.name", "Local"]);
    git(&nested, &["config", "user.email", "local@example.invalid"]);
    let elsewhere = f.home.join("elsewhere-tree");
    git(
        &first,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "side",
            elsewhere.to_str().unwrap(),
        ],
    );
    let before = fs::read(first.join(".git/config")).unwrap();
    use_folder(&f, &folder);
    let mut script = String::new();
    for (dir, name) in [(&first, "a"), (&nested, "b"), (&elsewhere, "tree")] {
        script.push_str(&format!(
            "(cd {} && git commit -q --allow-empty -m routed && git log -1 --format='%an|%cn' >> \"$OUT/identity\" && git push -q origin HEAD:refs/heads/{name} >> \"$OUT/push\" 2>&1; printf '%s\\n' \"$?\" >> \"$OUT/status\")\n",
            shell_quote(dir.to_str().unwrap())
        ));
    }
    script.push_str("env > \"$OUT/env\"");
    let outcome = run_in(&f, &folder, &script);
    assert!(outcome.reply.is_ok(), "{:?}", outcome.reply);
    assert_eq!(
        outcome.files["status"],
        "0\n0\n0\n",
        "{}",
        outcome.files.get("push").cloned().unwrap_or_default()
    );
    assert_eq!(
        outcome.files["identity"],
        "Work Author|Work Author\nLocal|Local\nWork Author|Work Author\n"
    );
    for name in ["a", "b", "tree"] {
        git(
            &f.remote,
            &["rev-parse", "--verify", &format!("refs/heads/{name}")],
        );
    }
    let expected = format!(
        "Basic {}",
        STANDARD.encode(format!("x-access-token:{TOKEN}"))
    );
    let seen = f.server.seen.lock().unwrap();
    assert!(!seen.authorized.is_empty());
    assert!(seen.authorized.iter().all(|value| value == &expected));
    drop(seen);
    assert!(!outcome
        .env
        .iter()
        .any(|v| v.starts_with("GIT_AUTHOR_NAME=")));
    for body in [outcome.env.join("\n"), outcome.files["env"].clone()] {
        assert!(!body.contains(TOKEN));
    }
    assert_eq!(fs::read(first.join(".git/config")).unwrap(), before);
    let lookup = |_: &str| None;
    let read = secret(&f);
    let terminal = prepare_project(&f.root, "p", &read, &lookup)
        .unwrap()
        .unwrap();
    assert!(terminal
        .variables()
        .iter()
        .any(|(name, _)| name == "GIT_CONFIG_GLOBAL"));
    assert_eq!(terminal.masks().len(), 1);
}

#[test]
fn gh_runs_as_the_account_a_repository_pins_in_its_own_credential_helper() {
    use crate::organizations::gh_accounts::FAKE;
    let f = fixture();
    let gh = f.home.join("gh");
    fs::write(
        &gh,
        format!(
            r#"#!/bin/sh
set -eu
test "$1 $2 $3" = "auth token --user"
case "$4" in
 pinned) echo {TOKEN};;
 *) exit 1;;
esac
"#
        ),
    )
    .unwrap();
    fs::set_permissions(&gh, fs::Permissions::from_mode(0o700)).unwrap();
    FAKE.set(Some((gh, f.server.origin.clone())));
    let pin = |login: &str| {
        format!(
            "!f() {{ t=$(gh auth token --user '{login}') && [ -n \"$t\" ] || exit 1; GH_TOKEN=\"$t\" gh auth git-credential \"$@\"; }}; f"
        )
    };
    let folder = f.home.join("workspace");
    let origin = format!("{}/acme/app.git", f.server.origin);
    let own = child(&f, &folder, "repo-own", &origin);
    git(&own, &["config", "credential.helper", &pin("pinned")]);
    use_folder(&f, &folder);
    let lookup = |_: &str| None;
    let read = secret(&f);
    let value = |routing: &Routing, name: &str| {
        routing
            .variables()
            .iter()
            .find(|(n, _)| n == name)
            .and_then(|(_, v)| v.clone())
            .map(PathBuf::from)
    };
    let routing = prepare_project(&f.root, "p", &read, &lookup)
        .unwrap()
        .unwrap();
    let hosts =
        fs::read_to_string(value(&routing, "GH_CONFIG_DIR").unwrap().join("hosts.yml")).unwrap();
    assert!(
        hosts.starts_with("127.0.0.1:") && hosts.contains(TOKEN),
        "{hosts}"
    );
    assert!(routing
        .variables()
        .iter()
        .any(|(name, value)| name == "GH_TOKEN" && value.is_none()));
    let global = fs::read_to_string(value(&routing, "GIT_CONFIG_GLOBAL").unwrap()).unwrap();
    assert!(!global.contains("credential"), "{global}");
    assert_eq!(routing.masks().len(), 1);

    settings(&f, json!([]));
    let unbound = prepare_project(&f.root, "p", &read, &lookup)
        .unwrap()
        .unwrap();
    assert!(value(&unbound, "GH_CONFIG_DIR").is_some());
    assert!(value(&unbound, "GIT_CONFIG_GLOBAL").is_none());

    let other = child(&f, &folder, "repo-other", &origin);
    git(
        &other,
        &["config", "credential.helper", &pin("someone-else")],
    );
    assert!(prepare_project(&f.root, "p", &read, &lookup)
        .unwrap()
        .is_none());
    git(&other, &["config", "--unset", "credential.helper"]);
    git(&own, &["config", "credential.helper", "store"]);
    assert!(prepare_project(&f.root, "p", &read, &lookup)
        .unwrap()
        .is_none());
    FAKE.set(None);
}

#[test]
fn a_project_folder_refuses_child_remotes_outside_the_profile_before_any_request() {
    let f = fixture();
    let folder = f.home.join("workspace");
    let outside = child(
        &f,
        &folder,
        "repo-c",
        "https://elsewhere.example.invalid/acme/app.git",
    );
    use_folder(&f, &folder);
    let outcome = run_in(
        &f,
        &folder,
        &format!(
            "cd {} && git push origin HEAD:main > \"$OUT/push\" 2>&1; printf '%s' \"$?\" > \"$OUT/status\"",
            shell_quote(outside.to_str().unwrap())
        ),
    );
    assert_ne!(outcome.files["status"], "0");
    assert!(
        outcome.files["push"].contains("does not match the account service"),
        "{}",
        outcome.files["push"]
    );
    assert_eq!(f.server.seen.lock().unwrap().requests, 0);
}
