use crate::language::Language;
use axum::{
    body::Body,
    http::header,
    response::{IntoResponse, Response},
};
use std::{path::Path, sync::Arc};

pub(super) type Loader = Arc<dyn Fn(&str) -> Option<Vec<u8>> + Send + Sync>;

pub(super) fn loader(app: Option<tauri::AppHandle>) -> Loader {
    Arc::new(move |path| {
        if let Some(asset) = app
            .as_ref()
            .and_then(|app| app.asset_resolver().get(path.into()))
        {
            if path.ends_with(".html") || !asset.mime_type.starts_with("text/html") {
                return Some(asset.bytes);
            }
        }
        if !cfg!(debug_assertions) {
            return None;
        }
        let base = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../dist")
            .canonicalize()
            .ok()?;
        let file = base.join(path).canonicalize().ok()?;
        if !file.starts_with(&base) || !file.is_file() {
            return None;
        }
        std::fs::read(file).ok()
    })
}

fn mime(path: &str) -> Option<&'static str> {
    Some(match path.rsplit_once('.')?.1 {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json",
        "webmanifest" => "application/manifest+json",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        _ => return None,
    })
}
const PAGE_OPENING: &str = r#"<html lang="en">"#;

fn in_display_language(path: &str, page: Vec<u8>, language: Language) -> Vec<u8> {
    let page = match String::from_utf8(page) {
        Ok(page) => page,
        Err(not_text) => return not_text.into_bytes(),
    };
    let code = language.code();
    let name = language.text("T2E", "티투이");
    if path.ends_with(".webmanifest") {
        return page
            .replacen(r#""name": "T2E""#, &format!(r#""name": "{name}""#), 1)
            .replacen(
                r#""short_name": "T2E""#,
                &format!(r#""short_name": "{name}""#),
                1,
            )
            .replacen(r#""lang": "en""#, &format!(r#""lang": "{code}""#), 1)
            .into_bytes();
    }
    let opening = if let Some(info) = language.phone_pack(false) {
        format!(
            r#"<html lang="{}" data-display-language="{code}" data-pack-digest="{}">"#,
            info["code"].as_str().unwrap(),
            info["digest"].as_str().unwrap()
        )
    } else {
        format!(r#"<html lang="{code}" data-display-language="{code}">"#)
    };
    page.replacen(PAGE_OPENING, &opening, 1)
        .replacen("<title>T2E</title>", &format!("<title>{name}</title>"), 1)
        .replacen(
            r#"name="apple-mobile-web-app-title" content="T2E""#,
            &format!(r#"name="apple-mobile-web-app-title" content="{name}""#),
            1,
        )
        .into_bytes()
}

pub(super) fn serve(load: &Loader, uri: &str, language: Language) -> Option<Response> {
    let path = uri.strip_prefix('/')?;
    if path.split('/').any(|part| {
        part.starts_with('.')
            || part.is_empty()
            || !part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    }) {
        return None;
    }
    let path = match path {
        "remote" => "remote/index.html",
        "vite.svg"
        | "manifest.webmanifest"
        | "icon.png"
        | "icon-192.png"
        | "icon-512.png"
        | "sw.js" => path,
        _ if path.starts_with("assets/") || path.starts_with("brand/") => path,
        _ => return None,
    };
    let content_type = mime(path)?;
    let bytes = load(path).or_else(|| match path {
        "remote/index.html" => load("index.html"),
        "manifest.webmanifest" => load("brand/t2e.webmanifest"),
        "icon.png" => load("brand/favicon.png"),
        "icon-192.png" => load("brand/t2e-home-192.png"),
        "icon-512.png" => load("brand/t2e-home-512.png"),
        "sw.js" => Some(include_bytes!("../../../integrations/mobile/sw.js").to_vec()),
        _ => None,
    })?;
    let bytes = if matches!(
        path,
        "remote/index.html" | "manifest.webmanifest" | "brand/t2e.webmanifest"
    ) {
        in_display_language(path, bytes, language)
    } else {
        bytes
    };
    Some(([(header::CONTENT_TYPE, content_type)], Body::from(bytes)).into_response())
}
