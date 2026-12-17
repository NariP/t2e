use super::{panels, Context, Result, Scope};
use crate::browser::{self, page::Action as PageAction, page::Direction, Request};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};
use uuid::Uuid;

pub(super) trait BrowserHost {
    fn list(&self, org: &str) -> Result<Vec<Value>>;
    fn apply(&self, request: Request) -> Result<()>;
    fn page(&self, org: &str, tab: Uuid, url: &str, action: PageAction) -> Result<Value>;
    fn autofill_preview(&self, org: &str, tab: Uuid) -> Result<Value>;
    fn login_accounts(&self, org: &str, tab: Uuid) -> Result<Value>;
    fn login_fill(
        &self,
        org: &str,
        tab: Uuid,
        account_id: Uuid,
        expected_url: &str,
    ) -> Result<Value>;
}

static OPENED: LazyLock<Mutex<HashMap<Uuid, String>>> = LazyLock::new(Mutex::default);

fn remember(tab: Uuid, thread: &str) {
    if let Ok(mut tabs) = OPENED.lock() {
        tabs.insert(tab, thread.to_owned());
    }
}

fn forget(tab: Uuid) {
    if let Ok(mut tabs) = OPENED.lock() {
        tabs.remove(&tab);
    }
}

pub(super) fn opened_by(tab: Uuid, thread: &str) -> bool {
    OPENED
        .lock()
        .is_ok_and(|tabs| tabs.get(&tab).is_some_and(|owner| owner == thread))
}

struct LiveBrowser;

impl LiveBrowser {
    fn app(&self) -> Result<tauri::AppHandle> {
        browser::app_handle().ok_or("In-app browser is unavailable in this headless host.".into())
    }
}

impl BrowserHost for LiveBrowser {
    fn list(&self, org: &str) -> Result<Vec<Value>> {
        browser::list_tabs(&self.app()?, org)
    }
    fn apply(&self, request: Request) -> Result<()> {
        browser::apply(&self.app()?, request)
    }
    fn page(&self, org: &str, tab: Uuid, url: &str, action: PageAction) -> Result<Value> {
        browser::page::page_run(&self.app()?, org, tab, url, action)
    }
    fn autofill_preview(&self, org: &str, tab: Uuid) -> Result<Value> {
        browser::forms::preview_metadata(&self.app()?, org, tab)
    }
    fn login_accounts(&self, org: &str, tab: Uuid) -> Result<Value> {
        browser::login::accounts_for_tab(&self.app()?, org, tab)
    }
    fn login_fill(
        &self,
        org: &str,
        tab: Uuid,
        account_id: Uuid,
        expected_url: &str,
    ) -> Result<Value> {
        browser::login::fill_for_tab(&self.app()?, org, tab, account_id, expected_url)
    }
}

fn parse_uuid(args: &Value, key: &str, prompt: &str) -> Result<Uuid> {
    let raw = args[key].as_str().map(str::trim).ok_or(prompt)?;
    Uuid::parse_str(raw).map_err(|_| prompt.into())
}

fn require_str(args: &Value, key: &str, prompt: &str) -> Result<String> {
    args[key]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| prompt.to_owned())
}

fn require_started(args: &Value) -> Result<f64> {
    args["started"]
        .as_f64()
        .filter(|v| v.is_finite())
        .ok_or("Include the started timestamp returned by inspect or snapshot.".into())
}

