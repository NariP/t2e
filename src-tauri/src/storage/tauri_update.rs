use super::release;
use serde_json::json;
use tauri::{AppHandle, Emitter, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Debug, PartialEq)]
pub(super) struct TauriUpdaterConfig {
    feed: String,
    pubkey: String,
}

pub(super) fn classify_channel(
    feed: Option<&str>,
    key: Option<&str>,
) -> Result<Option<TauriUpdaterConfig>, String> {
    match (feed, key.map(str::trim)) {
        (None, None) => Ok(None),
        (Some(feed), Some(key))
            if release::secure_url(feed) && !key.is_empty() && !key.starts_with("-----BEGIN ") =>
        {
            Ok(Some(TauriUpdaterConfig {
                feed: feed.into(),
                pubkey: key.into(),
            }))
        }
        _ => Err("The update channel is misconfigured".into()),
    }
}

pub(super) fn configured() -> Result<Option<TauriUpdaterConfig>, String> {
    classify_channel(
        option_env!("T2E_UPDATE_FEED"),
        option_env!("T2E_UPDATE_PUBLIC_KEY"),
    )
}

async fn latest<R: Runtime>(
    app: &AppHandle<R>,
    cfg: &TauriUpdaterConfig,
) -> Result<Option<Update>, String> {
    let url = url::Url::parse(&cfg.feed).map_err(|e| e.to_string())?;
    let builder = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .pubkey(cfg.pubkey.clone());
    #[cfg(test)]
    let builder = builder.no_proxy();
    #[cfg(not(test))]
    let builder = builder.configure_client(|client| client.https_only(true));
    builder
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())
}

pub(super) async fn check<R: Runtime>(
    app: &AppHandle<R>,
    cfg: &TauriUpdaterConfig,
) -> Result<Option<String>, String> {
    Ok(latest(app, cfg).await?.map(|update| update.version))
}

