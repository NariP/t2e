use crate::language::Language;
use serde_json::{json, Value};
use tauri::Manager;

const LIMIT: usize = 64 * 1024;

pub(crate) fn declared_pages(
    installed: &Value,
    addon: &str,
    language: Language,
) -> Result<Vec<(String, Vec<String>)>, String> {
    let item = installed
        .as_array()
        .and_then(|items| {
            items.iter().find(|item| {
                item["id"] == addon
                    && item["origin"].is_string()
                    && item["bundle"]["manifest"]["kind"] == "addon"
            })
        })
        .ok_or(language.text(
            "Install this add-on first.",
            "이 애드온을 먼저 설치해 주세요.",
        ))?;
    let pages: Vec<(String, Vec<String>)> = item["bundle"]["manifest"]["pages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|page| {
            Some((
                page["host"].as_str()?.to_owned(),
                page["paths"]
                    .as_array()?
                    .iter()
                    .filter_map(|path| path.as_str().map(str::to_owned))
                    .collect(),
            ))
        })
        .collect();
    if pages.is_empty() {
        return Err(language
            .text(
                "This add-on doesn't declare any pages.",
                "이 애드온은 페이지를 선언하지 않았어요.",
            )
            .into());
    }
    Ok(pages)
}

pub(crate) fn allowed(pages: &[(String, Vec<String>)], url: &url::Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && pages.iter().any(|(host, paths)| {
            url.host_str() == Some(host.as_str())
                && paths.iter().any(|path| {
                    path == "/"
                        || url.path() == path
                        || url
                            .path()
                            .strip_prefix(path.as_str())
                            .is_some_and(|rest| path.ends_with('/') || rest.starts_with('/'))
                })
        })
}

pub(crate) fn wrap(source: &str, input: &Value, language: Language) -> Result<String, String> {
    if source.trim().is_empty() || source.len() > LIMIT {
        return Err(language
            .text("Check the page script.", "페이지 스크립트를 확인해 주세요.")
            .into());
    }
    Ok(format!(
        "(()=>{{const run=({source}\n);return run({input});}})()"
    ))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    addon: String,
    org: String,
    tab: String,
    source: String,
    #[serde(default)]
    input: Value,
    #[serde(default)]
    exclusive: bool,
}

