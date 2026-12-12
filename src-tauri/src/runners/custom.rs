use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use url::{Host, Url};

pub(crate) type Result<T> = std::result::Result<T, String>;

pub(crate) const CUSTOM_PROVIDERS_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS custom_providers(
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    kind TEXT NOT NULL,
    base_url TEXT NOT NULL,
    default_model TEXT NOT NULL,
    supports_tools INTEGER NOT NULL,
    supports_vision INTEGER NOT NULL,
    supports_code_mode INTEGER NOT NULL,
    is_local INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS custom_provider_profiles(
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES custom_providers(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    vault_key_alias TEXT NOT NULL DEFAULT '',
    org_id TEXT,
    is_active INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS custom_provider_profiles_active_idx
    ON custom_provider_profiles(provider_id) WHERE is_active = 1;
";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ProviderKind {
    OpenAiCompatible,
    AnthropicApi,
    LocalOllama,
    LocalLmStudio,
}

impl ProviderKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::OpenAiCompatible => "open_ai_compatible",
            Self::AnthropicApi => "anthropic_api",
            Self::LocalOllama => "local_ollama",
            Self::LocalLmStudio => "local_lm_studio",
        }
    }

    fn from_db(raw: &str) -> Result<Self> {
        match raw {
            "open_ai_compatible" => Ok(Self::OpenAiCompatible),
            "anthropic_api" => Ok(Self::AnthropicApi),
            "local_ollama" => Ok(Self::LocalOllama),
            "local_lm_studio" => Ok(Self::LocalLmStudio),
            _ => Err(format!("Unknown custom provider kind: {raw}")),
        }
    }

    fn is_local_kind(self) -> bool {
        matches!(self, Self::LocalOllama | Self::LocalLmStudio)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProviderCapabilities {
    pub supports_tools: bool,
    pub supports_vision: bool,
    pub supports_code_mode: bool,
    pub is_local: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CustomProvider {
    pub id: String,
    pub label: String,
    pub kind: ProviderKind,
    pub base_url: String,
    pub default_model: String,
    pub capabilities: ProviderCapabilities,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug)]
pub(crate) struct NewCustomProvider {
    pub id: String,
    pub label: String,
    pub kind: ProviderKind,
    pub base_url: String,
    pub default_model: String,
    pub capabilities: ProviderCapabilities,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CustomProviderProfile {
    pub id: String,
    pub provider_id: String,
    pub label: String,
    pub vault_key_alias: String,
    pub org_id: Option<String>,
    pub is_active: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug)]
pub(crate) struct NewCustomProviderProfile {
    pub id: String,
    pub provider_id: String,
    pub label: String,
    pub vault_key_alias: String,
    pub org_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SwitchOutcome {
    pub provider_id: String,
    pub active_profile_id: String,
    pub running_sessions_unaffected: usize,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct CapabilityRequest {
    pub tools: bool,
    pub vision: bool,
    pub code_mode: bool,
}

fn err(e: impl ToString) -> String {
    e.to_string()
}

fn valid_id(id: &str) -> Result<String> {
    let trimmed = id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err("Invalid identifier.".into());
    }
    Ok(trimmed.to_owned())
}

fn clean_label(raw: &str, field: &str) -> Result<String> {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    if cleaned.is_empty() {
        return Err(format!("{field} is required."));
    }
    Ok(cleaned)
}

fn clean_org(raw: Option<&str>) -> Result<Option<String>> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    Ok(Some(valid_id(trimmed)?))
}

fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            if v4.is_loopback() {
                return false;
            }
            let octets = v4.octets();
            let is_cgnat = octets[0] == 100 && (octets[1] & 0b1100_0000) == 64;
            v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_multicast()
                || v4.is_broadcast()
                || v4.is_documentation()
                || is_cgnat
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() {
                return false;
            }
            let seg0 = v6.segments()[0];
            let is_ula = (seg0 & 0xfe00) == 0xfc00;
            let is_link_local = (seg0 & 0xffc0) == 0xfe80;
            v6.is_unspecified() || v6.is_multicast() || is_ula || is_link_local
        }
    }
}

