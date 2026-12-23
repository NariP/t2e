use serde_json::{json, Value};
use std::{
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};

const LIMIT: usize = 20;
const SCAN: usize = 400;
const WORDS: usize = 6;
const OPTIONS: &[&str] = &[
    "action",
    "name",
    "kind",
    "folder",
    "modifiedWithinDays",
    "limit",
    "open",
    "reveal",
    "path",
];
const KINDS: &[(&str, &str)] = &[
    ("app", "com.apple.application-bundle"),
    ("folder", "public.folder"),
    ("image", "public.image"),
    ("movie", "public.movie"),
    ("audio", "public.audio"),
    ("pdf", "com.adobe.pdf"),
    ("text", "public.text"),
    ("presentation", "public.presentation"),
    ("spreadsheet", "public.spreadsheet"),
    ("archive", "public.archive"),
];
const RUNS_CODE: &[&str] = &[
    "command",
    "tool",
    "sh",
    "zsh",
    "bash",
    "scpt",
    "scptd",
    "applescript",
    "workflow",
    "pkg",
    "mpkg",
    "jar",
    "terminal",
];

pub(super) struct Places {
    pub home: PathBuf,
    pub roots: Vec<PathBuf>,
    pub trusted_apps: Vec<PathBuf>,
}

impl Places {
    fn mac(home: PathBuf) -> Self {
        let apps = [
            PathBuf::from("/Applications"),
            PathBuf::from("/System/Applications"),
        ];
        let mut roots = vec![home.clone()];
        roots.extend(apps.clone());
        roots.extend([PathBuf::from("/Users/Shared"), PathBuf::from("/Volumes")]);
        Self {
            trusted_apps: apps
                .into_iter()
                .chain([home.join("Applications")])
                .collect(),
            home,
            roots,
        }
    }

    fn allows(&self, path: &Path) -> bool {
        let within = self
            .roots
            .iter()
            .find_map(|root| path.strip_prefix(root).ok());
        let inside = within.is_some();
        let hidden = within.is_some_and(|rest| {
            rest.components()
                .any(|part| part.as_os_str().to_string_lossy().starts_with('.'))
        });
        let private = path.starts_with(self.home.join("Library"));
        let within_bundle = path
            .ancestors()
            .skip(1)
            .any(|parent| parent.extension().is_some_and(|ext| ext == "app"));
        let blocked = path.extension().is_some_and(|ext| ext == "app")
            && super::is_blocked_app(&stem(path), "");
        inside && !hidden && !private && !within_bundle && !blocked
    }

    fn runs_code(&self, path: &Path) -> bool {
        let extension = path
            .extension()
            .map(|ext| ext.to_string_lossy().to_lowercase());
        match extension.as_deref() {
            Some("app") => !self.trusted_apps.iter().any(|dir| path.starts_with(dir)),
            Some(ext) => RUNS_CODE.contains(&ext),
            None => std::fs::metadata(path)
                .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0),
        }
    }
}

pub(super) struct Query {
    pub words: Vec<String>,
    pub kind: Option<&'static str>,
    pub folder: Option<PathBuf>,
    pub days: Option<u64>,
    pub limit: usize,
}

fn stem(path: &Path) -> String {
    path.file_stem()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn text<'a>(args: &'a Value, key: &str, max: usize) -> Result<Option<&'a str>, String> {
    match &args[key] {
        Value::Null => Ok(None),
        Value::String(value)
            if !value.trim().is_empty()
                && value.chars().count() <= max
                && !value.chars().any(char::is_control) =>
        {
            Ok(Some(value.trim()))
        }
        _ => Err(format!("{key} 값을 확인해 주세요.")),
    }
}

fn number(args: &Value, key: &str, max: u64) -> Result<Option<u64>, String> {
    match &args[key] {
        Value::Null => Ok(None),
        value => value
            .as_u64()
            .filter(|n| (1..=max).contains(n))
            .map(Some)
            .ok_or_else(|| format!("{key}는 1에서 {max} 사이여야 해요.")),
    }
}

