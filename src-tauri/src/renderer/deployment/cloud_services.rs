use crate::language::Language;
use serde::Deserialize;
use serde_json::Value;
use std::sync::OnceLock;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKey {
    pub origin: String,
    pub missing: Value,
    pub override_env: String,
    legacy_providers: Vec<String>,
    connector_services: Vec<String>,
}

impl ApiKey {
    pub fn accepts(&self, manifest: &Value) -> bool {
        manifest["baseUrl"] == self.origin
            && (self
                .legacy_providers
                .iter()
                .any(|id| manifest["provider"] == *id)
                || self
                    .connector_services
                    .iter()
                    .any(|id| manifest["service"] == *id))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudService {
    pub id: String,
    pub inventory: Value,
    pub resources: Value,
    pub discovery: Value,
    pub targets: bool,
    pub target_rule: Option<Value>,
    pub supported_kinds: Vec<String>,
    pub api_key: Option<ApiKey>,
    #[cfg(test)]
    pub console_hosts: Vec<String>,
}

#[derive(Deserialize)]
struct Registry {
    services: Vec<CloudService>,
}

pub fn services() -> &'static [CloudService] {
    static REGISTRY: OnceLock<Registry> = OnceLock::new();
    &REGISTRY
        .get_or_init(|| {
            serde_json::from_str(include_str!(
                "../../../declarations/deployment-services.json"
            ))
            .expect("Invalid deployment declaration")
        })
        .services
}
pub fn uses_api_key(id: &str) -> bool {
    service(id).is_some_and(|s| s.api_key.is_some())
}
pub fn service(id: &str) -> Option<&'static CloudService> {
    services().iter().find(|s| s.id == id)
}
pub fn message(value: &Value, language: Language) -> &str {
    value[language.text("en", "ko")]
        .as_str()
        .expect("Missing localized deployment text")
}
pub fn field<'a>(value: &'a Value, name: &str) -> &'a str {
    value[name].as_str().expect("Missing deployment field")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dashboard_declarations_are_complete() {
        assert_eq!(services().len(), 4);
        for (id, parser, strategy) in [
            ("github", "hostsJson", "workflows"),
            ("vercel", "trimmedLine", "deploymentsApiOrCli"),
            ("gcp", "jsonArrayField", "groupedCliProject"),
            ("oci", "iniProfiles", "cliInstances"),
        ] {
            let s = service(id).unwrap();
            assert_eq!(s.discovery["parser"], parser);
            assert_eq!(s.inventory["strategy"], strategy);
            assert_eq!(s.resources["binary"], s.discovery["binary"]);
            assert!(!s.resources["args"].as_array().unwrap().is_empty());
            assert!(s.supported_kinds.iter().any(|k| k == "cli"));
            for host in &s.console_hosts {
                let url = url::Url::parse(&format!("https://{host}")).unwrap();
                assert_eq!(url.host_str(), Some(host.as_str()));
            }
        }
    }
}
