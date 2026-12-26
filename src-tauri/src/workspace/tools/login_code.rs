use super::{Context, Effect, Result, Scope};
use crate::language::Language;
use crate::renderer::terminals::Terminals;
use crate::workspace::{
    model::decisions::{self, Opening, Settlement},
    transitions::immediate,
};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    cell::Cell,
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, LazyLock, Mutex,
    },
    time::{Duration, Instant},
};
use uuid::Uuid;
use zeroize::Zeroizing;

const UNAVAILABLE: &str = "This input request expired or its field changed. Request it again.";
const INVALID: &str = "Check the input fields and the length of each value.";
const FOREIGN: &str = "In a bot chat, open input cards only for in-app browser tabs this chat opened.\nHand other screens to a project with bot_run.\nTo reopen a card an assigned task opened, use ask_secret {again: <task sessionId>}.";
const NO_CARD: &str = "There is no input card to reopen. Only cards opened by this chat or by tasks it assigned can be reopened.";
const HANDED: &str = "The field was not found right away. The chat that opened the card was asked to find the field and open the card again.";

#[derive(Clone, Copy)]
enum FollowUp {
    Filled,
    Changed,
    Retry,
    Resend,
}

impl FollowUp {
    fn said(self, language: Language) -> &'static str {
        match self {
            Self::Filled => language.text(
                "The private input card was filled. Don't read the values; continue the remaining work on the same screen.",
                "비공개 입력 카드가 채워졌어요. 값은 읽지 말고 같은 화면에서 남은 일을 이어서 진행해 주세요.",
            ),
            Self::Changed => language.text(
                "A value was entered in the private input card, but the field changed, so it was not filled. Check the screen again and, if needed, open a new card with ask_secret.",
                "비공개 입력 카드에 값이 들어왔지만 입력칸이 바뀌어 채우지 못했어요. 화면을 다시 확인하고 필요하면 ask_secret으로 카드를 새로 열어 주세요.",
            ),
            Self::Retry => language.text(
                "Check the same field and open a one-time input card again with ask_secret.",
                "같은 입력칸을 확인하고 ask_secret으로 일회용 입력 카드를 다시 열어 주세요.",
            ),
            Self::Resend => language.text(
                "Request the verification code to be sent again once, then open a new verification code card with ask_secret. Do not approve payments or transfers.",
                "인증번호 재전송을 한 번 요청한 뒤 ask_secret으로 새 인증번호 카드를 열어 주세요. 결제나 송금은 승인하지 않습니다.",
            ),
        }
    }
}
const LAST_CARD: &str = "SELECT d.id,d.state,d.options,d.rowid FROM thread_decisions d JOIN threads t ON t.id=d.thread_id JOIN spaces s ON s.id=t.space_id
    WHERE d.thread_id=?1 AND d.kind='loginCode' AND t.archived=0 AND s.connected=1
    AND (?1=?2 OR ?1 IN (SELECT child_thread_id FROM tasks WHERE parent_thread_id=?2
        UNION SELECT g.child_thread_id FROM tasks g JOIN tasks p ON g.parent_thread_id=p.child_thread_id WHERE p.parent_thread_id=?2))
    ORDER BY d.rowid DESC LIMIT 1";
