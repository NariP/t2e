use super::{approval, error, organization, Context, Result, Scope};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use rustix::fs::{mkdirat, open, openat, unlinkat, AtFlags, Mode, OFlags};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;

const MAX_SLUG: usize = 64;

fn slug(text: &str) -> String {
    let mut slug = String::new();
    for part in text
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
    {
        if !slug.is_empty() {
            slug.push('-');
        }
        slug.push_str(&part.to_ascii_lowercase());
        if slug.len() >= MAX_SLUG {
            slug.truncate(MAX_SLUG);
            break;
        }
    }
    if slug.is_empty() {
        let digest = format!("{:x}", Sha256::digest(text.as_bytes()));
        return format!("workspace-{}", &digest[..12]);
    }
    slug.trim_end_matches('-').to_owned()
}

fn registered(db: &Connection, path: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM spaces WHERE path=?)",
        [path],
        |r| r.get(0),
    )
    .map_err(error)
}

fn available_slug(db: &Connection, parent: &Path, name: &str) -> Result<String> {
    let base = slug(name);
    for number in 1..=1000 {
        let suffix = if number == 1 {
            String::new()
        } else {
            format!("-{number}")
        };
        let prefix = &base[..base.len().min(MAX_SLUG - suffix.len())];
        let candidate = format!("{}{suffix}", prefix.trim_end_matches('-'));
        let target = parent.join(&candidate);
        match target.symlink_metadata() {
            Ok(_) => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(error(e)),
        }
        if !registered(db, target.to_str().ok_or("Unsupported folder name.")?)? {
            return Ok(candidate);
        }
    }
    Err("Too many projects with this name. Choose a different name.".into())
}

pub(super) fn create(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    bot: Option<&str>,
) -> Result<Value> {
    if args.get("path").is_some() {
        return Err("Specify only a name for the managed project.".into());
    }
    let name = args["name"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.chars().count() <= 120)
        .ok_or("Enter between 1 and 120 characters for name.")?;
    let org = organization(ctx.root, scope, args)?;
    let root = ctx.root.canonicalize().map_err(error)?;
    let workspaces = root.join("workspaces");
    let org_slug = slug(&org);
    let parent = workspaces.join(&org_slug);
    for dir in [&workspaces, &parent] {
        if dir.is_symlink() {
            return Err("Managed project folders cannot be symbolic links.".into());
        }
    }
    let project = available_slug(ctx.db, &parent, name)?;
    let target = parent.join(&project);
    let path = target.to_str().ok_or("Unsupported folder name.")?;
    let key =
        json!({"action":"create","org":org,"name":name,"targetPath":path,"botId":bot}).to_string();
    let mut details = format!("조직: {}\n경로: {path}", org.replace(char::is_control, " "));
    if bot.is_some() {
        details.push_str("\n이 프로젝트를 이 봇의 허용 범위에 자동으로 추가합니다.");
    }
    let title = format!(
        "작업용 프로젝트 만들기 · {}",
        name.replace(char::is_control, " ")
    );
    if let Some(card) = approval(ctx, args, &key, title, details, "create")? {
        return Ok(card);
    }

    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let mut dir = open(&root, flags, Mode::empty()).map_err(error)?;
    for part in ["workspaces", org_slug.as_str()] {
        match mkdirat(&dir, part, Mode::RWXU) {
            Ok(()) | Err(rustix::io::Errno::EXIST) => (),
            Err(e) => return Err(error(e)),
        }
        dir = openat(&dir, part, flags, Mode::empty()).map_err(error)?;
    }
    mkdirat(&dir, project.as_str(), Mode::RWXU).map_err(error)?;
    let result = (|| {
        let canonical = target.canonicalize().map_err(error)?;
        if canonical != target || !canonical.starts_with(workspaces.canonicalize().map_err(error)?)
        {
            return Err("Managed project path changed. Ask for approval again.".into());
        }
        let tx =
            Transaction::new_unchecked(ctx.db, TransactionBehavior::Immediate).map_err(error)?;
        if registered(&tx, path)? {
            return Err("This folder has already been connected. Ask for approval again.".into());
        }
        let connected =
            crate::workspace::model::imported_folders::connect_folder(&tx, &org, &canonical, None)?;
        let id = connected["id"]
            .as_str()
            .ok_or("Failed to connect project.")?;
        let changed = tx
            .execute(
                "UPDATE spaces SET name=? WHERE id=? AND path=?",
                params![name, id, path],
            )
            .map_err(error)?;
        if changed != 1 {
            return Err("Managed project path changed.".into());
        }
        if let Some(bot) = bot {
            crate::today::bots::include_project(&tx, bot, &org, id)?;
        }
        tx.commit().map_err(error)?;
        Ok(json!({
            "created": {
                "id": id,
                "name": name,
                "org": org,
                "path": path,
                "addedToBotScope": bot.is_some(),
            }
        }))
    })();
    if result.is_err() && matches!(registered(ctx.db, path), Ok(false)) {
        let _ = unlinkat(&dir, project.as_str(), AtFlags::REMOVEDIR);
    }
    result
}
