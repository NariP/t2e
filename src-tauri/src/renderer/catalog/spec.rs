use super::Connector;
use crate::language::Language;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub fn version() -> u32 {
    1
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ApiSpec {
    #[serde(default)]
    pub input_fields: Vec<super::fields::Field>,
    #[serde(default)]
    pub media_roles: Vec<super::fields::MediaRole>,
    pub base_url: String,
    pub auth: Auth,
    pub kind: String,
    #[serde(default)]
    pub default_model: String,
    #[serde(default)]
    pub reference: bool,
    #[serde(default)]
    pub submit: Option<Operation>,
    #[serde(default)]
    pub poll: Option<Operation>,
    #[serde(default)]
    pub balance: Option<Balance>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub billing_console: Option<BillingConsole>,
    #[serde(default)]
    pub resources: Option<Resources>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "kebab-case", deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "ConnectorAuth"))]
pub enum Auth {
    None,
    Bearer,
    Header { name: String },
    Basic { username: String },
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "ConnectorRequest"))]
pub struct Operation {
    pub path: String,
    pub method: String,
    #[serde(default)]
    pub body: Value,
    #[serde(default)]
    pub fields: Fields,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Fields {
    #[serde(default)]
    pub task_id: Vec<String>,
    #[serde(default)]
    pub status: Vec<String>,
    #[serde(default)]
    pub urls: Vec<String>,
    #[serde(default)]
    pub usage: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "ConnectorBalance"))]
pub struct Balance {
    pub path: String,
    pub amount: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub currency: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub currency_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub items: Option<String>,
    #[serde(default = "one")]
    pub scale: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Resources {
    pub path: String,
    pub items: Vec<String>,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub status: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BillingConsole {
    pub url: String,
    pub labels: Vec<String>,
    pub unit: String,
}
fn one() -> f64 {
    1.0
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "ConnectorManifest"))]
pub struct Manifest {
    pub schema_version: u32,
    pub connectors: Vec<Connector>,
}