const OPENED: &str = "SELECT json_extract(options,'$.code.expiresAt') FROM thread_decisions WHERE thread_id=? AND kind='loginCode' AND state='pending' AND rowid>?";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    service: String,
    name: String,
    kind: String,
    #[serde(default)]
    fields: Vec<Field>,
    length: Option<usize>,
    ttl_seconds: Option<u64>,
    target: Target,
    org: Option<String>,
    #[serde(default)]
    use_card: bool,
    #[serde(skip)]
    again: Option<Value>,
}
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Field {
    name: String,
    selector: String,
    length: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    frame: Option<String>,
}
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Target {
    Chrome {
        tab_id: Value,
        profile_id: Option<String>,
        selector: Option<String>,
    },
    Browser {
        tab_id: Uuid,
        selector: Option<String>,
    },
    Terminal {
        id: String,
    },
}
struct Pending {
    until: Instant,
    lengths: Vec<Option<usize>>,
    secret: bool,
    sender: mpsc::Sender<Option<Vec<Zeroizing<String>>>>,
}
static PENDING: LazyLock<Mutex<HashMap<String, Pending>>> = LazyLock::new(Mutex::default);
struct Waiter {
    place: String,
    thread: String,
    left: Arc<AtomicBool>,
}
static WAITERS: LazyLock<Mutex<HashMap<String, Waiter>>> = LazyLock::new(Mutex::default);
struct Waiting<'a>(&'a str);
impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        if let Ok(mut waiters) = WAITERS.lock() {
            waiters.remove(self.0);
        }
    }
}
fn place(db: &rusqlite::Connection) -> String {
    db.path().unwrap_or_default().to_owned()
}
fn open_cards(db: &rusqlite::Connection, thread: &str, left: bool) -> Vec<String> {
    let place = place(db);
    let Ok(waiters) = WAITERS.lock() else {
        return Vec::new();
    };
    waiters
        .iter()
        .filter(|(_, w)| w.place == place && w.thread == thread)
        .map(|(id, w)| {
            if left {
                w.left.store(true, Ordering::Release);
            }
            id.clone()
        })
        .collect()
}
pub(crate) fn outlive(db: &rusqlite::Connection, thread: &str) -> Vec<String> {
    open_cards(db, thread, true)
}
pub(crate) fn close(db: &rusqlite::Connection, thread: &str) -> bool {
    let ids = open_cards(db, thread, false);
    let Ok(mut pending) = PENDING.lock() else {
        return false;
    };
    let mut closed = false;
    for id in ids {
        if let Some(card) = pending.remove(&id) {
            closed |= card.sender.send(None).is_ok();
        }
    }
    closed
}
type Opener = fn(&Context, &Value) -> Value;
thread_local! {
    static UNATTENDED: Cell<bool> = const { Cell::new(false) };
}
#[cfg(test)]
thread_local! {
    static FAKE_OPENER: Cell<Option<Opener>> = const { Cell::new(None) };
}
#[cfg(test)]
pub(crate) fn open_with(opener: Opener) {
    FAKE_OPENER.with(|fake| fake.set(Some(opener)));
}
fn opener() -> Opener {
    #[cfg(test)]
    if let Some(fake) = FAKE_OPENER.with(Cell::get) {
        return fake;
    }
    |ctx, args| super::call(ctx, "ask_secret", args)
}
struct Again {
    root: PathBuf,
    thread: String,
    args: Value,
    resume: crate::workspace::Options,
}
fn remembered(db: &rusqlite::Connection, thread: &str, info: &Value) -> Option<Again> {
    if info["code"]["kind"] != "secret" {
        return None;
    }
    Some(Again {
        root: Path::new(db.path()?).parent()?.to_owned(),
        thread: thread.to_owned(),
        args: info.get("again").filter(|args| args.is_object())?.clone(),
        resume: serde_json::from_value(info["resume"].clone()).ok()?,
    })
}
fn reopen(again: Again) -> mpsc::Receiver<()> {
    let open = opener();
    let (failed, heard) = mpsc::channel();
    std::thread::spawn(move || {
        let Ok(db) = crate::workspace::model::database(&again.root) else {
            return;
        };
        let ctx = Context {
            db: &db,
            root: &again.root,
            thread: &again.thread,
            options: &again.resume,
            notify: &|_| {},
            read_only: false,
        };
        UNATTENDED.with(|unattended| unattended.set(true));
        if open(&ctx, &again.args).get("error").is_some() {
            let _ = failed.send(());
            restart(&ctx, FollowUp::Retry, again.resume.clone());
        }
    });
    heard
}
fn refresh(ctx: &Context) {
    (ctx.notify)(Effect::Routines);
    if let Some(app) = crate::browser::app_handle() {
        use tauri::Emitter;
        let _ = app.emit("t2e:jobs", ());
    }
}
fn again(ctx: &Context, args: &Value) -> Result<Value> {
    let owner = args["again"]
        .as_str()
        .filter(|_| args.as_object().is_some_and(|given| given.len() == 1))
        .ok_or(INVALID)?;
    let last = ctx
        .db
        .query_row(LAST_CARD, params![owner, ctx.thread], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
            ))
        })
        .optional()
        .map_err(|_| UNAVAILABLE)?;
    let Some((id, state, options, position)) = last else {
        return Err(NO_CARD.into());
    };
    let info: Value = serde_json::from_str(&options).map_err(|_| UNAVAILABLE)?;
    if state == "pending" {
        return Ok(json!({"status":"open","expiresAt":info["code"]["expiresAt"]}));
    }
    let Some(card) = remembered(ctx.db, owner, &info) else {
        return Err(NO_CARD.into());
    };
    immediate(ctx.db, |tx| {
        decisions::settle(tx, Settlement::DenyLogin, [&id])
    })
    .map_err(|_| UNAVAILABLE)?;
    let failed = reopen(card);
    let until = Instant::now() + Duration::from_secs(45);
    while Instant::now() < until {
        let waited = failed.recv_timeout(Duration::from_millis(100));
        let opened: Option<i64> = ctx
            .db
            .query_row(OPENED, params![owner, position], |r| r.get(0))
            .optional()
            .map_err(|_| UNAVAILABLE)?;
        if let Some(expires_at) = opened {
            return Ok(json!({"status":"reopened","expiresAt":expires_at}));
        }
        match waited {
            Ok(()) => return Ok(json!({"status":"handed","detail":HANDED})),
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
    Ok(json!({"status":"opening"}))
}
fn restart(ctx: &Context, follow_up: FollowUp, options: crate::workspace::Options) {
    let prompt = follow_up.said(Language::read(ctx.root));
    let queued = immediate(ctx.db, |tx| {
        crate::jobs::cancel_waits(tx, ctx.thread)?;
        crate::workspace::model::followups::add(tx, ctx.thread, prompt, options)
    });
    if queued.is_err() {
        return;
    }
    crate::jobs::notify_wakes(ctx.root);
    if let Some(app) = crate::browser::app_handle() {
        crate::workspace::schedule_drain(&app, ctx.thread.to_owned());
    }
}

pub(crate) fn answer(
    db: &rusqlite::Transaction<'_>,
    thread: &str,
    id: &str,
    text: &str,
) -> Result<Value> {
    let language = Language::for_database(db);
    let unavailable = language.text(
        UNAVAILABLE,
        "입력 요청이 만료되었거나 입력칸이 바뀌었어요. 새로 요청해 주세요.",
    );
    let invalid = language.text(INVALID, "입력칸과 값의 길이를 확인해 주세요.");
    let (state, options): (String, String) = db
        .query_row(
            "SELECT d.state,d.options FROM thread_decisions d
         JOIN threads t ON t.id=d.thread_id JOIN spaces s ON s.id=t.space_id
         WHERE d.id=? AND d.thread_id=? AND d.kind='loginCode' AND t.archived=0 AND s.connected=1",
            params![id, thread],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| unavailable)?;
    if !matches!(state.as_str(), "pending" | "expired" | "cancelled") {
        return Err(unavailable.into());
    }
    let mut waiting = PENDING.lock().map_err(|_| unavailable)?;
    let active = waiting.get(id).filter(|p| p.until > Instant::now());
    if matches!(text, "@resend" | "@retry") || active.is_none() {
        let mut info: Value = serde_json::from_str(&options).map_err(|_| unavailable)?;
        let secret = info["code"]["kind"] == "secret";
        let action = if secret { "@retry" } else { "@resend" };
        if active.is_some()
            || (state == "pending" && !waiting.contains_key(id))
            || (text != action && text != "@cancel")
        {
            return Err(unavailable.into());
        }
        let card = remembered(db, thread, &info);
        if state == "cancelled" && card.is_none() {
            return Err(unavailable.into());
        }
        drop(waiting);
        let changed =
            decisions::settle(db, Settlement::DenyLogin, [id]).map_err(|_| unavailable)?;
        if changed != 1 {
            return Err(unavailable.into());
        }
        if text != action {
            return Ok(json!({"state":"expired"}));
        }
        if let Some(card) = card {
            drop(reopen(card));
        } else {
            let opts = serde_json::from_value(info["resume"].take()).map_err(|_| unavailable)?;
            let prompt = if secret {
                FollowUp::Retry
            } else {
                FollowUp::Resend
            }
            .said(language);
            crate::workspace::model::followups::add(db, thread, prompt, opts)?;
        }
        return Ok(json!({"state":"expired"}));
    }
    let entry = active.ok_or(unavailable)?;
    let code = if text == "@cancel" {
        None
    } else {
        let raw = if !entry.secret && !text.starts_with('[') && entry.lengths.len() == 1 {
            vec![text.to_owned()]
        } else {
            serde_json::from_str::<Vec<String>>(text).map_err(|_| invalid)?
        };
        let mut values: Vec<_> = raw.into_iter().map(Zeroizing::new).collect();
        if values.len() != entry.lengths.len() {
            return Err(invalid.into());
        }
        for (value, length) in values.iter_mut().zip(&entry.lengths) {
            if !entry.secret {
                value.retain(|c| !c.is_whitespace() && c != '-');
            }
            let n = value.chars().count();
            if !(1..=200).contains(&n)
                || length.is_some_and(|len| len != n)
                || value.chars().any(char::is_control)
            {
                return Err(invalid.into());
            }
        }
        Some(values)
    };
    let pending = waiting.remove(id).ok_or(unavailable)?;
    pending.sender.send(code).map_err(|_| unavailable)?;
    Ok(json!({"state":"received"}))
}

#[cfg(test)]
pub(crate) fn wait(
    ctx: &Context,
    id: &str,
    title: &str,
    address: &str,
    length: Option<usize>,
    ttl: u64,
    finish: impl FnOnce(Option<&str>) -> bool,
) -> Result<Value> {
    wait_fields(
        ctx,
        id,
        title,
        json!({"address":address,"kind":"code","fields":[{"name":"code","label":"Code","length":length}]}),
        ttl,
        |values| finish(values.map(|v| v[0].as_str())),
    )
}
pub(crate) fn wait_fields(
    ctx: &Context,
    id: &str,
    title: &str,
    mut card: Value,
    ttl: u64,
    finish: impl FnOnce(Option<&[Zeroizing<String>]>) -> bool,
) -> Result<Value> {
    let (tx, rx) = mpsc::channel();
    let secret = card["kind"] == "secret";
    let lengths = card["fields"]
        .as_array()
        .ok_or(INVALID)?
        .iter()
        .map(|f| f["length"].as_u64().map(|v| v as usize))
        .collect();
    let until = Instant::now() + Duration::from_secs(ttl);
    let mut resume = ctx.options.clone();
    resume.attachments.clear();
    let expires_at = Utc::now().timestamp_millis() + ttl as i64 * 1000;
    card["expiresAt"] = json!(expires_at);
    let again = card.as_object_mut().and_then(|shown| shown.remove("again"));
    let mut meta = json!({
        "code": card,
        "resume":resume
    });
    if let Some(again) = again.filter(Value::is_object) {
        meta["again"] = again;
    }
    let run: String = ctx
        .db
        .query_row(
            "SELECT request FROM thread_run_settings WHERE thread_id=?",
            [ctx.thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| UNAVAILABLE)?
        .unwrap_or_default();
    immediate(ctx.db, |tx| {
        decisions::settle(tx, Settlement::CloseExpiredLogin, [ctx.thread])
    })
    .map_err(|_| UNAVAILABLE)?;
    PENDING.lock().map_err(|_| UNAVAILABLE)?.insert(
        id.into(),
        Pending {
            until,
            lengths,
            secret,
            sender: tx,
        },
    );
    let left = Arc::new(AtomicBool::new(UNATTENDED.with(Cell::get)));
    WAITERS.lock().map_err(|_| UNAVAILABLE)?.insert(
        id.into(),
        Waiter {
            place: place(ctx.db),
            thread: ctx.thread.into(),
            left: Arc::clone(&left),
        },
    );
    let _waiting = Waiting(id);
    let result = immediate(ctx.db, |tx| {
        decisions::open(
            tx,
            Opening::LoginCode,
            params![id, ctx.thread, run, title, meta.to_string()],
        )
    });
    if !matches!(result, Ok(1)) {
        PENDING.lock().map_err(|_| UNAVAILABLE)?.remove(id);
        finish(None);
        return Err(
            "Could not open the input request. Check whether a card is already open.".into(),
        );
    }
    crate::jobs::awaiting_user(&run, true);
    refresh(ctx);
    let still_pending = || {
        ctx.db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM thread_decisions WHERE id=? AND state='pending')",
                [id],
                |r| r.get::<_, bool>(0),
            )
            .unwrap_or(false)
    };
    let status = loop {
        let remaining = until.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            finish(None);
            break "expired";
        }
        match rx.recv_timeout(remaining.min(Duration::from_secs(1))) {
            Ok(Some(value)) if Instant::now() < until => {
                if !still_pending() {
                    finish(None);
                    break "cancelled";
                }
                break if finish(Some(&value)) {
                    "filled"
                } else {
                    "changed"
                };
            }
            Ok(None) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                finish(None);
                break "cancelled";
            }
            Ok(Some(_)) => {
                finish(None);
                break "expired";
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if !still_pending() {
                    finish(None);
                    break "cancelled";
                }
            }
        }
    };
    crate::jobs::awaiting_user(&run, false);
    PENDING.lock().map_err(|_| UNAVAILABLE)?.remove(id);
    immediate(ctx.db, |tx| {
        decisions::settle(tx, Settlement::FinishLogin, params![status, id])
    })
    .map_err(|_| UNAVAILABLE)?;
    refresh(ctx);
    if left.load(Ordering::Acquire) {
        match status {
            "filled" => restart(ctx, FollowUp::Filled, resume),
            "changed" => restart(ctx, FollowUp::Changed, resume),
            _ => {}
        }
    }
    Ok(json!({"status":status}))
}

