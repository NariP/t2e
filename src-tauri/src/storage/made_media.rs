use super::media;
use std::{
    fs,
    path::{Component, Path, PathBuf},
};
use tauri::Url;

const LIMIT: u64 = 64 * 1024 * 1024;

pub(super) fn output_folder(
    root: &Path,
    db: &rusqlite::Connection,
    thread: &str,
) -> Result<PathBuf, String> {
    use rusqlite::OptionalExtension;
    if !crate::workspace::scratch::safe_id(thread) {
        return Err("Invalid conversation folder.".into());
    }
    let project:Option<(String,bool)>=db.query_row("SELECT s.path,s.connected FROM threads t JOIN spaces s ON t.space_id=s.id WHERE t.id=? AND s.kind='project'",[thread],|row|Ok((row.get(0)?,row.get(1)?))).optional().map_err(|e|e.to_string())?;
    if let Some((source, connected)) = project {
        if !connected {
            return Err("Project disconnected.".into());
        }
        let working =
            crate::organizations::project_git::run_directory(db, thread, Some(source.clone()))?
                .ok_or("Project unavailable.")?;
        let base = Path::new(&working);
        if working != source || base.ancestors().any(|dir| dir.join(".git").exists()) {
            return conversation_folder(root, thread);
        }
        let media = base.join("media");
        let folder = media.join(thread);
        if !base.is_absolute()
            || !base.is_dir()
            || base.is_symlink()
            || media.is_symlink()
            || folder.is_symlink()
        {
            return Err("Check the project media folder.".into());
        }
        return Ok(folder);
    }
    conversation_folder(root, thread)
}

fn conversation_folder(root: &Path, thread: &str) -> Result<PathBuf, String> {
    let base = root.join("agent-home");
    let home = base.join(thread);
    let mut folder = home.join("media");
    if folder.is_symlink() {
        folder = home.join("reply-media");
    }
    if base.is_symlink() || home.is_symlink() || folder.is_symlink() {
        return Err("Check the conversation media folder.".into());
    }
    Ok(folder)
}

pub(super) fn same_contents(source: &Path, target: &Path) -> std::io::Result<bool> {
    use std::io::Read;
    let old = target.symlink_metadata()?;
    if !old.is_file() || source.metadata()?.len() != old.len() {
        return Ok(false);
    }
    let mut input = fs::File::open(source)?;
    let mut existing = fs::File::open(target)?;
    let mut a = [0; 16384];
    let mut b = [0; 16384];
    loop {
        let n = input.read(&mut a)?;
        if n == 0 {
            return Ok(existing.read(&mut b)? == 0);
        }
        existing.read_exact(&mut b[..n])?;
        if a[..n] != b[..n] {
            return Ok(false);
        }
    }
}

pub struct MadeMedia {
    made: Option<PathBuf>,
    tree: Vec<PathBuf>,
    home: PathBuf,
}

