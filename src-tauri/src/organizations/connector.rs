use crate::profile::ProfileRoot;
use serde::Deserialize;
use serde_json::Value;
use url::Url;
use zeroize::Zeroizing;

#[derive(Deserialize)]
struct Settings {
    #[serde(default)]
    organizations: Vec<Org>,
    #[serde(default)]
    accounts: Vec<Account>,
    #[serde(default)]
    defaults: Vec<KeyDefault>,
    #[serde(default, rename = "connectorBindings")]
    bindings: Vec<Binding>,
}
#[derive(Deserialize)]
struct Org {
    id: String,
}
#[derive(Deserialize)]
struct Account {
    id: String,
    scope: Vec<String>,
    service: String,
    #[serde(default, rename = "secretRef")]
    secret_ref: Option<String>,
    #[serde(default)]
    archived: bool,
    #[serde(default, rename = "needsReconnect")]
    needs_reconnect: bool,
}
#[derive(Deserialize)]
struct KeyDefault {
    org: String,
    service: String,
    account: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Binding {
    connector_id: String,
    #[serde(alias = "organization")]
    org: String,
    origin: String,
    service: String,
    key_id: Option<String>,
}

fn choose<'a>(
    settings: &'a Settings,
    org: &str,
    binding: &'a Binding,
) -> (Vec<&'a str>, Option<&'a str>) {
    let candidates: Vec<&str> = settings
        .accounts
        .iter()
        .filter(|a| {
            !a.archived
                && !a.needs_reconnect
                && a.service == binding.service
                && a.scope.iter().any(|o| o == org)
        })
        .map(|a| a.id.as_str())
        .collect();
    let default = settings
        .defaults
        .iter()
        .find(|row| {
            row.org == org
                && row.service == binding.service
                && candidates.contains(&row.account.as_str())
        })
        .map(|row| row.account.as_str());
    let intended = binding
        .key_id
        .as_deref()
        .or(default)
        .or(match candidates.as_slice() {
            [only] => Some(*only),
            _ => None,
        });
    (candidates, intended)
}

pub(crate) fn canonical_binding(mut binding: Value) -> Result<Value, String> {
    if let Some(fields) = binding.as_object_mut() {
        if let Some(legacy) = fields.remove("organization") {
            if fields.get("org").is_some_and(|current| current != &legacy) {
                return Err("Invalid credential settings.".into());
            }
            fields.insert("org".into(), legacy);
        }
    }
    Ok(binding)
}

pub struct AccountChoice {
    pub chosen: Option<String>,
    pub candidates: Vec<String>,
}

pub fn account_choice(
    settings: &Value,
    org: &str,
    connector_id: &str,
) -> Result<Option<AccountChoice>, String> {
    let settings: Settings =
        serde_json::from_value(settings.clone()).map_err(|_| "Invalid credential settings.")?;
    let Some(binding) = settings
        .bindings
        .iter()
        .find(|b| b.org == org && b.connector_id == connector_id)
    else {
        return Ok(None);
    };
    let (candidates, intended) = choose(&settings, org, binding);
    Ok(Some(AccountChoice {
        chosen: intended
            .filter(|id| candidates.contains(id))
            .map(str::to_owned),
        candidates: candidates.into_iter().map(str::to_owned).collect(),
    }))
}

pub fn authorize_reference(
    settings: &Value,
    org: &str,
    connector_id: &str,
    url: &Url,
    selected: Option<&str>,
    requires_auth: bool,
) -> Result<Option<String>, String> {
    let settings: Settings =
        serde_json::from_value(settings.clone()).map_err(|_| "Invalid credential settings.")?;
    let binding = settings
        .bindings
        .iter()
        .find(|b| b.org == org && b.connector_id == connector_id);
    let Some(binding) = binding else {
        if requires_auth || selected.is_some() {
            return Err("Connect credentials for this connector and organization.".into());
        }
        return Ok(None);
    };
    if !settings.organizations.iter().any(|o| o.id == org)
        || !matches!(url.scheme(), "https" | "http")
        || url.username() != ""
        || url.password().is_some()
        || url.origin().ascii_serialization() != binding.origin
    {
        return Err("The connector credential binding does not match this request.".into());
    }
    let (candidates, intended) = choose(&settings, org, binding);
    match (intended, selected) {
        (Some(id), Some(chosen)) if id == chosen && candidates.contains(&id) => {
            let reference = settings
                .accounts
                .iter()
                .find(|a| a.id == id)
                .and_then(|a| a.secret_ref.clone())
                .unwrap_or_else(|| id.to_owned());
            Ok(Some(reference))
        }
        _ => Err("The selected account is unavailable or its scope has changed.".into()),
    }
}

pub type CredentialBytes = (String, Zeroizing<Vec<u8>>);
pub fn connector_secret(
    root: &ProfileRoot,
    org: &str,
    connector_id: &str,
    url: &Url,
    selected: Option<&str>,
    requires_auth: bool,
) -> Result<Option<CredentialBytes>, String> {
    let settings = root
        .read("organizations")
        .map_err(|e| e.to_string())?
        .unwrap_or_else(|| serde_json::json!({}));
    let Some(id) = authorize_reference(&settings, org, connector_id, url, selected, requires_auth)?
    else {
        return Ok(None);
    };
    let bytes = super::vault::read_secret(&root.0, &super::vault::Keychain, &id)?;
    Ok(Some((id, bytes)))
}

pub fn connector_bearer(
    root: &ProfileRoot,
    org: &str,
    connector_id: &str,
    url: &Url,
    selected: Option<&str>,
    requires_auth: bool,
) -> Result<Option<Zeroizing<String>>, String> {
    let Some((_, bytes)) = connector_secret(root, org, connector_id, url, selected, requires_auth)?
    else {
        return Ok(None);
    };
    let token = std::str::from_utf8(&bytes)
        .map_err(|_| "The selected account is not a bearer credential.")?;
    if token.is_empty() || !token.bytes().all(|c| c.is_ascii_graphic()) {
        return Err("The selected account is not a bearer credential.".into());
    }
    Ok(Some(Zeroizing::new(token.to_owned())))
}
