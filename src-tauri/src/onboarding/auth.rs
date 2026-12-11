use super::{find_program, RunnerId};
use crate::runner_rpc::status_text;
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Subscription {
    Active,
    Inactive,
}

const STATUS_TIMEOUT: Duration = Duration::from_secs(5);

pub trait RunnerAuthAdapter: Sync {
    fn runner(&self) -> RunnerId;
    fn program(&self) -> &'static str;
    fn bundles(&self) -> &'static [&'static str] {
        &[]
    }
    fn locate(&self) -> Result<PathBuf, String> {
        find_program(self.program(), self.bundles())
    }
    fn check_subscription(&self, executable: &Path) -> Subscription;
    fn login_arguments(&self) -> &'static [&'static str];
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
    match id {
        RunnerId::Claude => &ClaudeAuthAdapter,
        RunnerId::Codex => &CodexAuthAdapter,
        RunnerId::Gemini => &GeminiAuthAdapter,
    }
}

fn subscription(active: bool) -> Subscription {
    if active {
        Subscription::Active
    } else {
        Subscription::Inactive
    }
}

impl RunnerAuthAdapter for ClaudeAuthAdapter {
    fn runner(&self) -> RunnerId {
        RunnerId::Claude
    }
    fn program(&self) -> &'static str {
        "claude"
    }
    fn check_subscription(&self, executable: &Path) -> Subscription {
        subscription(
            status_text(
                Command::new(executable).args(["auth", "status", "--json"]),
                false,
                STATUS_TIMEOUT,
            )
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .is_some_and(|v| {
                v["loggedIn"] == true
                    && v["authMethod"] == "claude.ai"
                    && v["apiProvider"] == "firstParty"
            }),
        )
    }
    fn login_arguments(&self) -> &'static [&'static str] {
        &["auth", "login"]
    }
    fn code_prompts(&self) -> &'static [&'static str] {
        &["paste code"]
    }
}

impl RunnerAuthAdapter for CodexAuthAdapter {
    fn runner(&self) -> RunnerId {
        RunnerId::Codex
    }
    fn program(&self) -> &'static str {
        "codex"
    }
    fn bundles(&self) -> &'static [&'static str] {
        &[
            "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
            "/Applications/Codex.app/Contents/Resources/codex",
        ]
    }
    fn check_subscription(&self, executable: &Path) -> Subscription {
        subscription(
            status_text(
                Command::new(executable).args(["login", "status"]),
                true,
                STATUS_TIMEOUT,
            )
            .is_ok_and(|raw| {
                raw.lines()
                    .any(|line| line.trim().eq_ignore_ascii_case("Logged in using ChatGPT"))
            }),
        )
    }
    fn login_arguments(&self) -> &'static [&'static str] {
        &["login"]
    }
}

impl RunnerAuthAdapter for GeminiAuthAdapter {
    fn runner(&self) -> RunnerId {
        RunnerId::Gemini
    }
    fn program(&self) -> &'static str {
        "agy"
    }
    fn check_subscription(&self, executable: &Path) -> Subscription {
        subscription(
            status_text(
                Command::new(executable).args(["login", "--status"]),
                false,
                STATUS_TIMEOUT,
            )
            .is_ok(),
        )
    }
    fn login_arguments(&self) -> &'static [&'static str] {
        &["login"]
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