fn flag(args: &Value, key: &str) -> Result<bool, String> {
    match &args[key] {
        Value::Null => Ok(false),
        Value::Bool(value) => Ok(*value),
        _ => Err(format!("{key}는 불리언이어야 해요.")),
    }
}

const SETTINGS_LINK: &str = "x-apple.systempreferences:";

/// A link the system itself defines for jumping to one pane of System Settings.
fn is_settings_link(raw: &str) -> bool {
    raw.strip_prefix(SETTINGS_LINK).is_some_and(|pane| {
        !pane.is_empty()
            && pane
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || "._?=&-".contains(ch))
    })
}

fn located(places: &Places, raw: &str) -> Result<PathBuf, String> {
    let path = match raw.strip_prefix("~/") {
        Some(rest) => places.home.join(rest),
        None if raw == "~" => places.home.clone(),
        None => PathBuf::from(raw),
    };
    if !path.is_absolute() || !places.allows(&path) {
        return Err("이 위치는 찾거나 열 수 없어요.".into());
    }
    Ok(path)
}

fn query(places: &Places, args: &Value) -> Result<Query, String> {
    let words: Vec<String> = text(args, "name", 120)?
        .map(|name| name.split_whitespace().map(str::to_owned).collect())
        .unwrap_or_default();
    let kind = match text(args, "kind", 20)? {
        None => None,
        Some(kind) => Some(
            KINDS
                .iter()
                .find(|(name, _)| *name == kind)
                .map(|(_, uti)| *uti)
                .ok_or("kind는 app, folder, image, movie, audio, pdf, text, presentation, spreadsheet, archive 중 하나여야 해요.")?,
        ),
    };
    if words.is_empty() && kind.is_none() {
        return Err("name이나 kind 중 하나는 필요해요.".into());
    }
    if words.len() > WORDS {
        return Err("name은 낱말 여섯 개 이하로 줄여 주세요.".into());
    }
    Ok(Query {
        words,
        kind,
        folder: text(args, "folder", 1024)?
            .map(|folder| located(places, folder))
            .transpose()?,
        days: number(args, "modifiedWithinDays", 3650)?,
        limit: number(args, "limit", LIMIT as u64)?.unwrap_or(10) as usize,
    })
}

pub(super) fn predicate(query: &Query) -> String {
    let mut parts: Vec<String> = query
        .words
        .iter()
        .map(|word| {
            let safe: String = word
                .chars()
                .flat_map(|ch| match ch {
                    '"' | '\\' | '*' | '?' => vec!['\\', ch],
                    _ => vec![ch],
                })
                .collect();
            format!("(kMDItemDisplayName == \"*{safe}*\"cd || kMDItemFSName == \"*{safe}*\"cd)")
        })
        .collect();
    if let Some(kind) = query.kind {
        parts.push(format!("kMDItemContentTypeTree == \"{kind}\""));
    }
    if query.kind == Some("public.movie") {
        let sources: Vec<String> = TRANSPORT_STREAM
            .iter()
            .map(|ext| format!("kMDItemFSName != \"*.{ext}\"c"))
            .collect();
        parts.push(format!(
            "(kMDItemDurationSeconds > 0 || ({}))",
            sources.join(" && ")
        ));
    }
    if let Some(days) = query.days {
        parts.push(format!(
            "kMDItemFSContentChangeDate >= $time.today(-{days})"
        ));
    }
    parts.join(" && ")
}

const TRANSPORT_STREAM: &[&str] = &["ts", "mts", "cts"];
const STREAM_PACKET: usize = 188;
const STREAM_SYNC: u8 = 0x47;

