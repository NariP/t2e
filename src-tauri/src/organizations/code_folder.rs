use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};

pub(super) const MAX_FILES: usize = 5000;
const TEXT_LIMIT: usize = 256 * 1024;
const SKIPPED: [&str; 3] = ["node_modules", "target", "__pycache__"];

pub(super) fn listing(dir: &Path, cap: usize) -> (Vec<String>, bool) {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    let mut stack = vec![(dir.to_path_buf(), String::new())];
    while let Some((folder, prefix)) = stack.pop() {
        let Ok(real) = folder.canonicalize() else {
            continue;
        };
        if !seen.insert(real) {
            continue;
        }
        let Ok(entries) = fs::read_dir(&folder) else {
            continue;
        };
        let mut entries: Vec<_> = entries
            .flatten()
            .filter_map(|e| Some((e.file_name().into_string().ok()?, e.path())))
            .filter(|(name, _)| !name.starts_with('.'))
            .collect();
        entries.sort();
        for (name, path) in entries.into_iter().rev() {
            let Ok(meta) = fs::metadata(&path) else {
                continue;
            };
            let relative = format!("{prefix}{name}");
            if meta.is_dir() {
                if !SKIPPED.contains(&name.as_str()) {
                    stack.push((path, format!("{relative}/")));
                }
            } else if meta.is_file() {
                if found.len() == cap {
                    found.sort();
                    return (found, true);
                }
                found.push(relative);
            }
        }
    }
    found.sort();
    (found, false)
}

pub(super) fn locate(path: &str, folders: &[PathBuf]) -> Result<PathBuf, String> {
    if path.is_empty() || path.chars().any(char::is_control) {
        return Err("파일을 선택해 주세요.".into());
    }
    let wanted = Path::new(path);
    if wanted.is_absolute() {
        return Ok(wanted.to_path_buf());
    }
    let mut places = folders.iter().map(|folder| folder.join(wanted));
    let first = places.next().ok_or("볼 폴더가 없어요.")?;
    Ok(std::iter::once(first.clone())
        .chain(places)
        .find(|place| place.exists())
        .unwrap_or(first))
}

pub(super) fn within(path: &str, folders: &[PathBuf]) -> bool {
    let Ok(location) = locate(path, folders) else {
        return false;
    };
    let Ok(real) = location.canonicalize() else {
        return Path::new(path)
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)));
    };
    folders
        .iter()
        .filter_map(|folder| folder.canonicalize().ok())
        .any(|folder| real.starts_with(folder))
}

pub(super) fn read(path: &Path) -> Result<Option<Value>, String> {
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    if !meta.is_file() {
        return Err("파일만 열 수 있어요.".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| file.take(TEXT_LIMIT as u64 + 1).read_to_end(&mut bytes))
        .map_err(|e| e.to_string())?;
    let truncated = bytes.len() > TEXT_LIMIT;
    bytes.truncate(TEXT_LIMIT);
    if bytes.contains(&0) {
        return Ok(Some(json!({"skipped":"binary"})));
    }
    let text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(e) if truncated && e.utf8_error().error_len().is_none() => {
            let end = e.utf8_error().valid_up_to();
            let mut bytes = e.into_bytes();
            bytes.truncate(end);
            String::from_utf8(bytes).map_err(|e| e.to_string())?
        }
        Err(_) => return Ok(Some(json!({"skipped":"binary"}))),
    };
    Ok(Some(if truncated {
        json!({"text":text,"truncated":true})
    } else {
        json!({ "text": text })
    }))
}
