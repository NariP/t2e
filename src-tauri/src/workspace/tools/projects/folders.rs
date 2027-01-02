use super::{approval, error, managed, organization, transfer, Context, Result, Scope};
use crate::language::Language;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

fn home(root: &Path) -> Result<PathBuf> {
    if cfg!(test) {
        return root
            .parent()
            .ok_or("Missing test home")?
            .canonicalize()
            .map_err(error);
    }
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| {
            Language::read(root).text(
                "Your home folder can't be found.",
                "홈 폴더를 찾을 수 없어요.",
            )
        })?
        .canonicalize()
        .map_err(error)
}

pub(super) fn check(root: &Path, db: &Connection, org: &str, folder: &Path) -> Result<()> {
    let profile = root.canonicalize().map_err(error)?;
    if !folder.is_absolute()
        || folder.parent().is_none()
        || folder == home(root)?
        || folder.starts_with(&profile)
        || profile.starts_with(folder)
        || folder.to_string_lossy().contains(char::is_whitespace)
        || folder
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(Language::read(root)
            .text(
                "Choose a work folder without spaces, other than your home or the app data folder.",
                "홈이나 앱 데이터 폴더를 제외하고 공백 없는 작업 폴더를 선택해 주세요.",
            )
            .into());
    }
    for part in folder.ancestors() {
        if part.is_symlink() || (part.exists() && !part.is_dir()) {
            return Err(Language::read(root)
                .text(
                    "Choose a real folder, not a link.",
                    "링크가 아닌 실제 폴더를 선택해 주세요.",
                )
                .into());
        }
    }
    let mut stmt=db.prepare("SELECT path,1 FROM spaces WHERE connected=1 AND kind='project' AND org<>?1 AND path IS NOT NULL UNION ALL SELECT path,0 FROM project_parents WHERE org<>?1").map_err(error)?;
    let rows = stmt
        .query_map([org], |row| {
            Ok((
                PathBuf::from(row.get::<_, String>(0)?),
                row.get::<_, bool>(1)?,
            ))
        })
        .map_err(error)?;
    for row in rows {
        let (other, project) = row.map_err(error)?;
        if folder.starts_with(&other)
            || other.starts_with(folder)
            || (project && other.parent() == Some(folder))
        {
            return Err(Language::read(root)
                .text(
                    "Another organization uses this folder. Choose a different place.",
                    "다른 조직이 사용하는 폴더예요. 다른 위치를 선택해 주세요.",
                )
                .into());
        }
    }
    Ok(())
}

pub(super) fn parent(root: &Path, db: &Connection, org: &str) -> Result<PathBuf> {
    let saved: Option<String> = db
        .query_row("SELECT path FROM project_parents WHERE org=?", [org], |r| {
            r.get(0)
        })
        .optional()
        .map_err(error)?;
    if let Some(path) = saved {
        let folder = PathBuf::from(path);
        check(root, db, org, &folder)?;
        if !folder.is_dir() && folder.parent() != Some(home(root)?.join("T2E").as_path()) {
            return Err(Language::read(root)
                .text(
                    "The default folder can't be found. Choose it again in the organization settings.",
                    "기본 폴더를 찾을 수 없어요. 조직 설정에서 다시 선택해 주세요.",
                )
                .into());
        }
        return Ok(folder);
    }
    let mut counts = BTreeMap::new();
    let mut stmt=db.prepare("SELECT path FROM spaces WHERE org=? AND kind='project' AND connected=1 AND path IS NOT NULL").map_err(error)?;
    for value in stmt
        .query_map([org], |row| row.get::<_, String>(0))
        .map_err(error)?
    {
        let path = PathBuf::from(value.map_err(error)?);
        if let Some(dir) = path.parent().filter(|_| path.is_dir()) {
            *counts.entry(dir.to_owned()).or_insert(0usize) += 1;
        }
    }
    if let Some((folder, _)) = counts
        .into_iter()
        .filter(|(p, _)| check(root, db, org, p).is_ok())
        .max_by_key(|(_, n)| *n)
    {
        return Ok(folder);
    }
    let organizations = crate::workspace::bridge::organizations(root);
    let name = organizations
        .as_array()
        .and_then(|items| items.iter().find(|item| item["id"] == org))
        .and_then(|item| item["name"].as_str())
        .unwrap_or(org);
    let component = if name.chars().any(|c| !c.is_ascii() && c.is_alphanumeric()) {
        name.chars()
            .filter(|c| c.is_alphanumeric() || *c == '-')
            .take(64)
            .collect()
    } else {
        managed::slug(name)
    };
    let base = home(root)?.join("T2E");
    let mut folder = base.join(component);
    if check(root, db, org, &folder).is_err() {
        folder = base.join(format!("{}-{}", managed::slug(name), managed::slug(org)));
    }
    check(root, db, org, &folder)?;
    Ok(folder)
}

