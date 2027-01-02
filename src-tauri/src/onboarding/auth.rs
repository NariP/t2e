use super::{find_program, RunnerId};
use crate::runner_rpc::status_text;
use serde_json::Value;
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Subscription {
    Active,
    Inactive,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AuthCheck {
    pub subscription: Subscription,
    pub account_hint: Option<String>,
}

const STATUS_TIMEOUT: Duration = Duration::from_secs(5);

fn link_if_missing(source: &Path, target: &Path) -> Result<(), String> {
    if !source.exists() {
        return Ok(());
    }
    if fs::symlink_metadata(target).is_ok() {
        return Ok(());
    }
    #[cfg(unix)]
    {
        match std::os::unix::fs::symlink(source, target) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

fn ensure_dir_private(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    Ok(())
}

fn claude_hint_from_dir(profile_dir: &Path, raw_status: &Value) -> Option<String> {
    for key in ["email", "accountEmail", "userEmail"] {
        if let Some(s) = raw_status[key]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(s.to_owned());
        }
    }
    let bytes = fs::read(profile_dir.join(".claude.json")).ok()?;
    let cfg: Value = serde_json::from_slice(&bytes).ok()?;
    cfg["oauthAccount"]["emailAddress"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn codex_hint_from_line(line: &str) -> Option<String> {
    line.split(|c: char| c.is_whitespace() || matches!(c, '(' | ')' | '<' | '>' | ',' | ';'))
        .find(|tok| tok.contains('@') && tok.contains('.'))
        .map(str::to_owned)
}

fn codex_hint_from_dir(profile_dir: &Path) -> Option<String> {
    use base64::Engine;
    let saved: Value =
        serde_json::from_slice(&fs::read(profile_dir.join("auth.json")).ok()?).ok()?;
    let claims = saved["tokens"]["id_token"].as_str()?.split('.').nth(1)?;
    let claims = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(claims.trim_end_matches('='))
        .ok()?;
    let claims: Value = serde_json::from_slice(&claims).ok()?;
    claims["email"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn gemini_hint_from_output(output: &str) -> Option<String> {
    output.lines().find_map(|line| {
        let rest = line.trim().strip_prefix("Signed in as ")?;
        let token = rest.split_whitespace().next()?.trim_end_matches('.');
        (!token.is_empty()).then(|| token.to_owned())
    })
}

pub trait RunnerAuthAdapter: Sync {
    fn runner(&self) -> RunnerId;
    fn program(&self) -> &'static str {
        self.runner().definition().program
    }
    fn bundles(&self) -> &'static [&'static str] {
        &[]
    }
    fn locate(&self) -> Result<PathBuf, String> {
        find_program(self.program(), self.bundles())
    }
    fn prepare_profile_dir(
        &self,
        profile_dir: &Path,
        real_home: Option<&Path>,
    ) -> Result<(), String> {
        let _ = real_home;
        ensure_dir_private(profile_dir)
    }
    fn apply_profile_env(&self, cmd: &mut Command, profile_dir: &Path, real_home: Option<&Path>);
    fn check_subscription(&self, executable: &Path) -> Subscription;
    fn check_subscription_in(
        &self,
        executable: &Path,
        profile_dir: &Path,
        real_home: Option<&Path>,
    ) -> AuthCheck;
    fn clear_auth_in(
        &self,
        executable: Option<&Path>,
        profile_dir: &Path,
        real_home: Option<&Path>,
    ) -> Result<(), String>;
    fn login_arguments(&self) -> &'static [&'static str] {
        &self.runner().definition().login
    }
    fn code_prompts(&self) -> &'static [&'static str] {
        &[]
    }
    fn browser_url(&self, text: &str) -> Option<String> {
        text.split_whitespace().find_map(|word| {
            let start = word.find("https://")?;
            let candidate = word[start..].trim_end_matches(|c: char| {
                matches!(c, '.' | ',' | ';' | ')' | ']' | '>' | '"' | '\'')
            });
            url::Url::parse(candidate)
                .ok()
                .filter(|url| url.host_str().is_some())
                .map(|_| candidate.to_owned())
        })
    }
    fn asks_for_code(&self, text: &str) -> bool {
        let text = text.to_ascii_lowercase();
        self.code_prompts()
            .iter()
            .any(|prompt| text.contains(prompt))
    }
}

pub struct ClaudeAuthAdapter;
pub struct CodexAuthAdapter;
pub struct GeminiAuthAdapter;

pub fn auth_adapter(id: RunnerId) -> &'static dyn RunnerAuthAdapter {
    crate::runners::runner(id).auth()
}

fn subscription(active: bool) -> Subscription {
    if active {
        Subscription::Active
    } else {
        Subscription::Inactive
    }
}

fn check_claude(mut cmd: Command, profile_dir: Option<&Path>) -> AuthCheck {
    let raw = status_text(&mut cmd, false, STATUS_TIMEOUT)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let active = raw.as_ref().is_some_and(|v| {
        v["loggedIn"] == true && v["authMethod"] == "claude.ai" && v["apiProvider"] == "firstParty"
    });
    let account_hint = if active {
        profile_dir.and_then(|dir| claude_hint_from_dir(dir, raw.as_ref().unwrap_or(&Value::Null)))
    } else {
        None
    };
    AuthCheck {
        subscription: subscription(active),
        account_hint,
    }
}

fn check_codex(mut cmd: Command, profile_dir: Option<&Path>) -> AuthCheck {
    let text = status_text(&mut cmd, true, STATUS_TIMEOUT).ok();
    let matched_line = text.as_deref().and_then(|raw| {
        raw.lines().find(|line| {
            let trimmed = line.trim();
            trimmed.eq_ignore_ascii_case("Logged in using ChatGPT")
                || trimmed
                    .to_ascii_lowercase()
                    .starts_with("logged in using chatgpt ")
        })
    });
    AuthCheck {
        subscription: subscription(matched_line.is_some()),
        account_hint: matched_line.and_then(|line| {
            codex_hint_from_line(line).or_else(|| profile_dir.and_then(codex_hint_from_dir))
        }),
    }
}

fn check_gemini(mut cmd: Command) -> AuthCheck {
    let out = status_text(&mut cmd, false, STATUS_TIMEOUT).ok();
    AuthCheck {
        subscription: subscription(out.is_some()),
        account_hint: out.as_deref().and_then(gemini_hint_from_output),
    }
}

impl RunnerAuthAdapter for ClaudeAuthAdapter {
    fn runner(&self) -> RunnerId {
        RunnerId::Claude
    }
    fn prepare_profile_dir(
        &self,
        profile_dir: &Path,
        real_home: Option<&Path>,
    ) -> Result<(), String> {
        ensure_dir_private(profile_dir)?;
        if let Some(home) = real_home {
            let source_root = home.join(".claude");
            for item in ["skills", "plugins", "commands"] {
                link_if_missing(&source_root.join(item), &profile_dir.join(item))?;
            }
        }
        Ok(())
    }
    fn apply_profile_env(&self, cmd: &mut Command, profile_dir: &Path, _real_home: Option<&Path>) {
        cmd.env("CLAUDE_CONFIG_DIR", profile_dir);
    }
    fn check_subscription(&self, executable: &Path) -> Subscription {
        let mut cmd = Command::new(executable);
        cmd.args(["auth", "status", "--json"]);
        check_claude(cmd, None).subscription
    }
    fn check_subscription_in(
        &self,
        executable: &Path,
        profile_dir: &Path,
        real_home: Option<&Path>,
    ) -> AuthCheck {
        let mut cmd = Command::new(executable);
        cmd.args(["auth", "status", "--json"]);
        self.apply_profile_env(&mut cmd, profile_dir, real_home);
        check_claude(cmd, Some(profile_dir))
    }
    fn clear_auth_in(
        &self,
        executable: Option<&Path>,
        profile_dir: &Path,
        real_home: Option<&Path>,
    ) -> Result<(), String> {
        if let Some(exe) = executable {
            let mut cmd = Command::new(exe);
            cmd.args(["auth", "logout"]);
            self.apply_profile_env(&mut cmd, profile_dir, real_home);
            let _ = status_text(&mut cmd, true, STATUS_TIMEOUT);
        }
        for name in [".claude.json", ".credentials.json"] {
            let path = profile_dir.join(name);
            if path.exists() || fs::symlink_metadata(&path).is_ok() {
                let _ = fs::remove_file(path);
            }
        }
        Ok(())
    }
    fn code_prompts(&self) -> &'static [&'static str] {
        &["paste code"]
    }
}