/// The index files TypeScript sources as transport-stream video because they share extensions.
/// A real stream starts every 188-byte packet with the same sync byte.
fn mislabelled_movie(path: &Path) -> bool {
    use std::io::Read;
    let shares_extension = path
        .extension()
        .map(|ext| ext.to_string_lossy().to_lowercase())
        .is_some_and(|ext| TRANSPORT_STREAM.contains(&ext.as_str()));
    if !shares_extension {
        return false;
    }
    let mut start = [0u8; STREAM_PACKET + 1];
    let is_stream = std::fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut start))
        .is_ok_and(|()| start[0] == STREAM_SYNC && start[STREAM_PACKET] == STREAM_SYNC);
    !is_stream
}

fn closeness(path: &Path, wanted: &str) -> u8 {
    let name = stem(path).to_lowercase();
    if name == wanted {
        0
    } else if name.starts_with(wanted) {
        1
    } else {
        2
    }
}

fn modified(path: &Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |at| at.as_secs())
}

fn described(path: &Path) -> Value {
    let kind = if path.is_dir() && path.extension().is_none_or(|ext| ext != "app") {
        "folder".to_owned()
    } else {
        path.extension()
            .map(|ext| ext.to_string_lossy().to_lowercase())
            .unwrap_or_default()
    };
    json!({
        "name": path.file_name().map(|name| name.to_string_lossy()),
        "path": path,
        "kind": kind,
        "modifiedAt": modified(path),
    })
}

type Search<'a> = dyn Fn(&Query, &[PathBuf]) -> Result<Vec<PathBuf>, String> + 'a;
type SharedSearch<'a> = dyn Fn(&Query, &[PathBuf]) -> Result<Vec<PathBuf>, String> + Sync + 'a;
type Opener<'a> = dyn Fn(&Path, bool) -> Result<(), String> + 'a;

fn show(places: &Places, path: &Path, reveal: bool, opener: &Opener<'_>) -> Result<(), String> {
    if !reveal && places.runs_code(path) {
        return Err(
            "열면 실행되는 파일이에요. reveal을 true로 해서 Finder에서 보여 주기만 할 수 있어요."
                .into(),
        );
    }
    opener(path, reveal)
}

pub(super) fn execute(
    places: &Places,
    read_only: bool,
    args: &Value,
    search: &Search<'_>,
    opener: &Opener<'_>,
) -> Result<Value, String> {
    if args
        .as_object()
        .is_none_or(|o| o.keys().any(|key| !OPTIONS.contains(&key.as_str())))
    {
        return Err("지원하지 않는 찾기·열기 옵션입니다.".into());
    }
    let reveal = flag(args, "reveal")?;
    let wants_open = flag(args, "open")? || reveal;
    if args["action"] == "open" {
        if read_only {
            return Err("읽기 전용 대화에서는 파일이나 앱을 열 수 없어요.".into());
        }
        let wanted = text(args, "path", 1024)?.ok_or("path 값이 필요해요.")?;
        if is_settings_link(wanted) {
            opener(Path::new(wanted), false)?;
            return Ok(json!({"ok":true,"command":"open","opened":wanted,"revealed":false}));
        }
        let path = located(places, wanted)?;
        if !path.exists() {
            return Err("그 위치에 파일이 없어요. find로 다시 찾아 주세요.".into());
        }
        show(places, &path, reveal, opener)?;
        return Ok(json!({"ok":true,"command":"open","opened":path,"revealed":reveal}));
    }
    let query = query(places, args)?;
    let roots = query
        .folder
        .clone()
        .map_or_else(|| places.roots.clone(), |folder| vec![folder]);
    let wanted = query.words.join(" ").to_lowercase();
    let mut found: Vec<(u8, u64, PathBuf)> = search(&query, &roots)?
        .into_iter()
        .filter(|path| places.allows(path))
        .filter(|path| query.kind != Some("public.movie") || !mislabelled_movie(path))
        .take(SCAN)
        .map(|path| (closeness(&path, &wanted), modified(&path), path))
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)).then(a.2.cmp(&b.2)));
    found.dedup_by(|a, b| a.2 == b.2);
    let total = found.len();
    found.truncate(query.limit);
    let is_clear = found.len() == 1
        || (found.len() > 1 && found[0].0 == 0 && found[1].0 > 0 && !wanted.is_empty());
    let mut result = json!({
        "ok": true,
        "command": "find",
        "results": found.iter().map(|(_, _, path)| described(path)).collect::<Vec<_>>(),
        "more": total > found.len(),
    });
    if wants_open && !read_only {
        match found.first().filter(|_| is_clear) {
            Some((_, _, path)) => match show(places, path, reveal, opener) {
                Ok(()) => result["opened"] = json!(path),
                Err(reason) => result["notOpened"] = json!(reason),
            },
            None if found.is_empty() => {}
            None => {
                result["notOpened"] =
                    json!("비슷한 결과가 여러 개예요. 요청에 맞는 path를 골라 open으로 여세요.")
            }
        }
    }
    Ok(result)
}