fn safe_label(text: &str) -> bool {
    !text.trim().is_empty() && text.chars().count() <= 96 && !text.chars().any(char::is_control)
}

pub(crate) fn wipe(args: &mut Value) {
    if let Some(values) = args.get_mut("values").and_then(Value::as_array_mut) {
        for value in values {
            if let Value::String(value) = value {
                zeroize::Zeroize::zeroize(value);
            }
        }
    }
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This chat is read-only; it cannot sign in.".into());
    }
    if args.get("again").is_some() {
        return again(ctx, args);
    }
    let mut request: Request = serde_json::from_value(args.clone()).map_err(|_| INVALID)?;
    request.again = Some(args.clone());
    let mut names = std::collections::HashSet::new();
    let invalid_length = |length: Option<usize>| length.is_some_and(|n| !(1..=200).contains(&n));
    let invalid_fields = request.fields.len() > 20
        || request.fields.iter().any(|f| {
            !safe_label(&f.name)
                || !names.insert(&f.name)
                || f.selector.trim().is_empty()
                || f.frame
                    .as_ref()
                    .is_some_and(|frame| frame.trim().is_empty())
                || invalid_length(f.length)
        });
    if invalid_fields
        || !matches!(request.kind.as_str(), "code" | "secret")
        || !safe_label(&request.service)
        || !safe_label(&request.name)
        || invalid_length(request.length)
    {
        return Err(INVALID.into());
    }
    let org = super::organization(ctx.root, scope, &json!({"org":request.org}))?;
    let bot = crate::today::bots::calls::this_bot(ctx.db, ctx.thread)?.is_some();
    let own = matches!(&request.target, Target::Browser { tab_id, .. } if super::browser::opened_by(*tab_id, ctx.thread));
    if bot && !own {
        return Err(FOREIGN.into());
    }
    let ttl = request.ttl_seconds.unwrap_or(300).clamp(1, 900);
    let ticket = format!("login-code:{}", Uuid::new_v4());
    let title = format!("{} · {}", request.service.trim(), request.name.trim());
    let vault_org = org.clone();
    let send: Box<dyn FnMut(Value) -> Result<Value> + '_> = match &request.target {
        Target::Chrome {
            tab_id,
            profile_id,
            selector,
        } => {
            if !tab_id.is_string() && !tab_id.is_u64() {
                return Err(INVALID.into());
            }
            let tabs = ctx.root.join("chrome/control/tabs");
            let (sid, name) = crate::chrome::conversation_group(ctx.root, &org, ctx.thread)?;
            let session = t2e_chrome_host::session(
                ctx.root,
                &org,
                profile_id.as_deref(),
                (&sid, &name),
                Duration::from_secs(35),
            )
            .map_err(|_| UNAVAILABLE)?;
            let endpoint = session.endpoint().map_err(|_| UNAVAILABLE)?;
            Box::new(move |mut args| {
                args["tabId"] = json!(tab_id);
                args["selector"] = json!(selector);
                let mut request = json!({
                    "workTabsRoot":tabs, "org":org, "sid":sid,
                    "endpoint":endpoint,"skillContextId":session.profile(),
                    "browserContextId":"default","extensionTransport":true,"readonly":false
                });
                request["args"] = args;
                let result = crate::chrome::engine::run(&org, &request);
                wipe(&mut request["args"]);
                result
            })
        }
        Target::Browser { tab_id, selector } => Box::new(move |mut args| {
            args["selector"] = json!(selector);
            crate::browser::login_code(&org, *tab_id, args)
        }),
        Target::Terminal { id } => {
            if !scope.project || !request.fields.is_empty() {
                return Err(INVALID.into());
            }
            let terminals = Terminals::shared();
            let target = terminals
                .code_target(id, &scope.space, ctx.thread)
                .map_err(|_| UNAVAILABLE)?;
            let address = Language::read(ctx.root).text("Terminal", "터미널");
            let card = json!({"address":address,"kind":request.kind,"fields":[{"name":request.name,"label":target.prompt,"length":request.length}],"again":request.again});
            return wait_fields(ctx, &ticket, &title, card, ttl, |values| {
                values.is_some_and(|v| {
                    terminals
                        .fill_secret(id, &target, &v[0], request.kind == "code")
                        .is_ok()
                })
            });
        }
    };
    browser(ctx, &vault_org, &request, &ticket, &title, ttl, send)
}

