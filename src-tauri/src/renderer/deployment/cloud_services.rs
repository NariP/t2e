use super::{vault::Account, vault::Vault};
use serde_json::Value;

type Inventory = fn(&Vault, &Account, &str) -> Result<Value, String>;
type Resources = fn(&Account) -> Result<Vec<Value>, String>;

pub struct CloudService {
    pub id: &'static str,
    pub inventory: Option<Inventory>,
    pub resources: Option<Resources>,
    pub targets: bool,
    pub api_key: bool,
}
pub const SERVICES: [CloudService; 4] = [
    CloudService {
        id: "github",
        inventory: Some(super::deployments::github_inventory),
        resources: Some(super::connectors::github_resources),
        targets: false,
        api_key: false,
    },
    CloudService {
        id: "vercel",
        inventory: Some(super::deployments::vercel_inventory),
        resources: Some(super::connectors::vercel_resources),
        targets: false,
        api_key: true,
    },
    CloudService {
        id: "gcp",
        inventory: Some(super::deployments::gcp_inventory),
        resources: Some(super::connectors::gcp_resources),
        targets: true,
        api_key: false,
    },
    CloudService {
        id: "oci",
        inventory: Some(super::deployments::oci_inventory),
        resources: Some(super::connectors::oci_resources),
        targets: false,
        api_key: false,
    },
];
pub fn uses_api_key(id: &str) -> bool {
    service(id).is_some_and(|s| s.api_key)
}
pub fn service(id: &str) -> Option<&'static CloudService> {
    SERVICES.iter().find(|s| s.id == id)
}
