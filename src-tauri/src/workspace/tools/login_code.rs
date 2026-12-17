use super::{Context, Effect, Result, Scope};
use crate::renderer::terminals::Terminals;
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{mpsc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;
use zeroize::Zeroizing;

const UNAVAILABLE: &str = "인증번호 요청이 만료되었거나 입력칸이 바뀌었어요. 새로 요청해 주세요.";
const INVALID: &str = "로그인 인증번호만 입력할 수 있어요. 비밀번호는 금고 로그인을 사용하세요.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    service: String,
    destination: String,
    length: Option<usize>,
    ttl_seconds: Option<u64>,
    target: Target,
    org: Option<String>,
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
    length: Option<usize>,
    sender: mpsc::Sender<Option<Zeroizing<String>>>,
}
static PENDING: LazyLock<Mutex<HashMap<String, Pending>>> = LazyLock::new(Mutex::default);

pub(crate) fn answer(db: &Connection, thread: &str, id: &str, text: &str) -> Result<Value> {
    let (state, options): (String, String) = db
        .query_row(
            "SELECT d.state,d.options FROM thread_decisions d
         JOIN threads t ON t.id=d.thread JOIN spaces s ON s.id=t.space
         WHERE d.id=? AND d.thread=? AND d.kind='loginCode' AND t.archived=0 AND s.connected=1",
            params![id, thread],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| UNAVAILABLE)?;
    if !matches!(state.as_str(), "pending" | "expired") {
        return Err(UNAVAILABLE.into());
    }
    let mut waiting = PENDING.lock().map_err(|_| UNAVAILABLE)?;
    let active = waiting.get(id).filter(|p| p.until > Instant::now());
    if text == "@resend" || active.is_none() {
        if active.is_some()
            || (state == "pending" && !waiting.contains_key(id))
            || !matches!(text, "@resend" | "@cancel")
        {
            return Err(UNAVAILABLE.into());
        }
        drop(waiting);
        let changed = db.execute(
            "UPDATE thread_decisions SET state='denied' WHERE id=? AND state IN ('expired','pending')",
            [id],
        ).map_err(|_| UNAVAILABLE)?;
        if changed != 1 {
            return Err(UNAVAILABLE.into());
        }
        if text == "@resend" {
            let mut info: Value = serde_json::from_str(&options).map_err(|_| UNAVAILABLE)?;
            let opts = serde_json::from_value(info["resume"].take()).map_err(|_| UNAVAILABLE)?;
            let prompt = "로그인 화면에서 인증번호 재전송을 한 번 요청한 뒤 ask_code로 새 인증번호 카드를 열어 주세요. 결제나 송금은 승인하지 않습니다.";
            crate::workspace::model::followups::add(db, thread, prompt, opts)?;
        }
        return Ok(json!({"state":"expired"}));
    }
    let entry = active.ok_or(UNAVAILABLE)?;
    let code = if text == "@cancel" {
        None
    } else {
        let code = Zeroizing::new(
            text.chars()
                .filter(|c| !c.is_whitespace() && *c != '-')
                .collect::<String>(),
        );
        if !(4..=12).contains(&code.len())
            || entry.length.is_some_and(|n| n != code.len())
            || !code.bytes().all(|b| b.is_ascii_alphanumeric())
        {
            return Err(INVALID.into());
        }
        Some(code)
    };
    let pending = waiting.remove(id).ok_or(UNAVAILABLE)?;
    pending.sender.send(code).map_err(|_| UNAVAILABLE)?;
    Ok(json!({"state":"received"}))
}