fn tab_url_or_arg(args: &Value, host: &dyn BrowserHost, org: &str, tab: Uuid) -> Result<String> {
    if let Some(url) = args["url"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Ok(url.to_owned());
    }
    let id = tab.to_string();
    host.list(org)?
        .into_iter()
        .find(|entry| entry["tabId"] == id)
        .and_then(|entry| entry["url"].as_str().map(str::to_owned))
        .ok_or("Open the tab or provide url.".into())
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    call_with(ctx, scope, args, &LiveBrowser)
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    host: &dyn BrowserHost,
) -> Result<Value> {
    let org = super::organization(ctx.root, scope, args)?;
    let raw_action = super::word(args, "action");
    let action = if raw_action.is_empty() {
        "list"
    } else {
        raw_action.as_str()
    };
    if matches!(action, "publish" | "choosefile" | "attach" | "upload") {
        return Err("Use connected Chrome for attachments and publication.".into());
    }
    let read_only_allowed = matches!(
        action,
        "list" | "inspect" | "snapshot" | "receipts" | "login_accounts"
    );
    if ctx.read_only && !read_only_allowed {
        return Err(
            "This conversation is read-only; it can only list tabs, inspect pages, view receipts, or read saved login labels."
                .into(),
        );
    }
    match action {
        "list" => Ok(json!({"org": org, "tabs": host.list(&org)?})),
        "receipts" => Ok(json!({
            "org": org,
            "receipts": browser::page::receipts(ctx.db, &org)?,
        })),
        "open" => {
            let raw_url = require_str(args, "url", "Enter url to open in the in-app browser.")?;
            let parsed = browser::web_url(&raw_url)?;
            let show = args["show"].as_bool().unwrap_or(false);
            let tab = Uuid::new_v4();
            host.apply(Request::Show {
                org: org.clone(),
                tab,
                url: parsed.to_string(),
                bounds: browser::default_bounds(),
                hidden: true,
            })?;
            remember(tab, ctx.thread);
            let mut out = if show {
                panels::opened(scope, args, "browser", json!({"browser":{"org":org,"id":tab,"url":parsed.as_str()}}))
            } else {
                json!({})
            };
            out["tabId"] = json!(tab.to_string());
            out["org"] = json!(org);
            out["url"] = json!(parsed.as_str());
            out["visible"] = json!(show);
            Ok(out)
        }
        "show" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId from browser list or open.")?;
            let url = tab_url_or_arg(args, host, &org, tab)?;
            let parsed = browser::web_url(&url)?;
            let mut out = panels::opened(scope, args, "browser", json!({"browser":{"org":org,"id":tab,"url":parsed.as_str()}}));
            out["tabId"] = json!(tab.to_string());
            out["org"] = json!(org);
            out["url"] = json!(parsed.as_str());
            Ok(out)
        }
        "navigate" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId from browser list or open.")?;
            let raw_url = require_str(args, "url", "Enter target url.")?;
            let parsed = browser::web_url(&raw_url)?;
            host.apply(Request::Navigate {
                org: org.clone(),
                tab,
                url: parsed.to_string(),
            })?;
            Ok(json!({"ok": true, "tabId": tab.to_string(), "url": parsed.as_str()}))
        }
        "back" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId.")?;
            host.apply(Request::Back { org, tab })?;
            Ok(json!({"ok": true, "tabId": tab.to_string(), "action": "back"}))
        }
        "forward" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId.")?;
            host.apply(Request::Forward { org, tab })?;
            Ok(json!({"ok": true, "tabId": tab.to_string(), "action": "forward"}))
        }
        "reload" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId.")?;
            host.apply(Request::Reload { org, tab })?;
            Ok(json!({"ok": true, "tabId": tab.to_string(), "action": "reload"}))
        }
        "sound" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId.")?;
            let on = args["on"].as_bool().ok_or("Provide on: true or false.")?;
            host.apply(Request::Sound { org, tab, on })?;
            Ok(json!({"ok": true, "tabId": tab.to_string(), "sound": on}))
        }
        "close" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId.")?;
            host.apply(Request::Close { org, tab })?;
            forget(tab);
            Ok(json!({"ok": true, "tabId": tab.to_string(), "closed": true}))
        }
        "inspect" | "snapshot" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId.")?;
            let url = tab_url_or_arg(args, host, &org, tab)?;
            let mut seen = host.page(&org, tab, &url, PageAction::Inspect {})?;
            if let Some(page) = seen.as_object_mut() {
                if let Some(found) = page.remove("privateFields") {
                    let target = json!({"kind":"browser","tabId":tab});
                    if let Some(advice) = super::login_code::advise(ctx, &org, target, &found) {
                        page.insert("privateFields".into(), advice);
                    }
                }
            }
            Ok(seen)
        }
        "link" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId.")?;
            let url = tab_url_or_arg(args, host, &org, tab)?;
            let started = require_started(args)?;
            let target = require_str(args, "target", "Provide target link URL.")?;
            host.page(&org, tab, &url, PageAction::Link { started, target })
        }
        "button" | "click" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId.")?;
            let url = tab_url_or_arg(args, host, &org, tab)?;
            let started = require_started(args)?;
            let label = require_str(args, "label", "Provide button label.")?;
            host.page(&org, tab, &url, PageAction::Button { started, label })
        }
        "scroll" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId.")?;
            let url = tab_url_or_arg(args, host, &org, tab)?;
            let started = require_started(args)?;
            let direction = match super::word(args, "direction").as_str() {
                "up" => Direction::Up,
                "down" => Direction::Down,
                _ => return Err("Choose scroll direction up or down.".into()),
            };
            host.page(&org, tab, &url, PageAction::Scroll { started, direction })
        }
        "search" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId.")?;
            let url = tab_url_or_arg(args, host, &org, tab)?;
            let started = require_started(args)?;
            let text = require_str(args, "text", "Provide search text.")?;
            if text.len() > 1024 {
                return Err("Search text exceeds limit.".into());
            }
            host.page(&org, tab, &url, PageAction::Search { started, text })
        }
        "login_accounts" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId.")?;
            host.login_accounts(&org, tab)
        }
        "login_fill" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId.")?;
            let account_id = parse_uuid(
                args,
                "accountId",
                "Provide accountId from browser login_accounts.",
            )?;
            let url = require_str(args, "url", "Provide current page url for login_fill.")?;
            host.login_fill(&org, tab, account_id, &url)
        }
        "autofill" => {
            let tab = parse_uuid(args, "tabId", "Provide tabId.")?;
            let preview = host.autofill_preview(&org, tab)?;
            let fields: Vec<Value> = preview["fields"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|f| {
                    let kind = f
                        .get("kind")
                        .or_else(|| f.get("key"))
                        .cloned()
                        .unwrap_or(Value::Null);
                    json!({"ref": f["ref"], "kind": kind})
                })
                .collect();
            let mut out = panels::opened(scope, args, "browser", json!({"browser":{"org":org,"id":tab,"url":preview["url"],"autofill":true}}));
            out["tabId"] = json!(tab.to_string());
            out["org"] = json!(org);
            out["url"] = preview["url"].clone();
            out["ticket"] = preview["ticket"].clone();
            out["fieldCount"] = json!(fields.len());
            out["fields"] = json!(fields);
            out["awaitingUserReview"] = json!(true);
            Ok(out)
        }
        _ => Err(
            "Choose action list, open, show, navigate, back, forward, reload, close, inspect, snapshot, receipts, link, button, scroll, search, login_accounts, login_fill, or autofill."
                .into(),
        ),
    }
}

#[cfg(test)]
#[path = "browser_tests.rs"]
mod tests;
