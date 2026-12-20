use super::{
    clone,
    project_git::{command, command_as, line, run_directory},
};
use crate::{profile::ProfileRoot, workspace::model};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::{Duration, Instant},
};
use url::Url;
use uuid::Uuid;
type Result<T> = std::result::Result<T, String>;
use crate::err;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    Rebase,
    Restack,
    Amend,
    Reset,
    Continue,
    Abort,
    Pull,
    Push,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Overview,
    Preview {
        operation: Operation,
        #[serde(default)]
        target: String,
        #[serde(default)]
        message: String,
        #[serde(default)]
        upstream: String,
    },
    Apply {
        token: Uuid,
    },
}
pub(super) struct Location {
    pub(super) source: PathBuf,
    pub(super) cwd: PathBuf,
    pub(super) org: String,
    project: String,
}
pub(super) fn location(root: &Path, thread: &str) -> Result<Location> {
    place(root, thread, false)
}
pub(super) fn run_location(root: &Path, thread: &str) -> Result<Location> {
    place(root, thread, true)
}
fn place(root: &Path, thread: &str, folder: bool) -> Result<Location> {
    let db = model::database(root)?;
    let (project,org,space):(String,String,String)=db.query_row("SELECT s.path,s.org,s.id FROM spaces s JOIN threads t ON t.space_id=s.id WHERE t.id=?1 AND t.archived=0 AND s.connected=1 AND s.kind='project'",[thread],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"Select an active project conversation.")?;
    let source = PathBuf::from(&project).canonicalize().map_err(err)?;
    let current = run_directory(&db, thread, Some(project))?.ok_or("No project folder.")?;
    let top = match line(Path::new(&current), &["rev-parse", "--show-toplevel"]) {
        Ok(top) => top,
        Err(_) if folder => current,
        Err(reason) => return Err(reason),
    };
    let cwd = PathBuf::from(top).canonicalize().map_err(err)?;
    Ok(Location {
        source,
        cwd,
        org,
        project: space,
    })
}
fn heads(cwd: &Path) -> Result<Vec<String>> {
    Ok(line(
        cwd,
        &["for-each-ref", "--format=%(refname:strip=2)", "refs/heads"],
    )?
    .lines()
    .map(str::to_owned)
    .collect())
}
fn rebasing(cwd: &Path) -> Result<bool> {
    let git = PathBuf::from(line(cwd, &["rev-parse", "--absolute-git-dir"])?);
    Ok(git.join("rebase-merge").is_dir() || git.join("rebase-apply").is_dir())
}
pub(super) fn origin(cwd: &Path) -> Result<Url> {
    clone::remote(&line(cwd, &["config", "--get", "remote.origin.url"])?).map(|(url, _)| url)
}
fn branch(cwd: &Path) -> Result<String> {
    line(cwd, &["branch", "--show-current"])
}
struct Plan {
    op: Operation,
    target: String,
    message: String,
    upstream: String,
    subject: Value,
    digest: Vec<u8>,
    at: Instant,
    token: Uuid,
}
#[derive(Default)]
pub struct Cards {
    plans: Mutex<HashMap<String, Plan>>,
}
impl Cards {
    pub fn shared() -> &'static Cards {
        static SHARED: std::sync::OnceLock<Cards> = std::sync::OnceLock::new();
        SHARED.get_or_init(Cards::default)
    }
}
fn oid(cwd: &Path, input: &str) -> Result<String> {
    line(cwd, &["rev-parse", "--verify", "--end-of-options", input])
}
fn preview(
    loc: &Location,
    thread: &str,
    op: Operation,
    target: String,
    message: String,
    mut upstream: String,
) -> Result<Plan> {
    let cwd = &loc.cwd;
    let head = oid(cwd, "HEAD")?;
    let current = branch(cwd)?;
    if message.len() > 4000 || message.contains('\0') {
        return Err("The commit message is too long or invalid.".into());
    }
    let ongoing = rebasing(cwd)?;
    if ongoing != matches!(op, Operation::Continue | Operation::Abort) {
        return Err(if ongoing {
            "Finish or abort the current rebase."
        } else {
            "No rebase is currently in progress."
        }
        .into());
    }
    let target_oid = match op {
        Operation::Rebase | Operation::Restack => {
            if target == current || !heads(cwd)?.contains(&target) {
                return Err("Select another local base branch.".into());
            }
            oid(cwd, &format!("refs/heads/{target}"))?
        }
        Operation::Reset => oid(cwd, &format!("refs/t2e/recovery/{thread}"))
            .map_err(|_| "No saved recovery point for this conversation.")?,
        _ => String::new(),
    };
    if op == Operation::Restack
        && (upstream.len() != 40
            || !upstream.bytes().all(|b| b.is_ascii_hexdigit())
            || oid(cwd, &format!("{upstream}^{{commit}}"))? != upstream)
    {
        return Err("The prior stack base commit is not available locally.".into());
    }
    if op == Operation::Push && upstream.is_empty() {
        if let Ok(seen) = oid(cwd, &format!("refs/remotes/origin/{current}")) {
            if line(cwd, &["merge-base", "--is-ancestor", &seen, &head]).is_err() {
                upstream = seen;
            }
        }
    }
    if op == Operation::Push
        && !upstream.is_empty()
        && (upstream.len() != 40 || !upstream.bytes().all(|c| c.is_ascii_hexdigit()))
    {
        return Err("Expected remote revision must be a full commit ID.".into());
    }
    let remote = if matches!(op, Operation::Pull | Operation::Push) {
        if current.is_empty() {
            return Err("Choose a branch before synchronizing.".into());
        }
        Some(origin(cwd)?.to_string())
    } else {
        None
    };
    let status = command(
        cwd,
        &["status", "--porcelain", "-z", "--untracked-files=no"],
        1024 * 1024,
    )?;
    if matches!(
        op,
        Operation::Rebase | Operation::Restack | Operation::Pull | Operation::Reset
    ) && !status.is_empty()
    {
        return Err(
            "Save your staged and working changes before changing the branch history.".into(),
        );
    }
    let subject = json!({"operation":op,"repository":cwd,"branch":current,"head":head,"target":target,"targetCommit":target_oid,"upstream":upstream,"message":message,"remote":remote,"organization":loc.org});
    let mut hash = Sha256::new();
    hash.update(subject.to_string());
    hash.update(status);
    hash.update(command(
        cwd,
        &["ls-files", "--stage", "-z"],
        16 * 1024 * 1024,
    )?);
    Ok(Plan {
        op,
        target,
        message,
        upstream,
        subject,
        digest: hash.finalize().to_vec(),
        at: Instant::now(),
        token: Uuid::new_v4(),
    })
}

