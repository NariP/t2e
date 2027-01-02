#[path = "support/conversation_fixture.rs"]
mod conversation_fixture;
#[path = "support/deploy_fixture.rs"]
mod deploy_fixture;
#[path = "support/github_fixture.rs"]
mod github_fixture;
#[path = "support/mcp_fixture.rs"]
mod mcp_fixture;
#[path = "support/organization_fixture.rs"]
mod organization_fixture;
#[path = "support/update_fixture.rs"]
mod update_fixture;
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use t2e::{profile::ProfileRoot, workspace::model};
use tauri::{
    ipc::{CallbackFn, InvokeBody, InvokeResponseBody},
    test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY},
    webview::InvokeRequest,
    App, WebviewWindow, WebviewWindowBuilder,
};

fn runner_tools(
    root: &std::path::Path,
    thread: &str,
    options: &t2e::workspace::Options,
    calls: &Value,
) -> Result<(Vec<Value>, String), String> {
    let db = model::database(root)?;
    let mut results = vec![];
    let mut shown = String::new();
    let started = std::cell::RefCell::new(vec![]);
    for item in calls.as_array().into_iter().flatten() {
        let action = item["action"]
            .as_str()
            .ok_or("Fixture tool action required")?;
        let ctx = t2e::workspace::tools::Context {
            db: &db,
            root,
            thread,
            options,
            notify: &|effect| {
                if let t2e::workspace::tools::Effect::Start {
                    thread,
                    request,
                    text,
                    options,
                } = effect
                {
                    started.borrow_mut().push((
                        model::Turn {
                            id: thread.to_owned(),
                            request: request.to_owned(),
                            text: text.to_owned(),
                        },
                        options,
                    ));
                }
            },
            read_only: false,
        };
        let result = if action == "polish_text" {
            t2e::workspace::tools::polish_text_with(&ctx, &item["args"], |run, chosen| {
                polish_double(root, run, chosen)
            })
            .unwrap_or_else(|error| json!({"error": error}))
        } else {
            t2e::workspace::tools::call(&ctx, action, &item["args"])
        };
        if result["panel"].is_string() {
            let id = uuid::Uuid::new_v4().to_string();
            let detail = json!({
                "event": "t2e-tool",
                "id": id,
                "action": action,
                "result": result,
            });
            db.execute(
                "INSERT INTO run_activities(thread_id,request,text,detail,at)
                 VALUES(?1,coalesce((SELECT request FROM thread_run_settings WHERE thread_id=?1),?2),?3,?4,unixepoch())",
                rusqlite::params![
                    thread,
                    id,
                    format!("t2e · {action}"),
                    detail.to_string(),
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(request) = result.get("approvalRequired") {
            hold_for_approval(root, &db, thread, options, item, request)?;
        }
        if let Some(request) = result.get("questionRequired") {
            hold_for_question(root, &db, thread, options, item, request)?;
        }
        if let Some(show) = result["show"].as_str() {
            shown.push_str(&format!("\n{show}"));
        }
        if let Some(card) = result["card"].as_str() {
            shown.push_str(&format!("\n{card}"));
        }
        if let Some(error) = result["error"].as_str() {
            shown.push_str(&format!("\n{action}: {error}"));
        }
        let mut log = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(root.join("fixture-runner-tool-results.jsonl"))
            .map_err(|e| e.to_string())?;
        writeln!(
            log,
            "{}",
            json!({"action": action, "args": &item["args"], "result": &result})
        )
        .map_err(|e| e.to_string())?;
        results.push(result);
        for (turn, options) in started.borrow_mut().drain(..) {
            conversation_fixture::delegated(root, turn, *options)?;
        }
    }
    Ok((results, shown))
}
fn polish_double(
    root: &std::path::Path,
    run: model::RunContext,
    chosen: t2e::workspace::Options,
) -> Result<(String, String), String> {
    let chosen = serde_json::to_value(&chosen).map_err(|e| e.to_string())?;
    let call = json!({"prompt":run.prompt,"runner":chosen["runner"],"model":chosen["model"],"effort":chosen["effort"],"tools":run.agent.is_some()});
    let mut ledger = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(root.join("fixture-polish-calls.jsonl"))
        .map_err(|e| e.to_string())?;
    writeln!(ledger, "{call}").map_err(|e| e.to_string())?;
    Ok((
        "수요일 오후에 글을 살펴봅니다.".into(),
        format!("{}-0815", chosen["model"].as_str().unwrap_or_default()),
    ))
}
fn fixture_decision(
    db: &rusqlite::Connection,
    update: impl FnOnce(&rusqlite::Transaction<'_>) -> Result<usize, String>,
) -> Result<(), String> {
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    update(&tx)?;
    tx.commit().map_err(|error| error.to_string())
}

fn hold_for_approval(
    root: &std::path::Path,
    db: &rusqlite::Connection,
    thread: &str,
    options: &t2e::workspace::Options,
    item: &Value,
    request: &Value,
) -> Result<(), String> {
    let id = request["projectDecision"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let prompt = format!(
        "{}\n{}",
        request["title"].as_str().unwrap_or(""),
        request["details"].as_str().unwrap_or("")
    );
    let mut stored = serde_json::to_value(options).map_err(|e| e.to_string())?;
    if let Some(op) = request["operation"].as_str() {
        stored["operation"] = json!(op);
    }
    fixture_decision(db, |tx| {
        t2e::workspace::model::decisions::open(
            tx,
            t2e::workspace::model::decisions::Opening::Card,
            rusqlite::params![
                id,
                thread,
                format!("fixture-tool:{id}"),
                id,
                "approval",
                prompt.trim(),
                json!(["approve", "deny"]).to_string(),
                stored.to_string()
            ],
        )
    })?;
    let file = root.join("fixture-tool-approvals.json");
    let mut held: Value = std::fs::read(&file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_else(|| json!({}));
    let mut args = item["args"].clone();
    args["confirmToken"] = request["token"].clone();
    held[&id] =
        json!({"thread": thread, "options": options, "action": item["action"], "args": args});
    std::fs::write(&file, held.to_string()).map_err(|e| e.to_string())
}
fn hold_for_question(
    root: &std::path::Path,
    db: &rusqlite::Connection,
    thread: &str,
    options: &t2e::workspace::Options,
    item: &Value,
    request: &Value,
) -> Result<(), String> {
    let id = uuid::Uuid::new_v4().to_string();
    let labels: Vec<&Value> = request["choices"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| &c["label"])
        .collect();
    let stored = serde_json::to_value(options).map_err(|e| e.to_string())?;
    fixture_decision(db, |tx| {
        t2e::workspace::model::decisions::open(
            tx,
            t2e::workspace::model::decisions::Opening::Card,
            rusqlite::params![
                id,
                thread,
                format!("fixture-tool:{id}"),
                id,
                "question",
                request["question"].as_str().unwrap_or(""),
                json!(labels).to_string(),
                stored.to_string()
            ],
        )
    })?;
    let file = root.join("fixture-tool-approvals.json");
    let mut held: Value = std::fs::read(&file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_else(|| json!({}));
    held[&id] = json!({"thread": thread, "options": options, "action": item["action"], "args": item["args"], "field": request["field"], "choices": request["choices"]});
    std::fs::write(&file, held.to_string()).map_err(|e| e.to_string())
}
fn release_approval(root: &std::path::Path, mutation: &Value) -> Result<String, String> {
    if mutation["kind"] != "answerDecision" {
        return Ok(String::new());
    }
    let file = root.join("fixture-tool-approvals.json");
    let Ok(bytes) = std::fs::read(&file) else {
        return Ok(String::new());
    };
    let mut held: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let id = mutation["id"].as_str().unwrap_or("");
    let Some(mut entry) = held.as_object_mut().and_then(|m| m.remove(id)) else {
        return Ok(String::new());
    };
    std::fs::write(&file, held.to_string()).map_err(|e| e.to_string())?;
    if let Some(field) = entry["field"].as_str().map(str::to_owned) {
        let Some(value) = entry["choices"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|c| c["label"] == mutation["answer"])
            .map(|c| c["value"].clone())
        else {
            return Ok(String::new());
        };
        entry["args"][field] = value;
    } else if mutation["answer"] != "approve" {
        return Ok(String::new());
    }
    let options: t2e::workspace::Options =
        serde_json::from_value(entry["options"].clone()).map_err(|e| e.to_string())?;
    runner_tools(
        root,
        entry["thread"].as_str().unwrap_or(""),
        &options,
        &json!([{"action": entry["action"], "args": entry["args"]}]),
    )
    .map(|(_, shown)| shown)
}
fn answer_held(
    root: &std::path::Path,
    db: &rusqlite::Connection,
    mutation: &Value,
) -> Result<Option<Value>, String> {
    if mutation["kind"] != "answerDecision" {
        return Ok(None);
    }
    let id = mutation["id"].as_str().unwrap_or("");
    let held: Value = std::fs::read(root.join("fixture-tool-approvals.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_else(|| json!({}));
    if held.get(id).is_none() {
        return Ok(None);
    }
    let answer = mutation["answer"].as_str().unwrap_or("");
    let state = if answer == "approve" {
        "answered"
    } else {
        "denied"
    };
    fixture_decision(db, |tx| {
        t2e::workspace::model::decisions::settle(
            tx,
            t2e::workspace::model::decisions::Settlement::AnswerLive,
            rusqlite::params![state, answer, id],
        )
    })?;
    let shown = release_approval(root, mutation)?;
    if !shown.trim().is_empty() {
        let thread: String = db
            .query_row(
                "SELECT thread_id AS thread FROM thread_decisions WHERE id=?",
                [id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        db.execute(
            "INSERT INTO messages(thread_id,role,body) VALUES(?,'assistant',?)",
            rusqlite::params![thread, shown.trim()],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(Some(json!({"state": state})))
}
#[derive(Deserialize)]
struct Request {
    command: String,
    args: Value,
}
fn open_meteo(action: &t2e::artifacts::HttpAction) -> Result<Value, String> {
    match action.url.host_str() {
        Some("geocoding-api.open-meteo.com") => Ok(
            json!({"results":[{"id":1,"name":"Seoul","latitude":37.566,"longitude":126.978,"country":"South Korea"}]}),
        ),
        Some("api.open-meteo.com") => Ok(
            json!({"current":{"time":"2026-12-09T12:00","temperature_2m":15,"apparent_temperature":14,"wind_speed_10m":7,"weather_code":1},"current_units":{"temperature_2m":"°C","wind_speed_10m":"km/h"},"daily":{"time":["2026-12-09","2026-12-10","2026-12-11"],"temperature_2m_max":[16,12,9],"temperature_2m_min":[8,5,2],"precipitation_probability_max":[10,40,70]}}),
        ),
        _ => Err("Unexpected weather host".into()),
    }
}
fn weather_double(
    root: &ProfileRoot,
    action: &t2e::artifacts::HttpAction,
) -> Result<Value, String> {
    use std::io::Write;
    let mut log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(root.0.join("fixture-connector-calls.jsonl"))
        .map_err(|e| e.to_string())?;
    writeln!(log, "{}", json!({"url":action.url.as_str()})).map_err(|e| e.to_string())?;
    open_meteo(action)
}
fn connector_double(
    root: &ProfileRoot,
    action: &t2e::artifacts::HttpAction,
) -> Result<Value, String> {
    let settings = root
        .read("organizations")
        .map_err(|e| e.to_string())?
        .unwrap_or(json!({}));
    let account = t2e::organizations::connector::authorize_reference(
        &settings,
        &action.organization,
        &action.connector_id,
        &action.url,
        action.account.as_deref(),
        action.requires_auth,
    )?;
    let mut recorded = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(root.0.join("fixture-connector-calls.jsonl"))
        .map_err(|e| e.to_string())?;
    writeln!(recorded,"{}",json!({"method":action.method,"url":action.url.as_str(),"account":account,"etag":action.etag})).map_err(|e|e.to_string())?;
    match action.method {
        "CLI-GITHUB" => return Ok(json!([{"full_name":"octo/work","private":true}])),
        "CLI-GCP" => {
            return Ok(
                json!([{"projectId":"work","name":"Work project","lifecycleState":"ACTIVE"}]),
            )
        }
        "CLI-VERCEL" => {
            return Ok(json!({"projects":[{"id":"v","name":"Work site","framework":"nextjs"}]}))
        }
        "CLI-ORACLE" => {
            return Ok(
                json!({"data":[{"id":"oc1","name":"Work compartment","lifecycle-state":"ACTIVE"}]}),
            )
        }
        _ => (),
    }
    if action.url.host_str() == Some("sentry.io")
        && action.url.path() == "/api/0/organizations/work-team/projects/"
    {
        return Ok(json!([{"id":"s","name":"Work errors","platform":"javascript"}]));
    }
    if action.url.host_str() == Some("www.clarity.ms")
        && action.url.path() == "/export-data/api/v1/project-live-insights"
    {
        return Ok(
            json!([{"metricName":"Traffic","information":[{"sessions":8,"url":"omitted"}]}]),
        );
    }
    if root.0.join("fixture-support.json").is_file() {
        let settings: Value = serde_json::from_slice(
            &std::fs::read(root.0.join("fixture-support.json")).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        let id = account
            .as_deref()
            .ok_or("A fixture credential is required.")?;
        let _ =
            t2e::organizations::vault::read_secret(&root.0, &organization_fixture::TestKey, id)?;
        match action.url.host_str() {
            Some("case-db.example") => {
                return Ok(
                    json!({"reply":"The requested record is ready.","private":"Hidden internal note"}),
                )
            }
            Some("slack.com") if action.method == "GET" => {
                return Ok(
                    json!({"ok":true,"messages":[{"text":settings["text"],"ts":settings["ts"],"user":"U999"}]}),
                )
            }
            Some("slack.com")
                if action.body.as_ref().and_then(|v| v["text"].as_str())
                    != Some("The requested record is ready.") =>
            {
                return Err("Unexpected reply payload".into())
            }
            _ => (),
        }
    }
    if action.url.host_str() == Some("telegram.org") {
        let id = account.ok_or("Telegram account required")?;
        let bytes =
            t2e::organizations::vault::read_secret(&root.0, &organization_fixture::TestKey, &id)?;
        return t2e::artifacts::telegram::collect_with(&bytes, action, |_| {
            Ok(
                json!({"items":[{"peer":"channel:7","title":"Build channel","text":"Unread build notice","id":42,"date":"2026-12-09T02:00:00Z","kind":"watched"}]}),
            )
        });
    }
    if root.0.join("fixture-deploy.json").is_file() {
        return deploy_fixture::handle(&root.0, action);
    }
    match action.url.host_str() {
        Some("api.github.com") => return github_fixture::pulls(&root.0, action),
        Some("geocoding-api.open-meteo.com" | "api.open-meteo.com") => return open_meteo(action),
        Some("slack.com") if root.0.join("slack-search.json").is_file() => {
            let file =
                std::fs::read(root.0.join("slack-search.json")).map_err(|e| e.to_string())?;
            let fixture: Value = serde_json::from_slice(&file).map_err(|e| e.to_string())?;
            return match action.url.path() {
                "/api/auth.test" => Ok(json!({"ok":true,"user_id":"U1"})),
                "/api/users.info" => {
                    Ok(json!({"ok":true,"user":{"profile":{"display_name":"박민지"}}}))
                }
                "/api/search.messages" => {
                    let phrase = action
                        .url
                        .query_pairs()
                        .find(|(k, _)| k == "query")
                        .ok_or("missing Slack query")?
                        .1;
                    let key = phrase.split(" after:").next().unwrap_or("");
                    let matches = &fixture[key];
                    if !matches.is_array() {
                        return Ok(json!({"ok":false,"error":"missing_scope"}));
                    }
                    Ok(json!({"ok":true,"messages":{"matches":matches}}))
                }
                "/api/conversations.replies" => Ok(json!({"ok":false,"error":"missing_scope"})),
                "/api/chat.postMessage" => {
                    if action.body.as_ref() != fixture.get("reply") {
                        return Err("Unexpected synthetic Slack reply destination".into());
                    }
                    Ok(json!({"ok":true,"ts":"123.4"}))
                }
                _ => Err("Unexpected Slack fixture endpoint".into()),
            };
        }
        Some("slack.com") => {
            return Ok(if action.method == "POST" {
                json!({"ok":true,"ts":"reply"})
            } else {
                json!({"ok":true,"messages":[{"text":"Channel review","ts":"123.4","user":"U42"}]})
            })
        }
        Some("api.notion.com") => {
            return Ok(if action.method == "POST" {
                json!({"id":"new-comment"})
            } else {
                json!({"results":[{"id":"notion-comment","discussion_id":"5a515894-92ed-47d8-9328-0366cebee5a3","rich_text":[{"plain_text":"Page review"}]}],"has_more":false})
            })
        }
        Some(host @ ("api.minimax.io" | "api.mureka.ai")) => {
            return creative_double(root, action, host, account.as_deref())
        }
        Some("api.figma.com") => {
            return Ok(if action.method == "POST" {
                json!({"id":"new-reply"})
            } else {
                json!({"comments":[{"id":"c","message":"Design review","user":{"handle":"reviewer"}}]})
            })
        }
        _ => (),
    }
    if action.url.host_str() == Some("www.googleapis.com") {
        if action.url.path().starts_with("/gmail/v1/users/me/messages") {
            return Ok(if action.url.path().ends_with("messages") {
                json!({"messages":[{"id":"m1","threadId":"t1"}]})
            } else {
                json!({"id":"m1","threadId":"t1","snippet":"Review before Friday","labelIds":["UNREAD","IMPORTANT"],"payload":{"headers":[{"name":"Subject","value":"Fixture mail"},{"name":"From","value":"demo@example.invalid"}]}})
            });
        }
        if action.url.path().ends_with("calendarList") {
            return Ok(
                json!({"items":[{"id":"fixture","summary":"Fixture calendar","primary":true}]}),
            );
        }
        let event = json!({"id":"event","etag":"\"fixture-version\"","summary":"Team review","start":{"date":"2026-12-09"},"end":{"date":"2026-12-10"}});
        return Ok(
            if action.method == "GET" && action.url.path().ends_with("/events") {
                json!({"items":[event]})
            } else {
                event
            },
        );
    }
    if action.url.host_str() == Some("notices.example.invalid") {
        return Ok(
            json!({"items":[{"id":"notice-1","title":"Sample notice","body":"A new synthetic notice","sender":"Sample sender"}]}),
        );
    }
    if action.url.host_str() == Some("balance.example.invalid") {
        return Ok(json!({"account":{"balance":42.5}}));
    }
    if action
        .url
        .host_str()
        .is_some_and(|h| h.ends_with(".invalid"))
    {
        return Ok(json!({"result":"Fixture response"}));
    }
    Err("Unexpected mock connector target".into())
}
fn creative_double(
    root: &ProfileRoot,
    action: &t2e::artifacts::HttpAction,
    host: &str,
    account: Option<&str>,
) -> Result<Value, String> {
    let mut log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(root.0.join("fixture-generation-calls.jsonl"))
        .map_err(|e| e.to_string())?;
    writeln!(log,"{}",json!({"method":action.method,"host":host,"path":action.url.path(),"body":action.body,"account":account})).map_err(|e|e.to_string())?;
    Ok(match (host, action.method, action.url.path()) {
        ("api.mureka.ai", "GET", "/v1/account/billing") => json!({"balance":1234}),
        ("api.mureka.ai", "POST", "/v1/song/easy-generate") => json!({"id":1234}),
        ("api.mureka.ai", "GET", "/v1/song/query/1234") => {
            json!({"status":"succeeded","choices":[{"url":"https://fixture.example/audio.wav"}]})
        }
        ("api.minimax.io", "GET", "/v1/models") => json!({"data":[]}),
        ("api.minimax.io", "POST", "/v1/image_generation") => {
            json!({"base_resp":{"status_code":0},"data":{"image_urls":["https://fixture.example/slide.png"]}})
        }
        ("api.minimax.io", "POST", "/v2/video_generation") => json!({"task_id":"v1"}),
        ("api.minimax.io", "GET", "/v2/query/video_generation/v1") => {
            json!({"task":{"status":"success","content":{"url":"https://fixture.example/clip.mp4"}}})
        }
        _ => return Err("Unexpected generation request".into()),
    })
}
fn creative_download(wanted: &t2e::storage::creative::Download) -> Result<std::fs::File, String> {
    let data: &[u8] = match wanted.url.as_str() {
        "https://fixture.example/slide.png" => {
            include_bytes!("../../tests/creative/fixtures/slide.png")
        }
        "https://fixture.example/audio.wav" => {
            include_bytes!("../../tests/creative/fixtures/audio.wav")
        }
        "https://fixture.example/clip.mp4" => {
            include_bytes!("../../tests/creative/fixtures/clip.mp4")
        }
        _ => return Err("Unexpected result URL".into()),
    };
    let mut file = tempfile::tempfile().map_err(|e| e.to_string())?;
    file.write_all(data).map_err(|e| e.to_string())?;
    Ok(file)
}
fn resume_quit_runs(root: &Path, db: &mut rusqlite::Connection) -> Result<(), String> {
    let failing = root.join("fixture-resume-fail");
    for thread in model::take_resumable() {
        if failing.is_file() {
            let reason = std::fs::read_to_string(&failing).map_err(|e| e.to_string())?;
            model::resume_failed(root, &thread, reason.trim())?;
            continue;
        }
        model::followups::drain(
            db,
            &thread,
            |db, turn, options| {
                model::turn_with_options(db, turn, &options, |_| Ok("Resumed work finished".into()))
            },
            || {},
        )?;
    }
    Ok(())
}
fn quit_mid_run(root: &Path, db: &rusqlite::Connection, args: &Value) -> Result<Value, String> {
    let thread = args["thread"].as_str().ok_or("Missing thread")?;
    let request = format!("quit-{thread}");
    let state = if args["stopped"] == true {
        "failed"
    } else {
        "submitted"
    };
    let at = chrono::Utc::now().timestamp() - args["minutesAgo"].as_i64().unwrap_or(1) * 60;
    db.execute(
        "INSERT INTO deliveries(request,thread_id,text,state) VALUES(?,?,'Render the report',?)",
        rusqlite::params![request, thread, state],
    )
    .map_err(|e| e.to_string())?;
    db.execute(
        "INSERT INTO thread_run_settings(thread_id,request,settings) VALUES(?1,?2,?3) ON CONFLICT(thread_id) DO UPDATE SET request=?2,settings=?3",
        rusqlite::params![thread, request, json!({"runner":"codex","model":"","effort":null}).to_string()],
    )
    .map_err(|e| e.to_string())?;
    db.execute(
        "INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES(?,?,'Bash','render',?)",
        rusqlite::params![thread, request, at],
    )
    .map_err(|e| e.to_string())?;
    if let Some(reason) = args["failResume"].as_str() {
        std::fs::write(root.join("fixture-resume-fail"), reason).map_err(|e| e.to_string())?;
    }
    Ok(Value::Null)
}
fn bundled_simulator(root: &Path) -> Result<Value, String> {
    let installed = t2e::artifacts::handle(root, json!({"op":"list","context":null}))?;
    if installed.as_array().is_some_and(|rows| {
        rows.iter()
            .any(|r| r["origin"] == "local:bundled/simulator")
    }) {
        Ok(json!([]))
    } else {
        Err("Install the simulator add-on first.".into())
    }
}
#[tauri::command]
fn chrome_pair_start(
    root: tauri::State<'_, ProfileRoot>,
    organization_id: String,
    profile_id: String,
) -> Result<t2e::chrome::PairCode, String> {
    let package = root.0.join("chrome-extension");
    t2e::chrome::pair_start(&root, &organization_id, &profile_id, package)
}
type Forwarder = (App<MockRuntime>, WebviewWindow<MockRuntime>);
fn forwarder(path: &Path) -> Result<Forwarder, String> {
    let remote = t2e::remote::Remote::shared().clone();
    remote.set_resume(std::sync::Arc::new(|_| {}));
    let app = mock_builder()
        .manage(ProfileRoot::open(path.to_owned()).map_err(|e| e.to_string())?)
        .manage(t2e::storage::Maintenance::default())
        .manage(t2e::renderer::replies::Replies::default())
        .manage(remote)
        .invoke_handler(tauri::generate_handler![
            t2e::renderer::replies::reply_snapshot,
            t2e::remote::remote_control,
            t2e::organizations::renderer_git::session_git,
            t2e::storage::media_host::archived_preview,
            t2e::storage::media_host::archived_clean,
            t2e::workspace::stop_work,
            t2e::workspace::tools::projects::folders::workspace_project_folder,
            t2e::tickets::ticket_review,
            t2e::tickets::ticket_commit,
            t2e::tickets::ticket_cancel,
            t2e::organizations::renderer_git::code_view,
            t2e::storage::media_host::media_begin,
            t2e::storage::media_host::media_append,
            t2e::storage::media_host::media_finish,
            t2e::storage::media_host::media_abort,
            t2e::storage::media_host::media_selection,
            t2e::storage::media_host::media_list,
            t2e::storage::media_host::media_chunk,
            t2e::usage::catalog::model_catalog,
            t2e::usage::renderer_report::get_usage,
            t2e::renderer::read_app_data,
            t2e::renderer::save_app_data,
            t2e::renderer::mutate_app_record,
            t2e::renderer::feedback::message_feedback,
            t2e::onboarding::engines::engines_status,
            t2e::onboarding::profiles::runner_profiles_status,
            t2e::onboarding::profiles::runner_profile_create,
            t2e::onboarding::profiles::runner_profile_activate,
            t2e::onboarding::profiles::runner_profile_update,
            t2e::onboarding::profiles::runner_profile_logout,
            t2e::onboarding::profiles::runner_profile_delete,
            t2e::onboarding::onboarding_candidates,
            chrome_pair_start,
            t2e::chrome::chrome_pair_status,
            t2e::chrome::links::chrome_link_settings,
            t2e::chrome::chrome_pair_revoke,
            t2e::storage::creative::creative_index,
            t2e::storage::creative::creative_action,
            t2e::storage::renderer_files::attachment_image,
            t2e::storage::renderer_files::attachment_media,
            t2e::storage::renderer_files::artifact_preview,
            t2e::storage::project_host::output_chunk,
            t2e::renderer::deployment::commands::deployment_dashboard,
            t2e::renderer::deployment::commands::cloud_build_regions,
            t2e::renderer::deployment::commands::cloud_build_list,
            t2e::renderer::deployment::commands::cloud_build_prepare,
            t2e::renderer::deployment::commands::cloud_build_commit,
            t2e::renderer::deployment::commands::cloud_release_list,
            t2e::renderer::deployment::commands::cloud_release_prepare,
            t2e::renderer::deployment::commands::cloud_release_commit,
            t2e::renderer::deployment::commands::github_actions_list,
            t2e::renderer::deployment::commands::github_actions_schema,
            t2e::renderer::deployment::commands::github_actions_prepare,
            t2e::renderer::deployment::commands::github_actions_commit,
            t2e::renderer::catalog::connector_catalog,
            t2e::renderer::catalog::validate_connectors,
            t2e::renderer::catalog::import_connectors,
            t2e::renderer::catalog::add_connector,
            t2e::storage::renderer_files::project_artifacts,
            t2e::storage::sleep_settings,
            t2e::storage::sleep_manual,
            t2e::storage::system_status,
            t2e::storage::storage_notice,
            t2e::storage::storage_review,
            t2e::storage::storage_clean_reviewed,
            t2e::workspace::tools::connector_drafts::connector_draft_review,
            t2e::workspace::tools::connector_drafts::connector_draft_decide,
            t2e::workspace::tools::addon_drafts::addon_draft_review,
            t2e::workspace::tools::addon_drafts::addon_draft_decide,
            update_fixture::release_status,
            update_fixture::release_install,
            t2e::p2_commands::custom_providers_list,
            t2e::p2_commands::custom_provider_register,
            t2e::p2_commands::custom_provider_delete,
            t2e::p2_commands::custom_provider_profiles_list,
            t2e::p2_commands::custom_provider_profile_add,
            t2e::p2_commands::custom_provider_profile_switch,
            t2e::p2_commands::custom_provider_profile_delete,
            t2e::p2_commands::custom_provider_check_capabilities,
            t2e::p2_commands::workspace_build_lock_status,
            t2e::p2_commands::skill_improvement_score_candidates,
            t2e::p2_commands::skill_improvement_observe,
            t2e::p2_commands::skill_improvement_proposals,
            t2e::p2_commands::skill_improvement_verify,
            t2e::p2_commands::swarm_board_create,
            t2e::p2_commands::swarm_board_create_task,
            t2e::p2_commands::swarm_board_claim_task,
            t2e::p2_commands::swarm_board_complete_task,
            t2e::p2_commands::swarm_board_post_message,
            t2e::p2_commands::swarm_board_unread_mentions,
            t2e::p2_commands::swarm_board_ack_mentions,
            t2e::p2_commands::codemode_batch_preflight
        ])
        .build(mock_context(noop_assets()))
        .map_err(|e| e.to_string())?;
    let view = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .map_err(|e| e.to_string())?;
    Ok((app, view))
}
fn forward(
    view: &WebviewWindow<MockRuntime>,
    command: &str,
    args: &Value,
) -> Result<Value, String> {
    let reply = get_ipc_response(
        view,
        InvokeRequest {
            cmd: command.to_owned(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "tauri://localhost".parse().map_err(|_| "Bad fixture URL")?,
            body: InvokeBody::Json(args.clone()),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        },
    );
    match reply {
        Ok(InvokeResponseBody::Json(text)) => {
            serde_json::from_str(&text).map_err(|e| e.to_string())
        }
        Ok(InvokeResponseBody::Raw(bytes)) => Ok(json!(bytes)),
        Err(Value::String(error))
            if error.eq_ignore_ascii_case(&format!("command {command} not found")) =>
        {
            Err(format!("Unexpected fixture host command: {command}"))
        }
        Err(Value::String(error)) => Err(error),
        Err(error) => Err(error.to_string()),
    }
}
fn main() -> Result<(), String> {
    let mut fixed_clock = std::env::var("T2E_FIXTURE_CLOCK")
        .ok()
        .map(|at| {
            at.parse::<i64>()
                .map_err(|_| "T2E_FIXTURE_CLOCK must be whole seconds since 1970.".to_owned())
        })
        .transpose()?;
    if let Some(at) = fixed_clock {
        t2e::clock::hold_at(at);
    }
    if let Some(r) = t2e::organizations::background::headless() {
        return r;
    }
    let path = PathBuf::from(
        std::env::args_os()
            .nth(1)
            .ok_or("An empty fixture directory is required.")?,
    );
    let root = ProfileRoot::start(path).map_err(|e| e.to_string())?;
    if !root.0.join("fixture-marker").is_file() {
        return Err("Missing fixture marker".into());
    }
    if std::env::args().nth(2).as_deref() == Some("--collect-fixture") {
        let now = std::env::args()
            .nth(3)
            .ok_or("Timestamp required")?
            .parse::<i64>()
            .map_err(|e| e.to_string())?;
        let outcome = t2e::inbox::collector::collect_once(&root, now, |profile, call| {
            t2e::artifacts::run_with_transport(profile, call, |a| connector_double(profile, a))
        })?;
        println!("{outcome}");
        return Ok(());
    }
    t2e::artifacts::templates::use_folder(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../connectors/templates"),
    );
    let mut db = model::database(&root.0)?;
    resume_quit_runs(&root.0, &mut db)?;
    let (_app, real) = forwarder(&root.0)?;
    let http_root = root.0.clone();
    t2e::renderer::deployment::http::use_transport(Box::new(move |r| {
        deploy_fixture::transport(&http_root, r)
    }))?;
    t2e::renderer::deployment::use_wrapping_key(&organization_fixture::TestKey);
    let telegram = t2e::artifacts::telegram::Logins::default();
    let mut mcp = mcp_fixture::Mcp::default();
    let mut env_preview = None;
    let mut transfer = None;
    let mut pet_open = root
        .read("desktop-pet")
        .map_err(|e| e.to_string())?
        .is_some_and(|v| v["enabled"] == true);
    let git_cards = t2e::organizations::git_actions::Cards::default();
    let held = conversation_fixture::held();
    let terminals = t2e::renderer::terminals::Terminals::default();
    for line in std::io::stdin().lock().lines() {
        let reply = (|| {
            let request: Request = serde_json::from_str(&line.map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
            let args = &request.args;
            let component = args["request"].clone();
            match request.command.as_str() {
                "fixture_clock" => {
                    if fixed_clock.is_none() {
                        return Err(
                            "Start the fixture host with T2E_FIXTURE_CLOCK to move its clock."
                                .into(),
                        );
                    }
                    let at = args["at"].as_i64().ok_or("Clock time required")?;
                    t2e::clock::hold_at(at);
                    fixed_clock = Some(at);
                    Ok(json!({ "at": at }))
                }
                "usage_balances" => t2e::today::balance::run(
                    &root,
                    args["organization"]
                        .as_str()
                        .ok_or("Organization required")?,
                    serde_json::from_value(args["action"].clone()).map_err(|e| e.to_string())?,
                    |call| {
                        t2e::artifacts::run_with_transport(&root, call, |action| {
                            connector_double(&root, action)
                        })
                    },
                ),
                "fixture_proposal_scan" => t2e::today::scan_proposals_with(&mut db,args["at"].as_i64().ok_or("Synthetic date required")?,|item|{let sample=item["samples"][0]["text"].as_str().or(item["samples"][0].as_str()).ok_or("Synthetic sample required")?;Ok(json!({"same":true,"reason":"Repeated","title":sample,"summary":"Repeated request","procedure":"Repeat the saved steps."}))}).map(|next|json!(next)),
                "today_dialogue" => {
                    let data = serde_json::from_value(args["request"].clone())
                        .map_err(|e| e.to_string())?;
                    t2e::today::dialogue::respond(&mut db, &data, &[], |_| {
                        Ok("Local meeting response".into())
                    })?;
                    Ok(Value::Null)
                }
                "today_overview"=>t2e::today::overview::summary(&root,args["organization"].as_str()),
                "today_control" => t2e::today::dispatch(
                    &mut db,
                    args["organization"]
                        .as_str()
                        .ok_or("Organization required")?,
                    serde_json::from_value(args["action"].clone()).map_err(|e| e.to_string())?,
                ),
                "fixture_routine_tick"=> {
                  let at=args["at"].as_i64().ok_or("Specify fixture time")?;
                  let claimed=t2e::routines::dispatch_due(&mut db,&root.0,||at,|_|{},|turn,options|{
                    t2e::jobs::with_options(&root.0,turn,&options,false,|| {
                        let mut isolated=model::database(&root.0)?;
                        model::turn_with_options(&mut isolated,turn,&options,|_|Ok(format!("Scheduled workflow result: {}",turn.text)))
                    })
                  })?;
                  Ok(json!(claimed))
                }
                "routines_control" => t2e::routines::control(
                    &root.0,
                    args["organization"]
                        .as_str()
                        .ok_or("Organization required")?,
                    serde_json::from_value(args["action"].clone()).map_err(|e| e.to_string())?,
                ),
                "preview_artifact_git" => {
                    let url=args["url"].as_str().ok_or("Missing fixture URL")?;
                    if url!="https://private.example.invalid/sketchbook.git" || !root.0.join("fixture-private-permission").is_file(){return Err("Repository access required".into());}
                    let commit=std::fs::read_to_string(root.0.join("fixture-private-revision")).map_err(|e|e.to_string())?;
                    serde_json::to_value(t2e::artifacts::InstallPreview{origin:format!("git:{url}"),bundle:t2e::artifacts::at_commit(&root.0.join("fixture-private-repository"),&commit)?,commit:Some(commit)}).map_err(|e|e.to_string())
                },
                "pick_artifact_folder" => serde_json::to_value(t2e::artifacts::preview_folder(
                    &root.0.join("fixture-package"),
                )?)
                .map_err(|e| e.to_string()),
                "fixture_thread_activity" => db.execute("UPDATE thread_activity SET updated_at=unixepoch(?1) WHERE thread_id=?2",[args["updated"].as_str().ok_or("Specify fixture time")?,args["id"].as_str().ok_or("Specify thread")?]).map(|n|json!(n)).map_err(|e|e.to_string()),
                "fixture_archive_tick" => t2e::workspace::model::delegation::archive_due(&db,args["at"].as_i64().ok_or("Specify fixture time")?).map(|n|json!(n)),
                "fixture_report_tick" => t2e::today::report_tick(&mut db,args["at"].as_i64().ok_or("Specify fixture time")?).map(|next|json!(next)),
                "fixture_flow_autonomy"=> {
                    let count:i64=db.query_row("SELECT count(*) FROM bot_auto a JOIN bot_flow_jobs j ON a.origin='completed:'||j.request",[],|r|r.get(0)).map_err(|e|e.to_string())?;
                    Ok(json!(count))
                }
                "bot_flow"=>t2e::flows::handle(&root.0,args["thread"].as_str().ok_or("Missing thread")?,serde_json::from_value(args["action"].clone()).map_err(|e|e.to_string())?,|turn,opts|{
                    let mut flow=model::database(&root.0)?;
                    model::turn_with_options(&mut flow,turn,&opts,|_|{
                        if turn.text.starts_with("Ask first"){Ok(format!("```t2e-decision\n{}\n```",json!({"kind":"question","prompt":"Which tone?","choices":["Formal","Casual"]})))}else if turn.text.starts_with("Design report"){Ok("Design result for report".into())}else if turn.text.starts_with("Review design"){Ok("Peer review passed".into())}else if turn.text.starts_with("Fail once") && std::fs::read(root.0.join("flow-attempted")).map_or(0,|b|b.len())<2{let seen=std::fs::read(root.0.join("flow-attempted")).map_or(0,|b|b.len());std::fs::write(root.0.join("flow-attempted"),vec![b'1';seen+1]).unwrap();Err("Synthetic failure".into())}else{Ok("Step result".into())}
                    })
                }),
                "artifact_market" =>t2e::artifacts::market::handle_with_recommended(serde_json::from_value(component).map_err(|e|e.to_string())?,||match std::fs::read(root.0.join("fixture-recommended.json")){
                    Ok(bytes)=>serde_json::from_slice(&bytes).map_err(|e|e.to_string()),Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Ok(json!({"schemaVersion":1,"name":"Recommended packages","packages":[]})),Err(e)=>Err(e.to_string())
                },|repo,commit,path|{
                    if repo=="https://private.example.invalid/sketchbook.git"&&root.0.join("fixture-private-permission").is_file(){return Ok(t2e::artifacts::InstallPreview{origin:format!("git:{repo}"),commit:Some(commit.to_owned()),bundle:t2e::artifacts::at_commit_at(&root.0.join("fixture-private-repository"),commit,path)?});}
                    let market=match repo{"https://market-a.example.invalid/repo.git"=>"a","https://market-b.example.invalid/repo.git"=>"b",_=>return Err("Unknown fixture repository".into())};
                    Ok(t2e::artifacts::InstallPreview{origin:format!("git:{repo}"),commit:Some(commit.to_owned()),bundle:t2e::artifacts::at_commit_at(&root.0.join(format!("fixture-market-{market}")),commit,path)?})
                }),
                "artifact_script" => t2e::artifacts::script::handle(&root,serde_json::from_value(component).map_err(|e|e.to_string())?,|call|t2e::artifacts::run_with_transport(&root,call,|action|connector_double(&root,action))),
                "mcp_connections" => mcp.invoke(&root.0,args),
                "mcp_login" => {
                    mcp.sign_in(args["server"].as_str().ok_or("Server required")?)?;
                    terminals.open_shell(&root.0, args["projectId"].as_str().ok_or("Project required")?, Path::new("/bin/sh"), &[], &organization_fixture::TestKey, &[], t2e::language::Language::read(&root.0)).map(Value::String)
                }
                "google_import_client" => Ok(json!(true)),
                "google_receipts" => Ok(json!([])),
                "google_authorize" => {
                    let service = match args["service"].as_str() {
                        Some("gmail" | "gmailEdit") => "google-gmail",
                        Some("calendarRead" | "calendarEdit") => "google-calendar",
                        _ => return Err("Invalid Google permission".into()),
                    };
                    let receipt: t2e::artifacts::google::Receipt = serde_json::from_value(json!({
                        "id":uuid::Uuid::new_v4(),"org":args["organization"],
                        "label":args["label"],"connector":args["connector"],"service":service
                    })).map_err(|e|e.to_string())?;
                    serde_json::to_value(receipt).map_err(|e|e.to_string())
                }
                "google_cancel" => Ok(Value::Null),
                "telegram_account"=>telegram.handle(&root.0,args["organization"].as_str().ok_or("Missing org")?,serde_json::from_value(args["connector"].clone()).map_err(|e|e.to_string())?,serde_json::from_value(args["action"].clone()).map_err(|e|e.to_string())?,|op,_,_|Ok(match op{
                  "begin"=>json!({"stage":"code","session":"native-only","phoneCodeHash":"fixture"}),
                  "code"=>json!({"stage":"password","session":"native-only"}),
                  "password"=>json!({"stage":"consent","session":"native-only","choices":[{"peer":"channel:7","title":"Build channel"}]}),
                  _=>return Err("Invalid fixture Telegram login operation".into()),
                }),|id,bytes|t2e::organizations::vault::write_secret(&root.0,&organization_fixture::TestKey,id,bytes)),

                "project_background"=>t2e::organizations::background::handle(&root.0,args["thread"].as_str().ok_or("Missing thread")?,serde_json::from_value(args["action"].clone()).map_err(|e|e.to_string())?,&std::env::current_exe().map_err(|e|e.to_string())?),
                "project_git_action" => git_cards.handle(
                    &root.0,
                    args["thread"].as_str().ok_or("Thread required")?,
                    serde_json::from_value(args["action"].clone()).map_err(|e| e.to_string())?,
                    |r|github_fixture::transfer(&root.0,r),
                ),
                "terminal_start" => {
                    if args["provider"] != "shell" || !args["sessionId"].is_null() || args["permission"] != "ask" || args["remoteControl"] == true {
                        return Err("Unexpected fixture terminal request".into());
                    }
                    terminals.open_shell(&root.0, args["projectId"].as_str().ok_or("Project required")?, Path::new("/bin/sh"), &[], &organization_fixture::TestKey, &serde_json::from_value::<Vec<t2e::organizations::terminal_keys::Selection>>(if args["envSecrets"].is_null() { json!([]) } else { args["envSecrets"].clone() }).map_err(|e| e.to_string())?, t2e::language::Language::read(&root.0)).map(Value::String)
                }
                "terminal_list" => {
                    let project = args["projectId"].as_str().ok_or("Project required")?;
                    serde_json::to_value(terminals.list_in(project, t2e::language::Language::read(&root.0))?).map_err(|error| error.to_string())
                }
                "terminal_read" => {
                    let id = args["id"].as_str().ok_or("Terminal required")?;
                    let since = args["since"].as_u64().ok_or("Offset required")?;
                    serde_json::to_value(terminals.read_in(id, since, t2e::language::Language::read(&root.0))?).map_err(|error| error.to_string())
                }
                "terminal_write" => terminals.write_in(args["id"].as_str().ok_or("Terminal required")?, args["text"].as_str().ok_or("Text required")?, t2e::language::Language::read(&root.0)).map(|_| Value::Null),
                "terminal_resize" => terminals.resize(args["id"].as_str().ok_or("Terminal required")?, args["cols"].as_u64().ok_or("Columns required")? as u16, args["rows"].as_u64().ok_or("Rows required")? as u16, t2e::language::Language::read(&root.0)).map(|_| Value::Null),
                "terminal_close" => terminals.close_in(args["id"].as_str().ok_or("Terminal required")?, t2e::language::Language::read(&root.0)).map(|_| Value::Null),
                "dev_servers" => t2e::workspace::dev_servers::manage(
                    &root.0,
                    &std::env::current_dir().map_err(|e| e.to_string())?.join(".out/agent-bridge/dev-servers.mjs").canonicalize().map_err(|e| e.to_string())?,
                    args["thread"].as_str().ok_or("Thread required")?,
                    args["action"].as_str().ok_or("Action required")?,
                    args["id"].as_str(),
                ),
                "project_git" => t2e::organizations::project_git::handle(
                    &root.0,
                    args["thread"].as_str().ok_or("Thread ID required")?,
                    args["action"].as_str().ok_or("Action required")?,
                    args["path"].as_str(),
                ),
                "run_artifact_action" => {
                    t2e::artifacts::run_with_transport(&root, args["call"].clone(), |action| {
                        connector_double(&root, action)
                    })
                }
                "external_choose" => {
                    let path = root.0.join("synthetic-conversation.jsonl");
                    t2e::external_logs::attach(&root.0,args["project"].as_str().ok_or("missing project")?,&path).map(Value::String)
                },
                "external_sources" => t2e::external_logs::list(&root.0,args["project"].as_str().ok_or("missing project")?).map(Value::Array),
                "external_stop" => t2e::external_logs::stop(&root.0,args["project"].as_str().ok_or("missing project")?,args["thread"].as_str().ok_or("missing thread")?).map(|_|Value::Null),
                "search_external_sessions" => t2e::external_logs::search(&root.0,args["projectId"].as_str().ok_or("missing projectId")?,args["provider"].as_str().ok_or("missing provider")?,args["search"].as_str().unwrap_or(""),args["cursor"].as_str()),
                "sync_external_session" => t2e::external_logs::sync_one(&root.0,args["sessionId"].as_str().ok_or("missing sessionId")?),
                "fixture_external_tick" => t2e::external_logs::sync_all(&root.0).map(|(_,changed)|Value::Bool(changed)),
                "runner_skills" => t2e::external_logs::skills::list_for(&root,args["project"].as_str().map(str::to_owned),args["runner"].as_str().ok_or("missing runner")?.into()).map(Value::Array),
                "runner_commands" => t2e::external_logs::skills::commands_for(&root,args["project"].as_str().map(str::to_owned),args["runner"].as_str().ok_or("missing runner")?.into()).map(Value::Array),
                "runner_skill_change" => t2e::external_logs::skills::handle(&root,args["project"].as_str().map(str::to_owned),args["runner"].as_str().ok_or("missing runner")?.into(),serde_json::from_value(args["change"].clone()).map_err(|e|e.to_string())?),
                "artifact_library" => t2e::artifacts::handle(
                    &root.0,
                    serde_json::from_value(component).map_err(|e| e.to_string())?,
                ),
                "choose_vault_transfer"=>{let preview=t2e::organizations::vault_transfer::Transfer::review(&root.0,&root.0.join("transfer-source"))?;let value=preview.summary();transfer=Some(preview);Ok(value)},
                "apply_vault_transfer"=>{let p=transfer.as_ref().ok_or("Missing selected source")?;if p.summary()["ticket"]!=args["ticket"]{return Err("Bad ticket".into())}p.apply(&root.0,&organization_fixture::TestKey,&organization_fixture::TestKey,&serde_json::from_value::<Vec<String>>(args["ids"].clone()).map_err(|e|e.to_string())?)?;Ok(Value::Null)},
                "vault_control" | "choose_env_credentials" | "choose_password_csv"
                | "import_env_credentials"
                | "store_key" => {
                    organization_fixture::invoke(&root.0, &mut env_preview, &request.command, args)
                }
                "jobs_control" if args["action"]["kind"]=="worker"=>{
                    let action=serde_json::from_value(args["action"]["request"].clone()).map_err(|e|e.to_string())?;
                    t2e::jobs::worker::run_with(&root.0,action,&|alias,input|{
                        if alias!="fixture-worker"{return Err("Unknown fixture worker".into());}
                        let binary=std::env::var_os("T2E_FIXTURE_WORKER_BIN").ok_or("No synthetic worker binary configured")?;
                        let mut cmd=std::process::Command::new(binary);
                        cmd.arg("rpc").env_clear().env("T2E_WORKER_ROOT",root.0.join("server"));
                        cmd.env("T2E_WORKER_DOCKER",std::env::var_os("T2E_WORKER_DOCKER").unwrap_or_else(||root.0.join("no-docker").into()));
                        if let Some(at)=fixed_clock{cmd.env("T2E_WORKER_CLOCK",at.to_string());}
                        let mut proc=cmd.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).spawn().map_err(|e|e.to_string())?;
                        serde_json::to_writer(proc.stdin.take().ok_or("Missing fixture RPC stdin")?,&input).map_err(|e|e.to_string())?;
                        let out=proc.wait_with_output().map_err(|e|e.to_string())?;
                        let response:Value=serde_json::from_slice(&out.stdout).map_err(|e|e.to_string())?;
                        if response["ok"]==true{Ok(response["value"].clone())}else{Err(response["error"].as_str().unwrap_or("Worker test RPC error").into())}
                    })
                }
                "jobs_control" if args["action"]["kind"]=="stall" || args["action"]["kind"]=="status" => {
                    let minutes=if args["action"]["kind"]=="stall" {Some(args["action"]["minutes"].as_i64().ok_or("Expected minutes")?)}else{None};
                    Ok(json!({"jobs":[],"stallMinutes":t2e::jobs::stall_policy(&db,minutes)?}))
                }
                "usage_refresh_quota" => {
                    let runner=serde_json::from_value(args["runner"].clone()).map_err(|e|e.to_string())?;
                    let cmd=std::process::Command::new(root.0.join("quota-command"));
                    t2e::usage::quota::refresh(&root.0,runner,cmd,1_900_000_000)
                }
                "pet_set" => {
                    let enabled = args["enabled"].as_bool().ok_or("Invalid state")?;
                    if enabled {
                        t2e::desktop_pet::require(&root)?;
                    }
                    t2e::desktop_pet::save_window_preference(&root,enabled)?;
                    pet_open = enabled;
                    Ok(json!(enabled))
                }
                "weather_places" => t2e::artifacts::weather::request("places", json!({"query":args["query"],"language":args["language"]}), |call| weather_double(&root, call)),
                "weather_forecast" => t2e::artifacts::weather::request("forecast", json!({"latitude":args["latitude"],"longitude":args["longitude"]}), |call| weather_double(&root, call)),
                "weather_location"=>{
                    if root.0.join("deny-location").is_file(){return Err("Location access was denied".into());}
                    Ok(json!({"latitude":37.56,"longitude":126.98}))
                }
                "pet_status" => {
                    t2e::desktop_pet::require(&root)?;
                    let mut data = t2e::desktop_pet::snapshot(&root)?;
                    data["enabled"] = json!(pet_open);
                    Ok(data)
                }
                "pet_open" => {
                    t2e::desktop_pet::require(&root)?;
                    t2e::desktop_pet::target(
                        &root,
                        args["thread"].as_str().ok_or("Missing conversation")?,
                    )
                }
                "pet_drag" => Ok(Value::Null),
                "change_events_active" => Ok(json!(t2e::changes::is_active())),
                "collector_status" => serde_json::to_value(t2e::inbox::collector::status(
                    &db,
                    args["organization"].as_str().ok_or("Organization missing")?,
                )?).map_err(|error| error.to_string()),
                "collector_set" => serde_json::to_value(t2e::inbox::collector::set_enabled(
                    &root,
                    args["organization"].as_str().ok_or("Organization missing")?,
                    args["enabled"].as_bool().ok_or("Enabled required")?,
                    |_| Ok(()),
                )?).map_err(|error| error.to_string()),
                "inbox_action" => t2e::inbox::act(
                    &root,
                    serde_json::from_value(component).map_err(|e| e.to_string())?,
                ),
                "inbox_sync" => t2e::inbox::sync_with(
                    &root,
                    args["organization"]
                        .as_str()
                        .ok_or("Organization required")?,
                    args["id"].as_str().ok_or("Source ID required")?,
                    |call| {
                        t2e::artifacts::run_with_transport(&root, call, |a| {
                            connector_double(&root, a)
                        })
                    },
                )
                .map(|v| json!(v)),
                "inbox_reply" => t2e::inbox::reply_with(
                    &root,
                    args["organization"]
                        .as_str()
                        .ok_or("Organization required")?,
                    args["ticket"].as_str().ok_or("Ticket required")?,
                    |call| {
                        t2e::artifacts::run_with_transport(&root, call, |a| {
                            connector_double(&root, a)
                        })
                    },
                )
                .map(|_| Value::Null),
                "workspace_query" => model::conditional_query(
                    &db,
                    serde_json::from_value(component).map_err(|e| e.to_string())?,
                    args["summary"]==true,
                    args["known"].as_str(),
                ),
                "workspace_mutate" => {
                    let first = match component["kind"].as_str() {
                        Some("queueControl") => component["op"] == "first",
                        Some("queueSubmission") => component["first"] == true,
                        _ => false,
                    };
                    if let Some(done) = answer_held(&root.0, &db, &component)? {
                        return Ok(done);
                    }
                    let thread = component["thread"].as_str().map(str::to_owned);
                    let id = component["id"].as_i64();
                    let value = t2e::workspace::model::mutate(
                        &mut db,
                        serde_json::from_value(component.clone()).map_err(|e| e.to_string())?,
                    )?;
                    release_approval(&root.0, &component)?;
                    if let (true, Some(thread), Some(id)) =
                        (first, thread, id.or_else(|| value["id"].as_i64()))
                    {
                        held.steer(&db, &thread, id)?;
                    }
                    Ok(value)
                }
                "workspace_drain" if held.holds(args["id"].as_str().unwrap_or("")) => Ok(Value::Null),
                "workspace_drain" => {
                    let id = args["id"].as_str().ok_or("Missing thread")?;
                    model::followups::recover(&db, id)?;
                    model::followups::drain(
                        &mut db,
                        id,
                        |db, turn, opts| model::turn_with_options(db, turn, &opts, |ctx| {
                            conversation_fixture::record(&root.0, &turn.id, &turn.text, &ctx, &opts);
                            conversation_fixture::reply(&root.0, &turn.text).map(|_| "Local runner response".into())
                        }),
                        || {},
                    )?;
                    Ok(Value::Null)
                }
                "workspace_review" => {
                    t2e::workspace::review::run(&root.0,serde_json::from_value(component).map_err(|e|e.to_string())?,|_,ctx,runner|{
                        let record=json!({"runner":runner,"readOnly":ctx.cwd.is_none(),"prompt":ctx.prompt});
                        let mut ledger=std::fs::OpenOptions::new().create(true).append(true).open(root.0.join("review-calls.jsonl")).map_err(|e|e.to_string())?;
                        writeln!(ledger,"{record}").map_err(|e|e.to_string())?;
                        Ok(if record["runner"]=="claude"{"Claude finding"}else{"Codex confirmed the Claude finding"}.to_owned())
                    })?;Ok(Value::Null)
                }
                "fixture_bot_tick" => {
                    let profile=root.0.clone();
                    t2e::today::dispatch_bot_task(&profile,&mut db,false,|turn,options,_delegated|{
                        let mut store=model::database(&profile)?;
                        model::turn_with_options(&mut store,turn,&options,|_|{
                            let (_,shown)=runner_tools(&profile,&turn.id,&options,&args["tools"])?;
                            Ok(format!("{}{shown}",args["reply"].as_str().ok_or("Missing local model response")?))
                        })
                    }).map(|next|json!(next))
                }
                "fixture_bot_turn" => {
                    let turn:model::Turn=serde_json::from_value(args["turn"].clone()).map_err(|e|e.to_string())?;
                    let options:t2e::workspace::Options=serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).map_err(|e|e.to_string())?;
                    let mut replay = json!({"tools": []});
                    model::turn(&mut db,&turn,|ctx|{
                        for part in args["expectedPrompt"].as_array().into_iter().flatten() {
                            if !ctx.prompt.contains(part.as_str().ok_or("Expected a fixture string")?){return Err("The current bot rules or history are absent from the replay.".into());}
                        }
                        if args["usageLimit"] == true {
                            return Err(t2e::workspace::USAGE_LIMIT.into());
                        }
                        let (results,shown)=runner_tools(&root.0,&turn.id,&options,&args["tools"])?;
                        replay = json!({
                            "tools": results,
                            "prompt": ctx.prompt,
                            "org": ctx.agent.as_ref().map(|agent| &agent.org),
                        });
                        Ok(format!("{}{shown}",args["reply"].as_str().ok_or("Missing captured reply")?))
                    })?;
                    Ok(replay)
                }
                "workspace_run" => {
                    let turn:model::Turn = serde_json::from_value(component).map_err(|e| e.to_string())?;
                    let opts:t2e::workspace::Options = serde_json::from_value(args["options"].clone())
                        .map_err(|e| e.to_string())?;
                    if turn.text.starts_with("Fixture long run") {
                        return held.start(&root.0, turn, opts).map(|_| Value::Null);
                    }
                    let result=model::turn_with_options(&mut db, &turn, &opts, |ctx| {
                        conversation_fixture::record(&root.0, &turn.id, &turn.text, &ctx, &opts);
                        if let Some(reply) = conversation_fixture::scripted(&root.0, &turn.text) {
                            return Ok(reply);
                        }
                        if turn.text.contains("Fixture fails") {
                            return conversation_fixture::reply(&root.0, &turn.text);
                        }
                        if !args["tools"].is_null() {
                            let (_,shown)=runner_tools(&root.0,&turn.id,&opts,&args["tools"])?;
                            return Ok(format!("Local runner response{shown}"));
                        }
                        let script=root.0.join("fixture-runner-tools.json");
                        if script.is_file() {
                            let plan:Value=serde_json::from_slice(&std::fs::read(&script).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
                            if !plan[turn.text.as_str()].is_null() {
                                let (_,shown)=runner_tools(&root.0,&turn.id,&opts,&plan[turn.text.as_str()])?;
                                return Ok(format!("Local runner response{shown}"));
                            }
                        }
                        let card = match turn.text.as_str() {
                            "내 캘린더에 워크숍 일정 잡아줘" if ctx.prompt.contains("t2e-calendar")=>return Ok(format!("```t2e-calendar\n{}\n```",json!({"action":"create","details":{"calendarId":"primary","summary":"Workshop","start":"2026-12-09","end":"2026-12-10"}}))),
                            "Fixture exhausted subscription"=>return Err(t2e::workspace::USAGE_LIMIT.into()),
                            "Fixture search project deadline"=>return Ok(format!("```t2e-memory\n{}\n```",json!({"op":"search","query":"fixture deadline"}))),
                            "Fixture request project memory"=>return Ok(format!("```t2e-memory\n{}\n```",json!({"op":"remember","category":"decision","text":"Issue the second proof."}))),
                            "Fixture approval request" => {
                                json!({"kind":"approval","prompt":"Proceed with the review?"})
                            }
                            "Fixture multiple-choice question" => {
                                json!({"kind":"question","prompt":"Which day?","choices":["Thursday","Friday"]})
                            }
                            _ => return Ok("Local runner response".into()),
                        };
                        Ok(format!("```t2e-decision\n{card}\n```"))
                    });
                    model::fallback::continue_if_needed(&mut db,&turn,result,|db,next,options|model::turn_with_options(db,next,&options,|ctx|{conversation_fixture::record(&root.0,&next.id,&next.text,&ctx,&options);if root.0.join("fixture-alternate-limited").is_file(){return Err(t2e::workspace::USAGE_LIMIT.into())}Ok("Alternate runner finished".into())}))?;
                    Ok(Value::Null)
                }
                "language_pack_status" => {
                    let settings = root.read("onboarding").map_err(|e| e.to_string())?.unwrap_or_default();
                    Ok(json!({"connected":false,"total":0,"packs":[],"active":settings["language"].as_str().unwrap_or("en"),"job":null,"error":null}))
                }
                "choose_language" => {
                    let code = args["code"].as_str().ok_or("Missing language")?;
                    if !matches!(code, "en" | "ko") {
                        return Err("Unsupported fixture language".into());
                    }
                    let mut state = root.read("onboarding").map_err(|e| e.to_string())?.unwrap_or(json!({}));
                    state["language"] = json!(code);
                    root.write("onboarding",&state).map_err(|e|e.to_string())?;
                    Ok(Value::Null)
                }
                "read_profile_section" => Ok(root
                    .read(args["section"].as_str().ok_or("Section required")?)
                    .map_err(|e| e.to_string())?
                    .unwrap_or(Value::Null)),
                "write_profile_section" => {
                    root.save(
                        args["section"].as_str().ok_or("Section required")?,
                        &args["value"],
                    )
                    .map_err(|e| e.to_string())?;
                    Ok(Value::Null)
                }
                "browser_control" => {
                    conversation_fixture::note(&root.0, "browser_control", args);
                    Ok(Value::Null)
                }
                "browser_chrome_import" => {
                    conversation_fixture::note(&root.0, "browser_chrome_import", args);
                    let doubles: Value = serde_json::from_slice(
                        &std::fs::read(root.0.join("fixture-chrome-import.json"))
                            .map_err(|_| "No synthetic Chrome folder")?,
                    )
                    .map_err(|e| e.to_string())?;
                    match &doubles[args["action"]["kind"].as_str().ok_or("Missing action")?] {
                        Value::String(refusal) => Err(refusal.clone()),
                        Value::Null => Err("Unexpected Chrome import action".into()),
                        reply => Ok(reply.clone()),
                    }
                }
                "onboarding_connect" => Ok(Value::Null),
                "fixture_extension_pair" => {
                    let mut stream =
                        std::os::unix::net::UnixStream::connect(t2e_chrome_host::socket(&root.0)?)
                            .map_err(|e| e.to_string())?;
                    t2e_chrome_host::write_frame(
                        &mut stream,
                        &json!({"protocol":1,"action":"pair","code":args["code"]}),
                    )?;
                    t2e_chrome_host::read_frame(&mut stream)
                }
                "fixture_quit_mid_run" => quit_mid_run(&root.0, &db, args),
                "fixture_creative_tick" => t2e::storage::creative::tick_with(
                    &root,
                    args["now"].as_i64().ok_or("Synthetic time required")?,
                    |call| t2e::artifacts::run_with_transport(&root, call, |a| connector_double(&root, a)),
                    creative_download,
                )
                .map(|n| json!(n)),
                "fixture_bundled_addons" => t2e::simulator::install(&root.0).map(|_| Value::Null),
                "simulator_control" => bundled_simulator(&root.0),
                "media_selection" | "media_list" => forward(&real, &request.command, args).or_else(|_| Ok(json!([]))),
                command => conversation_fixture::boundary(&root.0, command, args)
                    .unwrap_or_else(|| forward(&real, command, args)),
            }
        })();
        let envelope = match reply {
            Ok(value) => json!({"result":value}),
            Err(error) => json!({"error":error}),
        };
        writeln!(std::io::stdout().lock(), "{envelope}").map_err(|e| e.to_string())?;
    }
    Ok(())
}
