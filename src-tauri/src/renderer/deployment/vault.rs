use crate::language::Language;
use crate::{organizations::vault, profile::ProfileRoot};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::OnceLock;
use zeroize::Zeroizing;

static WRAPPING_KEY: OnceLock<&'static (dyn vault::WrappingKey + Sync)> = OnceLock::new();

pub fn use_wrapping_key(key: &'static (dyn vault::WrappingKey + Sync)) {
    let _ = WRAPPING_KEY.set(key);
}

fn live_allowed(isolated: bool) -> bool {
    !isolated || WRAPPING_KEY.get().is_some()
}

struct ProfileKey;
impl vault::WrappingKey for ProfileKey {
    fn load(&self, root: &std::path::Path, create: bool) -> Result<Zeroizing<Vec<u8>>, String> {
        match WRAPPING_KEY.get() {
            Some(key) => key.load(root, create),
            None => vault::Keychain.load(root, create),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    #[serde(skip, default = "Language::system")]
    pub(super) language: Language,
    pub id: String,
    pub org: String,
    pub service: String,
    pub label: String,
    pub identity: String,
    pub scope: String,
    pub kind: String,
    pub has_secret: bool,
    pub archived: bool,
}
pub struct Vault {
    root: PathBuf,
    organization: String,
}
impl Vault {
    pub(super) fn language(&self) -> Language {
        Language::read(&self.root)
    }

    fn require_add_on(root: &ProfileRoot) -> Result<(), String> {
        let manifest: Value = serde_json::from_str(include_str!(
            "../../../../addons/deployment-dashboard/artifact.json"
        ))
        .map_err(|e| e.to_string())?;
        let panel: Value = serde_json::from_str(include_str!(
            "../../../../addons/deployment-dashboard/panels/deployments.json"
        ))
        .map_err(|e| e.to_string())?;
        crate::artifacts::require_installed(
            &root.0,
            &json!({"manifest":manifest,"files":{"panels/deployments.json":panel}}),
            "Deployment dashboard",
        )
    }
    pub(super) fn has_add_on(root: &ProfileRoot) -> bool {
        Self::require_add_on(root).is_ok()
    }
    pub fn deployments(root: &ProfileRoot, org: &str) -> Result<Self, String> {
        if !live_allowed(crate::dev::isolated()) {
            return Err("Live deployment access is disabled in isolated profiles.".into());
        }
        Self::require_add_on(root)?;
        Ok(Self {
            root: root.0.clone(),
            organization: org.into(),
        })
    }
    fn secret(&self, reference: &str) -> Result<Zeroizing<Vec<u8>>, String> {
        vault::read_secret(&self.root, &ProfileKey, reference)
    }
    fn directory(&self) -> Result<Value, String> {
        ProfileRoot(self.root.clone())
            .read("organizations")
            .map_err(|e| e.to_string())
            .map(Option::unwrap_or_default)
    }
    pub fn accounts(&self, org: &str) -> Result<Vec<Account>, String> {
        let language = self.language();
        let dir = self.directory()?;
        if org != self.organization {
            return Err(language
                .text(
                    "The deployment organization changed.",
                    "배포 조직이 변경됐어요.",
                )
                .into());
        }
        let visible = |id: &str| {
            crate::today::dialogue::privacy(&self.root, id).is_ok()
                && dir["organizations"]
                    .as_array()
                    .is_some_and(|rows| rows.iter().any(|o| o["id"] == id))
        };
        if org != "all" && !(org == "personal" && dir.is_null()) && !visible(org) {
            return Err(language
                .text(
                    "Choose an available deployment organization.",
                    "사용 가능한 배포 조직을 선택해 주세요.",
                )
                .into());
        }
        Ok(dir["accounts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|row| {
                let owner = row["owner"].as_str()?;
                if !visible(owner)
                    || row["archived"] == true
                    || row["needsReconnect"] == true
                    || org != "all"
                        && owner != org
                        && !row["scope"]
                            .as_array()
                            .is_some_and(|rows| rows.iter().any(|v| v == org))
                {
                    return None;
                }
                Some(Account {
                    language,
                    id: row["id"].as_str()?.into(),
                    org: if org == "all" { owner } else { org }.into(),
                    service: row["service"].as_str()?.into(),
                    label: row["label"].as_str()?.into(),
                    identity: row["identity"].as_str().unwrap_or_default().into(),
                    scope: row["serviceScope"].as_str().unwrap_or_default().into(),
                    kind: row["connectionKind"]
                        .as_str()
                        .or(row["kind"].as_str())
                        .unwrap_or_default()
                        .into(),
                    has_secret: row["secretRef"].is_string() || row["kind"] == "api-key",
                    archived: false,
                })
            })
            .collect())
    }
    pub fn account(&self, org: &str, id: &str) -> Result<Account, String> {
        let language = self.language();
        if org == "all" {
            return Err(language
                .text(
                    "Choose an organization to run this task.",
                    "작업을 실행할 조직을 선택해 주세요.",
                )
                .into());
        }
        self.accounts(org)?.into_iter().find(|a| a.id == id).ok_or(
            language
                .text(
                    "This account is unavailable in this organization.",
                    "이 조직에서 사용할 수 없는 계정입니다.",
                )
                .into(),
        )
    }
    pub fn api_key_for_collection(
        &self,
        org: &str,
        id: &str,
        service: &str,
        _interactive: bool,
    ) -> Result<String, String> {
        let language = self.language();
        let account = self.account(org, id)?;
        if service != "vercel" || account.service != service || account.kind != "api-key" {
            return Err(language
                .text(
                    "The deployment account’s service or authentication method changed.",
                    "배포 계정의 서비스 또는 인증 방식이 변경됐어요.",
                )
                .into());
        }
        let dir = self.directory()?;
        let entries = crate::artifacts::handle(
            &self.root,
            json!({"op":"list","context":{"organization":org}}),
        )?;
        let origin = url::Url::parse("https://api.vercel.com").map_err(|e| e.to_string())?;
        let reference = entries
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| {
                let m = &item["bundle"]["manifest"];
                if m["baseUrl"] != "https://api.vercel.com"
                    || !matches!(
                        m["provider"].as_str(),
                        Some("deployment" | "cloudResources")
                    )
                {
                    return None;
                }
                crate::organizations::connector::authorize_reference(
                    &dir,
                    org,
                    item["id"].as_str()?,
                    &origin,
                    Some(id),
                    true,
                )
                .ok()
                .flatten()
            })
            .next()
            .ok_or(language.text(
                "Connect this organization’s account in the deployment connector first.",
                "배포 커넥터에서 이 조직의 Vercel 계정을 먼저 연결해 주세요.",
            ))?;
        let bytes = self.secret(&reference)?;
        std::str::from_utf8(&bytes).map(str::to_owned).map_err(|_| {
            language
                .text(
                    "Connect a valid deployment service key.",
                    "유효한 배포 서비스 키를 연결해 주세요.",
                )
                .into()
        })
    }
}

#[cfg(test)]
#[path = "vault_tests.rs"]
mod tests;
