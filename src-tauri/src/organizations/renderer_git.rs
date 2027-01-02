use super::{
    code_folder, pages,
    project_git::{command, line},
};
use crate::{
    language::Language, profile::ProfileRoot, storage::project_host::project_folder,
    workspace::model::database,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    process::Command,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::State;
use url::Url;

struct Place {
    dir: PathBuf,
    folders: Vec<PathBuf>,
}
fn place(
    root: &ProfileRoot,
    session: Option<&str>,
    project: Option<&str>,
    language: Language,
) -> Result<Place, String> {
    let Some(id) = session else {
        let project =
            project.ok_or(language.text("Choose a project.", "프로젝트를 선택해 주세요."))?;
        let dir = project_folder(&root.0, project)?;
        return Ok(Place {
            folders: vec![dir.clone()],
            dir,
        });
    };
    let db = database(&root.0)?;
    let (pid, kind, path): (String, String, Option<String>) = db
        .query_row(
            "SELECT s.id,s.kind,s.path FROM spaces s JOIN threads t ON s.id=t.space_id WHERE t.id=? AND s.connected=1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|_| language.text("This chat can't be found.", "대화를 찾을 수 없어요."))?;
    if project.is_some_and(|p| p != pid) {
        return Err(language
            .text(
                "This chat's project has changed.",
                "대화의 프로젝트가 변경됐어요.",
            )
            .into());
    }
    let dir: PathBuf = if kind == "project" {
        super::project_git::view_directory(&db, id, path)?
            .map(Into::into)
            .ok_or(language.text("The project folder is missing.", "프로젝트 폴더가 없어요."))?
    } else {
        root.0.join("agent-home").join(id)
    };
    let mut folders = vec![dir.clone()];
    for folder in crate::storage::renderer_files::thread_folders(&root.0, id)? {
        if !folders.contains(&folder) {
            folders.push(folder);
        }
    }
    Ok(Place { dir, folders })
}
fn is_git(dir: &Path) -> bool {
    dir.is_dir() && line(dir, &["rev-parse", "--is-inside-work-tree"]).is_ok()
}
fn names(raw: &[u8], language: Language) -> Result<Vec<&str>, String> {
    raw.split(|b| *b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| {
            std::str::from_utf8(s).map_err(|_| {
                language
                    .text(
                        "Only UTF-8 file names are supported.",
                        "UTF-8 파일 이름만 지원합니다.",
                    )
                    .into()
            })
        })
        .collect()
}
fn commit(dir: &Path, name: &str) -> Option<String> {
    line(
        dir,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{name}^{{commit}}"),
        ],
    )
    .ok()
}
fn comparison(
    dir: &Path,
    wanted: Option<&str>,
    language: Language,
) -> Result<(Option<String>, Option<String>), String> {
    let head = commit(dir, "HEAD");
    let branch = if let Some(name) = wanted.filter(|b| !b.is_empty()) {
        if name.starts_with('-') || name.len() > 255 || name.chars().any(|c| c.is_control()) {
            return Err(language
                .text("Check the base branch.", "기준 브랜치를 확인해 주세요.")
                .into());
        }
        [format!("origin/{name}"), name.into()]
            .into_iter()
            .find(|n| commit(dir, n).is_some())
            .ok_or(language.text("The base branch doesn't exist.", "기준 브랜치가 없어요."))?
            .into()
    } else {
        line(
            dir,
            &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
        )
        .ok()
        .or_else(|| {
            [
                "origin/develop",
                "origin/main",
                "origin/master",
                "develop",
                "main",
                "master",
            ]
            .into_iter()
            .find(|n| commit(dir, n).is_some())
            .map(str::to_owned)
        })
    };
    let from = branch
        .as_ref()
        .and_then(|n| commit(dir, n))
        .and_then(|sha| line(dir, &["merge-base", &sha, "HEAD"]).ok())
        .or(head);
    Ok((branch, from))
}
const LIMIT: usize = 4 * 1024 * 1024;
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize)]
pub struct ProjectDiff {
    git: bool,
    status: String,
    diff: String,
}

#[tauri::command(async)]
pub fn project_diff(root: State<ProfileRoot>, project_id: String) -> Result<ProjectDiff, String> {
    diff_for(&root, &project_id)
}

