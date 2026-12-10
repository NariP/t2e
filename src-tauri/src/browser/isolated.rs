use serde_json::Value;
use std::time::Duration;
use tauri::Webview;
use zeroize::Zeroizing;
type Result<T> = std::result::Result<T, String>;
fn err(_: impl std::fmt::Display) -> String {
    "Cannot read the selected page".into()
}
#[cfg(target_os = "macos")]
pub(super) fn evaluate(view: &Webview, source: &'static str, payload: String) -> Result<Value> {
    use objc2::{runtime::AnyObject, MainThreadMarker};
    use objc2_foundation::{NSDictionary, NSError, NSString};
    use objc2_web_kit::{WKContentWorld, WKWebView};
    let payload = Zeroizing::new(payload);
    let source = source
        .trim()
        .trim_start_matches("export ")
        .trim_end_matches(';');
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    view.with_webview(move |native| unsafe {
        let Some(main) = MainThreadMarker::new() else {
            return;
        };
        let wk: &WKWebView = &*native.inner().cast();
        let script = NSString::from_str(&format!(
            "return JSON.stringify(({source})(JSON.parse(input)));"
        ));
        let name = NSString::from_str("input");
        let value = NSString::from_str(&payload);
        let args = NSDictionary::<NSString, AnyObject>::from_slices(&[&*name], &[&*value]);
        let callback = block2::RcBlock::new(move |v: *mut AnyObject, e: *mut NSError| {
            let raw = if e.is_null() {
                v.as_ref()
                    .and_then(|value| value.downcast_ref::<NSString>())
                    .map(|v| v.to_string())
            } else {
                None
            };
            let _ = tx.try_send(raw);
        });
        wk.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
            &script,
            Some(&args),
            None,
            &WKContentWorld::defaultClientWorld(main),
            Some(&callback),
        );
    })
    .map_err(err)?;
    let raw = rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(err)?
        .ok_or("Review the selected page again")?;
    let value: Value = serde_json::from_str(&raw).map_err(err)?;
    if value["ok"] != true {
        return Err("The page cannot perform this selected action".into());
    }
    Ok(value)
}
#[cfg(not(target_os = "macos"))]
pub(super) fn evaluate(_: &Webview, _: &'static str, _: String) -> Result<Value> {
    Err("Saved login filling requires macOS WebKit".into())
}