#[tauri::command]
pub async fn addon_page_script(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    request: Request,
) -> Result<Value, String> {
    let Request {
        addon,
        org,
        tab,
        source,
        input,
        exclusive,
    } = request;
    let root = app.state::<crate::profile::ProfileRoot>().0.clone();
    let language = Language::read(&root);
    if webview.label() != "main" {
        return Err(language
            .text(
                "This works only in the app.",
                "앱에서만 사용할 수 있습니다.",
            )
            .into());
    }
    let installed = crate::artifacts::handle(&root, json!({"op":"list","context":null}))?;
    let pages = declared_pages(&installed, &addon, language)?;
    let store = super::scope(&app, &org)?;
    let tab = uuid::Uuid::parse_str(&tab)
        .map_err(|_| language.text("Choose a valid tab.", "유효한 탭을 선택해 주세요."))?;
    let label = super::tab_label(store, tab);
    let prefix = &label[..label.len() - 32];
    let view = app
        .get_webview(&label)
        .ok_or(language.text("Open the page tab first.", "페이지 탭을 먼저 열어 주세요."))?;
    let address = view
        .url()
        .map_err(|_| language.text("The page address is invalid.", "주소 오류"))?;
    if !allowed(&pages, &address) {
        return Err(language
            .text(
                "This runs only on pages this add-on declares.",
                "이 애드온이 선언한 페이지에서만 실행할 수 있어요.",
            )
            .into());
    }
    let js = wrap(&source, &input, language)?;
    if exclusive {
        for (other_label, other) in app.webviews() {
            if other_label != label
                && other_label.starts_with(prefix)
                && other.url().ok().is_some_and(|url| allowed(&pages, &url))
            {
                let _ =
                    other.eval("document.querySelectorAll('video,audio').forEach(m=>m.pause())");
            }
        }
    }
    let (tx, rx) = std::sync::mpsc::channel();
    view.eval_with_callback(js, move |result| {
        let _ = tx.send(result);
    })
    .map_err(|_| {
        language.text(
            "Couldn't run the page script.",
            "페이지 스크립트를 실행하지 못했어요.",
        )
    })?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| {
                language.text(
                    "The page took too long to answer.",
                    "페이지 응답 확인 시간 초과",
                )
            })?;
        serde_json::from_str(&result).map_err(|_| {
            language
                .text("The page gave an invalid answer.", "페이지 응답 오류")
                .into()
        })
    })
    .await
    .map_err(|_| language.text("The page script failed.", "페이지 스크립트 오류"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn installed() -> Value {
        json!([
            {"id":"a1","origin":"local:pkg","bundle":{"manifest":{"kind":"addon","pages":[
                {"service":"Video","host":"video.example.com","paths":["/"]},
                {"service":"Docs","host":"docs.example.com","paths":["/watch","/lists/"]}
            ]}}},
            {"id":"a2","origin":"local:pkg","bundle":{"manifest":{"kind":"addon"}}},
            {"id":"a3","origin":null,"bundle":{"manifest":{"kind":"addon","pages":[
                {"service":"Draft","host":"draft.example.com","paths":["/"]}
            ]}}},
            {"id":"c1","origin":"local:pkg","bundle":{"manifest":{"kind":"connector","pages":[
                {"service":"Api","host":"api.example.com","paths":["/"]}
            ]}}}
        ])
    }

    #[test]
    fn only_an_installed_add_on_with_declared_pages_may_run_page_scripts() {
        let declared = |id: &str| declared_pages(&installed(), id, Language::English);
        let pages = declared("a1").unwrap();
        assert_eq!(pages.len(), 2);
        assert!(declared("a2").is_err());
        assert!(declared("a3").is_err());
        assert!(declared("c1").is_err());
        assert!(declared("missing").is_err());
    }

    #[test]
    fn a_page_script_runs_only_on_declared_https_hosts_and_paths() {
        let pages = declared_pages(&installed(), "a1", Language::English).unwrap();
        let ok = |raw: &str| allowed(&pages, &url::Url::parse(raw).unwrap());
        assert!(ok("https://video.example.com/"));
        assert!(ok("https://video.example.com/any/path?q=1"));
        assert!(ok("https://docs.example.com/watch"));
        assert!(ok("https://docs.example.com/watch/7"));
        assert!(ok("https://docs.example.com/lists/9"));
        assert!(!ok("https://docs.example.com/watching"));
        assert!(!ok("https://docs.example.com/other"));
        assert!(!ok("http://video.example.com/"));
        assert!(!ok("https://video.example.com:8443/"));
        assert!(!ok("https://user@video.example.com/"));
        assert!(!ok("https://evil.example.com/"));
        assert!(!ok("https://video.example.com.evil.test/"));
    }

    #[test]
    fn the_script_is_called_once_with_its_input_and_oversized_sources_are_refused() {
        let js = wrap(
            "(input) => input.action",
            &json!({"action":"state"}),
            Language::English,
        )
        .unwrap();
        assert_eq!(
            js,
            "(()=>{const run=((input) => input.action\n);return run({\"action\":\"state\"});})()"
        );
        assert!(wrap(" ", &Value::Null, Language::English).is_err());
        assert!(wrap(&"x".repeat(LIMIT + 1), &Value::Null, Language::English).is_err());
    }

    #[test]
    fn page_script_refusals_follow_the_display_language() {
        let said = |language| {
            [
                declared_pages(&installed(), "missing", language).unwrap_err(),
                declared_pages(&installed(), "a2", language).unwrap_err(),
                wrap(" ", &Value::Null, language).unwrap_err(),
            ]
        };
        assert_eq!(
            said(Language::English),
            [
                "Install this add-on first.",
                "This add-on doesn't declare any pages.",
                "Check the page script.",
            ]
        );
        assert_eq!(
            said(Language::Korean),
            [
                "이 애드온을 먼저 설치해 주세요.",
                "이 애드온은 페이지를 선언하지 않았어요.",
                "페이지 스크립트를 확인해 주세요.",
            ]
        );
    }
}
