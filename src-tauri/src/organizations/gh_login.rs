use super::vault;
use crate::language::Language;
use crate::{process_guard::ChildGuard, profile::ProfileRoot};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    ffi::OsStr,
    io::Read,
    os::unix::{fs::PermissionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, Arc, Mutex, OnceLock},
    thread,
    time::{Duration, Instant},
};
use tauri::Emitter;
use zeroize::Zeroizing;

fn failure(language: Language) -> &'static str {
    language.text(
        "Try signing in again.",
        "GitHub 로그인에 실패했어요. 인증을 다시 시도해 주세요.",
    )
}

const TIMEOUT: Duration = Duration::from_secs(600);
fn open_failure(root: &Path) -> &'static str {
    let language = Language::read(root);
    language.text(
        "Check the connected Chrome profile to open the authentication page.",
        "인증 페이지를 열 수 없어요. 연결된 Chrome 프로필을 확인해 주세요.",
    )
}

#[derive(PartialEq)]
enum Phase {
    Starting,
    Waiting,
    Cancelled,
    Saving,
}
struct Session {
    language: Language,
    id: String,
    org: String,
    host: String,
    phase: Mutex<Phase>,
}
impl Session {
    fn url(&self) -> String {
        format!("https://{}/login/device", self.host)
    }
    fn check(&self) -> Result<(), String> {
        if *self.phase.lock().map_err(|_| failure(self.language))? == Phase::Cancelled {
            return Err("cancelled".into());
        }
        Ok(())
    }
}
fn sessions() -> &'static Mutex<HashMap<String, Arc<Session>>> {
    static TABLE: OnceLock<Mutex<HashMap<String, Arc<Session>>>> = OnceLock::new();
    TABLE.get_or_init(Mutex::default)
}
fn register(language: Language, org: &str, host: &str) -> Result<Arc<Session>, String> {
    let host = host.to_ascii_lowercase();
    if org.is_empty()
        || !host.contains('.')
        || host.len() > 253
        || !matches!(url::Host::parse(&host), Ok(url::Host::Domain(domain)) if domain == host)
        || host.split('.').any(|part| {
            part.is_empty()
                || part.len() > 63
                || part.starts_with('-')
                || part.ends_with('-')
                || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return Err(language
            .text(
                "Check the host name.",
                "GitHub 호스트 이름을 확인해 주세요.",
            )
            .into());
    }
    let mut table = sessions().lock().map_err(|_| failure(language))?;
    if table.values().any(|s| s.org == org) {
        return Err(language
            .text(
                "Someone is already signing in for this organization.",
                "이 조직에서 이미 GitHub 로그인 중이에요.",
            )
            .into());
    }
    let session = Arc::new(Session {
        language,
        id: uuid::Uuid::new_v4().to_string(),
        org: org.into(),
        host,
        phase: Mutex::new(Phase::Starting),
    });
    table.insert(session.id.clone(), session.clone());
    Ok(session)
}

pub(super) fn find_gh(language: Language, path: &OsStr) -> Result<PathBuf, String> {
    std::env::split_paths(path)
        .filter(|p| p.is_absolute())
        .map(|p| p.join("gh"))
        .find(|p| {
            p.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
        .ok_or_else(|| language.text("Install the GitHub CLI with brew install gh or add a PAT in Accounts & vault.","GitHub CLI가 필요해요. brew install gh로 설치하거나 계정·금고에서 PAT를 등록하세요.").to_owned())
}

fn paired_profile(root: &Path, org: &str) -> Result<Option<String>, String> {
    use t2e_chrome_host as chrome;
    let profiles = chrome::profiles(root, org, chrome::now()).map_err(|_| open_failure(root))?;
    Ok(profiles
        .iter()
        .find(|p| p["status"] == "paired")
        .and_then(|p| p["profileId"].as_str())
        .map(str::to_owned))
}

fn open_device(root: &Path, org: &str, url: &str) -> Result<(), String> {
    use t2e_chrome_host as chrome;
    if let Some(id) = paired_profile(root, org)?.as_deref() {
        return chrome::open_url(root, org, Some(id), url, Duration::from_secs(6))
            .map_err(|_| open_failure(root).into());
    }
    if Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .is_ok_and(|s| s.success())
    {
        Ok(())
    } else {
        Err(open_failure(root).into())
    }
}

#[tauri::command]
pub async fn gh_login_open(root: tauri::State<'_, ProfileRoot>, id: String) -> Result<(), String> {
    let language = Language::read(&root.0);
    let session = sessions()
        .lock()
        .map_err(|_| failure(language))?
        .get(&id)
        .cloned()
        .ok_or(failure(language))?;
    let root = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if *session.phase.lock().map_err(|_| failure(language))? != Phase::Waiting {
            return Err(failure(language).into());
        }
        open_device(&root, &session.org, &session.url())
    })
    .await
    .map_err(|_| failure(language))?
}

#[tauri::command(async)]
pub fn gh_login_cancel(root: tauri::State<'_, ProfileRoot>, id: String) -> Result<(), String> {
    cancel(Language::read(&root.0), id)
}

fn cancel(language: Language, id: String) -> Result<(), String> {
    if let Some(session) = sessions().lock().map_err(|_| failure(language))?.get(&id) {
        let mut phase = session
            .phase
            .lock()
            .map_err(|_| failure(session.language))?;
        if *phase != Phase::Saving {
            *phase = Phase::Cancelled;
        }
    }
    Ok(())
}

pub fn shutdown() {
    if let Ok(table) = sessions().lock() {
        for session in table.values() {
            if let Ok(mut phase) = session.phase.lock() {
                if *phase != Phase::Saving {
                    *phase = Phase::Cancelled;
                }
            }
        }
    }
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline && sessions().lock().is_ok_and(|table| !table.is_empty()) {
        thread::sleep(Duration::from_millis(25));
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize)]
pub struct LoginStarted {
    id: String,
    state: &'static str,
}

fn known_organization(root: &ProfileRoot, organization_id: &str) -> Result<(), String> {
    let known = match root
        .read("organizations")
        .map_err(|_| failure(Language::read(&root.0)))?
    {
        Some(dir) => dir["organizations"]
            .as_array()
            .is_some_and(|orgs| orgs.iter().any(|row| row["id"] == organization_id)),
        None => organization_id == "personal",
    };
    if known {
        return Ok(());
    }
    Err(crate::language::Language::read(&root.0)
        .text("Check the organization.", "조직을 확인해 주세요.")
        .into())
}

#[tauri::command(async)]
pub fn gh_login_start(
    window: tauri::WebviewWindow,
    root: tauri::State<'_, ProfileRoot>,
    organization_id: String,
    host: String,
) -> Result<LoginStarted, String> {
    let language = Language::read(&root.0);
    known_organization(&root, &organization_id)?;
    let path = std::env::var_os("PATH").unwrap_or_default();
    let program = find_gh(language, &path)
        .or_else(|_| find_gh(language, OsStr::new("/opt/homebrew/bin:/usr/local/bin")))?;
    let session = register(language, &organization_id, &host)?;
    let result = LoginStarted {
        id: session.id.clone(),
        state: "starting",
    };
    let root = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        execute(
            &session,
            &root,
            &program,
            &vault::Keychain,
            |event| {
                let _ = window.emit_to(window.label(), "t2e:gh-login", event);
            },
            |org, url| {
                let (root, org, url) = (root.clone(), org.to_owned(), url.to_owned());
                let window = window.clone();
                let login = Arc::clone(&session);
                thread::spawn(move || {
                    if login.check().is_ok() && open_device(&root, &org, &url).is_err() {
                        let _ = window.emit_to(
                            window.label(),
                            "t2e:gh-login",
                            json!({
                                "id":login.id,"state":"open_failed"
                            }),
                        );
                    }
                });
            },
        );
    });
    Ok(result)
}

