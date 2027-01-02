use crate::artifacts::workflow_definition::Language;
use semver::{Version, VersionReq};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

pub struct Runtime {
    pub program: PathBuf,
    pub version: Version,
}

#[derive(Debug, PartialEq)]
pub struct Wanted {
    pub label: String,
    any: Vec<VersionReq>,
}

impl Wanted {
    fn accepts(&self, version: &Version) -> bool {
        self.any.iter().any(|req| req.matches(version))
    }
}

fn first_line(path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    Some(line.to_owned())
}

fn pinned(text: &str) -> Option<Wanted> {
    let label = text.trim_start_matches('v');
    let digits = label.chars().next().is_some_and(|c| c.is_ascii_digit());
    let any = vec![VersionReq::parse(&format!("~{label}")).ok()?];
    digits.then(|| Wanted {
        label: label.to_owned(),
        any,
    })
}

fn range(text: &str) -> Option<Wanted> {
    let any: Vec<_> = text
        .split("||")
        .filter_map(|part| {
            let spaced = part
                .replace(">= ", ">=")
                .replace("<= ", "<=")
                .replace("> ", ">")
                .replace("< ", "<");
            let joined = spaced.split_whitespace().collect::<Vec<_>>().join(",");
            let plain = joined.starts_with(|c: char| c.is_ascii_digit()) && !joined.contains(',');
            VersionReq::parse(&if plain { format!("~{joined}") } else { joined }).ok()
        })
        .collect();
    (!any.is_empty()).then(|| Wanted {
        label: text.trim().to_owned(),
        any,
    })
}

pub fn wanted(folder: &Path, language: Language) -> Option<Wanted> {
    match language {
        Language::Python => pinned(&first_line(&folder.join(".python-version"))?),
        Language::Node => [".nvmrc", ".node-version"]
            .iter()
            .find_map(|name| pinned(&first_line(&folder.join(name))?))
            .or_else(|| {
                let text = std::fs::read_to_string(folder.join("package.json")).ok()?;
                let package: serde_json::Value = serde_json::from_str(&text).ok()?;
                range(package["engines"]["node"].as_str()?)
            }),
    }
}

fn children(folder: PathBuf, tail: &str) -> Vec<PathBuf> {
    std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .filter_map(|entry| Some(entry.ok()?.path().join(tail)))
        .collect()
}

pub fn candidates(language: Language, home: Option<&Path>, path: &[PathBuf]) -> Vec<PathBuf> {
    let name = match language {
        Language::Node => "node",
        Language::Python => "python3",
    };
    let mut found: Vec<_> = path.iter().map(|dir| dir.join(name)).collect();
    if let Some(home) = home {
        let managed: &[(&str, &str)] = match language {
            Language::Node => &[
                (".nvm/versions/node", "bin/node"),
                (".local/share/fnm/node-versions", "installation/bin/node"),
                (
                    "Library/Application Support/fnm/node-versions",
                    "installation/bin/node",
                ),
            ],
            Language::Python => &[
                (".pyenv/versions", "bin/python3"),
                (".local/share/uv/python", "bin/python3"),
            ],
        };
        for (folder, tail) in managed {
            found.extend(children(home.join(folder), tail));
        }
    }
    let kept: Vec<_> = children(PathBuf::from("/opt/homebrew/opt"), "")
        .into_iter()
        .filter_map(|dir| {
            let formula = dir.file_name()?.to_str()?.to_owned();
            let version = formula.strip_prefix("python@").map(str::to_owned);
            match language {
                Language::Node if formula.starts_with("node@") => Some(dir.join("bin/node")),
                Language::Python => version.map(|v| dir.join(format!("bin/python{v}"))),
                Language::Node => None,
            }
        })
        .collect();
    found.extend(kept);
    let mut seen = BTreeSet::new();
    found.retain(|program| program.is_file() && seen.insert(program.canonicalize().ok()));
    found
}

