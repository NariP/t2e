use crate::language::Language;
use semver::{Version, VersionReq};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    process::Command,
    sync::{Mutex, OnceLock},
};

pub(super) struct Choice {
    pub(super) path: PathBuf,
    notice: bool,
}

fn requirement() -> &'static VersionReq {
    static REQUIRED: OnceLock<VersionReq> = OnceLock::new();
    REQUIRED.get_or_init(|| {
        let package: serde_json::Value =
            serde_json::from_str(include_str!("../../../package.json")).unwrap();
        VersionReq::parse(package["engines"]["node"].as_str().unwrap()).unwrap()
    })
}

fn choose(paths: Vec<PathBuf>, mut read: impl FnMut(&Path) -> Option<String>) -> Option<Choice> {
    let mut seen = HashSet::new();
    let mut best = None;
    let mut rank = None;
    for path in paths {
        if !seen.insert(path.clone()) {
            continue;
        }
        let version =
            read(&path).and_then(|s| Version::parse(s.trim().trim_start_matches('v')).ok());
        let supported = version.as_ref().is_some_and(|v| requirement().matches(v));
        let candidate = (supported, version);
        if rank.as_ref().is_none_or(|current| candidate > *current) {
            rank = Some(candidate);
            best = Some(Choice {
                path,
                notice: !supported,
            });
        }
    }
    best
}

fn version_of(path: &Path) -> Option<String> {
    type Probed = (Option<std::time::SystemTime>, Option<String>);
    static PROBED: OnceLock<Mutex<HashMap<PathBuf, Probed>>> = OnceLock::new();
    let changed = std::fs::metadata(path)
        .and_then(|file| file.modified())
        .ok();
    let mut probed = PROBED.get_or_init(Default::default).lock().ok()?;
    if let Some((seen, version)) = probed.get(path) {
        if *seen == changed {
            return version.clone();
        }
    }
    let output = Command::new(path).arg("--version").output().ok();
    let version = output
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).into_owned());
    probed.insert(path.to_owned(), (changed, version.clone()));
    version
}

pub(super) fn selected() -> Option<Choice> {
    choose(super::candidates("node", &[]).collect(), version_of)
}

impl Choice {
    pub(super) fn notice(&self, root: &Path) -> Option<String> {
        self.notice.then(|| Language::read(root).text(
            "The current Node.js version may interrupt conversations. Install Node.js {version} or later and restart the app.",
            "현재 Node.js 버전에서는 대화가 중간에 끊길 수 있어요. Node.js {version} 이상을 설치하고 앱을 다시 시작해 주세요.",
        ).replace("{version}",requirement().to_string().trim_start_matches(">=")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pick(versions: &[&str]) -> Choice {
        let paths = ["path", "nvm", "local"].map(PathBuf::from);
        choose(paths[..versions.len()].to_vec(), |path| {
            let index = paths.iter().position(|p| p == path).unwrap();
            Some(versions[index].to_string())
        })
        .unwrap()
    }

    #[test]
    fn newest_supported_node_wins_over_old_default() {
        let choice = pick(&["v24.18.1", "v24.24.0", "v24.9.0"]);
        assert_eq!(choice.path, Path::new("nvm"));
        assert!(!choice.notice);
    }

    #[test]
    fn supported_path_wins_version_ties() {
        let choice = pick(&["v24.22.0", "v24.22.0"]);
        assert_eq!(choice.path, Path::new("path"));
        assert!(!choice.notice);
    }

    #[test]
    fn newest_old_node_has_notice() {
        let choice = pick(&["v22.0.0", "v24.18.1"]);
        assert_eq!(choice.path, Path::new("nvm"));
        assert!(choice.notice);
    }

    #[test]
    fn probes_each_path_once() {
        let mut calls = Vec::new();
        choose(vec!["a".into(), "a".into(), "b".into()], |path| {
            calls.push(path.to_owned());
            None
        });
        assert_eq!(calls, [PathBuf::from("a"), PathBuf::from("b")]);
    }
}