fn device_code(text: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let (_, tail) = line.split_once("one-time code:")?;
        let code = tail.split_whitespace().next()?;
        let code = code
            .strip_prefix("\x1b[1m")
            .unwrap_or(code)
            .trim_end_matches("\x1b[0m");
        let clean = code.replace('-', "");
        (clean.len() == 8
            && (code.len() == 8 || (code.len() == 9 && code.as_bytes()[4] == b'-'))
            && clean
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()))
        .then(|| code.to_owned())
    })
}

struct Cli<'a> {
    session: &'a Session,
    program: &'a Path,
    dir: &'a Path,
    deadline: Instant,
    now: fn() -> Instant,
}
impl Cli<'_> {
    fn login(&self, mut waiting: impl FnMut(&str, &str)) -> Result<(), String> {
        let url = self.session.url();
        let mut code = None;
        let mut found_url = false;
        let args = [
            "auth",
            "login",
            "--hostname",
            &self.session.host,
            "--git-protocol",
            "https",
            "--web",
            "--insecure-storage",
            "--scopes",
            "user:email",
        ];
        self.run(&args, |text| {
            if code.is_none() {
                code = device_code(text);
            }
            found_url |= text.split_whitespace().any(|part| part == url);
            if let Some(code) = code.as_ref().filter(|_| found_url) {
                let mut phase = self
                    .session
                    .phase
                    .lock()
                    .map_err(|_| failure(self.session.language))?;
                if *phase == Phase::Starting {
                    *phase = Phase::Waiting;
                    drop(phase);
                    waiting(&url, code);
                }
            }
            Ok(())
        })?;
        Ok(())
    }

    fn run(
        &self,
        args: &[&str],
        mut progress: impl FnMut(&str) -> Result<(), String>,
    ) -> Result<Zeroizing<Vec<u8>>, String> {
        self.session.check()?;
        let language = self.session.language;
        let path = std::env::join_paths([
            self.program.parent().ok_or(failure(language))?,
            Path::new("/usr/bin"),
            Path::new("/bin"),
        ])
        .map_err(|_| failure(language))?;
        let login = args.starts_with(&["auth", "login"]);
        let mut cmd = Command::new(self.program);
        cmd.env_clear()
            .current_dir(self.dir)
            .process_group(0)
            .env("PATH", path)
            .env("HOME", self.dir)
            .env("GH_CONFIG_DIR", self.dir)
            .env("XDG_CONFIG_HOME", self.dir)
            .env("GH_BROWSER", "/usr/bin/true")
            .env("GH_PROMPT_DISABLED", "1")
            .env("GH_NO_UPDATE_NOTIFIER", "1")
            .env("GH_NO_EXTENSION_UPDATE_NOTIFIER", "1")
            .env("NO_COLOR", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(if login { Stdio::piped() } else { Stdio::null() })
            .args(args);
        let deadline = if login {
            self.deadline
        } else {
            self.deadline
                .min(Instant::now() + crate::git_pool::QUERY_LIMIT)
        };
        let _slot = crate::git_pool::acquire_until(deadline)?;
        let mut child = ChildGuard::new(cmd.spawn().map_err(|_| failure(language))?);
        let (tx, rx) = mpsc::sync_channel(16);
        let pipe = |mut reader: Box<dyn Read + Send>, index: usize| {
            let sender = tx.clone();
            thread::spawn(move || loop {
                let mut buf = Zeroizing::new(vec![0; 4096]);
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => buf.truncate(n),
                    Err(_) => {
                        let _ = sender.send(Err(failure(language)));
                        break;
                    }
                }
                if sender.send(Ok((index, buf))).is_err() {
                    break;
                }
            });
        };
        pipe(Box::new(child.stdout.take().ok_or(failure(language))?), 0);
        if let Some(err) = child.stderr.take() {
            pipe(Box::new(err), 1);
        }
        drop(tx);
        let mut output = [Zeroizing::new(Vec::new()), Zeroizing::new(Vec::new())];
        loop {
            self.session.check()?;
            if (self.now)() > deadline {
                return Err(language
                    .text("The sign-in timed out.", "GitHub 로그인 시간이 만료됐어요.")
                    .into());
            }
            match rx.recv_timeout(Duration::from_millis(40)) {
                Ok(chunk) => {
                    let (index, data) = chunk?;
                    let buf = &mut output[index];
                    if buf.len() + data.len() > 1024 * 1024 {
                        return Err(failure(language).into());
                    }
                    buf.extend_from_slice(&data);
                    if login {
                        progress(&String::from_utf8_lossy(buf))?;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    if let Some(status) = child.try_wait().map_err(|_| failure(language))? {
                        child.disarm();
                        if !status.success() {
                            return Err(failure(language).into());
                        }
                        let [out, _] = output;
                        return Ok(out);
                    }
                    thread::sleep(Duration::from_millis(20));
                }
            }
        }
    }
}

