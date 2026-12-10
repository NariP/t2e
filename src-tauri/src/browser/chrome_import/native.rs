use super::{Cookie, CookieStore, Result, SameSite};
use objc2::{rc::Retained, runtime::AnyObject};
use objc2_foundation::{
    ns_string, NSArray, NSDate, NSHTTPCookie, NSHTTPCookieDomain, NSHTTPCookieExpires,
    NSHTTPCookieName, NSHTTPCookiePath, NSHTTPCookiePropertyKey, NSHTTPCookieSecure,
    NSHTTPCookieValue, NSMutableDictionary, NSString,
};
use objc2_web_kit::WKWebView;
use std::{ptr::NonNull, sync::mpsc, time::Duration};
use tauri::{
    webview::WebviewBuilder, AppHandle, LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl,
};
use zeroize::Zeroizing;

const WAIT: Duration = Duration::from_secs(10);

fn native(cookie: &Cookie) -> Option<Retained<NSHTTPCookie>> {
    let name = NSString::from_str(&cookie.name);
    let value = NSString::from_str(&cookie.value);
    let domain = NSString::from_str(&cookie.domain);
    let path = NSString::from_str(if cookie.path.is_empty() {
        "/"
    } else {
        &cookie.path
    });
    unsafe {
        let props: Retained<NSMutableDictionary<NSHTTPCookiePropertyKey, AnyObject>> =
            NSMutableDictionary::from_slices(
                &[
                    NSHTTPCookieName,
                    NSHTTPCookieValue,
                    NSHTTPCookieDomain,
                    NSHTTPCookiePath,
                ],
                &[&name, &value, &domain, &path],
            );
        if cookie.secure {
            props.insert(NSHTTPCookieSecure, ns_string!("TRUE"));
        }
        if cookie.http_only {
            props.insert(ns_string!("HttpOnly"), ns_string!("TRUE"));
        }
        if let Some(at) = cookie.expires {
            props.insert(
                NSHTTPCookieExpires,
                &*NSDate::dateWithTimeIntervalSince1970(at as f64),
            );
        }
        if let Some(policy) = cookie.same_site {
            props.insert(
                ns_string!("SameSite"),
                match policy {
                    SameSite::Lax => ns_string!("lax"),
                    SameSite::Strict => ns_string!("strict"),
                    SameSite::None => ns_string!("none"),
                },
            );
        }
        NSHTTPCookie::cookieWithProperties(&props)
    }
}
fn read(item: &NSHTTPCookie) -> Cookie {
    Cookie {
        domain: item.domain().to_string(),
        name: item.name().to_string(),
        value: Zeroizing::new(item.value().to_string()),
        path: item.path().to_string(),
        expires: item.expiresDate().map(|d| d.timeIntervalSince1970() as i64),
        secure: item.isSecure(),
        http_only: item.isHTTPOnly(),
        same_site: item
            .sameSitePolicy()
            .and_then(|p| match p.to_string().as_str() {
                "lax" => Some(SameSite::Lax),
                "strict" => Some(SameSite::Strict),
                "none" => Some(SameSite::None),
                _ => None,
            }),
    }
}

pub(super) struct OrganizationStore {
    view: Webview,
}
impl Drop for OrganizationStore {
    fn drop(&mut self) {
        let _ = self.view.close();
    }
}
impl OrganizationStore {
    pub(super) fn open(app: &AppHandle, store: [u8; 16]) -> Result<Self> {
        let label = format!("t2e-chrome-import-{}", uuid::Uuid::new_v4().simple());
        let blank = WebviewUrl::External("about:blank".parse().map_err(|_| "about:blank")?);
        let builder = WebviewBuilder::new(&label, blank)
            .data_store_identifier(store)
            .focused(false)
            .on_navigation(|url| url.as_str() == "about:blank");
        let view = app
            .get_window("main")
            .ok_or("Desktop window is unavailable")?
            .add_child(
                builder,
                LogicalPosition::new(-10000.0, -10000.0),
                LogicalSize::new(1.0, 1.0),
            )
            .map_err(|_| "The organization login space could not be opened.")?;
        let holder = Self { view };
        holder
            .view
            .hide()
            .map_err(|_| "The organization login space could not be prepared.")?;
        Ok(holder)
    }
    fn write(&self, cookie: &Cookie, delete: bool) -> Result<()> {
        let item = native(cookie).ok_or("WebKit does not accept this cookie.")?;
        let (tx, rx) = mpsc::channel();
        self.view
            .with_webview(move |platform| unsafe {
                let wk: &WKWebView = &*platform.inner().cast();
                let store = wk.configuration().websiteDataStore().httpCookieStore();
                let done = block2::RcBlock::new(move || {
                    let _ = tx.send(());
                });
                if delete {
                    store.deleteCookie_completionHandler(&item, Some(&done));
                } else {
                    store.setCookie_completionHandler(&item, Some(&done));
                }
            })
            .map_err(|_| "The organization login space is unavailable.")?;
        rx.recv_timeout(WAIT)
            .map_err(|_| "The organization login space did not respond.".into())
    }
}
impl CookieStore for OrganizationStore {
    fn accepts(&self, cookie: &Cookie) -> bool {
        native(cookie).is_some()
    }
    fn snapshot(&mut self) -> Result<Vec<Cookie>> {
        let (tx, rx) = mpsc::channel();
        self.view
            .with_webview(move |platform| unsafe {
                let wk: &WKWebView = &*platform.inner().cast();
                wk.configuration()
                    .websiteDataStore()
                    .httpCookieStore()
                    .getAllCookies(&block2::RcBlock::new(
                        move |items: NonNull<NSArray<NSHTTPCookie>>| {
                            let _ = tx.send(items.as_ref().iter().map(|c| read(&c)).collect());
                        },
                    ));
            })
            .map_err(|_| "The organization login space is unavailable.")?;
        rx.recv_timeout(WAIT)
            .map_err(|_| "The organization login space did not respond.".into())
    }
    fn set(&mut self, cookie: &Cookie) -> Result<()> {
        self.write(cookie, false)
    }
    fn delete(&mut self, cookie: &Cookie) -> Result<()> {
        self.write(cookie, true)
    }
}