impl RunnerAuthAdapter for CodexAuthAdapter {
    fn runner(&self) -> RunnerId {
        RunnerId::Codex
    }
    fn bundles(&self) -> &'static [&'static str] {
        &[
            "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
            "/Applications/Codex.app/Contents/Resources/codex",
        ]
    }
    fn prepare_profile_dir(
        &self,
        profile_dir: &Path,
        real_home: Option<&Path>,
    ) -> Result<(), String> {
        ensure_dir_private(profile_dir)?;
        if let Some(home) = real_home {
            let source_root = home.join(".codex");
            for item in [
                "AGENTS.md",
                "AGENTS.override.md",
                "skills",
                "rules",
                "plugins",
            ] {
                link_if_missing(&source_root.join(item), &profile_dir.join(item))?;
            }
        }
        Ok(())
    }
    fn apply_profile_env(&self, cmd: &mut Command, profile_dir: &Path, _real_home: Option<&Path>) {
        cmd.env("CODEX_HOME", profile_dir);
    }
    fn check_subscription(&self, executable: &Path) -> Subscription {
        let mut cmd = Command::new(executable);
        cmd.args(["login", "status"]);
        check_codex(cmd, None).subscription
    }
    fn check_subscription_in(
        &self,
        executable: &Path,
        profile_dir: &Path,
        real_home: Option<&Path>,
    ) -> AuthCheck {
        let mut cmd = Command::new(executable);
        cmd.args(["login", "status"]);
        self.apply_profile_env(&mut cmd, profile_dir, real_home);
        check_codex(cmd, Some(profile_dir))
    }
    fn clear_auth_in(
        &self,
        executable: Option<&Path>,
        profile_dir: &Path,
        real_home: Option<&Path>,
    ) -> Result<(), String> {
        if let Some(exe) = executable {
            let mut cmd = Command::new(exe);
            cmd.args(["logout"]);
            self.apply_profile_env(&mut cmd, profile_dir, real_home);
            let _ = status_text(&mut cmd, true, STATUS_TIMEOUT);
        }
        for name in ["auth.json", "auth.json.lock", "auth.lock"] {
            let path = profile_dir.join(name);
            if path.exists() || fs::symlink_metadata(&path).is_ok() {
                let _ = fs::remove_file(path);
            }
        }
        Ok(())
    }
}