fn spotlight(query: &Query, roots: &[PathBuf]) -> Result<Vec<PathBuf>, String> {
    spotlight_within(query, roots, Duration::from_secs(3))
}

fn spotlight_within(
    query: &Query,
    roots: &[PathBuf],
    budget: Duration,
) -> Result<Vec<PathBuf>, String> {
    use std::io::{BufRead, BufReader};
    let mut command = std::process::Command::new("/usr/bin/mdfind");
    for root in roots {
        command.arg("-onlyin").arg(root);
    }
    let mut child = command
        .arg(predicate(query))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|_| "파일 색인을 읽지 못했어요.")?;
    let stdout = child.stdout.take().ok_or("파일 색인을 읽지 못했어요.")?;
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if send.send(PathBuf::from(line)).is_err() {
                break;
            }
        }
    });
    let deadline = std::time::Instant::now() + budget;
    let mut paths = Vec::new();
    while paths.len() < SCAN {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        match receive.recv_timeout(left) {
            Ok(path) => paths.push(path),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Ok(paths)
}

fn launch(path: &Path, reveal: bool) -> Result<(), String> {
    let mut command = std::process::Command::new("/usr/bin/open");
    if reveal {
        command.arg("-R");
    }
    let done = command
        .arg(path)
        .stdin(std::process::Stdio::null())
        .status()
        .map_err(|_| "파일을 열지 못했어요.")?;
    if done.success() {
        Ok(())
    } else {
        Err("파일을 열지 못했어요.".into())
    }
}

const SUGGESTED_PER_WORD: usize = 3;
const SUGGESTED: usize = 12;
const TRIMS: usize = 2;

fn rank(path: &Path, wanted: &str) -> u8 {
    let is_app = path.extension().is_some_and(|ext| ext == "app");
    match (closeness(path, wanted), is_app) {
        (0, _) => 0,
        (_, true) => 1,
        (1, false) => 2,
        _ => 3,
    }
}

fn named(places: &Places, word: &str, search: &Search<'_>) -> Vec<PathBuf> {
    let query = Query {
        words: vec![word.to_owned()],
        kind: None,
        folder: None,
        days: None,
        limit: SUGGESTED_PER_WORD,
    };
    let wanted = word.to_lowercase();
    let mut found: Vec<(u8, u64, PathBuf)> = search(&query, &places.roots)
        .unwrap_or_default()
        .into_iter()
        .filter(|path| places.allows(path))
        .take(SCAN)
        .map(|path| (rank(&path, &wanted), modified(&path), path))
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)).then(a.2.cmp(&b.2)));
    found.dedup_by(|a, b| a.2 == b.2);
    found.truncate(SUGGESTED_PER_WORD);
    found.into_iter().map(|(_, _, path)| path).collect()
}

