use super::{files, send_held};
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    time::SystemTime,
};

type Stamp = (u64, SystemTime);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Held {
    File {
        path: PathBuf,
        stamp: Option<Stamp>,
    },
    Message {
        to: String,
        app: String,
        body: String,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum NotRun {
    Changed,
    Failed(String),
}

fn stamp(path: &Path) -> Option<Stamp> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.len(), meta.modified().ok()?))
}

impl Held {
    pub(crate) fn by(result: &Result<Value, String>) -> Option<Self> {
        let result = result.as_ref().ok()?;
        let message = &result["waitingMessage"];
        if message.is_object() {
            let text = |key: &str| message[key].as_str().unwrap_or_default().to_owned();
            return Some(Self::Message {
                to: text("to"),
                app: text("app"),
                body: text("body"),
            });
        }
        let path = PathBuf::from(result["waiting"].as_str()?);
        Some(Self::File {
            stamp: stamp(&path),
            path,
        })
    }

    pub(crate) fn name(&self) -> String {
        match self {
            Self::File { path, .. } => path.file_name().map_or_else(
                || path.to_string_lossy().into_owned(),
                |name| name.to_string_lossy().into_owned(),
            ),
            Self::Message { to, .. } => to.clone(),
        }
    }

    pub(crate) fn place(&self) -> String {
        match self {
            Self::File { path, .. } => path.to_string_lossy().into_owned(),
            Self::Message { app, .. } => app.clone(),
        }
    }

    pub(crate) fn body(&self) -> Option<&str> {
        match self {
            Self::File { .. } => None,
            Self::Message { body, .. } => Some(body),
        }
    }

    pub(crate) fn run(&self, root: &Path, org: &str, thread: &str) -> Result<(), NotRun> {
        self.run_with(&files::run_offered, &|body| {
            send_held(root, org, thread, body)
        })
    }

    fn run_with(
        &self,
        open: &dyn Fn(&Path) -> Result<(), String>,
        send: &dyn Fn(&str) -> Result<(), NotRun>,
    ) -> Result<(), NotRun> {
        match self {
            Self::File { path, stamp: kept } => {
                if kept.is_none() || stamp(path) != *kept {
                    return Err(NotRun::Changed);
                }
                open(path).map_err(NotRun::Failed)
            }
            Self::Message { body, .. } => send(body),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::RefCell;

    #[test]
    fn a_held_action_runs_what_was_shown_and_nothing_that_changed() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("setup.command");
        std::fs::write(&file, "fixture").unwrap();
        let ran = RefCell::new(Vec::new());
        let open = |path: &Path| {
            ran.borrow_mut().push(path.to_string_lossy().into_owned());
            Ok(())
        };
        let send = |body: &str| {
            ran.borrow_mut().push(body.to_owned());
            Err(NotRun::Failed("late".into()))
        };
        assert_eq!(Held::by(&Ok(json!({"ok":true,"opened":file}))), None);
        assert_eq!(Held::by(&Err("no".into())), None);

        let held = Held::by(&Ok(json!({"ok":true,"waiting":file}))).unwrap();
        assert_eq!((held.name().as_str(), held.body()), ("setup.command", None));
        assert_eq!(held.run_with(&open, &send), Ok(()));
        std::fs::write(&file, "something else").unwrap();
        assert_eq!(held.run_with(&open, &send), Err(NotRun::Changed));
        std::fs::remove_file(&file).unwrap();
        let gone = Held::by(&Ok(json!({"ok":true,"waiting":file}))).unwrap();
        assert_eq!(gone.run_with(&open, &send), Err(NotRun::Changed));

        let message = json!({"to":"Sam","app":"example.chat","body":"See you at 7"});
        let held = Held::by(&Ok(json!({"ok":true,"waitingMessage":message}))).unwrap();
        assert_eq!(
            (held.name().as_str(), held.place().as_str()),
            ("Sam", "example.chat")
        );
        assert_eq!(
            held.run_with(&open, &send),
            Err(NotRun::Failed("late".into()))
        );
        assert_eq!(
            *ran.borrow(),
            [file.to_string_lossy().into_owned(), "See you at 7".into()]
        );
    }
}