pub struct RemoteTransfer<'a> {
    pub stage: &'a Path,
    pub url: Url,
    pub org: &'a str,
    pub source: &'a Path,
    pub push: bool,
    pub spec: String,
    pub lease: Option<String>,
}
fn remote_transfer(
    loc: &Location,
    plan: &Plan,
    send: impl FnOnce(RemoteTransfer) -> Result<()>,
) -> Result<Option<String>> {
    let stage = tempfile::tempdir().map_err(err)?;
    let cwd = stage.path();
    command(cwd, &["init", "--bare", "-q", "--template="], 8192)?;
    let head = plan.subject["head"]
        .as_str()
        .ok_or("Missing reviewed commit.")?;
    let branch = plan.subject["branch"]
        .as_str()
        .ok_or("Missing current branch.")?;
    let url = origin(&loc.cwd)?;
    let push = plan.op == Operation::Push;
    if push {
        let gitdir = PathBuf::from(line(&loc.cwd, &["rev-parse", "--absolute-git-dir"])?);
        command(
            cwd,
            &[
                "fetch",
                "--no-tags",
                "--",
                gitdir.to_str().ok_or("Unsupported Git path.")?,
                &format!("{head}:refs/heads/reviewed"),
            ],
            8192,
        )?;
    }
    let spec = if push {
        format!("refs/heads/reviewed:refs/heads/{branch}")
    } else {
        format!("refs/heads/{branch}:refs/heads/incoming")
    };
    send(RemoteTransfer {
        stage: cwd,
        url,
        org: &loc.org,
        source: &loc.source,
        push,
        spec,
        lease: (push && !plan.upstream.is_empty())
            .then(|| format!("--force-with-lease=refs/heads/{branch}:{}", plan.upstream)),
    })?;
    if push {
        return Ok(None);
    }
    let sha = oid(cwd, "refs/heads/incoming")?;
    command(
        &loc.cwd,
        &[
            "fetch",
            "--no-tags",
            "--",
            cwd.to_str().ok_or("Unsupported temp path.")?,
            "refs/heads/incoming",
        ],
        8192,
    )?;
    Ok(Some(sha))
}
fn send(root: &ProfileRoot, r: RemoteTransfer) -> Result<()> {
    use clone::TransferAuth;
    let cred = clone::transfer_auth(root, r.org, r.source, &r.url, |id| {
        super::vault::read_secret(&root.0, &super::vault::Keychain, id)
    })?;
    let mut cmd = crate::git_pool::command();
    cmd.env("HOME", r.stage)
        .env("GIT_ALLOW_PROTOCOL", "https")
        .args(["-c", "credential.helper="]);
    match cred {
        TransferAuth::Header(header) => {
            cmd.env("GIT_CONFIG_COUNT", "1")
                .env(
                    "GIT_CONFIG_KEY_0",
                    format!("http.{}/.extraHeader", r.url.origin().ascii_serialization()),
                )
                .env("GIT_CONFIG_VALUE_0", header.as_str());
        }
        TransferAuth::GitHubCli => {
            cmd.env("PATH","/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin")
               .env("GH_PROMPT_DISABLED","1")
               .env("GH_NO_UPDATE_NOTIFIER","1")
               .args(["-c",r#"credential.helper=!f() { test "$1" = get && gh auth git-credential get; }; f"#]);
            let config = std::env::var_os("GH_CONFIG_DIR")
                .map(PathBuf::from)
                .or_else(|| {
                    std::env::var_os("XDG_CONFIG_HOME").map(|p| PathBuf::from(p).join("gh"))
                })
                .or_else(|| std::env::var_os("HOME").map(|p| PathBuf::from(p).join(".config/gh")));
            if let Some(dir) = config {
                cmd.env("GH_CONFIG_DIR", dir);
            }
        }
        TransferAuth::Keychain => {
            cmd.args(["-c",r#"credential.helper=!f() { test "$1" = get && git credential-osxkeychain get; }; f"#]);
        }
        TransferAuth::Anonymous => {}
    }
    cmd.current_dir(r.stage).args([
        "-c",
        "http.followRedirects=false",
        "-c",
        "http.lowSpeedLimit=1",
        "-c",
        "http.lowSpeedTime=30",
    ]);
    if r.push {
        cmd.arg("push");
        if let Some(lease) = r.lease {
            cmd.arg(lease);
        }
    } else {
        cmd.args(["fetch", "--no-tags"]);
    }
    let _slot = crate::git_pool::acquire();
    let done = cmd
        .arg("--")
        .arg(r.url.as_str())
        .arg(r.spec)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(err)?;
    if done.success() {
        Ok(())
    } else {
        Err("Git synchronization failed. Check repository permissions and whether the remote branch has advanced.".into())
    }
}
impl Cards {
    pub fn handle(
        &self,
        root: &Path,
        thread: &str,
        action: Action,
        send: impl FnOnce(RemoteTransfer) -> Result<()>,
    ) -> Result<Value> {
        let loc = location(root, thread)?;
        let cwd = &loc.cwd;
        if let Action::Overview = action {
            return Ok(
                json!({"organization":loc.org,"project":loc.project,"head":oid(cwd,"HEAD")?,"branch":branch(cwd)?,"branches":heads(cwd)?,"rebasing":rebasing(cwd)?,"remote":origin(cwd).ok().map(|u|u.to_string())}),
            );
        }
        let mut plans = self.plans.lock().map_err(err)?;
        plans.retain(|_, p| p.at.elapsed() < Duration::from_secs(600));
        if let Action::Preview {
            operation,
            target,
            message,
            upstream,
        } = action
        {
            let plan = preview(&loc, thread, operation, target, message, upstream)?;
            let card = json!({"token":plan.token,"subject":plan.subject});
            plans.insert(thread.to_owned(), plan);
            return Ok(card);
        }
        let Action::Apply { token } = action else {
            return Err("Invalid Git action.".into());
        };
        if !plans.get(thread).is_some_and(|p| p.token == token) {
            return Err("Review this action again before applying it.".into());
        }
        let old = plans.remove(thread).ok_or("Git action expired.")?;
        drop(plans);
        let common = line(
            cwd,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )?;
        let lock = root.join(format!(
            "git-action-{}.lock",
            crate::sha256_hex(common.as_bytes())
        ));
        let file = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(lock)
            .map_err(err)?;
        rustix::fs::flock(&file, rustix::fs::FlockOperation::LockExclusive).map_err(err)?;
        let op = old.op;
        let plan = preview(&loc, thread, op, old.target, old.message, old.upstream)?;
        if plan.digest != old.digest {
            return Err("The repository changed after review. Preview the operation again.".into());
        }
        let target = plan.subject["targetCommit"].as_str().unwrap_or_default();
        let recovery = format!("refs/t2e/recovery/{thread}");
        if matches!(
            op,
            Operation::Amend | Operation::Rebase | Operation::Restack | Operation::Pull
        ) {
            command(
                cwd,
                &[
                    "update-ref",
                    &recovery,
                    plan.subject["head"]
                        .as_str()
                        .ok_or("Missing reviewed head.")?,
                ],
                8192,
            )?;
        }
        let bound = clone::bound_profile(&ProfileRoot(root.to_owned()), &loc.org, &loc.source)
            .ok()
            .flatten();
        let who = bound.as_ref().and_then(|b| b.identity());
        let command = |cwd: &Path, args: &[&str], limit| command_as(cwd, args, limit, who);
        let outcome = match op {
            Operation::Push | Operation::Pull => match remote_transfer(&loc, &plan, send)? {
                Some(sha) => command(cwd, &["rebase", &sha], 1024 * 1024),
                None => {
                    let sent = |key: &str| plan.subject[key].as_str().unwrap_or_default();
                    let seen = format!("refs/remotes/origin/{}", sent("branch"));
                    command(cwd, &["update-ref", &seen, sent("head")], 8192)
                }
            },
            Operation::Rebase => command(cwd, &["rebase", target], 1024 * 1024),
            Operation::Restack => command(
                cwd,
                &["rebase", "--onto", target, &plan.upstream],
                1024 * 1024,
            ),
            Operation::Amend => {
                let mut args = vec!["commit", "--amend"];
                if plan.message.is_empty() {
                    args.push("--no-edit");
                } else {
                    args.extend(["-m", &plan.message]);
                }
                command(cwd, &args, 1024 * 1024)
            }
            Operation::Reset => command(cwd, &["reset", "--keep", target], 1024 * 1024),
            Operation::Continue => command(cwd, &["rebase", "--continue"], 1024 * 1024),
            Operation::Abort => command(cwd, &["rebase", "--abort"], 1024 * 1024),
        };
        let conflict = outcome.is_err() && rebasing(cwd)?;
        if !conflict {
            outcome?;
        }
        Ok(json!({"operation":op,"head":oid(cwd,"HEAD")?,"conflict":conflict}))
    }
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct GitOverview {
    organization: String,
    project: String,
    head: String,
    branch: String,
    branches: Vec<String>,
    rebasing: bool,
    remote: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GitActionSubject {
    operation: Operation,
    repository: String,
    branch: String,
    head: String,
    target: String,
    target_commit: Option<String>,
    upstream: String,
    message: String,
    remote: Option<String>,
    organization: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct GitActionReview {
    token: Uuid,
    subject: GitActionSubject,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct GitActionResult {
    operation: Operation,
    head: String,
    conflict: bool,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub enum GitActionReply {
    Overview(GitOverview),
    Review(GitActionReview),
    Applied(GitActionResult),
}

#[tauri::command]
pub async fn project_git_action(
    root: tauri::State<'_, ProfileRoot>,
    thread: String,
    action: Action,
) -> Result<GitActionReply> {
    let root = root.0.clone();
    let value = tauri::async_runtime::spawn_blocking(move || run_card(&root, &thread, action))
        .await
        .map_err(err)??;
    serde_json::from_value(value).map_err(err)
}

pub(crate) fn run_card(root: &Path, thread: &str, action: Action) -> Result<Value> {
    Cards::shared().handle(root, thread, action, |r| {
        send(&ProfileRoot(root.to_owned()), r)
    })
}

const CHANGING: [&str; 8] = [
    "rebase", "restack", "amend", "reset", "continue", "abort", "pull", "push",
];

pub(crate) fn chat_step(root: &Path, thread: &str, name: &str, args: &Value) -> Result<Value> {
    if !CHANGING.contains(&name) {
        return Err("git operation is state, diff, rebase, restack, amend, reset, continue, abort, pull or push.".into());
    }
    let operation: Operation = serde_json::from_value(json!(name)).map_err(err)?;
    let cards = Cards::shared();
    let text = |key: &str| args[key].as_str().unwrap_or("").to_owned();
    let Some(token) = args["confirmToken"].as_str() else {
        let preview = cards.handle(
            root,
            thread,
            Action::Preview {
                operation,
                target: text("target"),
                message: text("message"),
                upstream: text("upstream"),
            },
            |_| Err("Preview does not transfer.".into()),
        )?;
        let details: String = serde_json::to_string_pretty(&preview["subject"])
            .map_err(err)?
            .chars()
            .take(1500)
            .collect();
        return Ok(json!({"approvalRequired": {
            "title": format!("Git · {name}"),
            "details": details,
            "operation": "update",
            "token": preview["token"],
        }}));
    };
    let token =
        Uuid::parse_str(token).map_err(|_| "Review this action again before applying it.")?;
    let before = super::renderer_git::chat_state(root, thread)?;
    let applied = cards.handle(root, thread, Action::Apply { token }, |r| {
        send(&ProfileRoot(root.to_owned()), r)
    })?;
    let after = super::renderer_git::chat_state(root, thread)?;
    let count = |v: &Value| v.as_i64().map(Value::from).unwrap_or(Value::Null);
    let card = json!({
        "op": name,
        "result": if applied["conflict"] == true { "conflict" } else { "done" },
        "before": before["head"],
        "head": applied["head"],
        "was": {"ahead": count(&before["ahead"]), "behind": count(&before["behind"]), "head": before["head"]},
        "state": {
            "branch": after["branch"].as_str().unwrap_or(""),
            "base": after["base"].as_str().or(after["mergeInto"].as_str()).unwrap_or(""),
            "ahead": count(&after["ahead"]),
            "behind": count(&after["behind"]),
            "head": after["head"],
            "undo": after["undo"],
            "inProgress": after["inProgress"],
            "conflicts": after["conflicts"],
        },
    });
    Ok(json!({
        "result": applied,
        "show": format!("```t2e-git\n{card}\n```"),
        "instruction": "Put the show block in your reply exactly as given.",
    }))
}

#[cfg(test)]
#[path = "git_push_tests.rs"]
mod tests;