/// Files and apps whose names match the words of a request, best first.
pub(super) fn suggest(places: &Places, text: &str, search: &SharedSearch<'_>) -> Vec<Value> {
    let words: Vec<&str> = text
        .split_whitespace()
        .filter(|word| word.chars().count() >= 2 && !word.chars().any(char::is_control))
        .take(WORDS)
        .collect();
    let per_word: Vec<Vec<PathBuf>> = std::thread::scope(|scope| {
        let workers: Vec<_> = words
            .iter()
            .map(|word| {
                scope.spawn(move || {
                    let letters: Vec<char> = word.chars().collect();
                    (0..=TRIMS)
                        .filter(|cut| letters.len() - cut >= 2)
                        .map(|cut| letters[..letters.len() - cut].iter().collect::<String>())
                        .map(|tried| named(places, &tried, search))
                        .find(|found| !found.is_empty())
                        .unwrap_or_default()
                })
            })
            .collect();
        workers
            .into_iter()
            .map(|worker| worker.join().unwrap_or_default())
            .collect()
    });
    let mut paths: Vec<PathBuf> = Vec::new();
    for path in per_word.into_iter().flatten() {
        if !paths.contains(&path) {
            paths.push(path);
        }
    }
    paths.truncate(SUGGESTED);
    paths
        .iter()
        .map(|path| {
            let mut item = described(path);
            item.as_object_mut()
                .map(|fields| fields.remove("modifiedAt"));
            item
        })
        .collect()
}

pub(crate) fn suggested(text: &str, budget: Duration) -> Vec<Value> {
    let Some(home) = std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|_| !cfg!(test))
    else {
        return Vec::new();
    };
    suggest(&Places::mac(home), text, &|query, roots| {
        spotlight_within(query, roots, budget)
    })
}

pub(super) fn handles(args: &Value) -> bool {
    matches!(args["action"].as_str(), Some("find" | "open"))
}

