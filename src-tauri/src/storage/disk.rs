use rustix::fs::{openat, unlinkat, AtFlags, Mode, OFlags};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::{self, Write},
    os::unix::fs::MetadataExt,
    path::Path,
};

pub type Result<T> = std::result::Result<T, String>;
const GROUPS: [&str; 5] = ["cache", "temp", "media", "sessions", "attachments"];
const THRESHOLD: u64 = 2_000_000_000;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[cfg_attr(test, ts(rename = "DiskUsageItem"))]
pub struct Item {
    pub id: String,
    pub bytes: u64,
    pub busy: bool,
    #[serde(skip)]
    stamp: (u64, u64, i64, i64),
}

#[derive(Serialize)]
pub struct Report {
    pub items: Vec<Item>,
    pub totals: BTreeMap<String, u64>,
    pub reclaimable: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Plan {
    pub items: Vec<Item>,
    #[serde(skip)]
    selected: Vec<String>,
}

#[derive(Deserialize)]
struct Session {
    archived: bool,
    attachments: Vec<String>,
}

use crate::err as error;

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.contains(['/', '\\', '\0'])
        && !name.chars().any(char::is_control)
}

fn folder(root: &Path, group: &str) -> Result<Option<File>> {
    let base = File::open(root).map_err(error)?;
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW;
    let managed = match openat(&base, "managed", flags, Mode::empty()) {
        Ok(fd) => fd,
        Err(rustix::io::Errno::NOENT) => return Ok(None),
        Err(e) => return Err(error(e)),
    };
    match openat(&managed, group, flags, Mode::empty()) {
        Ok(fd) => Ok(Some(fd.into())),
        Err(rustix::io::Errno::NOENT) => Ok(None),
        Err(e) => Err(error(e)),
    }
}

fn open_item(dir: &File, name: &str) -> Result<File> {
    if !valid_name(name) {
        return Err("Invalid storage item name".into());
    }
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK;
    openat(dir, name, flags, Mode::empty())
        .map(File::from)
        .map_err(error)
}

fn item(file: &File, id: String) -> Result<Option<Item>> {
    let m = file.metadata().map_err(error)?;
    if !m.is_file() {
        return Ok(None);
    }
    let busy = m.nlink() != 1
        || match file.try_lock() {
            Ok(()) => {
                file.unlock().map_err(error)?;
                false
            }
            Err(std::fs::TryLockError::WouldBlock) => true,
            Err(std::fs::TryLockError::Error(e)) => return Err(error(e)),
        };
    Ok(Some(Item {
        id,
        bytes: m.len(),
        busy,
        stamp: (m.dev(), m.ino(), m.ctime(), m.ctime_nsec()),
    }))
}

pub fn inventory(root: &Path) -> Result<Report> {
    let mut report = Report {
        items: vec![],
        totals: BTreeMap::new(),
        reclaimable: 0,
    };
    for group in GROUPS {
        let total = report.totals.entry(group.to_owned()).or_default();
        let Some(dir) = folder(root, group)? else {
            continue;
        };
        let mut iterator = rustix::fs::Dir::read_from(&dir).map_err(error)?;
        while let Some(entry) = iterator.read() {
            let entry = entry.map_err(error)?;
            let Ok(name) = entry.file_name().to_str() else {
                continue;
            };
            if !valid_name(name)
                || matches!(
                    entry.file_type(),
                    rustix::fs::FileType::Symlink | rustix::fs::FileType::Directory
                )
            {
                continue;
            }
            let file = open_item(&dir, name)?;
            if let Some(mut record) = item(&file, format!("{group}/{name}"))? {
                if group == "sessions" && !record.busy {
                    record.busy = !read_session(&file).is_ok_and(|s| s.archived);
                }
                *total = total.saturating_add(record.bytes);
                if matches!(group, "cache" | "temp") && !record.busy {
                    report.reclaimable = report.reclaimable.saturating_add(record.bytes);
                }
                report.items.push(record);
            }
        }
    }
    report.items.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(report)
}

fn read_session(file: &File) -> Result<Session> {
    serde_json::from_reader(file)
        .map_err(|_| "Session attachment references could not be read".into())
}

