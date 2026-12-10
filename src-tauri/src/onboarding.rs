use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RunnerId {
    Claude,
    Codex,
    Gemini,
}

pub mod engines;

struct Runner {
    executable: &'static str,
    arguments: &'static str,
    bundles: &'static [&'static str],
}

pub(crate) fn find_program(executable: &str, bundles: &[&str]) -> Result<PathBuf, String> {
    let mut paths: Vec<PathBuf> = std::env::var_os("PATH")
        .as_deref()
        .map(std::env::split_paths)
        .into_iter()
        .flatten()
        .filter(|path| path.is_absolute())
        .map(|path| path.join(executable))
        .collect();
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        paths.push(home.join(".local/bin").join(executable));
        if let Ok(versions) = fs::read_dir(home.join(".nvm/versions/node")) {
            let mut versions: Vec<_> = versions
                .flatten()
                .filter_map(|entry| {
                    let name = entry.file_name();
                    let version =
                        semver::Version::parse(name.to_str()?.trim_start_matches('v')).ok()?;
                    Some((version, entry.path()))
                })
                .collect();
            versions.sort_by(|a, b| b.0.cmp(&a.0));
            paths.extend(
                versions
                    .into_iter()
                    .map(|(_, path)| path.join("bin").join(executable)),
            );
        }
    }
    paths.extend(
        ["/opt/homebrew/bin", "/usr/local/bin"]
            .iter()
            .map(|path| Path::new(path).join(executable)),
    );
    paths.extend(bundles.iter().map(PathBuf::from));
    paths
        .into_iter()
        .find(|path| {
            fs::metadata(path)
                .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        })
        .ok_or_else(|| format!("Install the {} CLI, then try again.", executable))
}
impl RunnerId {
    pub(crate) fn executable(self) -> Result<PathBuf, String> {
        let runner = self.definition();
        find_program(runner.executable, runner.bundles)
    }
    fn definition(self) -> Runner {
        match self {
            Self::Claude => Runner {
                executable: "claude",
                arguments: "auth login",
                bundles: &[],
            },
            Self::Codex => Runner {
                executable: "codex",
                arguments: "login",
                bundles: &[
                    "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
                    "/Applications/Codex.app/Contents/Resources/codex",
                ],
            },
            Self::Gemini => Runner {
                executable: "agy",
                arguments: "acp --login",
                bundles: &[],
            },
        }
    }
}

fn sign_in_script(runner: Runner) -> String {
    format!(
        r#"#!/bin/zsh -l
umask 077
result="${{0:A:h}}/result"
complete() {{
  print -r -- "$1" > "$result.tmp" && /bin/mv -f "$result.tmp" "$result"
}}
trap 'complete 130; exit 130' HUP INT TERM
exe="$(/usr/bin/readlink "${{0:A:h}}/runner")"
export PATH="${{exe:h}}:$PATH"
"$exe" {args}
code=$?
complete "$code"
exit "$code"
"#,
        args = runner.arguments
    )
}

