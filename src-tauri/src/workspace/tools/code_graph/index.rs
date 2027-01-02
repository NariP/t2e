use super::extract::{extract, Facts};
use super::Result;
use crate::{err, git_pool, organizations::project_git};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
};

pub(super) struct File {
    pub path: String,
    pub repo: usize,
    pub prefixed: bool,
    pub lang: &'static str,
    pub dirty: bool,
    pub facts: Arc<Facts>,
}
pub(super) struct Index {
    pub files: Vec<File>,
    pub count: usize,
    pub dirty: usize,
}
fn language(path: &str) -> Option<&'static str> {
    match path.rsplit_once('.')?.1 {
        "js" | "jsx" | "mjs" | "cjs" => Some("js"),
        "ts" | "tsx" => Some("ts"),
        "rs" => Some("rs"),
        "go" => Some("go"),
        "py" => Some("py"),
        _ => None,
    }
}
fn allowed(path: &str) -> bool {
    !path.split('/').any(|piece| {
        piece.starts_with('.')
            || matches!(
                piece,
                "node_modules" | "target" | "dist" | "build" | "vendor"
            )
    })
}

fn git(dir: &Path, args: &[&str]) -> Result<Vec<u8>> {
    let _slot = git_pool::acquire();
    let out = git_pool::command()
        .env("GIT_NO_LAZY_FETCH", "1")
        .current_dir(dir)
        .args(["-c", "core.fsmonitor=false", "--no-optional-locks"])
        .args(args)
        .output()
        .map_err(err)?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).into_owned());
    }
    Ok(out.stdout)
}

fn tracked(dir: &Path) -> Result<BTreeMap<String, Option<String>>> {
    let mut paths = BTreeMap::new();
    let tree = git(dir, &["ls-tree", "-rz", "HEAD"]).or_else(|e| {
        if git(dir, &["rev-parse", "--verify", "HEAD"]).is_ok() {
            Err(e)
        } else {
            Ok(vec![])
        }
    })?;
    for row in tree
        .split(|v| *v == 0)
        .filter_map(|s| std::str::from_utf8(s).ok())
    {
        let Some((meta, path)) = row.split_once('\t') else {
            continue;
        };
        if meta.starts_with("100") && allowed(path) && language(path).is_some() {
            paths.insert(
                path.to_owned(),
                meta.split_whitespace().nth(2).map(str::to_owned),
            );
        }
    }
    let status = git(
        dir,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=normal",
            "--no-renames",
        ],
    )?;
    for row in status
        .split(|v| *v == 0)
        .filter_map(|s| std::str::from_utf8(s).ok())
    {
        let Some(path) = row.get(3..) else { continue };
        if !allowed(path) {
            continue;
        }
        if path.ends_with('/') {
            let entries = git(
                dir,
                &[
                    "ls-files",
                    "--others",
                    "--exclude-standard",
                    "-z",
                    "--",
                    path,
                ],
            )?;
            for name in entries
                .split(|v| *v == 0)
                .filter_map(|s| std::str::from_utf8(s).ok())
            {
                if allowed(name) && language(name).is_some() {
                    paths.insert(name.to_owned(), None);
                }
            }
        } else if language(path).is_some() {
            paths.remove(path);
            if !row.starts_with(" D") {
                paths.insert(path.into(), None);
            }
        }
    }
    Ok(paths)
}

fn walk(root: &Path, dir: &Path, paths: &mut BTreeMap<String, Option<String>>) {
    let Ok(children) = fs::read_dir(dir) else {
        return;
    };
    for item in children.flatten() {
        let path = item.path();
        let Some(name) = path.strip_prefix(root).ok().and_then(Path::to_str) else {
            continue;
        };
        if !allowed(name) {
            continue;
        }
        let Ok(kind) = item.file_type() else { continue };
        if kind.is_dir() {
            walk(root, &path, paths)
        } else if kind.is_file() && language(name).is_some() {
            paths.insert(name.into(), None);
        }
    }
}

const PARSER_VERSION: u8 = 1;
const CAP: usize = 8000;
#[derive(Default)]
struct Cache {
    blobs: HashMap<String, Arc<Facts>>,
    order: VecDeque<String>,
}
type Shared = Arc<Mutex<Cache>>;
static RECENT: LazyLock<Mutex<VecDeque<(PathBuf, Shared)>>> = LazyLock::new(Default::default);

fn cache(path: &Path) -> Shared {
    let mut recent = RECENT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(pos) = recent.iter().position(|(p, _)| p == path) {
        let entry = recent.remove(pos).unwrap();
        let shared = entry.1.clone();
        recent.push_back(entry);
        return shared;
    }
    let mut cache = Cache::default();
    if let Some(rows) = (!path.is_symlink())
        .then(|| fs::read(path))
        .transpose()
        .ok()
        .flatten()
        .and_then(|data| serde_json::from_slice::<Vec<(String, Facts)>>(&data).ok())
    {
        for (key, value) in rows.into_iter().rev().take(CAP).rev() {
            cache.order.push_back(key.clone());
            cache.blobs.insert(key, Arc::new(value));
        }
    }
    let shared = Arc::new(Mutex::new(cache));
    recent.push_back((path.into(), shared.clone()));
    if recent.len() > 4 {
        recent.pop_front();
    }
    shared
}

