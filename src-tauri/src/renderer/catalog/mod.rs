mod fields;
mod spec;
use super::err;
use crate::language::Language;
use crate::profile::ProfileRoot;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Connector {
    #[serde(default = "spec::version")]
    pub schema_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub worker_source: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub api: Option<spec::ApiSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub org: Option<String>,
    pub id: String,
    pub name: String,
    pub adapter: String,
    pub url: String,
    pub capabilities: Vec<String>,
}
pub fn validated_url(value: &str, language: Language) -> Result<String, String> {
    let url = tauri::Url::parse(value.trim()).map_err(|_| {
        language.text(
            "Enter a valid web address.",
            "올바른 웹 주소를 입력해 주세요.",
        )
    })?;
    if !["https", "http"].contains(&url.scheme())
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(language
            .text(
                "Use an HTTP or HTTPS address without sign-in details.",
                "로그인 정보가 포함되지 않은 HTTP 또는 HTTPS 주소만 사용할 수 있습니다.",
            )
            .into());
    }
    Ok(url.to_string())
}

fn builtins() -> Vec<Connector> {
    #[derive(Deserialize)]
    struct Builtin {
        #[serde(default, rename = "translations")]
        _translations: serde::de::IgnoredAny,
        #[serde(flatten)]
        connector: Connector,
    }

    serde_json::from_str::<Vec<Builtin>>(include_str!(
        "../../../../desktop-ui/connectors/registry.json"
    ))
    .expect("bundled connector definitions")
    .into_iter()
    .map(|entry| entry.connector)
    .collect()
}
fn db(root: &ProfileRoot) -> Result<rusqlite::Connection, String> {
    crate::workspace::model::database(&root.0)
}
#[tauri::command(async)]
pub fn connector_catalog(root: State<ProfileRoot>) -> Result<Vec<Connector>, String> {
    let db = db(&root)?;
    let mut stmt = db
        .prepare("SELECT body FROM renderer_connectors ORDER BY rowid")
        .map_err(err)?;
    let mut rows = builtins();
    for row in stmt.query_map([], |r| r.get::<_, String>(0)).map_err(err)? {
        rows.push(serde_json::from_str(&row.map_err(err)?).map_err(err)?);
    }
    Ok(rows)
}
#[tauri::command(async)]
pub fn validate_connectors(
    root: State<ProfileRoot>,
    definition: String,
) -> Result<spec::Manifest, String> {
    spec::parse(&definition, Language::read(&root.0))
}
#[tauri::command(async)]
pub fn import_connectors(
    root: State<ProfileRoot>,
    definition: String,
) -> Result<Vec<Connector>, String> {
    let language = Language::read(&root.0);
    let mut db = db(&root)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let builtins = builtins();
    let mut imported = Vec::new();
    for c in spec::parse(&definition, language)?.connectors {
        let serialized = serde_json::to_value(&c).map_err(err)?;
        if let Some(b) = builtins.iter().find(|b| b.id == c.id) {
            if serde_json::to_value(b).map_err(err)? != serialized {
                return Err(language
                    .text(
                        "A built-in connector can't be replaced.",
                        "기본 커넥터를 덮어쓸 수 없어요.",
                    )
                    .into());
            }
            continue;
        }
        if !matches!(c.adapter.as_str(), "browser" | "api-key" | "password") {
            return Err(language
                .text(
                    "Choose a browser or API connection.",
                    "브라우저 또는 API 연결을 선택해 주세요.",
                )
                .into());
        }
        let old: Option<String> = tx
            .query_row(
                "SELECT body FROM renderer_connectors WHERE id=?",
                [&c.id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        if let Some(old) = old {
            if serde_json::from_str::<serde_json::Value>(&old).map_err(err)? != serialized {
                return Err(language.fill(
                    "Another definition already uses the ID {id}.",
                    "다른 정의가 등록된 ID입니다: {id}",
                    &[("id", &c.id)],
                ));
            }
            continue;
        }
        tx.execute(
            "INSERT INTO renderer_connectors(id,body) VALUES(?,?)",
            params![c.id, serialized.to_string()],
        )
        .map_err(err)?;
        imported.push(c);
    }
    tx.commit().map_err(err)?;
    Ok(imported)
}
#[tauri::command(async)]
pub fn add_connector(
    root: State<ProfileRoot>,
    name: String,
    url: String,
) -> Result<Connector, String> {
    let language = Language::read(&root.0);
    let c = custom_connector(&name, &url, language)?;
    db(&root)?
        .execute(
            "INSERT INTO renderer_connectors(id,body) VALUES(?,?)",
            params![c.id, serde_json::to_string(&c).map_err(err)?],
        )
        .map_err(err)?;
    Ok(c)
}

fn custom_connector(name: &str, url: &str, language: Language) -> Result<Connector, String> {
    if name.trim().is_empty() || name.len() > 80 {
        return Err(language
            .text("Enter the service name.", "서비스 이름을 입력해 주세요.")
            .into());
    }
    Ok(Connector {
        schema_version: 1,
        worker_source: None,
        id: format!("custom-{}", Uuid::new_v4()),
        name: name.trim().into(),
        adapter: "browser".into(),
        url: validated_url(url, language)?,
        capabilities: vec![language.text("Open browser", "브라우저 열기").into()],
        org: None,
        api: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn localized_shape_browser_capability() {
        for (language, expected) in [
            (Language::English, "Open browser"),
            (Language::Korean, "브라우저 열기"),
        ] {
            let connector = custom_connector("Wiki", "https://example.test", language).unwrap();
            assert_eq!(connector.capabilities, [expected]);
        }
    }
}