pub fn preview(root: &Path, selected: &[String]) -> Result<Plan> {
    if selected.is_empty() {
        return Err("Choose at least one item".into());
    }
    let report = inventory(root)?;
    let records: BTreeMap<_, _> = report
        .items
        .into_iter()
        .map(|v| (v.id.clone(), v))
        .collect();
    let mut ids: BTreeSet<_> = selected.iter().cloned().collect();
    for id in &ids {
        if id.starts_with("attachments/") || records.get(id).is_none_or(|i| i.busy) {
            return Err(format!("Unavailable storage item: {id}"));
        }
    }
    if ids.iter().any(|id| id.starts_with("sessions/")) {
        let directory = folder(root, "sessions")?.ok_or("Missing sessions folder")?;
        let mut preserved = BTreeSet::new();
        let mut candidates = BTreeSet::new();
        for id in records.keys() {
            if let Some(name) = id.strip_prefix("sessions/") {
                let session = read_session(&open_item(&directory, name)?)?;
                let refs = if ids.contains(id) {
                    &mut candidates
                } else {
                    &mut preserved
                };
                for attachment in session.attachments {
                    if !valid_name(&attachment) {
                        return Err("Invalid attachment reference".into());
                    }
                    refs.insert(format!("attachments/{attachment}"));
                }
            }
        }
        for id in candidates.difference(&preserved) {
            if records.get(id).is_some_and(|i| !i.busy) {
                ids.insert(id.clone());
            }
        }
    }
    Ok(Plan {
        selected: selected.to_vec(),
        items: ids.iter().map(|id| records[id].clone()).collect(),
    })
}

pub fn clean(root: &Path, plan: &Plan) -> Result<()> {
    if &preview(root, &plan.selected)? != plan {
        return Err("Storage changed. Review the selection again.".into());
    }
    let mut locked = vec![];
    for expected in &plan.items {
        let (group, name) = expected.id.split_once('/').ok_or("Invalid storage item")?;
        let dir = folder(root, group)?.ok_or("Storage directory disappeared")?;
        let file = open_item(&dir, name)?;
        file.try_lock().map_err(error)?;
        let stat = file.metadata().map_err(error)?;
        if (stat.dev(), stat.ino(), stat.ctime(), stat.ctime_nsec()) != expected.stamp {
            return Err("Storage changed while preparing cleanup".into());
        }
        locked.push((group == "attachments", dir, name, file));
    }
    locked.sort_by_key(|(is_attachment, ..)| *is_attachment);
    for (_, dir, name, _lock) in locked {
        unlinkat(&dir, name, AtFlags::empty()).map_err(error)?;
    }
    let latched: bool = load_or_default(root, "storage-notice.json")?;
    if latched && inventory(root)?.reclaimable < THRESHOLD {
        save(root, "storage-notice.json", &false)?;
    }
    Ok(())
}

pub fn load_or_default<T: serde::de::DeserializeOwned + Default>(
    root: &Path,
    name: &str,
) -> Result<T> {
    match File::open(root.join(name)) {
        Ok(file) => serde_json::from_reader(file).map_err(error),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(error(e)),
    }
}

pub fn save<T: Serialize>(root: &Path, name: &str, value: &T) -> Result<()> {
    let mut f = tempfile::NamedTempFile::new_in(root).map_err(error)?;
    serde_json::to_writer(&mut f, value).map_err(error)?;
    f.flush().map_err(error)?;
    f.as_file().sync_all().map_err(error)?;
    f.persist(root.join(name)).map_err(error)?;
    Ok(())
}

pub fn notice(root: &Path) -> Result<Option<u64>> {
    let bytes = inventory(root)?.reclaimable;
    let above = bytes >= THRESHOLD;
    let was_above: bool = load_or_default(root, "storage-notice.json")?;
    if above != was_above {
        save(root, "storage-notice.json", &above)?;
    }
    Ok((above && !was_above).then_some(bytes))
}

#[cfg(test)]
mod directory_tests {
    use super::*;
    #[test]
    fn rejects_symlinked_directories() {
        let profile = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::create_dir(profile.path().join("managed")).unwrap();
        std::os::unix::fs::symlink(outside.path(), profile.path().join("managed/cache")).unwrap();
        assert!(inventory(profile.path()).is_err());
    }
}