pub(super) async fn install<R: Runtime, H>(
    app: &AppHandle<R>,
    cfg: &TauriUpdaterConfig,
    expected_version: &str,
    before_install: impl FnOnce() -> Result<H, String>,
) -> Result<(), String> {
    let update = latest(app, cfg)
        .await?
        .filter(|update| update.version == expected_version)
        .ok_or("The available version changed. Check again.")?;
    let mut downloaded = 0_u64;
    let package = update
        .download(
            |size, total| {
                downloaded += size as u64;
                let _ = app.emit(
                    "t2e:update-progress",
                    json!({"stage":"downloading","downloaded":downloaded,"total":total}),
                );
            },
            || {
                let _ = app.emit("t2e:update-progress", json!({"stage":"installing"}));
            },
        )
        .await
        .map_err(|e| e.to_string())?;
    let _held = before_install()?;
    update.install(package).map_err(|e| e.to_string())?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::get, Router};
    use serde_json::Value;
    use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};
    use tauri::Listener;

    fn app(loopback: bool) -> tauri::App<MockRuntime> {
        let config: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let mut plugins = config.get("plugins").cloned().unwrap_or(json!({}));
        if loopback {
            plugins["updater"]["dangerousInsecureTransportProtocol"] = json!(true);
        }
        let mut context = mock_context(noop_assets());
        context.config_mut().plugins = serde_json::from_value(plugins).unwrap();
        mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap()
    }

    #[test]
    fn unsigned_local_build_initializes_the_plugin() {
        let _app = app(false);
    }

    #[test]
    fn channel_requires_https_and_both_settings_and_rejects_pem_keys() {
        let feed = "https://updates.example.invalid/latest.json";
        assert_eq!(classify_channel(None, None), Ok(None));
        for (address, key) in [
            (Some(feed), None),
            (None, Some("key")),
            (Some("http://example.invalid"), Some("key")),
            (Some(""), Some("key")),
            (Some(feed), Some("  ")),
            (Some(feed), Some("-----BEGIN PUBLIC KEY-----\nfixture")),
            (
                Some(feed),
                Some("  -----BEGIN RSA PUBLIC KEY-----\nfixture"),
            ),
            (Some(feed), Some("\n-----BEGIN EC PUBLIC KEY-----\nfixture")),
        ] {
            assert_eq!(
                classify_channel(address, key),
                Err("The update channel is misconfigured".into())
            );
        }
        assert_eq!(
            classify_channel(Some(feed), Some("  public-test-value\n")),
            Ok(Some(TauriUpdaterConfig {
                feed: feed.into(),
                pubkey: "public-test-value".into()
            }))
        );
    }

    const TEST_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDFFOThGMzAzMDQyQTZCOUYKUldTZmF5b0VBL09ZSHRYV0FvWnJPcktmSW1vb0x3UXVkLzJkQkNUTlR0V1VsQ2tPRXVFOEQ3OTgK";
    const TEST_SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTZmF5b0VBL09ZSG9TZ2N4ZlpMMGdoUmdZbXEwUk43Y2Qxd3RMcTluZDJacHF5VWJaclVRYUI0Y2Myemx4SG5kelNlamp5cXMzU3ZmV3ZsRTJsdkJVYm9wdVVaaXZnOHd3PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3NzQxOTg3CWZpbGU6YXJ0aWZhY3QJdmVyc2lvbjowLjIuMAp5MUNYTDVYcjhOQmVQamFNNVBITVR3TVVaWi9kYWduVnpSbm9wSjBtQkt2YllXSFdocmlROHlONE1hSkxJNHZlQmdQUXlJRDBPdzBnZ25YRVVndmZCUT09Cg==";

    async fn serve(version: Option<&str>) -> TauriUpdaterConfig {
        serve_signed(version, "invalid", "invalid").await
    }

    async fn serve_signed(
        version: Option<&str>,
        pubkey: &str,
        signature: &str,
    ) -> TauriUpdaterConfig {
        let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", tcp.local_addr().unwrap());
        let platform = tauri_plugin_updater::target().unwrap();
        let body = match version {
            Some(version) => json!({
                "version": version,
                "platforms": {
                    (platform): { "url": format!("{base}/artifact"), "signature": signature }
                }
            })
            .to_string(),
            None => "not json".into(),
        };
        let router = Router::new()
            .route("/latest.json", get(move || async move { body }))
            .route("/artifact", get(|| async { "tampered" }));
        tokio::spawn(async move { axum::serve(tcp, router).await.unwrap() });
        TauriUpdaterConfig {
            feed: format!("{base}/latest.json"),
            pubkey: pubkey.into(),
        }
    }

    #[tokio::test]
    async fn loopback_only_offers_newer_versions() {
        let app = app(true);
        for (version, expected) in [
            ("0.2.0", Some("0.2.0")),
            (env!("CARGO_PKG_VERSION"), None),
            ("0.0.9", None),
        ] {
            let cfg = serve(Some(version)).await;
            assert_eq!(
                check(app.handle(), &cfg).await.unwrap().as_deref(),
                expected
            );
        }
        assert!(check(app.handle(), &serve(None).await).await.is_err());
    }

    #[tokio::test]
    async fn mismatched_version_stops_before_download_and_invalid_signature_prevents_restart() {
        let app = app(true);
        let cfg = serve(Some("0.2.0")).await;
        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
        let observed = events.clone();
        app.listen("t2e:update-progress", move |event| {
            observed
                .lock()
                .unwrap()
                .push(serde_json::from_str(event.payload()).unwrap())
        });
        let changed = install(app.handle(), &cfg, "0.3.0", || Ok(()))
            .await
            .unwrap_err();
        assert!(changed.contains("version changed"), "{changed}");
        assert!(events.lock().unwrap().is_empty());
        assert!(install(app.handle(), &cfg, "0.2.0", || Ok(()))
            .await
            .is_err());
        let progress = events.lock().unwrap();
        assert_eq!(progress.last(), Some(&json!({"stage":"installing"})));
        assert_eq!(
            progress[progress.len() - 2],
            json!({"stage":"downloading","downloaded":8,"total":8})
        );
    }

    #[tokio::test]
    async fn work_that_started_during_the_download_stops_the_installation() {
        let app = app(true);
        let cfg = serve_signed(Some("0.2.0"), TEST_KEY, TEST_SIGNATURE).await;
        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
        let observed = events.clone();
        app.listen("t2e:update-progress", move |event| {
            observed
                .lock()
                .unwrap()
                .push(serde_json::from_str(event.payload()).unwrap())
        });
        let reason = install(app.handle(), &cfg, "0.2.0", || {
            Err::<(), _>("still working".into())
        })
        .await
        .unwrap_err();
        assert_eq!(reason, "still working");
        assert!(
            events
                .lock()
                .unwrap()
                .iter()
                .any(|event| event["stage"] == "downloading"),
            "the check runs after the download"
        );
    }

    #[test]
    fn install_permit_excludes_parallel_attempts_and_allows_retry_after_failure() {
        let state = super::super::Maintenance::default();
        let permit = super::super::InstallPermit::acquire(&state.distribution).unwrap();
        assert!(super::super::InstallPermit::acquire(&state.distribution).is_err());
        drop(permit);
        assert!(super::super::InstallPermit::acquire(&state.distribution).is_ok());
    }

    #[test]
    fn isolated_tool_never_needs_a_handle_or_starts_an_update() {
        assert_eq!(super::super::release_status_for_tool().unwrap(), None);
        assert!(super::super::install_release("0.2.0")
            .unwrap_err()
            .contains("isolated"));
    }
}