pub(crate) fn diff_for(root: &ProfileRoot, project_id: &str) -> Result<ProjectDiff, String> {
    let language = Language::read(&root.0);
    let dir = project_folder(&root.0, project_id)?;
    if !dir.is_dir() {
        return Err(language
            .text(
                "The project folder can't be opened.",
                "프로젝트 폴더를 열 수 없어요.",
            )
            .into());
    }
    if line(&dir, &["rev-parse", "--is-inside-work-tree"]).is_err() {
        return Ok(ProjectDiff {
            git: false,
            status: language
                .text("Not a Git repository.", "Git 저장소가 아닙니다.")
                .into(),
            diff: String::new(),
        });
    }
    let status = command(&dir, &["status", "--short", "--", "."], LIMIT)?;
    let mut args = vec!["diff", "--no-ext-diff", "--no-textconv", "--relative"];
    if commit(&dir, "HEAD").is_some() {
        args.push("HEAD");
    }
    args.extend(["--", "."]);
    let diff = command(&dir, &args, LIMIT)?;
    Ok(ProjectDiff {
        git: true,
        status: String::from_utf8_lossy(&status).into_owned(),
        diff: String::from_utf8_lossy(&diff).into_owned(),
    })
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct CodeListing {
    files: Vec<String>,
    git: bool,
    truncated: bool,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct ChangedFile {
    path: String,
    added: Option<u64>,
    deleted: Option<u64>,
    status: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct GitChanges {
    base: Option<String>,
    from: Option<String>,
    files: Vec<ChangedFile>,
    git: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    first: Option<FileDiff>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct TextPreview {
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    truncated: Option<bool>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct SkippedPreview {
    skipped: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(untagged)]
pub enum FilePreview {
    Text(TextPreview),
    Skipped(SkippedPreview),
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct FileView {
    path: String,
    location: String,
    after: FilePreview,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct FileDiff {
    path: String,
    location: String,
    before: FilePreview,
    after: FilePreview,
    from: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct PageLink {
    url: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(untagged)]
pub enum CodeViewReply {
    Listing(CodeListing),
    Changes(GitChanges),
    File(FileView),
    Diff(FileDiff),
    Page(PageLink),
    Revealed,
}

#[tauri::command(async)]
pub fn code_view(
    root: State<ProfileRoot>,
    session_id: Option<String>,
    project_id: Option<String>,
    what: String,
    input: Option<Value>,
) -> Result<CodeViewReply, String> {
    let input = input.unwrap_or(Value::Null);
    if what == "reveal" || what == "open" {
        show(
            &root,
            session_id.as_deref(),
            project_id.as_deref(),
            &input,
            what == "open",
        )?;
        return Ok(CodeViewReply::Revealed);
    }
    if what == "page" {
        let (token, path) = page_for(&root, session_id.as_deref(), project_id.as_deref(), &input)?;
        return Ok(CodeViewReply::Page(PageLink {
            url: pages::address(&token, &path),
        }));
    }
    let reply = view_for(
        &root,
        session_id.as_deref(),
        project_id.as_deref(),
        &what,
        &input,
    )?;
    serde_json::from_value(reply).map_err(crate::err)
}
pub(crate) fn is_page(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm"))
}
fn show(
    root: &ProfileRoot,
    session: Option<&str>,
    project: Option<&str>,
    input: &Value,
    in_browser: bool,
) -> Result<Value, String> {
    let language = Language::read(&root.0);
    let path = input["path"]
        .as_str()
        .ok_or(language.text("Choose a file.", "파일을 선택해 주세요."))?;
    if in_browser && !is_page(Path::new(path)) {
        return Err(language
            .text(
                "Only HTML files open in the browser.",
                "HTML 파일만 브라우저에서 열 수 있어요.",
            )
            .into());
    }
    if cfg!(test) || crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err(language
            .text(
                "An isolated profile doesn't open Finder.",
                "격리된 프로필에서는 Finder를 열지 않아요.",
            )
            .into());
    }
    let folders = place(root, session, project, language)?.folders;
    let location = code_folder::locate(path, &folders, language)?;
    if !location.is_file() {
        return Err(language
            .text("The file was deleted.", "파일이 지워졌어요.")
            .into());
    }
    let mut open = Command::new("/usr/bin/open");
    if !in_browser {
        open.arg("-R");
    }
    let shown = open
        .arg(&location)
        .status()
        .map_err(|e| e.to_string())?
        .success();
    if !shown {
        return Err(if in_browser {
            language.text(
                "Couldn't open in the browser.",
                "브라우저에서 열지 못했어요.",
            )
        } else {
            language.text("Couldn't open in Finder.", "Finder에서 열지 못했어요.")
        }
        .into());
    }
    Ok(Value::Null)
}
pub(crate) fn page_for(
    root: &ProfileRoot,
    session: Option<&str>,
    project: Option<&str>,
    input: &Value,
) -> Result<(String, String), String> {
    let language = Language::read(&root.0);
    let choose = language.text("Choose a file.", "파일을 선택해 주세요.");
    let path = input["path"].as_str().ok_or(choose)?;
    if !is_page(Path::new(path)) {
        return Err(language
            .text(
                "Only HTML files can be shown as a page.",
                "HTML 파일만 화면으로 볼 수 있어요.",
            )
            .into());
    }
    let folders = place(root, session, project, language)?.folders;
    let file = code_folder::locate(path, &folders, language)?;
    if !file.is_file() {
        return Err(language
            .text("The file was deleted.", "파일이 지워졌어요.")
            .into());
    }
    let home = file.parent().ok_or(choose)?;
    let base = folders
        .iter()
        .map(PathBuf::as_path)
        .find(|folder| file.starts_with(folder))
        .unwrap_or(home);
    let inside = file.strip_prefix(base).map_err(crate::err)?;
    Ok((pages::SITES.open(base, home), pages::path_of(inside)))
}
pub(crate) fn remote_view_for(
    root: &ProfileRoot,
    session: Option<&str>,
    project: Option<&str>,
    what: &str,
    input: &Value,
) -> Result<Value, String> {
    if what == "page" {
        let (token, path) = page_for(root, session, project, input)?;
        return Ok(json!({"url": format!("/api/page/{token}/{path}")}));
    }
    view_for(root, session, project, what, input)
}
pub(crate) fn view_for(
    root: &ProfileRoot,
    session: Option<&str>,
    project: Option<&str>,
    what: &str,
    input: &Value,
) -> Result<Value, String> {
    let language = Language::read(&root.0);
    let Place { dir, folders } = place(root, session, project, language)?;
    let git = is_git(&dir);
    if what == "files" {
        if !git {
            let (files, truncated) = code_folder::listing(&dir, code_folder::MAX_FILES);
            return Ok(json!({"files":files,"git":false,"truncated":truncated}));
        }
        return Ok(
            json!({"files":names(&command(&dir,&["ls-files","-z","--cached","--others","--exclude-standard","--","."],LIMIT)?, language)?,"git":true,"truncated":false}),
        );
    }
    if what == "file" {
        let path = input["path"]
            .as_str()
            .ok_or(language.text("Choose a file.", "파일을 선택해 주세요."))?;
        let diff = input["diff"].as_bool() != Some(false);
        return file_for(&dir, &folders, git, path, diff, language, || {
            Ok(match known_commit(&dir, input["from"].as_str()) {
                Some(sha) => Some(sha),
                None => comparison(&dir, input["base"].as_str(), language)?.1,
            })
        });
    }
    if what != "changes" {
        return Err(language
            .text(
                "This code view isn't supported.",
                "지원하지 않는 코드 조회입니다.",
            )
            .into());
    }
    if !git {
        return Ok(json!({"base":null,"from":null,"files":[],"git":false}));
    }
    let (base, from) = comparison(&dir, input["base"].as_str(), language)?;
    let mut files = BTreeMap::new();
    let mut diff = vec![
        "diff",
        "--relative",
        "--no-textconv",
        "--no-ext-diff",
        "--no-renames",
        "--numstat",
        "-z",
    ];
    if let Some(sha) = from.as_deref() {
        diff.push(sha);
    } else {
        diff.push("--cached");
    }
    diff.extend(["--", "."]);
    let started = Instant::now();
    let (changed, untracked) = std::thread::scope(|scope| {
        let untracked = scope.spawn(|| {
            command(
                &dir,
                &[
                    "ls-files",
                    "-z",
                    "--others",
                    "--exclude-standard",
                    "--",
                    ".",
                ],
                LIMIT,
            )
        });
        let changed = command(&dir, &diff, LIMIT);
        (changed, untracked.join())
    });
    let (changed, untracked) = (
        changed?,
        untracked.map_err(|_| {
            language.text(
                "Couldn't read the list of Git changes.",
                "Git 변경 목록을 읽지 못했어요.",
            )
        })??,
    );
    if started.elapsed() > SLOW_DIFF {
        let stale = dir.clone();
        std::thread::spawn(move || refresh_index(&stale));
    }
    for entry in names(&changed, language)? {
        let mut parts = entry.splitn(3, '\t');
        let add = parts.next().and_then(|n| n.parse::<u64>().ok());
        let del = parts.next().and_then(|n| n.parse::<u64>().ok());
        let path = parts.next().ok_or(language.text(
            "The list of Git changes has an unexpected format.",
            "Git 변경 목록 형식 오류",
        ))?;
        files.insert(path.to_string(),json!({"path":path,"added":add,"deleted":del,"status":if dir.join(path).symlink_metadata().is_ok(){"modified"}else{"deleted"}}));
    }
    for path in names(&untracked, language)? {
        files.insert(
            path.into(),
            json!({"path":path,"added":null,"deleted":0,"status":"untracked"}),
        );
    }
    let files: Vec<Value> = files.into_values().collect();
    let first = (input["first"].as_bool() == Some(true))
        .then(|| files.first().and_then(|file| file["path"].as_str()))
        .flatten()
        .and_then(|path| {
            file_for(&dir, &folders, true, path, true, language, || {
                Ok(from.clone())
            })
            .ok()
        });
    let mut reply = json!({"base":base,"from":from,"files":files,"git":true});
    if let Some(first) = first {
        reply["first"] = first;
    }
    Ok(reply)
}

const SLOW_DIFF: Duration = Duration::from_millis(150);

fn refresh_index(dir: &Path) {
    let _ = command(
        dir,
        &["status", "--porcelain", "-z", "--untracked-files=no"],
        LIMIT,
    );
}

fn known_commit(dir: &Path, sha: Option<&str>) -> Option<String> {
    let sha = sha?;
    let is_hash = matches!(sha.len(), 40 | 64) && sha.bytes().all(|b| b.is_ascii_hexdigit());
    if !is_hash {
        return None;
    }
    commit(dir, sha)
}

fn file_for(
    dir: &Path,
    folders: &[PathBuf],
    git: bool,
    path: &str,
    diff: bool,
    language: Language,
    from: impl FnOnce() -> Result<Option<String>, String>,
) -> Result<Value, String> {
    let location = code_folder::locate(path, folders, language)?;
    let inside = !Path::new(path).is_absolute() && location == dir.join(path);
    let after = match code_folder::read(&location, language)? {
        Some(after) => after,
        None if git && inside => json!({"text":""}),
        None => {
            return Err(language
                .text("The file was deleted.", "파일이 지워졌어요.")
                .into())
        }
    };
    let location = location.canonicalize().unwrap_or(location);
    if !diff {
        return Ok(json!({"path":path,"location":location,"after":after}));
    }
    if !(git && inside) {
        return Ok(
            json!({"path":path,"location":location,"from":null,"before":{"text":""},"after":after}),
        );
    }
    let from = from()?;
    let mut before = json!({"text":""});
    if let Some(sha) = from.as_ref() {
        let prefix = line(dir, &["rev-parse", "--show-prefix"])?;
        let object = format!("{sha}:{prefix}{path}");
        if let Ok(size) = line(dir, &["cat-file", "-s", &object]) {
            before = if size.parse::<usize>().map_or(true, |n| n > 262144) {
                json!({"skipped":"too-large"})
            } else {
                let raw = command(dir, &["cat-file", "blob", &object], 262144)?;
                match std::str::from_utf8(&raw) {
                    Ok(s) if !s.contains('\0') => json!({"text":s}),
                    _ => json!({"skipped":"binary"}),
                }
            };
        }
    }
    Ok(json!({"path":path,"location":location,"from":from,"before":before,"after":after}))
}

fn parse_pr(raw: &[u8]) -> Option<Value> {
    let list: Value = serde_json::from_slice(raw).ok()?;
    let entry = list.as_array()?.first()?;
    let number = entry["number"].as_u64()?;
    let url = entry["url"].as_str()?;
    let parsed = Url::parse(url).ok()?;
    if parsed.scheme() != "https"
        || !parsed
            .host_str()
            .is_some_and(|h| h.eq_ignore_ascii_case("github.com"))
    {
        return None;
    }
    let state = match entry["state"].as_str()? {
        "OPEN" => "OPEN",
        "MERGED" => "MERGED",
        "CLOSED" => "CLOSED",
        _ => return None,
    };
    let base = entry["baseRefName"].as_str().filter(|s| !s.is_empty())?;
    let draft = entry["isDraft"].as_bool()?;
    Some(json!({
        "number": number,
        "url": url,
        "state": state,
        "base": base,
        "draft": draft
    }))
}

fn github_repo(origin: &Url) -> Option<String> {
    if !origin
        .host_str()
        .is_some_and(|h| h.eq_ignore_ascii_case("github.com"))
    {
        return None;
    }
    let trimmed = origin.path().trim_start_matches('/').trim_end_matches('/');
    let trimmed = trimmed.strip_suffix(".git").unwrap_or(trimmed);
    let mut parts = trimmed.split('/').filter(|s| !s.is_empty());
    let owner = parts.next()?;
    let repo = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let safe = |s: &str| {
        !s.is_empty()
            && s != "."
            && s != ".."
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    };
    if !safe(owner) || !safe(repo) {
        return None;
    }
    Some(format!("{owner}/{repo}"))
}

fn query_pr(
    root: &ProfileRoot,
    cwd: &Path,
    org: &str,
    branch: &str,
    source: &Path,
) -> Option<Value> {
    let origin = super::git_actions::origin(source).ok()?;
    let repo = github_repo(&origin)?;
    let gh = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"]
        .into_iter()
        .map(Path::new)
        .find(|p| p.is_file())?;
    let secret = super::clone::bound_key(root, org, source, &origin, |id| {
        super::vault::read_secret(&root.0, &super::vault::Keychain, id)
    })
    .ok()
    .flatten()?;
    let token = std::str::from_utf8(&secret).ok()?.trim();
    if token.is_empty() {
        return None;
    }
    let home = tempfile::tempdir().ok()?;
    let mut cmd = Command::new(gh);
    cmd.env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", home.path())
        .env("GH_CONFIG_DIR", home.path())
        .env("GH_TOKEN", token)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GH_NO_EXTENSION_UPDATE_NOTIFIER", "1")
        .args([
            "pr",
            "list",
            "--repo",
            &repo,
            "--head",
            branch,
            "--state",
            "all",
            "--limit",
            "1",
            "--json",
            "number,url,state,baseRefName,isDraft",
        ])
        .current_dir(cwd);
    parse_pr(crate::git_pool::query(&mut cmd).ok()?.as_bytes())
}

fn lookup_pr_live(
    root: &ProfileRoot,
    cwd: &Path,
    org: &str,
    branch: &str,
    source: &Path,
) -> Option<Value> {
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() || crate::dev::isolated() {
        return None;
    }
    type PrCache = Mutex<HashMap<(PathBuf, String), (Instant, Option<Value>)>>;
    static CACHE: OnceLock<PrCache> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let key = (cwd.to_path_buf(), branch.to_owned());
    let ttl = Duration::from_secs(60);
    if let Ok(guard) = cache.lock() {
        if let Some((at, value)) = guard.get(&key) {
            if at.elapsed() < ttl {
                return value.clone();
            }
        }
    }
    let result = query_pr(root, cwd, org, branch, source);
    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, (Instant::now(), result.clone()));
    }
    result
}

fn session_status_with(
    root: &ProfileRoot,
    id: &str,
    want_pr: bool,
    lookup: impl FnOnce(&Path, &str, &str, &Path) -> Option<Value>,
) -> Result<Value, String> {
    let loc = super::git_actions::location(&root.0, id)?;
    let dir = &loc.cwd;
    let language = Language::read(&root.0);
    let branch = line(dir, &["branch", "--show-current"])?;
    let (base, _) = comparison(dir, None, language)?;
    let distance = base.as_ref().and_then(|b| {
        line(
            dir,
            &[
                "rev-list",
                "--count",
                "--left-right",
                &format!("HEAD...{b}"),
            ],
        )
        .ok()
    });
    let mut counts = distance
        .as_deref()
        .unwrap_or("")
        .split_whitespace()
        .filter_map(|n| n.parse::<u64>().ok());
    let changed = line(
        dir,
        &[
            "-c",
            "core.quotepath=true",
            "status",
            "--porcelain",
            "--untracked-files=normal",
        ],
    )?
    .lines()
    .count();
    let dot = PathBuf::from(line(dir, &["rev-parse", "--absolute-git-dir"])?);
    let progress = if dot.join("rebase-merge").exists() || dot.join("rebase-apply").exists() {
        Some("rebase")
    } else if dot.join("MERGE_HEAD").is_file() {
        Some("merge")
    } else if dot.join("CHERRY_PICK_HEAD").is_file() {
        Some("cherry-pick")
    } else {
        None
    };
    let conflicts = names(
        &command(
            dir,
            &["diff", "--name-only", "--diff-filter=U", "-z"],
            LIMIT,
        )?,
        language,
    )?
    .into_iter()
    .map(str::to_owned)
    .collect::<Vec<_>>();
    let merge_into = base.as_deref().map(|v| v.trim_start_matches("origin/"));
    let pr = if want_pr && !branch.is_empty() && merge_into != Some(branch.as_str()) {
        lookup(dir, &loc.org, &branch, &loc.source)
    } else {
        None
    };
    Ok(
        json!({"repo":dir,"branch":branch,"worktree":(dir!=&loc.source).then_some(dir),"changed":changed,"upstream":line(dir,&["rev-parse","--abbrev-ref","@{upstream}"]).ok(),"mergeInto":merge_into,"base":base,"ahead":counts.next(),"behind":counts.next(),"inProgress":progress,"conflicts":conflicts,"undo":commit(dir,&format!("refs/t2e/recovery/{id}")),"pr":pr}),
    )
}
pub(crate) fn chat_state(root: &Path, thread: &str) -> Result<Value, String> {
    let profile = ProfileRoot(root.to_path_buf());
    let mut state = session_status_with(&profile, thread, false, |_, _, _, _| None)?;
    let loc = super::git_actions::location(root, thread)?;
    state["head"] = json!(commit(&loc.cwd, "HEAD"));
    Ok(state)
}
pub(crate) fn chat_diff(root: &Path, thread: &str) -> Result<Value, String> {
    let dir = super::git_actions::location(root, thread)?.cwd;
    let status = command(&dir, &["status", "--short", "--", "."], LIMIT)?;
    let mut args = vec!["diff", "--no-ext-diff", "--no-textconv", "--relative"];
    if commit(&dir, "HEAD").is_some() {
        args.push("HEAD");
    }
    args.extend(["--", "."]);
    let diff = command(&dir, &args, LIMIT)?;
    Ok(json!({"status":String::from_utf8_lossy(&status),"diff":String::from_utf8_lossy(&diff)}))
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct PullRequest {
    number: u64,
    url: String,
    state: String,
    base: String,
    draft: bool,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionGitState {
    repo: String,
    branch: String,
    worktree: Option<String>,
    changed: usize,
    upstream: Option<String>,
    merge_into: Option<String>,
    base: Option<String>,
    ahead: Option<u64>,
    behind: Option<u64>,
    in_progress: Option<String>,
    conflicts: Vec<String>,
    undo: Option<String>,
    pr: Option<PullRequest>,
}

#[tauri::command(async)]
pub fn session_git(
    root: State<ProfileRoot>,
    ids: Vec<String>,
    pr: Option<bool>,
) -> Result<std::collections::BTreeMap<String, Option<SessionGitState>>, String> {
    serde_json::from_value(session_git_for(&root, ids, pr)?).map_err(crate::err)
}
pub(crate) fn session_git_for(
    root: &ProfileRoot,
    ids: Vec<String>,
    pr: Option<bool>,
) -> Result<Value, String> {
    if ids.len() > 12 {
        return Err("Choose at most 12 conversations.".into());
    }
    let want_pr = pr.unwrap_or(false);
    let mut rows = serde_json::Map::new();
    for id in ids {
        let row = session_status_with(root, &id, want_pr, |cwd, org, branch, source| {
            lookup_pr_live(root, cwd, org, branch, source)
        })
        .unwrap_or(Value::Null);
        rows.insert(id, row);
    }
    Ok(Value::Object(rows))
}

#[cfg(test)]
#[path = "renderer_git_tests.rs"]
mod tests;