pub(crate) fn wait(
    ctx: &Context,
    id: &str,
    title: &str,
    address: &str,
    length: Option<usize>,
    ttl: u64,
    finish: impl FnOnce(Option<&str>) -> bool,
) -> Result<Value> {
    let (tx, rx) = mpsc::channel();
    let until = Instant::now() + Duration::from_secs(ttl);
    let mut resume = ctx.options.clone();
    resume.attachments.clear();
    let expires_at = Utc::now().timestamp_millis() + ttl as i64 * 1000;
    let meta = json!({
        "code": {"address":address, "expiresAt":expires_at, "length":length},
        "resume":resume
    });
    let run: String = ctx
        .db
        .query_row(
            "SELECT request FROM thread_run_settings WHERE thread=?",
            [ctx.thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| UNAVAILABLE)?
        .unwrap_or_default();
    ctx.db
        .execute(
            "UPDATE thread_decisions SET state='cancelled'
         WHERE thread=? AND kind='loginCode' AND state='expired'",
            [ctx.thread],
        )
        .map_err(|_| UNAVAILABLE)?;
    PENDING.lock().map_err(|_| UNAVAILABLE)?.insert(
        id.into(),
        Pending {
            until,
            length,
            sender: tx,
        },
    );
    let result = ctx.db.execute(
        "INSERT INTO thread_decisions(id,thread,source,root,kind,prompt,choices,options)
         SELECT ?1,?2,?1,?3,'loginCode',?4,'[]',?5 WHERE NOT EXISTS(
            SELECT 1 FROM thread_decisions WHERE thread=?2 AND kind='loginCode' AND state='pending')",
        params![id,ctx.thread,run,title,meta.to_string()],
    );
    if !matches!(result, Ok(1)) {
        PENDING.lock().map_err(|_| UNAVAILABLE)?.remove(id);
        finish(None);
        return Err("인증번호 요청을 열 수 없어요. 기존 카드가 있는지 확인하세요.".into());
    }
    crate::jobs::awaiting_user(&run, true);
    (ctx.notify)(Effect::Routines);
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
                break if finish(Some(value.as_str())) {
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
    ctx.db
        .execute(
            "UPDATE thread_decisions SET state=? WHERE id=? AND state='pending'",
            params![status, id],
        )
        .map_err(|_| UNAVAILABLE)?;
    (ctx.notify)(Effect::Routines);
    Ok(json!({"status":status}))
}

fn safe_label(text: &str) -> bool {
    let text = text.trim().to_lowercase();
    !text.is_empty()
        && text.len() <= 96
        && !text.chars().any(char::is_control)
        && ![
            "password",
            "recovery",
            "backup",
            "card number",
            "credit",
            "payment",
            "transfer",
            "비밀번호",
            "복구",
            "백업",
            "카드",
            "결제",
            "송금",
            "이체",
        ]
        .iter()
        .any(|s| text.contains(s))
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("읽기 전용 대화에서는 로그인할 수 없어요.".into());
    }
    let request: Request = serde_json::from_value(args.clone()).map_err(|_| INVALID)?;
    if !safe_label(&request.service)
        || !safe_label(&request.destination)
        || request.length.is_some_and(|n| !(4..=12).contains(&n))
    {
        return Err(INVALID.into());
    }
    let org = super::organization(ctx.root, scope, &json!({"org":request.org}))?;
    let ttl = request.ttl_seconds.unwrap_or(300).clamp(1, 900);
    let ticket = format!("login-code:{}", Uuid::new_v4());
    let title = format!(
        "{} ({}) 인증번호",
        request.service.trim(),
        request.destination.trim()
    );
    let mut send: Box<dyn FnMut(Value) -> Result<Value> + '_> = match request.target {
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
                if let Value::String(code) = &mut request["args"]["code"] {
                    zeroize::Zeroize::zeroize(code);
                }
                result
            })
        }
        Target::Browser { tab_id, selector } => Box::new(move |mut args| {
            args["selector"] = json!(selector);
            crate::browser::login_code(&org, tab_id, args)
        }),
        Target::Terminal { id } => {
            if !scope.project {
                return Err(INVALID.into());
            }
            let terminals = Terminals::shared();
            let target = terminals
                .code_target(&id, &scope.space, ctx.thread)
                .map_err(|_| UNAVAILABLE)?;
            return wait(
                ctx,
                &ticket,
                &title,
                "터미널",
                request.length,
                ttl,
                |value| value.is_some_and(|code| terminals.fill_code(&id, &target, code).is_ok()),
            );
        }
    };
    let ready =
        send(json!({"ticket":ticket,"action":"code_prepare","ttl":ttl,"length":request.length}))
            .map_err(|_| UNAVAILABLE)?;
    if ready["status"] != "ready" {
        return Err(UNAVAILABLE.into());
    }
    let address = ready["address"]
        .as_str()
        .filter(|url| url.starts_with("https://"))
        .ok_or(UNAVAILABLE)?;
    let length = ready["length"]
        .as_u64()
        .map(|v| v as usize)
        .or(request.length);
    wait(ctx, &ticket, &title, address, length, ttl, |value| {
        let action = if value.is_some() {
            "code_fill"
        } else {
            "code_cancel"
        };
        send(json!({"ticket":ticket,"action":action,"code":value}))
            .is_ok_and(|v| v["status"] == "filled")
    })
}