fn execute(
    session: &Session,
    root: &Path,
    program: &Path,
    key: &impl vault::WrappingKey,
    mut emit: impl FnMut(Value),
    mut open: impl FnMut(&str, &str),
) {
    emit(json!({"id":session.id,"state":"starting"}));
    let language = session.language;
    let result = (|| -> Result<Value, String> {
        let tmp = tempfile::Builder::new()
            .prefix("t2e-gh-")
            .permissions(std::fs::Permissions::from_mode(0o700))
            .tempdir()
            .map_err(|_| failure(language))?;
        let host = &session.host;
        let cli = Cli {
            session,
            program,
            dir: tmp.path(),
            deadline: Instant::now() + TIMEOUT,
            now: Instant::now,
        };
        cli.login(|url, code| {
            emit(json!({
                "id": session.id,
                "state": "waiting_browser",
                "url": url,
                "code": code
            }));
            open(&session.org, url);
        })?;
        let api = |endpoint: &str| -> Result<Value, String> {
            let bytes = cli.run(&["api", endpoint, "--hostname", host], |_| Ok(()))?;
            serde_json::from_slice(&bytes).map_err(|_| failure(language).into())
        };
        let user = api("user")?;
        let emails = api("user/emails")?;
        let login = user["login"]
            .as_str()
            .filter(|s| {
                !s.is_empty()
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
            })
            .ok_or(failure(language))?;
        let name = user["name"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.contains(['<', '>', '\r', '\n', '\0']))
            .unwrap_or(login);
        let email = emails
            .as_array()
            .and_then(|items| {
                items
                    .iter()
                    .find(|e| e["primary"] == true && e["verified"] == true)
            })
            .and_then(|e| e["email"].as_str())
            .filter(|e| {
                e.split_once('@').is_some_and(|(local, domain)| {
                    !local.is_empty() && !domain.is_empty() && !domain.contains('@')
                }) && !e.contains(['<', '>', '\0'])
                    && !e.contains(char::is_whitespace)
            })
            .ok_or(language.text(
                "Verify your primary email and try again.",
                "GitHub에서 기본 이메일을 인증한 뒤 다시 시도해 주세요.",
            ))?;
        let bytes = cli.run(&["auth", "token", "--hostname", host], |_| Ok(()))?;
        let token = bytes.trim_ascii();
        if token.is_empty() || !token.iter().all(u8::is_ascii_graphic) {
            return Err(failure(language).into());
        }
        let secret = std::str::from_utf8(token).map_err(|_| failure(language))?;
        if [login, name, email]
            .iter()
            .any(|field| field.contains(secret))
        {
            return Err(failure(language).into());
        }
        tmp.close().map_err(|_| failure(language))?;
        {
            let mut phase = session
                .phase
                .lock()
                .map_err(|_| failure(session.language))?;
            if *phase == Phase::Cancelled {
                return Err(failure(language).into());
            }
            *phase = Phase::Saving;
        }
        let account = uuid::Uuid::new_v4().to_string();
        vault::write_secret(root, key, &account, token)?;
        Ok(json!({
            "id": session.id,
            "state": "succeeded",
            "accountId": account,
            "service": format!("https://{host}"),
            "host": host,
            "handle": format!("@{login}"),
            "name": name,
            "email": email
        }))
    })();
    if let Ok(mut table) = sessions().lock() {
        table.remove(&session.id);
    }
    let event = match result {
        Ok(value) => value,
        Err(_) if session.check().is_err() => json!({"id":session.id,"state":"cancelled"}),
        Err(message) => json!({"id":session.id,"state":"failed","message":message}),
    };
    emit(event);
}

#[cfg(test)]
#[path = "gh_login_tests.rs"]
mod tests;

#[test]
fn remaining_copy_login_rejects_an_invalid_host_in_the_display_language() {
    for (lang, expected) in [
        (Language::English, "Check the host name."),
        (Language::Korean, "GitHub 호스트 이름을 확인해 주세요."),
    ] {
        assert_eq!(register(lang, "test", "bad").err().unwrap(), expected);
    }
}
