use super::{scope, tab_label, web_url, ProfileRoot};
use crate::organizations::vault;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Webview};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};
type Result<T> = std::result::Result<T, String>;
fn err(_: impl std::fmt::Display) -> String {
    "Could not access the saved login".into()
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Credential {
    username: String,
    password: String,
}
impl Drop for Credential {
    fn drop(&mut self) {
        self.password.zeroize();
        self.username.zeroize();
    }
}
fn save(
    root: &Path,
    org: &str,
    origin: &str,
    label: &str,
    cred: &Credential,
    key: &impl vault::WrappingKey,
) -> Result<Uuid> {
    if label.trim().is_empty()
        || label.len() > 100
        || label.chars().any(char::is_control)
        || cred.username.trim().is_empty()
        || cred.username.len() > 512
        || cred.password.is_empty()
        || cred.password.len() > 4096
    {
        return Err("Enter a label, username, and password".into());
    }
    let id = Uuid::new_v4();
    let bytes = Zeroizing::new(serde_json::to_vec(cred).map_err(err)?);
    vault::write_secrets_with(root, key, &[(&id.to_string(), &bytes)], |db| {
        db.execute_batch(crate::workspace::legacy_baseline::other_files::BROWSER_LOGINS)
            .map_err(err)?;
        db.execute(
            "INSERT INTO browser_logins(id,org,origin,label) VALUES(?,?,?,?)",
            params![id.to_string(), org, origin, label.trim()],
        )
        .map_err(|_| "Choose a new account label for this site")?;
        Ok(())
    })?;
    Ok(id)
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedLogin {
    id: Uuid,
    label: String,
    identity: String,
    secret_ref: Uuid,
}

fn saved_logins(root: &Path, org: &str, origin: &str) -> Result<Vec<SavedLogin>> {
    let profile = ProfileRoot(root.to_owned());
    let directory = profile
        .read("organizations")
        .map_err(err)?
        .unwrap_or_default();
    let preferences = profile
        .read("preferences")
        .map_err(err)?
        .unwrap_or_default();
    let privacy = &preferences["privacy"];
    let hidden = |id: &Value| {
        privacy["enabled"] == true
            && privacy["organizations"]
                .as_array()
                .is_some_and(|ids| ids.contains(id))
    };
    Ok(directory["accounts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|a| {
            a["kind"] == "password"
                && a["service"] == "saved-password"
                && a["archived"] != true
                && a["needsReconnect"] != true
                && !hidden(&a["owner"])
                && (a["owner"] == org
                    || a["scope"]
                        .as_array()
                        .is_some_and(|ids| ids.iter().any(|id| id == org)))
                && a["serviceScope"]
                    .as_str()
                    .and_then(|raw| web_url(raw).ok())
                    .is_some_and(|url| {
                        url.scheme() == "https" && url.origin().ascii_serialization() == origin
                    })
        })
        .filter_map(|a| serde_json::from_value::<SavedLogin>(a.clone()).ok())
        .filter(|a| {
            !a.label.trim().is_empty() && !a.identity.trim().is_empty() && a.identity.len() <= 512
        })
        .collect())
}

pub(crate) fn labels(root: &Path, org: &str, origin: &str) -> Result<Value> {
    let path = root.join("vault.sqlite");
    if !path.is_file() {
        return Ok(json!([]));
    }
    let db = crate::sqlite::open(path).map_err(err)?;
    db.execute_batch(crate::workspace::legacy_baseline::other_files::BROWSER_LOGINS)
        .map_err(err)?;
    let mut q = db
        .prepare("SELECT id,label FROM browser_logins WHERE org=? AND origin=? ORDER BY label")
        .map_err(err)?;
    let rows = q
        .query_map(params![org, origin], |r| {
            Ok(json!({"id":r.get::<_,String>(0)?,"label":r.get::<_,String>(1)?}))
        })
        .map_err(err)?;
    let mut labels = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    for login in saved_logins(root, org, origin)? {
        let exists: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM secrets WHERE id=?)",
                [login.secret_ref.to_string()],
                |row| row.get(0),
            )
            .map_err(err)?;
        if exists {
            labels.push(json!({"id":login.id,"label":login.label}));
        }
    }
    Ok(Value::Array(labels))
}
fn read(
    root: &Path,
    org: &str,
    origin: &str,
    id: Uuid,
    key: &impl vault::WrappingKey,
) -> Result<Credential> {
    let db = crate::sqlite::open(root.join("vault.sqlite")).map_err(err)?;
    db.execute_batch(crate::workspace::legacy_baseline::other_files::BROWSER_LOGINS)
        .map_err(err)?;
    let bound: Option<i64> = db
        .query_row(
            "SELECT 1 FROM browser_logins WHERE id=? AND org=? AND origin=?",
            params![id.to_string(), org, origin],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    if bound.is_some() {
        return serde_json::from_slice(&vault::read_secret(root, key, &id.to_string())?)
            .map_err(err);
    }
    let login = saved_logins(root, org, origin)?
        .into_iter()
        .find(|login| login.id == id)
        .ok_or("Select an account saved for this site and organization")?;
    let secret = vault::read_secret(root, key, &login.secret_ref.to_string())?;
    if secret.is_empty() || secret.len() > 4096 {
        return Err("The saved password is unavailable".into());
    }
    Ok(Credential {
        username: login.identity,
        password: std::str::from_utf8(&secret).map_err(err)?.to_owned(),
    })
}
fn forget(root: &Path, org: &str, origin: &str, id: Uuid) -> Result<()> {
    let mut db = crate::sqlite::open(root.join("vault.sqlite")).map_err(err)?;
    db.busy_timeout(std::time::Duration::from_secs(4))
        .map_err(err)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    if tx
        .execute(
            "DELETE FROM browser_logins WHERE org=? AND origin=? AND id=?",
            params![org, origin, id.to_string()],
        )
        .map_err(err)?
        != 1
    {
        return Err("Account is unavailable".into());
    }
    tx.execute("DELETE FROM secrets WHERE id=?", [id.to_string()])
        .map_err(err)?;
    tx.commit().map_err(err)
}
struct Grant {
    root: PathBuf,
    org: String,
    tab: Uuid,
    url: String,
    started: f64,
    expires: Instant,
    username: bool,
    password: bool,
}
fn grants() -> Result<std::sync::MutexGuard<'static, HashMap<Uuid, Grant>>> {
    static BOOK: OnceLock<Mutex<HashMap<Uuid, Grant>>> = OnceLock::new();
    BOOK.get_or_init(Default::default)
        .lock()
        .map_err(|_| "Review unavailable".into())
}
fn evaluate(view: &Webview, payload: String) -> Result<Value> {
    super::isolated::evaluate(
        view,
        include_str!("../../../../integrations/webview/login-form.js"),
        payload,
    )
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    List {},
    Save {
        origin: String,
        label: String,
        credential: Credential,
    },
    Forget {
        origin: String,
        id: Uuid,
    },
    Review {},
    Fill {
        ticket: Uuid,
        id: Uuid,
    },
}
fn control(app: &AppHandle, org: String, tab: Uuid, action: Action) -> Result<Value> {
    let root = app.state::<ProfileRoot>();
    let label = tab_label(scope(app, &org)?, tab);
    let view = app
        .get_webview(&label)
        .ok_or("Open the selected organization tab")?;
    let url = web_url(view.url().map_err(err)?.as_str())?;
    if url.scheme() != "https" {
        return Err("Open the HTTPS login page".into());
    }
    let origin = url.origin().ascii_serialization();
    match action {
        Action::List {} => Ok(json!({"origin":origin,"accounts":labels(&root.0,&org,&origin)?})),
        Action::Save {
            origin: site,
            label,
            credential,
        } if site == origin => {
            Ok(json!({"id":save(&root.0,&org,&origin,&label,&credential,&vault::Keychain)?}))
        }
        Action::Forget { origin: site, id } if site == origin => {
            forget(&root.0, &org, &origin, id)?;
            Ok(Value::Null)
        }
        Action::Review {} => {
            let page = evaluate(
                &view,
                json!({"kind":"review","url":url.as_str()}).to_string(),
            )?;
            let started = page["started"].as_f64().ok_or("Page changed")?;
            let id = Uuid::new_v4();
            let mut book = grants()?;
            book.retain(|_, g| {
                g.expires > Instant::now() && !(g.root == root.0 && g.org == org && g.tab == tab)
            });
            if book.len() >= 128 {
                return Err("Close or finish an existing review".into());
            }
            book.insert(
                id,
                Grant {
                    root: root.0.clone(),
                    org: org.clone(),
                    tab,
                    url: url.to_string(),
                    started,
                    expires: Instant::now() + Duration::from_secs(120),
                    username: page["username"] == true,
                    password: page["password"] == true,
                },
            );
            Ok(json!({"origin":origin,"accounts":labels(&root.0,&org,&origin)?,"ticket":id}))
        }
        Action::Fill { ticket, id } => {
            let g = grants()?.remove(&ticket).ok_or("Review the form again")?;
            if g.root != root.0
                || g.org != org
                || g.tab != tab
                || g.url != url.as_str()
                || g.expires <= Instant::now()
            {
                return Err("The login page changed. Review it again".into());
            }
            let credential = read(&root.0, &org, &origin, id, &vault::Keychain)?;
            #[derive(Serialize)]
            struct Fill<'a> {
                kind: &'static str,
                url: &'a str,
                started: f64,
                username: Option<&'a str>,
                password: Option<&'a str>,
            }
            let args = serde_json::to_string(&Fill {
                kind: "fill",
                url: url.as_str(),
                started: g.started,
                username: g.username.then_some(credential.username.as_str()),
                password: g.password.then_some(credential.password.as_str()),
            })
            .map_err(err)?;
            evaluate(&view, args)?;
            Ok(json!({"filled":true}))
        }
        _ => Err("The login page changed".into()),
    }
}
pub(crate) fn accounts_for_tab(app: &AppHandle, org: &str, tab: Uuid) -> Result<Value> {
    let list = control(app, org.to_owned(), tab, Action::List {})?;
    let label = tab_label(scope(app, org)?, tab);
    let url = app
        .get_webview(&label)
        .and_then(|v| v.url().ok())
        .map(|u| u.to_string())
        .unwrap_or_default();
    Ok(json!({
        "org": org,
        "tabId": tab.to_string(),
        "url": url,
        "origin": list["origin"],
        "accounts": list["accounts"],
    }))
}
pub(crate) fn fill_for_tab(
    app: &AppHandle,
    org: &str,
    tab: Uuid,
    account_id: Uuid,
    expected_url: &str,
) -> Result<Value> {
    let label = tab_label(scope(app, org)?, tab);
    let view = app
        .get_webview(&label)
        .ok_or("Open the selected organization tab")?;
    let current = web_url(view.url().map_err(err)?.as_str())?;
    if current.as_str() != expected_url {
        return Err("Review the current login address".into());
    }
    let review = control(app, org.to_owned(), tab, Action::Review {})?;
    let ticket = review["ticket"]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or("Could not verify login form review")?;
    control(
        app,
        org.to_owned(),
        tab,
        Action::Fill {
            ticket,
            id: account_id,
        },
    )?;
    Ok(json!({"filled": true, "submitted": false}))
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct LoginAccount {
    id: String,
    label: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct LoginAccounts {
    origin: String,
    accounts: Vec<LoginAccount>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    ticket: Option<Uuid>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct NewLoginId {
    id: Uuid,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct LoginFilled {
    filled: bool,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub enum BrowserLoginReply {
    Accounts(LoginAccounts),
    Saved(NewLoginId),
    Filled(LoginFilled),
    Forgotten,
}

#[tauri::command]
pub async fn browser_login(
    app: AppHandle,
    org: String,
    tab: Uuid,
    action: Action,
) -> Result<BrowserLoginReply> {
    let value = tauri::async_runtime::spawn_blocking(move || control(&app, org, tab, action))
        .await
        .map_err(err)??;
    serde_json::from_value(value).map_err(err)
}
#[cfg(test)]
mod tests;
