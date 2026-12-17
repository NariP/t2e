use super::{approval, error, folders, organization, transfer, Context, Result, Scope};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use rustix::fs::{mkdirat, open, openat, Mode, OFlags};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;

const MAX_SLUG: usize = 64;

pub(super) fn slug(text: &str) -> String {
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

pub(super) fn available_slug(db: &Connection, parent: &Path, name: &str) -> Result<String> {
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
    let default_parent = folders::parent(&root, ctx.db, &org)?;
    let project = available_slug(ctx.db, &default_parent, name)?;
    let target = default_parent.join(&project);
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
    if args.get("confirmToken").is_none_or(Value::is_null) {
        let files = transfer::inspect(&root, ctx.db, ctx.thread)?;
        if !files.names.is_empty() {
            let names = files
                .names
                .iter()
                .take(6)
                .map(|s| s.replace(char::is_control, " "))
                .collect::<Vec<_>>()
                .join(", ");
            details.push_str(&format!(
                "\n현재 파일: {names} · {}개 · {} B",
                files.count, files.bytes
            ));
        }
        if let Some(reason) = files.warning {
            details.push_str(&format!("\n{reason}"))
        }
        let decision = uuid::Uuid::new_v4().to_string();
        let mut card =
            approval(ctx, args, &key, title, details, "create")?.ok_or("Missing approval")?;
        card["approvalRequired"]["projectDecision"] = json!(decision);
        ctx.db
            .execute(
                "INSERT INTO project_folder_cards(token,decision,target,stamp) VALUES(?,?,?,?)",
                params![
                    card["approvalRequired"]["token"].as_str(),
                    decision,
                    path,
                    files.stamp
                ],
            )
            .map_err(error)?;
        return Ok(card);
    }
    let token = args["confirmToken"]
        .as_str()
        .ok_or("Invalid approval token.")?;
    let (chosen, moving, stamp): (String, bool, String) = ctx
        .db
        .query_row(
            "SELECT target,move_files,stamp FROM project_folder_cards WHERE token=?",
            [token],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|_| "This approval expired or does not match the request. Ask again.")?;
    approval(ctx, args, &key, title, details, "create")?;
    let target = Path::new(&chosen);
    let parent = target.parent().ok_or("Invalid project folder")?;
    folders::check(&root, ctx.db, &org, parent)?;
    let project = available_slug(ctx.db, parent, name)?;
    if parent.join(&project) != target {
        return Err("만들 위치가 바뀌었어요. 다시 승인해 주세요.".into());
    }
    let path = chosen.as_str();
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let mut dir = open("/", flags, Mode::empty()).map_err(error)?;
    for part in parent.components().skip(1) {
        let part = part.as_os_str();
        match mkdirat(&dir, part, Mode::RWXU) {
            Ok(()) | Err(rustix::io::Errno::EXIST) => (),
            Err(e) => return Err(error(e)),
        }
        dir = openat(&dir, part, flags, Mode::empty()).map_err(error)?;
    }
    mkdirat(&dir, project.as_str(), Mode::RWXU).map_err(error)?;
    let canonical = target.canonicalize().map_err(error)?;
    if canonical != target {
        return Err("Managed project path changed. Ask for approval again.".into());
    }
    let mut copies = transfer::Copies::default();
    let result = (|| {
        let files = if moving {
            Some(transfer::verified_copy(
                &root,
                ctx.db,
                ctx.thread,
                target,
                &stamp,
                &mut copies,
            )?)
        } else {
            None
        };
        let tx =
            Transaction::new_unchecked(ctx.db, TransactionBehavior::Immediate).map_err(error)?;
        if registered(&tx, path)? {
            return Err("This folder has already been connected. Ask for approval again.".into());
        }
        folders::check(&root, &tx, &org, parent)?;
        folders::check(&root, &tx, &org, &default_parent)?;
        tx.execute(
            "INSERT INTO project_parents(org,path) VALUES(?,?) ON CONFLICT(org) DO NOTHING",
            params![org, default_parent.to_str()],
        )
        .map_err(error)?;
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
        if let Some(files) = files {
            transfer::finish(tx, &root, ctx.thread, target, id, files)?;
        } else {
            tx.commit().map_err(error)?
        }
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
    if result.is_err()
        && matches!(registered(ctx.db, path), Ok(false))
        && target.canonicalize().is_ok_and(|p| p == target)
    {
        copies.rollback();
        let _ = std::fs::remove_dir(target);
    }
    result
}