fn selected(root: &Path, db: &Connection, org: &str, raw: &str) -> Result<PathBuf> {
    let folder = PathBuf::from(raw);
    if !folder.is_absolute() || !folder.is_dir() || folder.is_symlink() {
        return Err(Language::read(root)
            .text("Choose an existing folder.", "기존 폴더를 선택해 주세요.")
            .into());
    }
    let folder = folder.canonicalize().map_err(error)?;
    check(root, db, org, &folder)?;
    Ok(folder)
}

fn save(root: &Path, db: &Connection, org: &str, path: &str) -> Result<Value> {
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
        .map_err(error)?;
    let folder = selected(root, &tx, org, path)?;
    tx.execute("INSERT INTO project_parents(org,path) VALUES(?,?) ON CONFLICT(org) DO UPDATE SET path=excluded.path",params![org,folder.to_str()]).map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(json!({"org":org,"path":folder}))
}

pub(super) fn change(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let org = organization(ctx.root, scope, args)?;
    let Some(path) = args["path"].as_str() else {
        return Ok(json!({"org":org,"path":parent(ctx.root,ctx.db,&org)?}));
    };
    let folder = selected(ctx.root, ctx.db, &org, path)?;
    let key = json!({"action":"folder","org":org,"path":folder}).to_string();
    let language = Language::read(ctx.root);
    let shown = folder.display();
    if let Some(card) = approval(
        ctx,
        args,
        &key,
        language
            .text(
                "Change the default project folder",
                "기본 프로젝트 폴더 변경",
            )
            .into(),
        language.fill(
            "Organization: {org}\nPath: {shown}",
            "조직: {org}\n경로: {shown}",
            &[("org", &org), ("shown", &shown)],
        ),
        "update",
    )? {
        return Ok(card);
    }
    save(ctx.root, ctx.db, &org, path)
}