fn version(program: &Path) -> Option<Version> {
    let output = Command::new(program)
        .arg("--version")
        .env_clear()
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8(output.stdout).ok()?;
    let number = text
        .trim()
        .trim_start_matches("Python ")
        .trim_start_matches('v');
    Version::parse(number).ok()
}

pub fn choose(
    folder: &Path,
    language: Language,
    home: Option<&Path>,
    path: &[PathBuf],
    display: crate::language::Language,
) -> Result<Runtime, String> {
    let name = match language {
        Language::Node => "Node",
        Language::Python => "Python",
    };
    let wanted = wanted(folder, language);
    let own = folder.join(".venv/bin/python3");
    let own = (language == Language::Python && own.is_file()).then_some(own);
    let mut best: Option<Runtime> = None;
    for program in own.into_iter().chain(candidates(language, home, path)) {
        let Some(version) = version(&program) else {
            continue;
        };
        let Some(wanted) = &wanted else {
            return Ok(Runtime { program, version });
        };
        if wanted.accepts(&version) && best.as_ref().is_none_or(|old| old.version < version) {
            best = Some(Runtime { program, version });
        }
    }
    best.ok_or_else(|| match wanted {
        Some(wanted) => {
            let label = wanted.label;
            display.fill(
                "{name} {label} is needed. Install it, then try again.",
                "{name} {label}이(가) 필요해요. 설치한 뒤 다시 해 주세요.",
                &[("name", &name), ("label", &label)],
            )
        }
        None => display.fill(
            "{name} was not found. Install it, then try again.",
            "{name}을(를) 찾지 못했어요. 설치한 뒤 다시 해 주세요.",
            &[("name", &name)],
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn fake(folder: &Path, name: &str, version: &str) -> PathBuf {
        std::fs::create_dir_all(folder).unwrap();
        let program = folder.join(name);
        std::fs::write(&program, format!("#!/bin/sh\necho {version}\n")).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        program
    }

    #[test]
    fn the_version_a_project_asks_for_wins_over_the_first_one_installed() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("home");
        let project = temp.path().join("project");
        std::fs::create_dir_all(&project).unwrap();
        let path = temp.path().join("bin");
        fake(&path, "node", "v94.1.0");
        fake(
            &home.join(".nvm/versions/node/v90.2.0/bin"),
            "node",
            "v90.2.0",
        );
        fake(
            &home.join(".nvm/versions/node/v90.4.0/bin"),
            "node",
            "v90.4.0",
        );
        let pick_in = |display| {
            choose(
                &project,
                Language::Node,
                Some(&home),
                std::slice::from_ref(&path),
                display,
            )
        };
        let pick = || pick_in(crate::language::Language::English);
        assert_eq!(pick().unwrap().version, Version::new(94, 1, 0));
        std::fs::write(
            project.join("package.json"),
            r#"{"engines":{"node":"90.x"}}"#,
        )
        .unwrap();
        assert_eq!(pick().unwrap().version, Version::new(90, 4, 0));
        std::fs::write(project.join(".nvmrc"), "v90.2\n").unwrap();
        assert_eq!(pick().unwrap().version, Version::new(90, 2, 0));
        std::fs::write(project.join(".nvmrc"), "91").unwrap();
        assert_eq!(
            pick().err().unwrap(),
            "Node 91 is needed. Install it, then try again."
        );
        assert_eq!(
            pick_in(crate::language::Language::Korean).err().unwrap(),
            "Node 91이(가) 필요해요. 설치한 뒤 다시 해 주세요."
        );
    }

    #[test]
    fn common_engine_ranges_are_understood() {
        for (text, yes, no) in [
            (">=24.12.0", "24.18.1", "24.1.0"),
            (">=18 <21", "20.0.0", "21.0.0"),
            ("^20 || >= 24", "24.1.0", "22.0.0"),
            ("20", "20.9.0", "21.0.0"),
        ] {
            let wanted = range(text).unwrap();
            assert!(wanted.accepts(&Version::parse(yes).unwrap()), "{text}");
            assert!(!wanted.accepts(&Version::parse(no).unwrap()), "{text}");
        }
        assert_eq!(pinned("lts/iron"), None);
    }
}