pub(super) fn browser(
    ctx: &Context,
    org: &str,
    request: &Request,
    ticket: &str,
    title: &str,
    ttl: u64,
    mut send: impl FnMut(Value) -> Result<Value>,
) -> Result<Value> {
    let mut prepare = json!({"ticket":ticket,"action":"code_prepare","ttl":ttl,"length":request.length,"kind":request.kind});
    if !request.fields.is_empty() {
        prepare["fields"] = json!(request.fields);
    }
    let ready = send(prepare).map_err(|_| UNAVAILABLE)?;
    if ready["status"] == "iframe" {
        return Err(
            "The address of a field inside an embedded page can't be checked. Ask the user to enter it on the site directly."
                .into(),
        );
    }
    if ready["status"] != "ready" {
        return Err(UNAVAILABLE.into());
    }
    let address = ready["address"]
        .as_str()
        .filter(|url| url.starts_with("https://"))
        .ok_or(UNAVAILABLE)?;
    let frames = match ready["frames"].as_array() {
        Some(list) => list
            .iter()
            .map(|url| url.as_str().filter(|url| url.starts_with("https://")))
            .collect::<Option<Vec<_>>>()
            .ok_or(UNAVAILABLE)?,
        None => Vec::new(),
    };
    if frames.is_empty() && request.fields.iter().any(|f| f.frame.is_some()) {
        return Err(UNAVAILABLE.into());
    }
    let fields = ready["fields"]
        .as_array()
        .filter(|f| f.len() == request.fields.len().max(1))
        .ok_or(UNAVAILABLE)?;
    if request.kind == "secret"
        && !request.use_card
        && fields.iter().any(|f| f["password"] == true)
        && crate::browser::login::labels(ctx.root, org, address)?
            .as_array()
            .is_some_and(|l| !l.is_empty())
    {
        send(json!({"ticket":ticket,"action":"code_cancel"})).map_err(|_| UNAVAILABLE)?;
        return Err("This site has a saved account. Use login_accounts and login_fill for the vault sign-in first. If the saved password fails or another value such as a PIN is needed, request again with useCard:true.".into());
    }
    let fields: Vec<_> = fields
        .iter()
        .enumerate()
        .map(|(i, f)| {
            let name = request
                .fields
                .get(i)
                .map_or(&request.name, |spec| &spec.name);
            let mut shown = json!({"name":name,"label":f["label"],"length":f["length"]});
            if f["origin"].is_string() {
                shown["origin"] = f["origin"].clone();
            }
            shown
        })
        .collect();
    let mut card = json!({"address":address,"kind":request.kind,"fields":fields});
    if !frames.is_empty() {
        card["frames"] = json!(frames);
    }
    if let Some(again) = &request.again {
        card["again"] = again.clone();
    }
    wait_fields(ctx, ticket, title, card, ttl, |values| {
        let mut args = json!({"ticket":ticket,"action":"code_cancel"});
        if let Some(values) = values {
            args["action"] = json!("code_fill");
            args["values"] = Value::Array(
                values
                    .iter()
                    .map(|v| Value::String(v.to_string()))
                    .collect(),
            );
        }
        send(args).is_ok_and(|v| v["status"] == "filled")
    })
}

