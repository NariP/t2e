use crate::profile::ProfileRoot;
use rusqlite::Connection;
use std::path::Path;

#[derive(Clone, Copy)]
pub(super) enum Language {
    English,
    Korean,
}

impl Language {
    pub(super) fn read(root: &Path) -> Self {
        let settings = ProfileRoot(root.to_owned()).read("onboarding");
        match settings {
            Ok(Some(settings)) if settings["language"] == "ko" => Self::Korean,
            _ => Self::English,
        }
    }

    pub(super) fn for_database(db: &Connection) -> Self {
        db.path()
            .and_then(|path| Path::new(path).parent())
            .filter(|root| !root.as_os_str().is_empty())
            .map_or(Self::English, Self::read)
    }

    pub(super) fn text<'a>(self, english: &'a str, korean: &'a str) -> &'a str {
        match self {
            Self::English => english,
            Self::Korean => korean,
        }
    }
}