pub(super) fn run(read_only: bool, args: &Value) -> Result<Value, String> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|_| !cfg!(test))
        .ok_or("홈 폴더를 찾지 못했어요.")?;
    execute(&Places::mac(home), read_only, args, &spotlight, &launch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn places(root: &Path) -> Places {
        Places {
            home: root.join("home"),
            roots: vec![root.join("home"), root.join("apps")],
            trusted_apps: vec![root.join("apps")],
        }
    }

    fn touch(path: &Path) -> PathBuf {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "fixture").unwrap();
        path.to_owned()
    }

    #[test]
    fn find_builds_an_index_query_from_structured_conditions() {
        let temp = tempfile::tempdir().unwrap();
        let places = places(temp.path());
        let built = query(
            &places,
            &json!({"name":"final \"cut*\"","kind":"movie","modifiedWithinDays":7}),
        )
        .unwrap();
        assert_eq!(
            predicate(&built),
            "(kMDItemDisplayName == \"*final*\"cd || kMDItemFSName == \"*final*\"cd) && (kMDItemDisplayName == \"*\\\"cut\\*\\\"*\"cd || kMDItemFSName == \"*\\\"cut\\*\\\"*\"cd) && kMDItemContentTypeTree == \"public.movie\" && (kMDItemDurationSeconds > 0 || (kMDItemFSName != \"*.ts\"c && kMDItemFSName != \"*.mts\"c && kMDItemFSName != \"*.cts\"c)) && kMDItemFSContentChangeDate >= $time.today(-7)"
        );
        for bad in [
            json!({}),
            json!({"kind":"secret"}),
            json!({"name":"a","limit":99}),
            json!({"name":"a","folder":"/etc"}),
            json!({"name":"a","query":"raw"}),
        ] {
            let mut args = bad;
            args["action"] = json!("find");
            assert!(execute(&places, false, &args, &|_, _| Ok(vec![]), &|_, _| Ok(())).is_err());
        }
    }

    #[test]
    fn find_opens_only_a_clear_match_and_hides_private_places() {
        let temp = tempfile::tempdir().unwrap();
        let places = places(temp.path());
        let home = temp.path().join("home");
        let exact = touch(&home.join("Movies/report.mov"));
        let other = touch(&home.join("Movies/report draft.mov"));
        let hidden = touch(&home.join(".cache/report.mov"));
        let private = touch(&home.join("Library/report.mov"));
        let inside = touch(&temp.path().join("apps/Tool.app/Contents/report.mov"));
        let outside = touch(&temp.path().join("elsewhere/report.mov"));
        let all = vec![
            other.clone(),
            hidden,
            private,
            inside,
            outside,
            exact.clone(),
        ];
        let opened = RefCell::new(Vec::new());
        let opener = |path: &Path, reveal: bool| {
            opened.borrow_mut().push((path.to_owned(), reveal));
            Ok(())
        };
        let found = execute(
            &places,
            false,
            &json!({"action":"find","name":"report","open":true}),
            &|_, roots| {
                assert_eq!(roots, places.roots);
                Ok(all.clone())
            },
            &opener,
        )
        .unwrap();
        let names: Vec<&str> = found["results"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["report.mov", "report draft.mov"]);
        assert_eq!(found["opened"], json!(exact));
        assert_eq!(*opened.borrow(), [(exact.clone(), false)]);

        opened.borrow_mut().clear();
        let both = vec![other.clone(), touch(&home.join("Movies/report final.mov"))];
        let unclear = execute(
            &places,
            false,
            &json!({"action":"find","name":"report","open":true}),
            &|_, _| Ok(both.clone()),
            &opener,
        )
        .unwrap();
        assert!(unclear["opened"].is_null() && unclear["notOpened"].is_string());
        let looked = execute(
            &places,
            true,
            &json!({"action":"find","name":"report","open":true}),
            &|_, _| Ok(vec![exact.clone()]),
            &opener,
        )
        .unwrap();
        assert!(looked["opened"].is_null());
        assert!(opened.borrow().is_empty());
    }

    #[test]
    fn open_refuses_files_that_run_code_but_can_reveal_them() {
        let temp = tempfile::tempdir().unwrap();
        let places = places(temp.path());
        let home = temp.path().join("home");
        let script = touch(&home.join("run.command"));
        let note = touch(&home.join("note.txt"));
        std::fs::create_dir_all(home.join("Downloads/Loose.app")).unwrap();
        std::fs::create_dir_all(temp.path().join("apps/Tool.app")).unwrap();
        let opened = RefCell::new(Vec::new());
        let opener = |path: &Path, reveal: bool| {
            opened.borrow_mut().push((path.to_owned(), reveal));
            Ok(())
        };
        let open = |path: &Path, reveal: bool, read_only: bool| {
            execute(
                &places,
                read_only,
                &json!({"action":"open","path":path,"reveal":reveal}),
                &|_, _| Ok(vec![]),
                &opener,
            )
        };
        assert!(open(&script, false, false).is_err());
        assert!(open(&home.join("Downloads/Loose.app"), false, false).is_err());
        assert!(open(&home.join("missing.txt"), false, false).is_err());
        assert!(open(&note, false, true).is_err());
        assert!(opened.borrow().is_empty());
        open(&script, true, false).unwrap();
        open(&note, false, false).unwrap();
        open(&temp.path().join("apps/Tool.app"), false, false).unwrap();
        assert_eq!(opened.borrow().len(), 3);
        assert_eq!(opened.borrow()[0], (script, true));
    }

    #[test]
    fn open_follows_a_system_settings_link_and_no_other_scheme() {
        let temp = tempfile::tempdir().unwrap();
        let places = places(temp.path());
        let opened = RefCell::new(Vec::new());
        let opener = |path: &Path, reveal: bool| {
            opened.borrow_mut().push((path.to_owned(), reveal));
            Ok(())
        };
        let link = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";
        let result = execute(
            &places,
            false,
            &json!({"action":"open","path":link}),
            &|_, _| Ok(vec![]),
            &opener,
        )
        .unwrap();
        assert_eq!(result["opened"], link);
        assert_eq!(*opened.borrow(), [(PathBuf::from(link), false)]);
        for refused in [
            "x-apple.systempreferences:",
            "x-apple.systempreferences:pane with space",
            "https://example.test/",
            "file:///etc/hosts",
            "other-scheme:anything",
        ] {
            let args = json!({"action":"open","path":refused});
            assert!(
                execute(&places, false, &args, &|_, _| Ok(vec![]), &opener).is_err(),
                "{refused}"
            );
        }
        let read_only = json!({"action":"open","path":link});
        assert!(execute(&places, true, &read_only, &|_, _| Ok(vec![]), &opener).is_err());
        assert_eq!(opened.borrow().len(), 1);
    }

    #[test]
    fn find_drops_source_files_the_index_calls_movies() {
        let temp = tempfile::tempdir().unwrap();
        let places = places(temp.path());
        let home = temp.path().join("home");
        let code = touch(&home.join("src/clip.ts"));
        let module = touch(&home.join("src/clip.d.mts"));
        let stream = home.join("Movies/clip.ts");
        std::fs::create_dir_all(stream.parent().unwrap()).unwrap();
        let mut packets = vec![0u8; STREAM_PACKET * 2];
        packets[0] = STREAM_SYNC;
        packets[STREAM_PACKET] = STREAM_SYNC;
        std::fs::write(&stream, packets).unwrap();
        let movie = touch(&home.join("Movies/clip.mov"));
        let all = [code.clone(), module, stream.clone(), movie.clone()];
        let listed = |args: Value| {
            let found = execute(&places, false, &args, &|_, _| Ok(all.to_vec()), &|_, _| {
                Ok(())
            })
            .unwrap();
            let mut paths: Vec<_> = found["results"]
                .as_array()
                .unwrap()
                .iter()
                .map(|item| item["path"].clone())
                .collect();
            paths.sort_by_key(|path| path.to_string());
            paths
        };
        let mut movies = vec![json!(movie), json!(stream)];
        movies.sort_by_key(|path| path.to_string());
        assert_eq!(
            listed(json!({"action":"find","name":"clip","kind":"movie"})),
            movies
        );
        assert_eq!(
            listed(json!({"action":"find","name":"clip"})).len(),
            4,
            "a search by name alone still lists source files"
        );
    }

    #[test]
    fn suggest_finds_each_word_trims_endings_and_ranks_apps_early() {
        let temp = tempfile::tempdir().unwrap();
        let places = places(temp.path());
        let home = temp.path().join("home");
        let app = temp.path().join("apps/Fixture Notes.app");
        std::fs::create_dir_all(&app).unwrap();
        let exact = touch(&home.join("Docs/notes.txt"));
        let prefix = touch(&home.join("Docs/notes draft.txt"));
        let loose = touch(&home.join("Docs/old notes.txt"));
        let hidden = touch(&home.join(".cache/notes.txt"));
        let plan = touch(&home.join("Docs/plan.pdf"));
        let asked = std::sync::Mutex::new(Vec::new());
        let search = |query: &Query, _: &[PathBuf]| {
            let word = query.words[0].clone();
            asked.lock().unwrap().push(word.clone());
            Ok(match word.as_str() {
                "notes" => vec![
                    loose.clone(),
                    hidden.clone(),
                    prefix.clone(),
                    app.clone(),
                    exact.clone(),
                ],
                "plan" => vec![plan.clone(), exact.clone()],
                _ => vec![],
            })
        };
        let found = suggest(&places, "a notes planxy 여섯글자넘는말 notes", &search);
        assert!(suggest(&places, "  ", &search).is_empty());
        let paths: Vec<_> = found.iter().map(|item| item["path"].clone()).collect();
        assert_eq!(
            paths,
            [json!(exact), json!(app), json!(prefix), json!(plan)],
            "three per word, exact name then app then prefix; repeats dropped"
        );
        assert_eq!(
            found[0],
            json!({"name":"notes.txt","path":exact,"kind":"txt"})
        );
        let mut asked = asked.into_inner().unwrap();
        asked.sort();
        assert_eq!(
            asked,
            [
                "notes",
                "notes",
                "plan",
                "planx",
                "planxy",
                "여섯글자넘",
                "여섯글자넘는",
                "여섯글자넘는말"
            ],
            "one-letter words are skipped and an unmatched word loses up to two endings"
        );
    }
}