pub(super) fn request(root: &Path, db: &Connection, args: &Value) -> Result<Value> {
    if let Some(org) = args["org"].as_str() {
        crate::workspace::tools::validate_org(root, org)?;
        return match args["parent"].as_str() {
            Some(path) => save(root, db, org, path),
            None => Ok(json!({"path":parent(root,db,org)?})),
        };
    }
    let language = Language::read(root);
    let decision = args["decision"]
        .as_str()
        .ok_or_else(|| language.text("Choose an approval card.", "승인 카드를 선택해 주세요."))?;
    let (token,thread,org,name,target,bot):(String,String,String,String,String,bool)=db.query_row("SELECT a.token,a.thread_id AS thread,json_extract(a.call,'$.org'),json_extract(a.call,'$.name'),c.target,json_extract(a.call,'$.botId') IS NOT NULL FROM thread_decisions d JOIN tool_approvals a ON d.thread_id=a.thread_id AND a.tool='projects' JOIN project_folder_cards c ON a.token=c.token AND d.id=c.decision WHERE d.id=? AND d.state='pending' AND d.kind='approval' AND a.expires>=unixepoch() LIMIT 1",[decision],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).map_err(|_|language.text("The approval to create the project expired.", "프로젝트 만들기 승인이 만료됐어요."))?;
    crate::today::dialogue::privacy(root, &org)?;
    let path = Path::new(&target);
    let dir = match args["parent"].as_str() {
        Some(other) if Some(Path::new(other)) != path.parent() => selected(root, db, &org, other)?,
        _ => path
            .parent()
            .ok_or_else(|| language.text("Check the path.", "경로를 확인해 주세요."))?
            .to_owned(),
    };
    check(root, db, &org, &dir)?;
    let target = dir.join(managed::available_slug(db, &dir, &name)?);
    let files = transfer::inspect(root, db, &thread)?;
    if let Some(shown) = args["target"].as_str() {
        if Some(shown) != target.to_str() {
            return Err(language
                .text(
                    "The folder name changed. Check where to create it again.",
                    "폴더 이름이 바뀌었어요. 만들 위치를 다시 확인해 주세요.",
                )
                .into());
        }
        let moving = args["moveFiles"] == true;
        if moving {
            files.ensure_ready(language)?;
            if args["stamp"] != files.stamp {
                return Err(language
                    .text(
                        "The chat's files changed. Check them again in Change location.",
                        "작업 파일이 바뀌었어요. 위치 변경에서 다시 확인해 주세요.",
                    )
                    .into());
            }
        }
        let changed = db
            .execute(
                "UPDATE project_folder_cards SET target=?,move_files=?,stamp=? WHERE token=?",
                params![shown, moving, files.stamp, token],
            )
            .map_err(error)?;
        if changed != 1 {
            return Err(language
                .text(
                    "Ask for the approval card again.",
                    "승인 카드를 다시 요청해 주세요.",
                )
                .into());
        }
    }
    Ok(
        json!({"parent":dir,"target":target,"org":org,"count":files.count,"bytes":files.bytes,"names":files.names,"warning":files.warning,"stamp":files.stamp,"bot":bot}),
    )
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct ProjectParent {
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    org: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct ProjectFolderReview {
    parent: String,
    target: String,
    org: String,
    count: u64,
    bytes: u64,
    names: Vec<String>,
    warning: Option<String>,
    stamp: String,
    bot: bool,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(untagged)]
pub enum ProjectFolderReply {
    Parent(ProjectParent),
    Review(ProjectFolderReview),
    Opened,
}

#[tauri::command(async)]
pub fn workspace_project_folder(
    root: tauri::State<crate::profile::ProfileRoot>,
    request: Value,
) -> Result<ProjectFolderReply> {
    let db = crate::workspace::model::database(&root.0)?;
    if let Some(id) = request["project"].as_str() {
        let language = Language::read(&root.0);
        let (org, path): (String, String) = db
            .query_row(
                "SELECT org,path FROM spaces WHERE id=? AND kind='project' AND connected=1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|_| {
                language.text(
                    "The connected project can't be found.",
                    "연결된 프로젝트를 찾을 수 없어요.",
                )
            })?;
        crate::today::dialogue::privacy(&root.0, &org)?;
        let folder = if let Some(thread) = request["thread"].as_str() {
            db.query_row(
                "SELECT 1 FROM threads WHERE id=? AND space_id=?",
                params![thread, id],
                |_| Ok(()),
            )
            .map_err(error)?;
            crate::organizations::project_git::run_directory(&db, thread, Some(path))?
                .ok_or_else(|| language.text("There is no work folder.", "작업 폴더가 없어요."))?
        } else {
            path
        };
        if !Path::new(&folder).is_dir() || !Path::new(&folder).is_absolute() {
            return Err(language
                .text(
                    "The work folder can't be found.",
                    "작업 폴더를 찾을 수 없어요.",
                )
                .into());
        }
        let status = std::process::Command::new("/usr/bin/open")
            .arg(&folder)
            .status()
            .map_err(error)?;
        if !status.success() {
            return Err(language
                .text("It can't be opened in Finder.", "Finder에서 열 수 없어요.")
                .into());
        }
        return Ok(ProjectFolderReply::Opened);
    }
    serde_json::from_value(self::request(&root.0, &db, &request)?).map_err(error)
}
