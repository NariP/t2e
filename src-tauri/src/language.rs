use crate::profile::ProfileRoot;
use rusqlite::Connection;
#[cfg(test)]
use std::cell::Cell;
use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Language {
    English,
    Korean,
}

impl Language {
    pub fn read(root: &Path) -> Self {
        window_language(&ProfileRoot(root.to_owned())).0
    }

    pub fn for_database(db: &Connection) -> Self {
        db.path()
            .and_then(|path| Path::new(path).parent())
            .filter(|root| !root.as_os_str().is_empty())
            .map_or_else(Self::system, Self::read)
    }

    pub fn system() -> Self {
        detected_system_language()
    }

    pub fn from_system_tag(tag: Option<&str>) -> Self {
        let is_korean = tag.is_some_and(|tag| {
            tag.get(..2)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case("ko"))
        });
        if is_korean {
            Self::Korean
        } else {
            Self::English
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::English => "en",
            Self::Korean => "ko",
        }
    }

    pub(crate) fn stored_text<T>(self, english: T, korean: T) -> T {
        match self {
            Self::English => english,
            Self::Korean => korean,
        }
    }

    pub fn text<T>(self, english: T, korean: T) -> T {
        match self {
            Self::English => english,
            Self::Korean => korean,
        }
    }
}

pub(crate) fn pack_code(settings: &serde_json::Value) -> Option<&str> {
    settings["languagePack"]
        .as_str()
        .filter(|code| !code.is_empty())
}

fn preference(root: &ProfileRoot) -> (Option<Language>, Option<String>) {
    let Ok(Some(settings)) = root.read("onboarding") else {
        return (None, None);
    };
    if let Some(code) = pack_code(&settings) {
        return (Some(Language::English), Some(code.to_owned()));
    }
    let language = match settings["language"].as_str() {
        Some("en") => Some(Language::English),
        Some("ko") => Some(Language::Korean),
        _ => None,
    };
    (language, None)
}

pub(crate) fn window_language(root: &ProfileRoot) -> (Language, Option<String>) {
    let (language, code) = preference(root);
    (language.unwrap_or_else(Language::system), code)
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct LanguagePack {
    code: String,
    name: String,
    entries: std::collections::BTreeMap<String, String>,
}

fn valid_code(code: &str) -> bool {
    let mut parts = code.split('-');
    let tag = parts.next().unwrap_or_default();
    !(code.len() > 35
        || !(2..=8).contains(&tag.len())
        || !tag.bytes().all(|c| c.is_ascii_alphabetic())
        || !parts.all(|part| {
            (1..=8).contains(&part.len()) && part.bytes().all(|c| c.is_ascii_alphanumeric())
        }))
}

fn load_pack(root: &Path, code: &str) -> Result<LanguagePack, String> {
    if !valid_code(code) {
        return Err("Invalid language tag".into());
    }
    let file = std::fs::File::open(root.join("language-packs").join(format!("{code}.json")))
        .map_err(|e| e.to_string())?;
    let pack: LanguagePack = serde_json::from_reader(file).map_err(|e| e.to_string())?;
    if pack.code != code || pack.name.trim().is_empty() {
        return Err("Invalid pack identity".into());
    }
    Ok(pack)
}

fn active_pack(root: &ProfileRoot) -> Option<LanguagePack> {
    let (_, code) = preference(root);
    load_pack(&root.0, &code?)
        .map_err(|error| eprintln!("Could not load the language pack: {error}"))
        .ok()
}

#[tauri::command(async)]
pub fn read_language_pack(
    root: tauri::State<'_, ProfileRoot>,
) -> Result<Option<LanguagePack>, String> {
    Ok(active_pack(&root))
}

#[cfg(not(test))]
fn detected_system_language() -> Language {
    Language::from_system_tag(first_preferred_language().as_deref())
}

#[cfg(all(not(test), target_os = "macos"))]
fn first_preferred_language() -> Option<String> {
    objc2_foundation::NSLocale::preferredLanguages()
        .firstObject()
        .map(|tag| tag.to_string())
}

#[cfg(all(not(test), not(target_os = "macos")))]
fn first_preferred_language() -> Option<String> {
    None
}

#[cfg(test)]
fn detected_system_language() -> Language {
    PRETENDED_SYSTEM.with(Cell::get)
}

#[cfg(test)]
thread_local! {
    static PRETENDED_SYSTEM: Cell<Language> = const { Cell::new(Language::English) };
}

#[cfg(test)]
pub(crate) fn pretend_system_language(language: Language) {
    PRETENDED_SYSTEM.with(|pretended| pretended.set(language));
}

#[derive(serde::Deserialize)]
struct Expressions<'a> {
    #[serde(borrow)]
    ko: Vec<&'a str>,
    #[serde(borrow)]
    en: Vec<&'a str>,
}

struct WordList {
    all: Vec<&'static str>,
    english_count: usize,
}

fn word_list(name: &str) -> &'static WordList {
    use std::collections::HashMap;
    use std::sync::LazyLock;
    static LISTS: LazyLock<HashMap<&str, WordList>> = LazyLock::new(|| {
        let data: HashMap<&str, Expressions> =
            serde_json::from_str(include_str!("../declarations/recognition.json"))
                .expect("Invalid recognition lists");
        data.into_iter()
            .map(|(key, mut terms)| {
                let english_count = terms.en.len();
                terms.en.extend(terms.ko);
                assert!(!terms.en.is_empty(), "Empty recognition list: {key}");
                (
                    key,
                    WordList {
                        all: terms.en,
                        english_count,
                    },
                )
            })
            .collect()
    });
    &LISTS[name]
}

pub(crate) fn words(name: &str) -> &'static [&'static str] {
    &word_list(name).all
}

pub(crate) fn english_words(name: &str) -> &'static [&'static str] {
    let list = word_list(name);
    &list.all[..list.english_count]
}

#[cfg(test)]
#[path = "language_tests.rs"]
mod tests;

pub mod packs;