fn is_loopback_host(host: &Host<&str>) -> bool {
    match host {
        Host::Domain(domain) => {
            domain.eq_ignore_ascii_case("localhost")
                || domain.to_ascii_lowercase().ends_with(".localhost")
        }
        Host::Ipv4(v4) => v4.is_loopback(),
        Host::Ipv6(v6) => v6.is_loopback(),
    }
}

pub(crate) fn ensure_schema(db: &Connection) -> Result<()> {
    db.execute_batch(CUSTOM_PROVIDERS_SCHEMA).map_err(err)
}

pub(crate) fn validate_endpoint_url(kind: ProviderKind, raw_url: &str) -> Result<String> {
    let parsed = Url::parse(raw_url.trim()).map_err(|_| "Invalid endpoint URL.".to_owned())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Endpoint URL must not embed credentials.".into());
    }
    let scheme = parsed.scheme();
    if scheme != "https" && scheme != "http" {
        return Err("Endpoint URL must use https or loopback http.".into());
    }
    let host = parsed
        .host()
        .ok_or_else(|| "Endpoint URL must contain a host.".to_owned())?;
    let loopback = is_loopback_host(&host);
    if scheme == "http" && !loopback {
        return Err("Plain HTTP endpoints are allowed only on loopback hosts.".into());
    }
    if kind.is_local_kind() && !loopback {
        return Err("Local provider kinds require a loopback endpoint host.".into());
    }
    match host {
        Host::Ipv4(v4) if is_blocked_ip(IpAddr::V4(v4)) => {
            return Err("Private or link-local IP endpoints are blocked.".into());
        }
        Host::Ipv6(v6) if is_blocked_ip(IpAddr::V6(v6)) => {
            return Err("Private or link-local IPv6 endpoints are blocked.".into());
        }
        Host::Domain(domain) => {
            if let Ok(ip) = domain.parse::<IpAddr>() {
                if is_blocked_ip(ip) {
                    return Err("Private or link-local IP endpoints are blocked.".into());
                }
            }
        }
        _ => {}
    }
    Ok(parsed.to_string())
}

