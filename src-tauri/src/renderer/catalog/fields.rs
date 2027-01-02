use super::spec::ApiSpec;
use crate::language::Language;
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "ConnectorField"))]
pub struct Field {
    pub key: String,
    pub label: String,
    pub choices: Vec<Value>,
    #[serde(default)]
    pub models: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "ConnectorMediaRole"))]
pub struct MediaRole {
    pub role: String,
    pub label: String,
    pub kind: String,
    pub max: usize,
}
pub fn validate_spec(api: &ApiSpec, language: Language) -> Result<(), String> {
    let mut keys = std::collections::HashSet::new();
    for f in &api.input_fields {
        if ![
            "duration",
            "resolution",
            "ratio",
            "generate_audio",
            "watermark",
            "camera_fixed",
            "seed",
        ]
        .contains(&f.key.as_str())
            || !keys.insert(&f.key)
            || f.label.is_empty()
            || f.label.len() > 100
            || f.choices.is_empty()
            || f.choices.len() > 100
            || f.choices
                .iter()
                .any(|v| !v.is_string() && !v.is_number() && !v.is_boolean())
            || f.models.len() > 30
        {
            return Err(language
                .text(
                    "The generation option definitions are not valid.",
                    "생성 옵션 정의 오류",
                )
                .into());
        }
    }
    for r in &api.media_roles {
        if !matches!(
            (r.role.as_str(), r.kind.as_str()),
            ("first_frame" | "last_frame" | "reference_image", "image")
                | ("reference_video", "video")
                | ("reference_audio", "audio")
        ) || r.max == 0
            || r.max > 30
        {
            return Err(language
                .text(
                    "The reference media definitions are not valid.",
                    "참조 미디어 정의 오류",
                )
                .into());
        }
    }
    Ok(())
}
