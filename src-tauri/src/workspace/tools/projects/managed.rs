use super::{approval, error, folders, organization, transfer, Context, Result, Scope};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use rustix::fs::{mkdirat, open, openat, Mode, OFlags};
use serde_json::{json, Value};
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
        let digest = crate::sha256_hex(text.as_bytes());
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
    if let Some(bot) = bot {
        return direct(ctx, args, &root, &org, name, &default_parent, bot);
    }
    let project = available_slug(ctx.db, &default_parent, name)?;
    let target = default_parent.join(&project);
    let path = target.to_str().ok_or("Unsupported folder name.")?;
    let key =
        json!({"action":"create","org":org,"name":name,"targetPath":path,"botId":null}).to_string();
    let language = crate::language::Language::read(ctx.root);
    let shown_org = org.replace(char::is_control, " ");
    let mut details = language.fill(
        "Organization: {shown_org}\nPath: {path}",
        "조직: {shown_org}\n경로: {path}",
        &[("shown_org", &shown_org), ("path", &path)],
    );
    let shown_name = name.replace(char::is_control, " ");
    let title = language.fill(
        "Create work project · {shown_name}",
        "작업용 프로젝트 만들기 · {shown_name}",
        &[("shown_name", &shown_name)],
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
            let (count, bytes) = (files.count, files.bytes);
            details.push_str(&if count == 1 {
                language.fill(
                    "\nCurrent files: {names} · {count} item · {bytes} B",
                    "\n현재 파일: {names} · {count}개 · {bytes} B",
                    &[("names", &names), ("count", &count), ("bytes", &bytes)],
                )
            } else {
                language.fill(
                    "\nCurrent files: {names} · {count} items · {bytes} B",
                    "\n현재 파일: {names} · {count}개 · {bytes} B",
                    &[("names", &names), ("count", &count), ("bytes", &bytes)],
                )
            });
        }
        if let Some(reason) = files.warning {
            details.push_str(&format!("\n{reason}"))
        }
        let decision = uuid::Uuid::new_v4().to_string();
        let mut card =
            approval(ctx, args, &key, title, details, "create")?.ok_or("Missing approval")?;
        card["approvalRequired"]["projectDecision"] = json!(decision);
        card["approvalRequired"]["purpose"] = json!(super::CREATE_PROJECT_PURPOSE);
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
        return Err("The target folder changed. Ask for approval again.".into());
    }
    build(
        ctx,
        &root,
        &org,
        name,
        &default_parent,
        target,
        Build {
            moving,
            stamp: &stamp,
            bot: None,
            request: None,
        },
    )
}

struct Build<'a> {
    moving: bool,
    stamp: &'a str,
    bot: Option<&'a str>,
    request: Option<&'a str>,
}

fn direct(
    ctx: &Context,
    args: &Value,
    root: &Path,
    org: &str,
    name: &str,
    default_parent: &Path,
    bot: &str,
) -> Result<Value> {
    let request = args["requestId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 200)
        .ok_or("Pass a requestId so a retry does not create the project twice.")?;
    if let Some(created) = earlier(ctx.db, ctx.thread, request, org)? {
        return Ok(created);
    }
    let project = available_slug(ctx.db, default_parent, name)?;
    let target = default_parent.join(&project);
    build(
        ctx,
        root,
        org,
        name,
        default_parent,
        &target,
        Build {
            moving: false,
            stamp: "",
            bot: Some(bot),
            request: Some(request),
        },
    )
}

fn earlier(db: &Connection, thread: &str, request: &str, org: &str) -> Result<Option<Value>> {
    db.query_row(
        "SELECT s.id,s.name,s.path FROM project_creations c JOIN spaces s ON s.id=c.project_id WHERE c.thread_id=? AND c.request=? AND s.org=? AND s.kind='project' AND s.connected=1",
        params![thread, request, org],
        |r| {
            Ok(json!({
                "created": {
                    "id": r.get::<_, String>(0)?,
                    "name": r.get::<_, String>(1)?,
                    "org": org,
                    "path": r.get::<_, String>(2)?,
                    "addedToBotScope": true,
                }
            }))
        },
    )
    .optional()
    .map_err(error)
}

fn build(
    ctx: &Context,
    root: &Path,
    org: &str,
    name: &str,
    default_parent: &Path,
    target: &Path,
    plan: Build,
) -> Result<Value> {
    let Build {
        moving,
        stamp,
        bot,
        request,
    } = plan;
    let parent = target.parent().ok_or("Invalid project folder")?;
    let path = target.to_str().ok_or("Unsupported folder name.")?;
    let project = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("Invalid project folder")?;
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
    mkdirat(&dir, project, Mode::RWXU).map_err(error)?;
    let canonical = target.canonicalize().map_err(error)?;
    if canonical != target {
        return Err("Managed project path changed. Ask for approval again.".into());
    }
    let mut copies = transfer::Copies::default();
    let result = (|| {
        let files = if moving {
            Some(transfer::verified_copy(
                root,
                ctx.db,
                ctx.thread,
                target,
                stamp,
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
        folders::check(root, &tx, org, parent)?;
        folders::check(root, &tx, org, default_parent)?;
        tx.execute(
            "INSERT INTO project_parents(org,path) VALUES(?,?) ON CONFLICT(org) DO NOTHING",
            params![org, default_parent.to_str()],
        )
        .map_err(error)?;
        let connected =
            crate::workspace::model::project_folders::connect_folder(&tx, org, &canonical)?;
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
            crate::today::bots::include_project(&tx, bot, org, id)?;
        }
        if let Some(request) = request {
            tx.execute(
                "INSERT INTO project_creations(thread_id,request,project_id) VALUES(?,?,?) ON CONFLICT(thread_id,request) DO UPDATE SET project_id=excluded.project_id",
                params![ctx.thread, request, id],
            )
            .map_err(error)?;
        }
        if let Some(files) = files {
            transfer::finish(tx, root, ctx.thread, target, id, files)?;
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
