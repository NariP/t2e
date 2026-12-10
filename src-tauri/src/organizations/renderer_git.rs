use super::project_git::{command, line, read_scoped, run_directory};
use crate::{
    profile::ProfileRoot, storage::project_host::project_folder, workspace::model::database,
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};
use tauri::State;

fn cwd(
    root: &ProfileRoot,
    session: Option<&str>,
    project: Option<&str>,
) -> Result<PathBuf, String> {
    if let Some(id) = session {
        let db = database(&root.0)?;
        let (pid,path):(String,String)=db.query_row("SELECT s.id,s.path FROM spaces s JOIN threads t ON s.id=t.space WHERE t.id=? AND s.kind='project' AND s.connected=1",[id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"연결된 프로젝트 대화를 선택해 주세요.")?;
        if project.is_some_and(|p| p != pid) {
            return Err("대화의 프로젝트가 변경됐어요.".into());
        }
        return run_directory(&db, id, Some(path))?
            .map(Into::into)
            .ok_or_else(|| "프로젝트 폴더가 없어요.".into());
    }
    project_folder(&root.0, project.ok_or("프로젝트를 선택해 주세요.")?)
}
fn names(raw: &[u8]) -> Result<Vec<&str>, String> {
    raw.split(|b| *b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| std::str::from_utf8(s).map_err(|_| "UTF-8 파일 이름만 지원합니다.".into()))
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
) -> Result<(Option<String>, Option<String>), String> {
    let head = commit(dir, "HEAD");
    let branch = if let Some(name) = wanted.filter(|b| !b.is_empty()) {
        if name.starts_with('-') || name.len() > 255 || name.chars().any(|c| c.is_control()) {
            return Err("기준 브랜치를 확인해 주세요.".into());
        }
        [format!("origin/{name}"), name.into()]
            .into_iter()
            .find(|n| commit(dir, n).is_some())
            .ok_or("기준 브랜치가 없어요.")?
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
#[tauri::command(async)]
pub fn project_diff(root: State<ProfileRoot>, project_id: String) -> Result<Value, String> {
    let dir = project_folder(&root.0, &project_id)?;
    if !dir.is_dir() {
        return Err("프로젝트 폴더를 열 수 없어요.".into());
    }
    if line(&dir, &["rev-parse", "--is-inside-work-tree"]).is_err() {
        return Ok(json!({"git":false,"status":"Git 저장소가 아닙니다.","diff":""}));
    }
    let status = command(&dir, &["status", "--short", "--", "."], LIMIT)?;
    let mut args = vec!["diff", "--no-ext-diff", "--no-textconv", "--relative"];
    if commit(&dir, "HEAD").is_some() {
        args.push("HEAD");
    }
    args.extend(["--", "."]);
    let diff = command(&dir, &args, LIMIT)?;
    Ok(
        json!({"git":true,"status":String::from_utf8_lossy(&status),"diff":String::from_utf8_lossy(&diff)}),
    )
}
#[tauri::command(async)]
pub fn code_view(
    root: State<ProfileRoot>,
    session_id: Option<String>,
    project_id: Option<String>,
    what: String,
    input: Option<Value>,
) -> Result<Value, String> {
    let dir = cwd(&root, session_id.as_deref(), project_id.as_deref())?;
    let input = input.unwrap_or(Value::Null);
    if what == "files" {
        return Ok(
            json!({"files":names(&command(&dir,&["ls-files","-z","--cached","--others","--exclude-standard","--","."],LIMIT)?)?}),
        );
    }
    let (base, from) = comparison(&dir, input["base"].as_str())?;
    if what == "file" {
        let path = input["path"].as_str().ok_or("파일을 선택해 주세요.")?;
        let after = match read_scoped(&dir, path) {
            Ok(txt) => json!({"text":txt.unwrap_or_default()}),
            Err(s) if s.contains("binary") || s.contains("not UTF-8") => {
                json!({"skipped":"binary"})
            }
            Err(s) if s.contains("exceeds") => json!({"skipped":"too-large"}),
            Err(s) => return Err(s),
        };
        if input["diff"].as_bool() == Some(false) {
            return Ok(json!({"path":path,"after":after}));
        }
        let mut before = json!({"text":""});
        if let Some(sha) = from.as_ref() {
            let prefix = line(&dir, &["rev-parse", "--show-prefix"])?;
            let object = format!("{sha}:{prefix}{path}");
            if let Ok(size) = line(&dir, &["cat-file", "-s", &object]) {
                before = if size.parse::<usize>().map_or(true, |n| n > 262144) {
                    json!({"skipped":"too-large"})
                } else {
                    let raw = command(&dir, &["cat-file", "blob", &object], 262144)?;
                    match std::str::from_utf8(&raw) {
                        Ok(s) if !s.contains('\0') => json!({"text":s}),
                        _ => json!({"skipped":"binary"}),
                    }
                };
            }
        }
        return Ok(json!({"path":path,"from":from,"before":before,"after":after}));
    }
    if what != "changes" {
        return Err("지원하지 않는 코드 조회입니다.".into());
    }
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
    for entry in names(&command(&dir, &diff, LIMIT)?)? {
        let mut parts = entry.splitn(3, '\t');
        let add = parts.next().and_then(|n| n.parse::<u64>().ok());
        let del = parts.next().and_then(|n| n.parse::<u64>().ok());
        let path = parts.next().ok_or("Git 변경 목록 형식 오류")?;
        files.insert(path.to_string(),json!({"path":path,"added":add,"deleted":del,"status":if dir.join(path).symlink_metadata().is_ok(){"modified"}else{"deleted"}}));
    }
    for path in names(&command(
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
    )?)? {
        files.insert(
            path.into(),
            json!({"path":path,"added":null,"deleted":0,"status":"untracked"}),
        );
    }
    Ok(json!({"base":base,"from":from,"files":files.into_values().collect::<Vec<_>>()}))
}

fn session_status(root: &ProfileRoot, id: &str) -> Result<Value, String> {
    let loc = super::git_actions::location(&root.0, id)?;
    let dir = &loc.cwd;
    let branch = line(dir, &["branch", "--show-current"])?;
    let (base, _) = comparison(dir, None)?;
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
    let conflicts = names(&command(
        dir,
        &["diff", "--name-only", "--diff-filter=U", "-z"],
        LIMIT,
    )?)?
    .into_iter()
    .map(str::to_owned)
    .collect::<Vec<_>>();
    Ok(
        json!({"repo":dir,"branch":branch,"worktree":(dir!=&loc.source).then_some(dir),"changed":changed,"upstream":line(dir,&["rev-parse","--abbrev-ref","@{upstream}"]).ok(),"mergeInto":base.as_deref().map(|v|v.trim_start_matches("origin/")),"base":base,"ahead":counts.next(),"behind":counts.next(),"inProgress":progress,"conflicts":conflicts,"undo":commit(dir,&format!("refs/t2e/recovery/{id}")),"pr":null}),
    )
}
#[tauri::command(async)]
pub fn session_git(root: State<ProfileRoot>, ids: Vec<String>) -> Result<Value, String> {
    if ids.len() > 12 {
        return Err("Choose at most 12 conversations.".into());
    }
    let mut rows = serde_json::Map::new();
    for id in ids {
        let row = session_status(&root, &id).unwrap_or(Value::Null);
        rows.insert(id, row);
    }
    Ok(Value::Object(rows))
}
