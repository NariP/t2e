use super::{scope, tab_label};
use crate::profile::ProfileRoot;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::mpsc;
use t2e_chrome_host::billing::Amount;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;
type Result<T> = std::result::Result<T, String>;
fn package() -> Result<Value> {
    let m: Value = serde_json::from_str(include_str!(
        "../../../addons/billing-console/artifact.json"
    ))
    .map_err(|e| e.to_string())?;
    let panel: Value = serde_json::from_str(include_str!(
        "../../../addons/billing-console/panels/balance.json"
    ))
    .map_err(|e| e.to_string())?;
    Ok(json!({"manifest":m,"files":{"panels/balance.json":panel}}))
}
pub fn require(root: &ProfileRoot) -> Result<()> {
    crate::artifacts::require_installed(&root.0, &package()?, "Billing console")
}
fn page(url: &url::Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && match url.host_str() {
            Some("platform.openai.com") => matches!(
                url.path().trim_end_matches('/'),
                "/settings/organization/billing" | "/settings/organization/billing/overview"
            ),
            Some("console.anthropic.com" | "platform.claude.com") => {
                url.path().trim_end_matches('/') == "/settings/billing"
            }
            _ => false,
        }
}
fn selected(app: &AppHandle, org: &str, tab: Uuid) -> Result<Amount> {
    let label = tab_label(scope(app, org)?, tab);
    let view = app
        .get_webview(&label)
        .ok_or("Open this organization's billing tab first.")?;
    let current = view
        .url()
        .map_err(|_| "Cannot read the billing tab address")?;
    if !page(&current) {
        return Err("Select an amount on a supported billing page first.".into());
    }
    let script = include_str!("../../../integrations/chrome-extension/billing-selection.mjs")
        .trim()
        .trim_start_matches("export ");
    let (send, receive) = mpsc::sync_channel(1);
    view.eval_with_callback(
        format!("({script})(location.href,window.getSelection()?.toString())"),
        move |value| {
            let _ = send.send(value);
        },
    )
    .map_err(|_| "Could not reach the reviewed billing tab.")?;
    let raw = receive
        .recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|_| "Billing selection timed out.")?;
    reviewed_amount(
        &current,
        &view.url().map_err(|_| "Billing tab closed")?,
        &raw,
    )
}
fn reviewed_amount(current: &url::Url, after: &url::Url, raw: &str) -> Result<Amount> {
    if raw.len() > 170 || after != current || !page(current) {
        return Err("The billing page changed. Select the amount again.".into());
    }
    let amount: Amount = serde_json::from_str(raw)
        .map_err(|_| "Highlight one currency amount on the billing page.")?;
    amount.check()?;
    let expected = if current.host_str() == Some("platform.openai.com") {
        "OpenAI"
    } else {
        "Anthropic"
    };
    if amount.service != expected {
        return Err("The selection does not match this provider.".into());
    }
    Ok(amount)
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    PrepareChrome { profile: String },
    ReadChrome { profile: String },
    ReadBrowser { tab: Uuid },
}
#[tauri::command(async)]
pub fn billing_selection(
    root: State<ProfileRoot>,
    app: AppHandle,
    organization: String,
    action: Action,
) -> Result<Option<Amount>> {
    require(&root)?;
    scope(&app, &organization)?;
    match action {
        Action::PrepareChrome { profile } => {
            t2e_chrome_host::billing::arm(
                &root.0,
                &organization,
                &profile,
                t2e_chrome_host::now(),
            )?;
            Ok(None)
        }
        Action::ReadChrome { profile } => {
            t2e_chrome_host::billing::take(&root.0, &organization, &profile, t2e_chrome_host::now())
        }
        Action::ReadBrowser { tab } => selected(&app, &organization, tab).map(Some),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn in_app_amount_only_survives_the_same_reviewed_document_and_provider() {
        let page =
            url::Url::parse("https://platform.openai.com/settings/organization/billing").unwrap();
        let other = url::Url::parse("https://platform.claude.com/settings/billing").unwrap();
        let amount = r#"{"service":"OpenAI","value":"17.25","unit":"USD"}"#;
        assert_eq!(
            reviewed_amount(&page, &page, amount).unwrap().value,
            "17.25"
        );
        assert!(reviewed_amount(&page, &other, amount).is_err());
        assert!(reviewed_amount(&other, &other, amount).is_err());
        assert!(reviewed_amount(
            &page,
            &page,
            r#"{"service":"OpenAI","value":"19.25","unit":"USD","note":"private"}"#
        )
        .is_err());
    }
    #[test]
    fn native_selection_requires_exact_installed_bundle_and_reviewed_https_route() {
        let tmp = tempfile::tempdir().unwrap();
        let root = ProfileRoot(tmp.path().to_owned());
        assert!(require(&root).is_err());
        let mut altered = package().unwrap();
        altered["files"]["panels/balance.json"]["items"] = json!(["changed"]);
        crate::artifacts::handle(
            &root.0,
            json!({"op":"install","origin":"local:other-billing","context":null,"bundle":altered}),
        )
        .unwrap();
        assert!(require(&root).is_err());
        crate::artifacts::handle(&root.0,json!({"op":"install","origin":"local:reviewed-billing","context":null,"bundle":package().unwrap()})).unwrap();
        require(&root).unwrap();
        assert!(page(
            &url::Url::parse("https://platform.openai.com/settings/organization/billing/overview")
                .unwrap()
        ));
        assert!(!page(
            &url::Url::parse("https://platform.openai.com/settings/organization/api-keys").unwrap()
        ));
    }
}
