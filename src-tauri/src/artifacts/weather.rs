use super::execution::HttpAction;
pub use crate::artifacts::services::weather as request;
use serde_json::Value;

pub(crate) fn public_request(url: url::Url, body: Value) -> HttpAction {
    HttpAction {
        auth: Default::default(),
        response: Default::default(),
        own_server: false,
        oracle_cli: false,
        public_no_credentials: true,
        url,
        organization: String::new(),
        connector_id: String::new(),
        account: None,
        requires_auth: false,
        method: "GET",
        etag: None,
        headers: vec![],
        body: Some(body),
    }
}