pub(super) fn advise(ctx: &Context, org: &str, target: Value, found: &Value) -> Option<Value> {
    let language = Language::read(ctx.root);
    let fields = found["fields"].as_array().filter(|rows| !rows.is_empty())?;
    let address = url::Url::parse(found["address"].as_str()?).ok()?;
    let code = fields.iter().all(|field| field["kind"] == "code");
    let mut names = std::collections::HashSet::new();
    let asked: Vec<_> = fields
        .iter()
        .take(20)
        .enumerate()
        .map(|(i, field)| {
            let mut name: String = field["label"]
                .as_str()
                .unwrap_or_default()
                .chars()
                .filter(|c| !c.is_control())
                .take(80)
                .collect();
            if name.trim().is_empty() {
                let n = i + 1;
                name = language.text(format!("Input {n}"), format!("입력 {n}"));
            }
            if !names.insert(name.clone()) {
                name = format!("{name} {}", i + 1);
                names.insert(name.clone());
            }
            let mut row = json!({"name":name,"selector":field["selector"]});
            for key in ["length", "frame"] {
                if !field[key].is_null() {
                    row[key] = field[key].clone();
                }
            }
            row
        })
        .collect();
    let saved = fields.iter().any(|field| field["kind"] == "password")
        && crate::browser::login::labels(ctx.root, org, &address.origin().ascii_serialization())
            .ok()
            .and_then(|labels| labels.as_array().map(|rows| !rows.is_empty()))
            .unwrap_or(false);
    let next = if saved {
        "A login for this site is saved: use browser login_accounts and login_fill first. If that fails or another value is needed, call ask_secret with askSecret and useCard:true."
    } else {
        "Only the user knows these values. Call ask_secret with askSecret as it is, keeping only the fields this step needs. Never ask in chat."
    };
    Some(json!({
        "fields": fields,
        "next": next,
        "askSecret": {
            "service": address.host_str()?,
            "name": if code {
                language.text("Verification code", "인증번호")
            } else {
                language.text("Private input", "비공개 입력")
            },
            "kind": if code { "code" } else { "secret" },
            "org": org,
            "target": target,
            "fields": asked,
        },
    }))
}