fn persist(path: &Path, cache: &Cache) -> Result<()> {
    use std::io::Write;
    let rows: Vec<_> = cache
        .order
        .iter()
        .filter_map(|k| cache.blobs.get(k).map(|f| (k, f.as_ref())))
        .collect();
    let temp = path.with_file_name(format!(".tmp-{}", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = std::io::BufWriter::new(fs::File::create_new(&temp).map_err(err)?);
        serde_json::to_writer(&mut file, &rows).map_err(err)?;
        file.flush().map_err(err)?;
        fs::rename(&temp, path).map_err(err)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

fn read(dir: &Path, path: &str) -> Option<Vec<u8>> {
    let file = dir.join(path);
    let meta = file.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 256 * 1024 || !file.canonicalize().ok()?.starts_with(dir) {
        return None;
    }
    let bytes = fs::read(file).ok()?;
    (bytes.len() <= 256 * 1024 && !bytes.contains(&0)).then_some(bytes)
}

fn repository(index: &mut Index, folder: &Path, dir: &Path, storage: &Path) -> Result<()> {
    let mut paths = BTreeMap::new();
    let is_git = dir.join(".git").exists();
    let common = if is_git {
        let name = String::from_utf8(git(dir, &["rev-parse", "--git-common-dir"])?).map_err(err)?;
        paths = tracked(dir)?;
        dir.join(name.trim_end_matches('\n'))
            .canonicalize()
            .map_err(err)?
    } else {
        walk(dir, dir, &mut paths);
        dir.into()
    };
    let digest = format!(
        "{:x}",
        Sha256::digest(common.as_os_str().as_encoded_bytes())
    );
    let path = storage.join(format!("code-graph-{}.json", &digest[..16]));
    let shared = cache(&path);
    let mut cache = shared.lock().unwrap_or_else(|e| e.into_inner());
    let mut changed = false;
    for (name, oid) in paths {
        let Some(lang) = language(&name) else {
            continue;
        };
        let dirty = is_git && oid.is_none();
        let mut data = None;
        let hash = if let Some(hash) = oid {
            hash
        } else {
            let Some(bytes) = read(dir, &name) else {
                continue;
            };
            let hash = format!("{:x}", Sha256::digest(&bytes));
            data = Some(bytes);
            hash
        };
        let key = format!("{PARSER_VERSION}:{lang}:{hash}");
        let facts = if let Some(hit) = cache.blobs.get(&key) {
            hit.clone()
        } else {
            let Some(bytes) = data.or_else(|| read(dir, &name)) else {
                continue;
            };
            let Ok(source) = std::str::from_utf8(&bytes) else {
                continue;
            };
            let facts = Arc::new(extract(source, lang));
            if cache.order.len() >= CAP {
                if let Some(first) = cache.order.pop_front() {
                    cache.blobs.remove(&first);
                }
            }
            cache.order.push_back(key.clone());
            cache.blobs.insert(key, facts.clone());
            changed = true;
            facts
        };
        let relative = dir.strip_prefix(folder).map_err(err)?.join(name);
        index.files.push(File {
            path: relative.to_string_lossy().into(),
            repo: index.count,
            prefixed: dir != folder,
            lang,
            dirty,
            facts,
        });
        index.dirty += usize::from(dirty);
    }
    index.count += 1;
    if changed || !path.exists() {
        persist(&path, &cache)?
    }
    Ok(())
}

pub(super) fn build(root: &Path, folder: &Path) -> Result<Index> {
    let folder = folder.canonicalize().map_err(err)?;
    if !folder.is_dir() {
        return Err("Choose a project folder.".into());
    }
    let mut storage = root.to_owned();
    for part in ["managed", "cache"] {
        storage.push(part);
        if storage.is_symlink() {
            return Err("Invalid cache directory.".into());
        }
        fs::create_dir_all(&storage).map_err(err)?;
    }
    let mut dirs = if folder.join(".git").exists() {
        vec![]
    } else {
        project_git::repositories(&folder, 3, 16)
    };
    dirs.retain(|d| {
        d.strip_prefix(&folder)
            .is_ok_and(|p| allowed(&p.to_string_lossy()))
    });
    if dirs.is_empty() {
        dirs.push(folder.clone())
    }
    let mut index = Index {
        files: vec![],
        count: 0,
        dirty: 0,
    };
    for dir in dirs {
        repository(&mut index, &folder, &dir, &storage)?
    }
    Ok(index)
}
