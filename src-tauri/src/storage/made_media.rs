use super::media;
use std::{
    fs,
    path::{Component, Path, PathBuf},
};
use tauri::Url;

const LIMIT: u64 = 64 * 1024 * 1024;

pub struct MadeMedia {
    made: PathBuf,
    home: PathBuf,
}

impl MadeMedia {
    pub fn new(root: &Path, thread: &str, profile: &Path, made: Option<PathBuf>) -> Option<Self> {
        let made = made.filter(|path| {
            path.components()
                .all(|part| matches!(part, Component::Normal(_)))
        })?;
        Some(Self {
            made: profile.join(made),
            home: root.join("agent-home").join(thread).join("media"),
        })
    }

    pub fn keep(&self, text: &str) -> String {
        let encoded = |path: &Path| Url::from_file_path(path).ok().map(String::from);
        let mut text = text.to_owned();
        if let (Some(from), Some(to)) = (encoded(&self.made), encoded(&self.home)) {
            text = self.replace(&text, &from, &to);
        }
        self.replace(
            &text,
            &self.made.to_string_lossy(),
            &self.home.to_string_lossy(),
        )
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
        let source = self.made.join(name);
        let info = fs::symlink_metadata(&source).ok()?;
        if !info.is_file() || info.len() > LIMIT {
            return None;
        }
        let target = self.home.join(name);
        if fs::symlink_metadata(&target).is_ok_and(|old| old.is_file() && old.len() == info.len()) {
            return Some(());
        }
        fs::create_dir_all(&self.home).ok()?;
        fs::copy(source, target).ok().map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{onboarding::RunnerId, runners::runner};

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