fn run_sign_in(
    id: RunnerId,
    executable: &Path,
    deadline: Duration,
    launch: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let session = tempfile::Builder::new()
        .prefix("t2e-sign-in-")
        .tempdir()
        .map_err(|e| e.to_string())?;
    std::os::unix::fs::symlink(executable, session.path().join("runner"))
        .map_err(|e| e.to_string())?;
    let script = session.path().join("T2E Sign In.command");
    fs::write(&script, sign_in_script(id.definition())).map_err(|e| e.to_string())?;
    fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    launch(&script)?;
    let result = session.path().join("result");
    let start = Instant::now();
    loop {
        match fs::read_to_string(&result) {
            Ok(status) => return match status.trim() {
                "0" => Ok(()),
                "127" => Err(format!("Install the {} CLI, then try again.",id.definition().executable)),
                "130" => Err("Sign-in cancelled. You can try again.".into()),
                _ => Err("The official CLI could not complete sign-in. Check its Terminal window and try again.".into()),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
        if start.elapsed() >= deadline {
            return Err(
                "Sign-in timed out. Close the previous Terminal window before retrying.".into(),
            );
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

#[tauri::command]
pub async fn onboarding_connect(runner: RunnerId) -> Result<(), String> {
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("This isolated profile does not launch a personal CLI.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        run_sign_in(
            runner,
            &runner.executable()?,
            Duration::from_secs(300),
            |path| {
                let status = Command::new("/usr/bin/open")
                    .args(["-b", "com.apple.Terminal"])
                    .arg(path)
                    .status()
                    .map_err(|e| e.to_string())?;
                if status.success() {
                    Ok(())
                } else {
                    Err("Could not open Terminal for sign-in.".into())
                }
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct ChromeProfile {
    id: String,
    name: String,
}

#[derive(Deserialize)]
struct ChromeState {
    profile: Option<ChromeDirectory>,
}

#[derive(Deserialize)]
struct ChromeDirectory {
    #[serde(default)]
    info_cache: BTreeMap<String, ChromeName>,
}

#[derive(Deserialize)]
struct ChromeName {
    name: Option<String>,
}

fn list_profiles(directory: &Path) -> Result<Vec<ChromeProfile>, String> {
    let state = match fs::File::open(directory.join("Local State")) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    let data: ChromeState = serde_json::from_reader(std::io::BufReader::new(state))
        .map_err(|_| "Could not read Chrome profile names.".to_owned())?;
    Ok(data
        .profile
        .into_iter()
        .flat_map(|p| p.info_cache)
        .filter_map(|(id, profile)| {
            let name = profile.name.unwrap_or_default();
            if id.is_empty()
                || id.contains(['/', '\\'])
                || id == "."
                || id == ".."
                || name.trim().is_empty()
            {
                return None;
            }
            Some(ChromeProfile { id, name })
        })
        .collect())
}

#[tauri::command]
pub async fn onboarding_candidates() -> Result<Vec<ChromeProfile>, String> {
    let root = match std::env::var_os("T2E_PROFILE_ROOT") {
        Some(isolated) => PathBuf::from(isolated).join("chrome"),
        None => {
            PathBuf::from(std::env::var_os("HOME").ok_or("Cannot locate the user home directory")?)
                .join("Library/Application Support/Google/Chrome")
        }
    };
    tauri::async_runtime::spawn_blocking(move || list_profiles(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_script_executes_only_the_synthetic_login_with_fixed_arguments() {
        let root = tempfile::tempdir().unwrap();
        let cli = root.path().join("mock runner");
        fs::write(
            &cli,
            r#"#!/bin/sh
[ "$#" -eq 2 ] && [ "$1" = auth ] && [ "$2" = login ]
"#,
        )
        .unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        let result = run_sign_in(RunnerId::Claude, &cli, Duration::ZERO, |script| {
            let exit = Command::new("/bin/zsh")
                .args(["-df"])
                .arg(script)
                .env_clear()
                .env("HOME", root.path())
                .env("PATH", "/bin:/usr/bin")
                .current_dir(root.path())
                .status()
                .map_err(|e| e.to_string())?;
            assert!(exit.success());
            Ok(())
        });
        assert_eq!(result, Ok(()));
    }

    #[test]
    fn terminal_receipt_is_required_for_success_and_failures_retry() {
        for (runner, command) in [
            (RunnerId::Codex, "login"),
            (RunnerId::Claude, "auth login"),
            (RunnerId::Gemini, "acp --login"),
        ] {
            let result = run_sign_in(
                runner,
                Path::new("/synthetic/cli"),
                Duration::ZERO,
                |script| {
                    let body = fs::read_to_string(script).unwrap();
                    assert!(body.contains(&format!("\"$exe\" {command}\n")));
                    assert_eq!(
                        fs::metadata(script).unwrap().permissions().mode() & 0o777,
                        0o700
                    );
                    fs::write(script.with_file_name("result"), "0").unwrap();
                    Ok(())
                },
            );
            assert_eq!(result, Ok(()));
        }
        for (code, reason) in [
            ("127", "Install"),
            ("130", "cancelled"),
            ("1", "could not complete"),
        ] {
            let error = run_sign_in(
                RunnerId::Codex,
                Path::new("/synthetic/cli"),
                Duration::ZERO,
                |script| {
                    fs::write(script.with_file_name("result"), code).unwrap();
                    Ok(())
                },
            )
            .unwrap_err();
            assert!(error.contains(reason));
        }
        assert!(run_sign_in(
            RunnerId::Gemini,
            Path::new("/synthetic/cli"),
            Duration::ZERO,
            |_| Ok(())
        )
        .unwrap_err()
        .contains("timed out"));
        assert_eq!(
            run_sign_in(
                RunnerId::Claude,
                Path::new("/synthetic/cli"),
                Duration::ZERO,
                |_| Err("launch failure".into())
            ),
            Err("launch failure".into())
        );
    }

    #[test]
    fn chrome_discovery_returns_only_profile_ids_and_names_from_chosen_directory() {
        let dir = tempfile::tempdir().unwrap();
        assert!(list_profiles(dir.path()).unwrap().is_empty());
        fs::write(dir.path().join("Local State"),r#"{"profile":{"info_cache":{"Profile 1":{"name":"Work","user_name":"omitted@example.test"},"Default":{"name":"Personal"},"../profile":{"name":"Wrong"},"System Profile":{}}}}"#).unwrap();
        assert_eq!(
            serde_json::to_value(list_profiles(dir.path()).unwrap()).unwrap(),
            serde_json::json!([{"id":"Default","name":"Personal"},{"id":"Profile 1","name":"Work"}])
        );
        fs::write(dir.path().join("Local State"), "{").unwrap();
        assert!(list_profiles(dir.path()).is_err());
    }
}