fn work_tree(root: &Path, db: &rusqlite::Connection, thread: &str) -> Vec<PathBuf> {
    use rusqlite::OptionalExtension;
    let source: Option<String> = db
        .query_row(
            "SELECT s.path FROM threads t JOIN spaces s ON t.space_id=s.id WHERE t.id=? AND s.kind='project' AND s.connected=1",
            [thread],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .ok()
        .flatten()
        .flatten();
    let Some(source) = source else {
        return vec![];
    };
    let Ok(Some(working)) =
        crate::organizations::project_git::run_directory(db, thread, Some(source.clone()))
    else {
        return vec![];
    };
    let (Ok(trees), Ok(real)) = (
        root.join("worktrees").canonicalize(),
        Path::new(&working).canonicalize(),
    ) else {
        return vec![];
    };
    if working == source || !real.starts_with(&trees) || real == trees {
        return vec![];
    }
    let mut found = vec![real];
    let written = PathBuf::from(working);
    if !found.contains(&written) {
        found.push(written);
    }
    found
}

impl MadeMedia {
    pub fn new(root: &Path, thread: &str, profile: &Path, made: Option<PathBuf>) -> Option<Self> {
        Self::for_run(root, thread, Some(profile), made).filter(|media| media.made.is_some())
    }

    pub fn for_run(
        root: &Path,
        thread: &str,
        profile: Option<&Path>,
        made: Option<PathBuf>,
    ) -> Option<Self> {
        let db = super::media_host::db(root).ok()?;
        let made = made
            .filter(|path| {
                path.components()
                    .all(|part| matches!(part, Component::Normal(_)))
            })
            .zip(profile)
            .map(|(made, profile)| profile.join(made));
        let tree = work_tree(root, &db, thread);
        if made.is_none() && tree.is_empty() {
            return None;
        }
        Some(Self {
            made,
            tree,
            home: output_folder(root, &db, thread).ok()?,
        })
    }

    pub fn keep(&self, text: &str) -> String {
        let encoded = |path: &Path| Url::from_file_path(path).ok().map(String::from);
        let mut text = text.to_owned();
        if let Some(made) = &self.made {
            if let (Some(from), Some(to)) = (encoded(made), encoded(&self.home)) {
                text = self.replace(&text, &from, &to);
            }
            text = self.replace(&text, &made.to_string_lossy(), &self.home.to_string_lossy());
        }
        for tree in &self.tree {
            if let (Some(from), Some(to)) = (encoded(tree), encoded(&self.home)) {
                text = self.replace_nested(&text, &from, &to, true);
            }
            text = self.replace_nested(
                &text,
                &tree.to_string_lossy(),
                &self.home.to_string_lossy(),
                false,
            );
        }
        text
    }

    pub fn keep_outcome(&self, outcome: &mut serde_json::Value) {
        let fix = |value: &mut serde_json::Value| {
            if let Some(text) = value.as_str() {
                let kept = self.keep(text);
                if kept != text {
                    *value = serde_json::Value::String(kept);
                }
            }
        };
        for key in ["summary", "answer", "lead"] {
            fix(&mut outcome[key]);
        }
        if let Some(lines) = outcome["evidence"].as_array_mut() {
            lines.iter_mut().for_each(fix);
        }
        if let Some(items) = outcome["items"].as_array_mut() {
            for item in items {
                fix(&mut item["detail"]);
            }
        }
    }

    fn replace_nested(&self, text: &str, from: &str, to: &str, url: bool) -> String {
        let prefix = format!("{from}/");
        let mut parts = text.split(&prefix);
        let mut kept = parts.next().unwrap_or_default().to_owned();
        for part in parts {
            let end = part
                .find([')', '>', '"', '\'', '`', '\n', ' '])
                .unwrap_or(part.len());
            let name = self.copy_nested(&part[..end]).and_then(|name| {
                if !url {
                    return Some(name);
                }
                Url::from_file_path(Path::new("/").join(&name))
                    .ok()
                    .map(|link| link.path().trim_start_matches('/').to_owned())
            });
            match name {
                Some(name) => {
                    kept.push_str(to);
                    kept.push('/');
                    kept.push_str(&name);
                    kept.push_str(&part[end..]);
                }
                None => {
                    kept.push_str(from);
                    kept.push('/');
                    kept.push_str(part);
                }
            }
        }
        kept
    }

    fn copy_nested(&self, link: &str) -> Option<String> {
        let decoded = Url::parse(&format!("file:///{link}"))
            .ok()?
            .to_file_path()
            .ok()?;
        let inside = decoded.strip_prefix("/").ok()?;
        if !inside
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
        {
            return None;
        }
        let file = inside.file_name()?.to_str()?;
        let kind = media::mime(file)?;
        if !["image/", "video/", "audio/"]
            .iter()
            .any(|family| kind.starts_with(family))
        {
            return None;
        }
        let tree = self.tree.first()?;
        let source = tree.join(inside);
        let info = fs::symlink_metadata(&source).ok()?;
        if !info.is_file() || info.len() > LIMIT || !source.canonicalize().ok()?.starts_with(tree) {
            return None;
        }
        if self.home.is_symlink() || self.home.parent()?.is_symlink() {
            return None;
        }
        fs::create_dir_all(&self.home).ok()?;
        let path = Path::new(file);
        let stem = path.file_stem()?.to_str()?;
        let ending = path.extension()?.to_str()?;
        for turn in 1..=50 {
            let name = if turn == 1 {
                file.to_owned()
            } else {
                format!("{stem}-{turn}.{ending}")
            };
            let target = self.home.join(&name);
            if target.try_exists().ok()? {
                if same_contents(&source, &target).ok()? {
                    return Some(name);
                }
                continue;
            }
            let mut draft = tempfile::NamedTempFile::new_in(&self.home).ok()?;
            std::io::copy(&mut fs::File::open(&source).ok()?, &mut draft).ok()?;
            return draft.persist_noclobber(target).ok().map(|_| name);
        }
        None
    }

    fn replace(&self, text: &str, from: &str, to: &str) -> String {
        let prefix = format!("{from}/");
        let mut parts = text.split(&prefix);
        let mut kept = parts.next().unwrap_or_default().to_owned();
        for part in parts {
            let end = part
                .find([')', '>', '"', '\'', '`', '\n', ' '])
                .unwrap_or(part.len());
            let target = if self.copy(&part[..end]).is_some() {
                to
            } else {
                from
            };
            kept.push_str(target);
            kept.push('/');
            kept.push_str(part);
        }
        kept
    }

    fn copy(&self, link: &str) -> Option<()> {
        let decoded = Url::parse(&format!("file:///{link}"))
            .ok()?
            .to_file_path()
            .ok()?;
        let name = decoded.strip_prefix("/").ok()?;
        let mut parts = name.components();
        if !matches!(parts.next(), Some(Component::Normal(_))) || parts.next().is_some() {
            return None;
        }
        media::mime(name.to_str()?)?;
        let source = self.made.as_ref()?.join(name);
        let info = fs::symlink_metadata(&source).ok()?;
        if !info.is_file() || info.len() > LIMIT {
            return None;
        }
        let target = self.home.join(name);
        if self.home.is_symlink() || self.home.parent()?.is_symlink() {
            return None;
        }
        if target.try_exists().ok()? {
            return same_contents(&source, &target).ok()?.then_some(());
        }
        fs::create_dir_all(&self.home).ok()?;
        let mut draft = tempfile::NamedTempFile::new_in(&self.home).ok()?;
        std::io::copy(&mut fs::File::open(source).ok()?, &mut draft).ok()?;
        draft.persist_noclobber(target).ok().map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{onboarding::RunnerId, runners::runner};

    #[test]
    fn project_folder_keeps_generated_media_in_the_working_directory() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("app");
        let project = dir.path().canonicalize().unwrap().join("project");
        fs::create_dir(&project).unwrap();
        let db = crate::workspace::model::database(&root).unwrap();
        db.execute(
            "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','Paper','personal',?)",
            [project.to_str().unwrap()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES('task','p','Page')",
            [],
        )
        .unwrap();
        let source = root.join("profile/made");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("cover.png"), b"test").unwrap();
        let media =
            MadeMedia::new(&root, "task", &root.join("profile"), Some("made".into())).unwrap();
        let target = project.join("media/task/cover.png");
        let input = source.join("cover.png");
        assert_eq!(
            media.keep(input.to_str().unwrap()),
            target.to_str().unwrap()
        );
        assert_eq!(fs::read(&target).unwrap(), b"test");
        assert!(!root.join("agent-home/task/media").exists());
        fs::write(&target, b"mine").unwrap();
        assert_eq!(media.keep(input.to_str().unwrap()), input.to_str().unwrap());
        assert_eq!(fs::read(target).unwrap(), b"mine");
        fs::create_dir(project.join(".git")).unwrap();
        let media =
            MadeMedia::new(&root, "task", &root.join("profile"), Some("made".into())).unwrap();
        let kept = root.join("agent-home/task/media/cover.png");
        assert_eq!(media.keep(input.to_str().unwrap()), kept.to_str().unwrap());
    }

    #[test]
    fn media_made_inside_the_conversations_work_folder_is_kept_with_the_conversation() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let root = base.join("app");
        let project = base.join("project");
        fs::create_dir(&project).unwrap();
        let db = crate::workspace::model::database(&root).unwrap();
        db.execute(
            "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','Paper','personal',?)",
            [project.to_str().unwrap()],
        )
        .unwrap();
        let thread = "a".repeat(32);
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES(?1,'p','Page'),('plain','p','Plain')",
            [&thread],
        )
        .unwrap();
        crate::organizations::project_git::worktree_state(&db, &thread, "active").unwrap();
        let tree = root.join("worktrees").join(&thread);
        fs::create_dir_all(tree.join("out/v1")).unwrap();
        fs::create_dir_all(tree.join("other")).unwrap();
        fs::write(tree.join("out/v1/compare.png"), b"first").unwrap();
        fs::write(tree.join("other/compare.png"), b"second").unwrap();
        fs::write(tree.join("out/clip.mp4"), b"video").unwrap();
        fs::write(tree.join("out/notes.md"), b"text").unwrap();
        fs::write(project.join("secret.png"), b"outside").unwrap();
        std::os::unix::fs::symlink(project.join("secret.png"), tree.join("out/escape.png"))
            .unwrap();
        let media = MadeMedia::for_run(&root, &thread, None, None).unwrap();
        let home = root.join("agent-home").join(&thread).join("media");
        let at = |folder: &Path, name: &str| folder.join(name).to_string_lossy().into_owned();
        let link = |path: PathBuf| Url::from_file_path(path).unwrap().to_string();
        let said = format!(
            "See {} and {} then ![v]({}) [n]({}) {}",
            at(&tree, "out/v1/compare.png"),
            at(&tree, "other/compare.png"),
            link(tree.join("out/clip.mp4")),
            at(&tree, "out/notes.md"),
            at(&tree, "out/escape.png"),
        );
        let kept = media.keep(&said);
        assert_eq!(
            kept,
            format!(
                "See {} and {} then ![v]({}) [n]({}) {}",
                at(&home, "compare.png"),
                at(&home, "compare-2.png"),
                link(home.join("clip.mp4")),
                at(&tree, "out/notes.md"),
                at(&tree, "out/escape.png"),
            )
        );
        assert_eq!(fs::read(home.join("compare.png")).unwrap(), b"first");
        assert_eq!(fs::read(home.join("compare-2.png")).unwrap(), b"second");
        assert_eq!(fs::read(home.join("clip.mp4")).unwrap(), b"video");
        assert!(!home.join("notes.md").exists() && !home.join("escape.png").exists());
        assert_eq!(media.keep(&said), kept);
        let mut outcome = serde_json::json!({
            "status": "completed",
            "summary": at(&tree, "out/v1/compare.png"),
            "evidence": [at(&tree, "out/clip.mp4")],
            "items": [{"label": "second", "detail": at(&tree, "other/compare.png")}],
        });
        media.keep_outcome(&mut outcome);
        assert_eq!(outcome["summary"], at(&home, "compare.png"));
        assert_eq!(outcome["evidence"][0], at(&home, "clip.mp4"));
        assert_eq!(outcome["items"][0]["detail"], at(&home, "compare-2.png"));
        assert!(MadeMedia::for_run(&root, "plain", None, None).is_none());
    }

    #[test]
    fn images_an_ai_makes_in_its_own_folder_are_kept_with_the_conversation() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("app data");
        for id in [RunnerId::Codex, RunnerId::Gemini] {
            let profile = root.join("profiles").join(id.name());
            let folder = runner(id).made_media("talk-1").unwrap();
            let source = profile.join(&folder);
            fs::create_dir_all(&source).unwrap();
            fs::write(source.join("red apple.png"), id.name()).unwrap();
            fs::write(source.join("notes.md"), "private").unwrap();
            let media = MadeMedia::new(&root, id.name(), &profile, Some(folder)).unwrap();
            let home = root.join("agent-home").join(id.name()).join("media");
            let link = |path: PathBuf| Url::from_file_path(path).unwrap().to_string();
            let said = |base: &Path| {
                format!(
                    "Here: ![a]({}) and [notes]({}) and [gone]({})",
                    link(base.join("red apple.png")),
                    link(source.join("notes.md")),
                    link(source.join("gone.png")),
                )
            };
            assert_eq!(media.keep(&said(&source)), said(&home));
            assert_eq!(media.keep(&said(&home)), said(&home));
            assert_eq!(
                fs::read_to_string(home.join("red apple.png")).unwrap(),
                id.name()
            );
            assert!(!home.join("notes.md").exists());
            let partial = format!("![a]({}/red%20ap", link(source.clone()));
            assert_eq!(media.keep(&partial), partial);
        }
        assert!(runner(RunnerId::Claude).made_media("talk-1").is_none());
        let outside = runner(RunnerId::Codex).made_media("../../private");
        assert!(MadeMedia::new(&root, "t", &root, outside).is_none());
    }
}