pub fn api_url(base: &str, path: &str, language: Language) -> Result<tauri::Url, String> {
    let root = tauri::Url::parse(base)
        .map_err(|_| language.text("The API address is not valid.", "API 주소 형식 오류"))?;
    let local = matches!(root.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(root.scheme() == "https" || (root.scheme() == "http" && local))
        || !root.username().is_empty()
        || root.password().is_some()
        || root.query().is_some()
        || root.fragment().is_some()
    {
        return Err(language.text("The API address must use HTTPS, or HTTP on localhost on this Mac. Keep sign-in details in the Vault.", "API 주소는 HTTPS 또는 이 Mac의 localhost HTTP여야 합니다. 로그인 정보는 금고에 저장하세요.").into());
    }
    if !path.starts_with('/')
        || path.starts_with("//")
        || path.contains('\\')
        || path.contains('#')
        || path.chars().any(char::is_control)
    {
        return Err(language
            .text(
                "The API path must start with a slash and stay on the same server.",
                "API 경로는 /로 시작하는 같은 서버의 경로여야 합니다.",
            )
            .into());
    }
    let url = root
        .join(path)
        .map_err(|_| language.text("The API path is not valid.", "API 경로 오류"))?;
    if url.origin() != root.origin() {
        return Err(language
            .text(
                "API requests can't go to a different server.",
                "다른 서버로 API 요청을 보낼 수 없습니다.",
            )
            .into());
    }
    Ok(url)
}
pub fn validate(c: &Connector, language: Language) -> Result<(), String> {
    if c.schema_version != 1 {
        return Err(language
            .text(
                "This connector format version isn't supported.",
                "지원하지 않는 커넥터 형식 버전입니다.",
            )
            .into());
    }
    if c.id.is_empty()
        || c.id.len() > 80
        || !c.id.bytes().all(|v| v.is_ascii_alphanumeric() || v == b'-')
        || c.name.trim().is_empty()
        || c.name.len() > 160
    {
        return Err(language
            .text(
                "Check the connector ID and name.",
                "커넥터 ID와 이름을 확인하세요.",
            )
            .into());
    }
    if c.org
        .as_deref()
        .is_some_and(|v| v.trim().is_empty() || v.len() > 128 || v.chars().any(char::is_control))
    {
        return Err(language
            .text(
                "The connector organization is not valid.",
                "커넥터 조직 오류",
            )
            .into());
    }
    if ![
        "browser",
        "api-key",
        "password",
        "cli",
        "subscription",
        "local",
    ]
    .contains(&c.adapter.as_str())
    {
        return Err(language
            .text(
                "The connector connection type is not valid.",
                "커넥터 연결 방식 오류",
            )
            .into());
    }
    if c.adapter != "local" {
        super::validated_url(&c.url, language)?;
    }
    if c.capabilities.len() > 20 || c.capabilities.iter().any(|v| v.len() > 100) {
        return Err(language
            .text(
                "The connector capability descriptions are too long.",
                "커넥터 기능 설명이 너무 깁니다.",
            )
            .into());
    }
    if let Some(api) = &c.api {
        super::fields::validate_spec(api, language)?;
        api_url(&api.base_url, "/", language)?;
        if !["video", "audio", "image", "comfyui", "text", "decision"].contains(&api.kind.as_str())
            || api.default_model.len() > 180
        {
            return Err(language
                .text(
                    "Check the API kind and default model.",
                    "API 종류·기본 모델을 확인하세요.",
                )
                .into());
        }
        if let Auth::Header { name } = &api.auth {
            if !["x-api-key", "x-goog-api-key", "api-key", "x-figma-token"].contains(&name.as_str())
            {
                return Err(language
                    .text(
                        "Choose a supported API key header.",
                        "지원하는 API 키 헤더를 선택하세요.",
                    )
                    .into());
            }
        }
        if let Auth::Basic { username } = &api.auth {
            if username.is_empty()
                || username.len() > 256
                || username.contains(':')
                || username.chars().any(char::is_control)
            {
                return Err(language
                    .text(
                        "Check the server sign-in user name.",
                        "서버 로그인 사용자 이름을 확인하세요.",
                    )
                    .into());
            }
        }
        if api.submit.is_some() != api.poll.is_some() {
            return Err(language
                .text(
                    "A generation API must define both submit and status check.",
                    "생성 API는 제출과 상태 조회를 함께 정의하세요.",
                )
                .into());
        }
        for (op, submission) in [(api.submit.as_ref(), true), (api.poll.as_ref(), false)] {
            if let Some(op) = op {
                api_url(
                    &api.base_url,
                    &op.path.replace("{taskId}", "test"),
                    language,
                )?;
                if op.method != if submission { "POST" } else { "GET" } {
                    return Err(language
                        .text(
                            "Use POST to generate and GET to check status.",
                            "생성은 POST, 상태 조회는 GET을 사용하세요.",
                        )
                        .into());
                }
                for p in [
                    &op.fields.task_id,
                    &op.fields.status,
                    &op.fields.urls,
                    &op.fields.usage,
                ]
                .into_iter()
                .flatten()
                {
                    if !p.starts_with('/') || p.len() > 256 {
                        return Err(language
                            .text(
                                "Give response fields as JSON Pointers.",
                                "응답 필드는 JSON Pointer로 지정하세요.",
                            )
                            .into());
                    }
                }
                if op.body.to_string().len() > 100_000 {
                    return Err(language
                        .text(
                            "A request template can be at most 100 KB.",
                            "요청 템플릿은 최대 100KB입니다.",
                        )
                        .into());
                }
                validate_template(&op.body, language)?;
            }
        }
        if let Some(r) = &api.resources {
            api_url(&api.base_url, &r.path, language)?;
            if r.items.is_empty()
                || r.items.len() > 5
                || r.items
                    .iter()
                    .chain([&r.id, &r.name, &r.status])
                    .any(|p| p.len() > 256 || (!p.is_empty() && !p.starts_with('/')))
            {
                return Err(language
                    .text(
                        "The resource response fields are not valid.",
                        "리소스 응답 필드 오류",
                    )
                    .into());
            }
        }
        if let Some(console) = &api.billing_console {
            let bundled = crate::renderer::catalog::builtins()
                .into_iter()
                .find(|entry| entry.id == c.id)
                .and_then(|entry| entry.api?.billing_console);
            if bundled.as_ref() != Some(console) {
                return Err(language
                    .text(
                        "Only the registered official billing page can be read.",
                        "등록된 공식 결제 페이지만 조회할 수 있어요.",
                    )
                    .into());
            }
        }
        if let Some(b) = &api.balance {
            api_url(&api.base_url, &b.path, language)?;
            let pointer = |s: &str| s.starts_with('/') && s.len() <= 256;
            if !pointer(&b.amount)
                || b.items.as_deref().is_some_and(|s| !pointer(s))
                || b.currency_path.as_deref().is_some_and(|s| !pointer(s))
                || b.currency.is_some() == b.currency_path.is_some()
                || b.currency
                    .as_deref()
                    .is_some_and(|s| s.is_empty() || s.len() > 8)
                || !b.scale.is_finite()
                || b.scale <= 0.0
            {
                return Err(language
                    .text(
                        "Check the balance response fields, currency and unit.",
                        "잔액 응답 필드·통화·단위를 확인하세요.",
                    )
                    .into());
            }
        }
    }
    Ok(())
}
fn validate_template(value: &Value, language: Language) -> Result<(), String> {
    match value {
        Value::String(s) if s.starts_with("{{") => {
            if ![
                "{{prompt}}",
                "{{model}}",
                "{{content}}",
                "{{reference}}",
                "{{workflow}}",
            ]
            .contains(&s.as_str())
            {
                return Err(language
                    .text(
                        "The request template has an unknown variable.",
                        "알 수 없는 요청 템플릿 변수입니다.",
                    )
                    .into());
            }
        }
        Value::Object(m) => {
            for (key, v) in m {
                if [
                    "api_key",
                    "apiKey",
                    "secret",
                    "password",
                    "authorization",
                    "access_token",
                ]
                .iter()
                .any(|k| key.eq_ignore_ascii_case(k))
                {
                    return Err(language.text("Credentials can't go in the definition file. Connect a Vault account instead.", "인증 값은 정의 파일에 넣을 수 없습니다. 금고 계정을 연결하세요.").into());
                }
                validate_template(v, language)?
            }
        }
        Value::Array(a) => {
            for v in a {
                validate_template(v, language)?
            }
        }
        _ => {}
    }
    Ok(())
}
pub fn parse(text: &str, language: Language) -> Result<Manifest, String> {
    if text.len() > 1_000_000 {
        return Err(language
            .text(
                "A connector definition can be at most 1 MB.",
                "커넥터 정의는 최대 1MB입니다.",
            )
            .into());
    }
    let manifest: Manifest = serde_json::from_str(text).map_err(|_| {
        language.text(
            "The connector JSON is not valid. Check schemaVersion and connectors.",
            "커넥터 JSON 형식이 올바르지 않습니다. schemaVersion과 connectors를 확인하세요.",
        )
    })?;
    if manifest.schema_version != 1
        || manifest.connectors.is_empty()
        || manifest.connectors.len() > 100
    {
        return Err(language
            .text(
                "Only format version 1 with 1 to 100 connectors is supported.",
                "지원하는 형식은 버전 1, 커넥터 1~100개입니다.",
            )
            .into());
    }
    let mut ids = std::collections::HashSet::new();
    for c in &manifest.connectors {
        validate(c, language)?;
        if !ids.insert(&c.id) {
            return Err(language
                .text(
                    "A connector ID appears more than once.",
                    "중복된 커넥터 ID입니다.",
                )
                .into());
        }
    }
    Ok(manifest)
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn rejects_secret_and_cross_origin() {
        assert!(api_url(
            "https://api.example.com",
            "//evil.example/path",
            Language::English
        )
        .is_err());
        assert!(api_url("http://192.168.1.1", "/", Language::English).is_err());
        assert!(api_url("https://key:secret@example.com", "/", Language::English).is_err());
        assert!(validate_template(&json!({"Authorization":"secret"}), Language::English).is_err());
        assert!(api_url("http://127.0.0.1:8188", "/prompt", Language::English).is_ok())
    }
    #[test]
    fn errors_follow_the_display_language() {
        let bad_json = |language| parse("{", language).err().unwrap();
        assert_eq!(
            bad_json(Language::English),
            "The connector JSON is not valid. Check schemaVersion and connectors."
        );
        assert_eq!(
            bad_json(Language::Korean),
            "커넥터 JSON 형식이 올바르지 않습니다. schemaVersion과 connectors를 확인하세요."
        );
        let cross =
            |language| api_url("https://key:secret@example.com", "/", language).unwrap_err();
        assert_eq!(
            cross(Language::English),
            "The API address must use HTTPS, or HTTP on localhost on this Mac. Keep sign-in details in the Vault."
        );
        assert_eq!(
            cross(Language::Korean),
            "API 주소는 HTTPS 또는 이 Mac의 localhost HTTP여야 합니다. 로그인 정보는 금고에 저장하세요."
        );
        let broken = |language| api_url("not a url", "/", language).unwrap_err();
        assert_eq!(broken(Language::English), "The API address is not valid.");
        assert_eq!(broken(Language::Korean), "API 주소 형식 오류");
        let secret = |language| validate_template(&json!({"apiKey":"x"}), language).unwrap_err();
        assert_eq!(
            secret(Language::English),
            "Credentials can't go in the definition file. Connect a Vault account instead."
        );
        assert_eq!(
            secret(Language::Korean),
            "인증 값은 정의 파일에 넣을 수 없습니다. 금고 계정을 연결하세요."
        );
        let page = |language| {
            crate::renderer::catalog::validated_url("ftp://example.com", language).unwrap_err()
        };
        assert_eq!(
            page(Language::English),
            "Use an HTTP or HTTPS address without sign-in details."
        );
        assert_eq!(
            page(Language::Korean),
            "로그인 정보가 포함되지 않은 HTTP 또는 HTTPS 주소만 사용할 수 있습니다."
        );
        let mut api = crate::renderer::catalog::builtins()
            .into_iter()
            .find_map(|c| c.api)
            .unwrap();
        api.media_roles = vec![super::super::fields::MediaRole {
            role: "nope".into(),
            label: "x".into(),
            kind: "image".into(),
            max: 1,
        }];
        assert_eq!(
            super::super::fields::validate_spec(&api, Language::English).unwrap_err(),
            "The reference media definitions are not valid."
        );
        assert_eq!(
            super::super::fields::validate_spec(&api, Language::Korean).unwrap_err(),
            "참조 미디어 정의 오류"
        );
        let mut c = crate::renderer::catalog::builtins().remove(0);
        c.schema_version = 9;
        assert_eq!(
            validate(&c, Language::English).unwrap_err(),
            "This connector format version isn't supported."
        );
        assert_eq!(
            validate(&c, Language::Korean).unwrap_err(),
            "지원하지 않는 커넥터 형식 버전입니다."
        );
    }
    #[test]
    fn validates_builtins() {
        for c in crate::renderer::catalog::builtins() {
            validate(&c, Language::English).unwrap_or_else(|e| panic!("{}: {e}", c.id));
        }
    }
    #[test]
    fn version_and_duplicate_guard() {
        let c = crate::renderer::catalog::builtins().remove(0);
        assert!(parse(
            &serde_json::to_string(&Manifest {
                schema_version: 2,
                connectors: vec![c.clone()]
            })
            .unwrap(),
            Language::English
        )
        .is_err());
        assert!(parse(
            &serde_json::to_string(&Manifest {
                schema_version: 1,
                connectors: vec![c.clone(), c]
            })
            .unwrap(),
            Language::English
        )
        .is_err())
    }
}