impl RunnerAuthAdapter for GeminiAuthAdapter {
    fn runner(&self) -> RunnerId {
        RunnerId::Gemini
    }
    fn prepare_profile_dir(
        &self,
        profile_dir: &Path,
        real_home: Option<&Path>,
    ) -> Result<(), String> {
        ensure_dir_private(profile_dir)?;
        let gem_dir = profile_dir.join(".gemini");
        if fs::symlink_metadata(&gem_dir).is_ok_and(|meta| meta.file_type().is_symlink()) {
            fs::remove_file(&gem_dir).map_err(|e| e.to_string())?;
        }
        ensure_dir_private(&gem_dir)?;
        if let Some(home) = real_home {
            link_if_missing(&home.join(".gemini/skills"), &gem_dir.join("skills"))?;
            for item in [".agents", ".ssh", ".nvm", ".gitconfig"] {
                link_if_missing(&home.join(item), &profile_dir.join(item))?;
            }
        }
        Ok(())
    }
    fn apply_profile_env(&self, cmd: &mut Command, profile_dir: &Path, real_home: Option<&Path>) {
        if let Some(home) = real_home {
            for (var, suffix) in [
                ("CARGO_HOME", ".cargo"),
                ("RUSTUP_HOME", ".rustup"),
                ("GOPATH", "go"),
                ("PNPM_HOME", "Library/pnpm"),
                ("NPM_CONFIG_CACHE", ".npm"),
            ] {
                if std::env::var_os(var).is_none() {
                    cmd.env(var, home.join(suffix));
                }
            }
        }
        cmd.env("HOME", profile_dir);
        cmd.env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1");
    }
    fn check_subscription(&self, executable: &Path) -> Subscription {
        let mut cmd = Command::new(executable);
        cmd.args(["login", "--status"]);
        check_gemini(cmd).subscription
    }
    fn check_subscription_in(
        &self,
        executable: &Path,
        profile_dir: &Path,
        real_home: Option<&Path>,
    ) -> AuthCheck {
        let mut cmd = Command::new(executable);
        cmd.args(["login", "--status"]);
        self.apply_profile_env(&mut cmd, profile_dir, real_home);
        check_gemini(cmd)
    }
    fn clear_auth_in(
        &self,
        executable: Option<&Path>,
        profile_dir: &Path,
        real_home: Option<&Path>,
    ) -> Result<(), String> {
        if let Some(exe) = executable {
            let mut cmd = Command::new(exe);
            cmd.args(["logout"]);
            self.apply_profile_env(&mut cmd, profile_dir, real_home);
            let _ = status_text(&mut cmd, true, STATUS_TIMEOUT);
        }
        let agy_cli = profile_dir.join(".gemini/antigravity-cli");
        if agy_cli.is_dir()
            && !fs::symlink_metadata(&agy_cli).is_ok_and(|meta| meta.file_type().is_symlink())
        {
            let _ = fs::remove_dir_all(agy_cli);
        }
        Ok(())
    }
    fn code_prompts(&self) -> &'static [&'static str] {
        &["authorization code"]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};

    fn script(dir: &Path, body: &str) -> PathBuf {
        let path = dir.join("fixture");
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        path
    }

    #[test]
    fn a_signed_in_codex_profile_reports_the_email_saved_with_its_sign_in() {
        use base64::Engine;
        let home = tempfile::tempdir().unwrap();
        let signed_in = script(
            home.path(),
            "[ \"$*\" = 'login status' ] || exit 1\necho 'Logged in using ChatGPT' >&2",
        );
        let hint = |cli: &Path| {
            let check = CodexAuthAdapter.check_subscription_in(cli, home.path(), None);
            (check.subscription, check.account_hint)
        };
        assert_eq!(hint(&signed_in), (Subscription::Active, None));
        let save = |token: &str| {
            let saved = serde_json::json!({"tokens":{"id_token":token,"access_token":"fixture"}});
            fs::write(home.path().join("auth.json"), saved.to_string()).unwrap();
        };
        let claims = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(br#"{"email":" sam@example.test ","name":"Sam"}"#);
        save(&format!("header.{claims}.signature"));
        assert_eq!(
            hint(&signed_in),
            (Subscription::Active, Some("sam@example.test".into()))
        );
        save("not a token");
        assert_eq!(hint(&signed_in), (Subscription::Active, None));
        save(&format!("header.{claims}.signature"));
        let other = tempfile::tempdir().unwrap();
        let signed_out = script(other.path(), "echo 'Not logged in' >&2\nexit 1");
        assert_eq!(hint(&signed_out), (Subscription::Inactive, None));
    }

    #[test]
    fn n01_codex_status_finds_sibling_and_nvm_node_with_minimal_path() {
        const CHILD: &str = "T2E_TEST_MINIMAL_CODEX_PATH";
        if std::env::var_os(CHILD).is_none() {
            let home = tempfile::tempdir().unwrap();
            let output = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", std::thread::current().name().unwrap()])
                .env(CHILD, "1")
                .env("HOME", home.path())
                .env("PATH", "/usr/bin:/bin")
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stdout)
            );
            return;
        }

        let home = PathBuf::from(std::env::var_os("HOME").unwrap());
        let bin = home.join("bin");
        fs::create_dir(&bin).unwrap();
        let node = bin.join("node");
        fs::rename(
            script(
                &bin,
                r#"[ "$1" = --version ] && echo v90.0.0 && exit; exec /bin/sh "$@""#,
            ),
            &node,
        )
        .unwrap();
        let codex = bin.join("codex");
        fs::write(
            &codex,
            "#!/usr/bin/env node\n[ \"$*\" = 'login status' ] || exit 1\necho 'Logged in using ChatGPT' >&2\n",
        )
        .unwrap();
        fs::set_permissions(&codex, fs::Permissions::from_mode(0o700)).unwrap();
        let status = || {
            CodexAuthAdapter
                .check_subscription_in(&codex, &home, None)
                .subscription
        };
        assert_eq!(status(), Subscription::Active);
        let installed = home.join(".local/bin");
        fs::create_dir_all(&installed).unwrap();
        fs::rename(
            script(&installed, "[ \"$1\" = --version ] && echo v24.22.0"),
            installed.join("node"),
        )
        .unwrap();
        let nvm = home.join(".nvm/versions/node/v90.0.0/bin");
        fs::create_dir_all(&nvm).unwrap();
        fs::rename(node, nvm.join("node")).unwrap();
        assert_eq!(status(), Subscription::Active);
    }

    #[test]
    fn n01_registry_maps_every_runner_to_its_own_adapter_with_fixed_login_commands() {
        for (id, program, login) in [
            (RunnerId::Claude, "claude", &["auth", "login"][..]),
            (RunnerId::Codex, "codex", &["login"][..]),
            (RunnerId::Gemini, "agy", &["login"][..]),
        ] {
            let adapter = auth_adapter(id);
            assert_eq!(adapter.runner(), id);
            assert_eq!(adapter.program(), program);
            assert_eq!(adapter.login_arguments(), login);
        }
        assert!(auth_adapter(RunnerId::Codex)
            .bundles()
            .iter()
            .all(|path| path.starts_with("/Applications/")));
    }

    #[test]
    fn n01_gemini_status_uses_login_status_exit_code_only() {
        let dir = tempfile::tempdir().unwrap();
        let gemini = auth_adapter(RunnerId::Gemini);
        let ok = script(
            dir.path(),
            "[ \"$*\" = 'login --status' ] || exit 9\nexit 0",
        );
        assert_eq!(gemini.check_subscription(&ok), Subscription::Active);
        let out = script(
            dir.path(),
            "[ \"$*\" = 'login --status' ] || exit 9\necho 'Logged in'\nexit 1",
        );
        assert_eq!(gemini.check_subscription(&out), Subscription::Inactive);
        let wrong = script(dir.path(), "[ \"$*\" = 'acp --login' ] || exit 9\nexit 0");
        assert_eq!(gemini.check_subscription(&wrong), Subscription::Inactive);
    }

    #[test]
    fn n01_output_recognition_finds_https_urls_and_only_declared_code_prompts() {
        let codex = auth_adapter(RunnerId::Codex);
        assert_eq!(
            codex.browser_url(
                "Starting local login server on http://localhost:1455. Open https://auth.example.test/authorize?x=1&y=2."
            ),
            Some("https://auth.example.test/authorize?x=1&y=2".into())
        );
        assert_eq!(codex.browser_url("visit http://localhost:1455"), None);
        assert_eq!(codex.browser_url("https://"), None);
        assert!(!codex.asks_for_code("Paste code here if prompted >"));
        assert!(auth_adapter(RunnerId::Claude).asks_for_code("Paste code here if prompted >"));
        assert!(auth_adapter(RunnerId::Gemini).asks_for_code("Enter the Authorization Code:"));
        assert!(!auth_adapter(RunnerId::Gemini).asks_for_code("Opening browser"));
    }
}