pub(crate) fn validate_vault_alias(kind: ProviderKind, alias: &str) -> Result<String> {
    let trimmed = alias.trim();
    if trimmed.is_empty() {
        if kind.is_local_kind() {
            return Ok(String::new());
        }
        return Err("Vault key alias is required for remote providers.".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    if trimmed.chars().any(char::is_whitespace)
        || lower.starts_with("sk-")
        || lower.starts_with("sk_")
        || lower.starts_with("bearer ")
        || trimmed.starts_with("AIza")
        || trimmed.starts_with("ghp_")
        || trimmed.starts_with("xoxb-")
    {
        return Err("Store a vault key alias instead of a raw API secret.".into());
    }
    if trimmed.len() > 64
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
    {
        return Err("Invalid vault key alias format.".into());
    }
    Ok(trimmed.to_owned())
}

pub(crate) fn register_provider(
    db: &mut Connection,
    input: NewCustomProvider,
    now: i64,
) -> Result<CustomProvider> {
    let id = valid_id(&input.id)?;
    let label = clean_label(&input.label, "Provider label")?;
    let default_model = clean_label(&input.default_model, "Default model")?;
    let base_url = validate_endpoint_url(input.kind, &input.base_url)?;
    let capabilities = ProviderCapabilities {
        supports_tools: input.capabilities.supports_tools,
        supports_vision: input.capabilities.supports_vision,
        supports_code_mode: input.capabilities.supports_code_mode,
        is_local: input.capabilities.is_local || input.kind.is_local_kind(),
    };
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute(
        "INSERT INTO custom_providers(id, label, kind, base_url, default_model, supports_tools, supports_vision, supports_code_mode, is_local, created_at, updated_at)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(id) DO UPDATE SET
            label = excluded.label,
            kind = excluded.kind,
            base_url = excluded.base_url,
            default_model = excluded.default_model,
            supports_tools = excluded.supports_tools,
            supports_vision = excluded.supports_vision,
            supports_code_mode = excluded.supports_code_mode,
            is_local = excluded.is_local,
            updated_at = excluded.updated_at",
        params![
            id,
            label,
            input.kind.as_str(),
            base_url,
            default_model,
            i64::from(capabilities.supports_tools),
            i64::from(capabilities.supports_vision),
            i64::from(capabilities.supports_code_mode),
            i64::from(capabilities.is_local),
            now,
            now,
        ],
    )
    .map_err(err)?;
    let provider = load_provider_conn(&tx, &id)?;
    tx.commit().map_err(err)?;
    Ok(provider)
}

fn row_to_provider(row: &rusqlite::Row<'_>) -> rusqlite::Result<CustomProvider> {
    let kind_raw: String = row.get(2)?;
    let kind = ProviderKind::from_db(&kind_raw).map_err(|msg| {
        rusqlite::Error::FromSqlConversionFailure(2, rusqlite::types::Type::Text, msg.into())
    })?;
    Ok(CustomProvider {
        id: row.get(0)?,
        label: row.get(1)?,
        kind,
        base_url: row.get(3)?,
        default_model: row.get(4)?,
        capabilities: ProviderCapabilities {
            supports_tools: row.get::<_, i64>(5)? != 0,
            supports_vision: row.get::<_, i64>(6)? != 0,
            supports_code_mode: row.get::<_, i64>(7)? != 0,
            is_local: row.get::<_, i64>(8)? != 0,
        },
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

fn row_to_profile(row: &rusqlite::Row<'_>) -> rusqlite::Result<CustomProviderProfile> {
    Ok(CustomProviderProfile {
        id: row.get(0)?,
        provider_id: row.get(1)?,
        label: row.get(2)?,
        vault_key_alias: row.get(3)?,
        org_id: row.get(4)?,
        is_active: row.get::<_, i64>(5)? != 0,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn load_provider_conn(db: &Connection, provider_id: &str) -> Result<CustomProvider> {
    db.query_row(
        "SELECT id, label, kind, base_url, default_model, supports_tools, supports_vision, supports_code_mode, is_local, created_at, updated_at
         FROM custom_providers WHERE id = ?1",
        [provider_id],
        row_to_provider,
    )
    .optional()
    .map_err(err)?
    .ok_or_else(|| format!("Unknown custom provider: {provider_id}"))
}

pub(crate) fn list_providers(db: &Connection) -> Result<Vec<CustomProvider>> {
    let mut stmt = db
        .prepare(
            "SELECT id, label, kind, base_url, default_model, supports_tools, supports_vision, supports_code_mode, is_local, created_at, updated_at
             FROM custom_providers ORDER BY created_at ASC, id ASC",
        )
        .map_err(err)?;
    let rows = stmt.query_map([], row_to_provider).map_err(err)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(err)
}

pub(crate) fn delete_provider(db: &mut Connection, provider_id: &str) -> Result<()> {
    let id = valid_id(provider_id)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute(
        "DELETE FROM custom_provider_profiles WHERE provider_id = ?1",
        [&id],
    )
    .map_err(err)?;
    let affected = tx
        .execute("DELETE FROM custom_providers WHERE id = ?1", [&id])
        .map_err(err)?;
    if affected == 0 {
        return Err(format!("Unknown custom provider: {id}"));
    }
    tx.commit().map_err(err)
}

pub(crate) fn add_profile(
    db: &mut Connection,
    input: NewCustomProviderProfile,
    now: i64,
) -> Result<CustomProviderProfile> {
    let id = valid_id(&input.id)?;
    let provider_id = valid_id(&input.provider_id)?;
    let label = clean_label(&input.label, "Profile label")?;
    let org_id = clean_org(input.org_id.as_deref())?;
    let provider = load_provider_conn(db, &provider_id)?;
    let vault_key_alias = validate_vault_alias(provider.kind, &input.vault_key_alias)?;

    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let existing_count: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM custom_provider_profiles WHERE provider_id = ?1",
            [&provider_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    let is_active = existing_count == 0;
    tx.execute(
        "INSERT INTO custom_provider_profiles(id, provider_id, label, vault_key_alias, org_id, is_active, created_at, updated_at)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            id,
            provider_id,
            label,
            vault_key_alias,
            org_id,
            i64::from(is_active),
            now,
            now,
        ],
    )
    .map_err(err)?;
    let profile = tx
        .query_row(
            "SELECT id, provider_id, label, vault_key_alias, org_id, is_active, created_at, updated_at
             FROM custom_provider_profiles WHERE id = ?1 AND provider_id = ?2",
            params![id, provider_id],
            row_to_profile,
        )
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(profile)
}

pub(crate) fn list_profiles(
    db: &Connection,
    provider_id: &str,
) -> Result<Vec<CustomProviderProfile>> {
    let provider_id = valid_id(provider_id)?;
    let mut stmt = db
        .prepare(
            "SELECT id, provider_id, label, vault_key_alias, org_id, is_active, created_at, updated_at
             FROM custom_provider_profiles WHERE provider_id = ?1 ORDER BY created_at ASC, id ASC",
        )
        .map_err(err)?;
    let rows = stmt.query_map([provider_id], row_to_profile).map_err(err)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(err)
}

pub(crate) fn switch_active_profile(
    db: &mut Connection,
    provider_id: &str,
    profile_id: &str,
    running_sessions: usize,
    now: i64,
) -> Result<SwitchOutcome> {
    let provider_id = valid_id(provider_id)?;
    let profile_id = valid_id(profile_id)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let exists: Option<String> = tx
        .query_row(
            "SELECT id FROM custom_provider_profiles WHERE provider_id = ?1 AND id = ?2",
            params![provider_id, profile_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    if exists.is_none() {
        return Err(format!(
            "Profile {profile_id} was not found for provider {provider_id}."
        ));
    }
    tx.execute(
        "UPDATE custom_provider_profiles SET is_active = 0 WHERE provider_id = ?1 AND is_active = 1",
        [&provider_id],
    )
    .map_err(err)?;
    tx.execute(
        "UPDATE custom_provider_profiles SET is_active = 1, updated_at = ?1 WHERE provider_id = ?2 AND id = ?3",
        params![now, provider_id, profile_id],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(SwitchOutcome {
        provider_id,
        active_profile_id: profile_id,
        running_sessions_unaffected: running_sessions,
    })
}

pub(crate) fn delete_profile(
    db: &mut Connection,
    provider_id: &str,
    profile_id: &str,
    now: i64,
) -> Result<()> {
    let provider_id = valid_id(provider_id)?;
    let profile_id = valid_id(profile_id)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let was_active: Option<i64> = tx
        .query_row(
            "SELECT is_active FROM custom_provider_profiles WHERE provider_id = ?1 AND id = ?2",
            params![provider_id, profile_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let Some(active_flag) = was_active else {
        return Err(format!(
            "Profile {profile_id} was not found for provider {provider_id}."
        ));
    };
    tx.execute(
        "DELETE FROM custom_provider_profiles WHERE provider_id = ?1 AND id = ?2",
        params![provider_id, profile_id],
    )
    .map_err(err)?;
    if active_flag != 0 {
        if let Some(next_id) = tx
            .query_row(
                "SELECT id FROM custom_provider_profiles WHERE provider_id = ?1 ORDER BY created_at ASC, rowid ASC LIMIT 1",
                [&provider_id],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(err)?
        {
            tx.execute(
                "UPDATE custom_provider_profiles SET is_active = 1, updated_at = ?1 WHERE provider_id = ?2 AND id = ?3",
                params![now, provider_id, next_id],
            )
            .map_err(err)?;
        }
    }
    tx.commit().map_err(err)
}

pub(crate) fn resolve_profile_for_run(
    db: &Connection,
    provider_id: &str,
    pinned_profile_id: Option<&str>,
    expected_org_id: Option<&str>,
) -> Result<CustomProviderProfile> {
    let provider_id = valid_id(provider_id)?;
    let expected_org = clean_org(expected_org_id)?;
    let profile = match pinned_profile_id {
        Some(pinned) => {
            let pid = valid_id(pinned)?;
            db.query_row(
                "SELECT id, provider_id, label, vault_key_alias, org_id, is_active, created_at, updated_at
                 FROM custom_provider_profiles WHERE provider_id = ?1 AND id = ?2",
                params![provider_id, pid],
                row_to_profile,
            )
            .optional()
            .map_err(err)?
            .ok_or_else(|| format!("Pinned profile {pid} was not found for provider {provider_id}."))?
        }
        None => db
            .query_row(
                "SELECT id, provider_id, label, vault_key_alias, org_id, is_active, created_at, updated_at
                 FROM custom_provider_profiles WHERE provider_id = ?1 AND is_active = 1 LIMIT 1",
                [&provider_id],
                row_to_profile,
            )
            .optional()
            .map_err(err)?
            .ok_or_else(|| format!("No active profile configured for provider {provider_id}."))?,
    };
    if let Some(bound_org) = profile.org_id.as_deref() {
        if expected_org.as_deref() != Some(bound_org) {
            return Err(format!(
                "Profile {} is scoped to organization {bound_org}.",
                profile.id
            ));
        }
    }
    Ok(profile)
}

pub(crate) fn check_capabilities(
    capabilities: ProviderCapabilities,
    req: CapabilityRequest,
) -> Vec<String> {
    let mut warnings = Vec::new();
    if req.tools && !capabilities.supports_tools {
        warnings
            .push("Provider does not support native tools calling; degrading to text-only.".into());
    }
    if req.vision && !capabilities.supports_vision {
        warnings.push(
            "Provider does not support vision image inputs; images will be omitted or stubbed."
                .into(),
        );
    }
    if req.code_mode && !capabilities.supports_code_mode {
        warnings.push(
            "Provider does not support code_mode; falling back to single-step tool execution."
                .into(),
        );
    }
    warnings
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn test_db() -> Connection {
        let mut db = Connection::open_in_memory().unwrap();
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        tx.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        tx.commit().unwrap();
        ensure_schema(&db).unwrap();
        db
    }

    #[test]
    fn endpoint_validation_allows_https_and_loopback_http_but_blocks_remote_http_and_private_ssrf()
    {
        assert!(validate_endpoint_url(
            ProviderKind::OpenAiCompatible,
            "https://api.example.com/v1"
        )
        .is_ok());
        assert!(
            validate_endpoint_url(ProviderKind::LocalOllama, "http://127.0.0.1:11434/v1").is_ok()
        );
        assert!(
            validate_endpoint_url(ProviderKind::LocalLmStudio, "http://localhost:1234/v1").is_ok()
        );
        assert!(validate_endpoint_url(ProviderKind::LocalOllama, "http://[::1]:11434/v1").is_ok());

        assert!(
            validate_endpoint_url(ProviderKind::OpenAiCompatible, "http://api.example.com/v1")
                .is_err()
        );
        assert!(validate_endpoint_url(
            ProviderKind::OpenAiCompatible,
            "https://169.254.169.254/latest"
        )
        .is_err());
        assert!(
            validate_endpoint_url(ProviderKind::OpenAiCompatible, "https://10.0.0.5/v1").is_err()
        );
        assert!(
            validate_endpoint_url(ProviderKind::OpenAiCompatible, "https://192.168.1.10/v1")
                .is_err()
        );
        assert!(
            validate_endpoint_url(ProviderKind::OpenAiCompatible, "https://172.16.0.1/v1").is_err()
        );
        assert!(
            validate_endpoint_url(ProviderKind::OpenAiCompatible, "file:///etc/passwd").is_err()
        );
    }

    #[test]
    fn register_custom_provider_and_profiles_stores_vault_alias_without_raw_secrets() {
        let mut db = test_db();
        let openai = register_provider(
            &mut db,
            NewCustomProvider {
                id: "openai_custom".into(),
                label: "Custom OpenAI".into(),
                kind: ProviderKind::OpenAiCompatible,
                base_url: "https://api.example.com/v1".into(),
                default_model: "gpt-4o-mini".into(),
                capabilities: ProviderCapabilities {
                    supports_tools: true,
                    supports_vision: true,
                    supports_code_mode: false,
                    is_local: false,
                },
            },
            100,
        )
        .unwrap();
        assert_eq!(openai.id, "openai_custom");

        let local = register_provider(
            &mut db,
            NewCustomProvider {
                id: "ollama_local".into(),
                label: "Ollama".into(),
                kind: ProviderKind::LocalOllama,
                base_url: "http://127.0.0.1:11434/v1".into(),
                default_model: "qwen2.5-coder".into(),
                capabilities: ProviderCapabilities {
                    supports_tools: true,
                    supports_vision: false,
                    supports_code_mode: false,
                    is_local: true,
                },
            },
            101,
        )
        .unwrap();
        assert_eq!(local.kind, ProviderKind::LocalOllama);
        assert_eq!(list_providers(&db).unwrap().len(), 2);

        assert!(add_profile(
            &mut db,
            NewCustomProviderProfile {
                id: "bad_raw_sk".into(),
                provider_id: "openai_custom".into(),
                label: "Bad".into(),
                vault_key_alias: "sk-1234567890abcdef".into(),
                org_id: None,
            },
            102,
        )
        .is_err());
        assert!(add_profile(
            &mut db,
            NewCustomProviderProfile {
                id: "bad_bearer".into(),
                provider_id: "openai_custom".into(),
                label: "Bad".into(),
                vault_key_alias: "Bearer secret_token".into(),
                org_id: None,
            },
            102,
        )
        .is_err());

        let first = add_profile(
            &mut db,
            NewCustomProviderProfile {
                id: "prof_a".into(),
                provider_id: "openai_custom".into(),
                label: "Personal Key".into(),
                vault_key_alias: "openai.personal.key".into(),
                org_id: None,
            },
            103,
        )
        .unwrap();
        assert!(first.is_active);

        let second = add_profile(
            &mut db,
            NewCustomProviderProfile {
                id: "prof_b".into(),
                provider_id: "openai_custom".into(),
                label: "Backup Key".into(),
                vault_key_alias: "openai.backup.key".into(),
                org_id: None,
            },
            104,
        )
        .unwrap();
        assert!(!second.is_active);
        assert_eq!(list_profiles(&db, "openai_custom").unwrap().len(), 2);

        let local_prof = add_profile(
            &mut db,
            NewCustomProviderProfile {
                id: "prof_local".into(),
                provider_id: "ollama_local".into(),
                label: "Local Default".into(),
                vault_key_alias: String::new(),
                org_id: None,
            },
            105,
        )
        .unwrap();
        assert!(local_prof.is_active);
    }

    #[test]
    fn switching_default_profile_does_not_mutate_pinned_running_sessions() {
        let mut db = test_db();
        register_provider(
            &mut db,
            NewCustomProvider {
                id: "prov_1".into(),
                label: "Prov 1".into(),
                kind: ProviderKind::AnthropicApi,
                base_url: "https://api.example.com/v1".into(),
                default_model: "claude-sonnet".into(),
                capabilities: ProviderCapabilities {
                    supports_tools: true,
                    supports_vision: true,
                    supports_code_mode: true,
                    is_local: false,
                },
            },
            100,
        )
        .unwrap();
        let prof_a = add_profile(
            &mut db,
            NewCustomProviderProfile {
                id: "prof_a".into(),
                provider_id: "prov_1".into(),
                label: "Profile A".into(),
                vault_key_alias: "anth.a".into(),
                org_id: None,
            },
            101,
        )
        .unwrap();
        let prof_b = add_profile(
            &mut db,
            NewCustomProviderProfile {
                id: "prof_b".into(),
                provider_id: "prov_1".into(),
                label: "Profile B".into(),
                vault_key_alias: "anth.b".into(),
                org_id: None,
            },
            102,
        )
        .unwrap();

        let pinned_before = resolve_profile_for_run(&db, "prov_1", Some(&prof_a.id), None).unwrap();
        assert_eq!(pinned_before.id, "prof_a");

        let outcome = switch_active_profile(&mut db, "prov_1", &prof_b.id, 3, 200).unwrap();
        assert_eq!(outcome.active_profile_id, "prof_b");
        assert_eq!(outcome.running_sessions_unaffected, 3);

        let pinned_after = resolve_profile_for_run(&db, "prov_1", Some(&prof_a.id), None).unwrap();
        assert_eq!(pinned_after.id, "prof_a");
        assert!(!pinned_after.is_active);

        let new_run = resolve_profile_for_run(&db, "prov_1", None, None).unwrap();
        assert_eq!(new_run.id, "prof_b");
        assert!(new_run.is_active);
    }

    #[test]
    fn profile_resolution_enforces_organization_isolation() {
        let mut db = test_db();
        register_provider(
            &mut db,
            NewCustomProvider {
                id: "prov_org".into(),
                label: "Org Prov".into(),
                kind: ProviderKind::OpenAiCompatible,
                base_url: "https://api.example.com/v1".into(),
                default_model: "model-x".into(),
                capabilities: ProviderCapabilities {
                    supports_tools: true,
                    supports_vision: false,
                    supports_code_mode: false,
                    is_local: false,
                },
            },
            100,
        )
        .unwrap();
        add_profile(
            &mut db,
            NewCustomProviderProfile {
                id: "prof_org_a".into(),
                provider_id: "prov_org".into(),
                label: "Org A".into(),
                vault_key_alias: "org.a.key".into(),
                org_id: Some("org_a".into()),
            },
            101,
        )
        .unwrap();

        assert_eq!(
            resolve_profile_for_run(&db, "prov_org", Some("prof_org_a"), Some("org_a"))
                .unwrap()
                .id,
            "prof_org_a"
        );
        assert!(
            resolve_profile_for_run(&db, "prov_org", Some("prof_org_a"), Some("org_b")).is_err()
        );
        assert!(resolve_profile_for_run(&db, "prov_org", Some("prof_org_a"), None).is_err());
    }

    #[test]
    fn capability_check_reports_degradation_warnings_for_unsupported_features() {
        let warnings = check_capabilities(
            ProviderCapabilities {
                supports_tools: true,
                supports_vision: false,
                supports_code_mode: false,
                is_local: true,
            },
            CapabilityRequest {
                tools: true,
                vision: true,
                code_mode: true,
            },
        );
        assert!(!warnings.is_empty());
        assert!(warnings.iter().any(|w| w.contains("vision")));
        assert!(warnings.iter().any(|w| w.contains("code_mode")));

        let no_warnings = check_capabilities(
            ProviderCapabilities {
                supports_tools: true,
                supports_vision: false,
                supports_code_mode: false,
                is_local: true,
            },
            CapabilityRequest {
                tools: true,
                vision: false,
                code_mode: false,
            },
        );
        assert!(no_warnings.is_empty());
    }

    #[test]
    fn deleting_active_profile_promotes_next_profile_atomically() {
        let mut db = test_db();
        register_provider(
            &mut db,
            NewCustomProvider {
                id: "prov_del".into(),
                label: "Delete Test".into(),
                kind: ProviderKind::OpenAiCompatible,
                base_url: "https://api.example.com/v1".into(),
                default_model: "model-del".into(),
                capabilities: ProviderCapabilities {
                    supports_tools: true,
                    supports_vision: false,
                    supports_code_mode: false,
                    is_local: false,
                },
            },
            100,
        )
        .unwrap();
        add_profile(
            &mut db,
            NewCustomProviderProfile {
                id: "prof_1".into(),
                provider_id: "prov_del".into(),
                label: "First".into(),
                vault_key_alias: "key.1".into(),
                org_id: None,
            },
            101,
        )
        .unwrap();
        add_profile(
            &mut db,
            NewCustomProviderProfile {
                id: "prof_2".into(),
                provider_id: "prov_del".into(),
                label: "Second".into(),
                vault_key_alias: "key.2".into(),
                org_id: None,
            },
            102,
        )
        .unwrap();

        delete_profile(&mut db, "prov_del", "prof_1", 103).unwrap();
        let remaining = list_profiles(&db, "prov_del").unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, "prof_2");
        assert!(remaining[0].is_active);

        delete_provider(&mut db, "prov_del").unwrap();
        assert!(list_providers(&db).unwrap().is_empty());
    }
}
