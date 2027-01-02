use super::*;
use serde_json::json;
use std::fs;
#[test]
fn app_receipts_and_seven_day_log_selection_do_not_double_count_or_store_conversation_text() {
    let profile = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let now = chrono::DateTime::parse_from_rfc3339("2026-12-09T09:00:00Z")
        .unwrap()
        .timestamp();
    let mut db = open(profile.path()).unwrap();
    let claude = json!({"type":"result","result":"private fixture text","session_id":"app-session","usage":{"input_tokens":7,"output_tokens":3},"modelUsage":{"claude-sonnet-4-5":{"inputTokens":7,"outputTokens":3}},"total_cost_usd":0.01});
    record_app(
        &db,
        crate::onboarding::RunnerId::Claude,
        "",
        &claude.to_string(),
        now,
    )
    .unwrap();
    let path = home.path().join(".codex/sessions");
    fs::create_dir_all(&path).unwrap();
    let records = [
        json!({"type":"session_meta","payload":{"id":"direct-session"}}),
        json!({"type":"turn_context","payload":{"model":"gpt-5.4"}}),
        json!({"type":"event_msg","timestamp":"2026-12-09T08:00:00Z","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":90,"cached_input_tokens":20,"output_tokens":10}},"rate_limits":{"primary":{"used_percent":42,"window_minutes":300,"resets_at":now+500}}}}),
        json!({"type":"event_msg","timestamp":"2026-12-09T08:05:00Z","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":99,"cached_input_tokens":22,"output_tokens":11}}}}),
    ];
    let raw = records
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(path.join("one.jsonl"), raw).unwrap();
    scan(&mut db, home.path(), now).unwrap();
    scan(&mut db, home.path(), now).unwrap();
    let report = report(&db, now).unwrap();
    let rows = report["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(
        rows.iter().find(|r| r["source"] == "direct").unwrap()["tokens"],
        110
    );
    assert_eq!(
        rows.iter().find(|r| r["source"] == "app").unwrap()["tokens"],
        10
    );
    assert_eq!(report["limits"][0]["used"], 42.0);
    assert!(!report.to_string().contains("private fixture text"));
    assert!(report["limits"][0]["resetsAt"].is_number());
}

#[test]
fn official_subscription_controls_return_only_normalized_windows_and_never_start_billable_turns() {
    use std::{os::unix::fs::PermissionsExt, process::Command};
    let profile = tempfile::tempdir().unwrap();
    let fake = profile.path().join("official-cli-fixture");
    fs::write(&fake,r#"#!/usr/bin/python3
import json,os,sys
args=sys.argv[1:]
assert 'OPENAI_API_KEY' not in os.environ
if args==['usage']:
    print('Gemini Models\tfive hour\t85%\t2031-01-01T00:00:00Z')
elif args[0]=='app-server':
    a=json.loads(input());assert a['method']=='initialize';print(json.dumps({'id':a['id'],'result':{}}),flush=True)
    assert json.loads(input())['method']=='initialized'
    r=json.loads(input());assert r['method']=='account/rateLimits/read'
    print(json.dumps({'id':r['id'],'result':{'accountId':'private-fixture-account','rateLimitsByLimitId':{'codex':{'primary':{'usedPercent':34.5,'resetsAt':1924992000}}}}}),flush=True)
else:
    assert '--strict-mcp-config' in args and '--tools' in args
    for command in ['initialize','get_usage']:
        r=json.loads(input());assert r['type']=='control_request' and r['request']['subtype']==command
        data={'rate_limits_available':True,'rate_limits':{'seven_day':{'utilization':29,'resets_at':'2031-01-01T00:00:00Z'}},'extra':'private-fixture-account'} if command=='get_usage' else {}
        print(json.dumps({'type':'control_response','response':{'subtype':'success','request_id':r['request_id'],'response':data}}),flush=True)
"#).unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
    let at = 1_900_000_000;
    for (runner, who, usage) in [
        (crate::onboarding::RunnerId::Codex, "codex", 34.5),
        (crate::onboarding::RunnerId::Claude, "claude", 29.0),
        (crate::onboarding::RunnerId::Gemini, "gemini", 15.0),
    ] {
        let mut cmd = Command::new(&fake);
        cmd.env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("OPENAI_API_KEY", "synthetic");
        let status = quota::refresh(profile.path(), runner, cmd, at).unwrap();
        assert!(status["limits"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["provider"] == who && r["used"] == usage && r["resetsAt"] == 1924992000i64));
        assert!(status["rows"].as_array().unwrap().is_empty());
        assert!(!status.to_string().contains("private-fixture-account"));
    }
}

#[test]
fn repeated_usage_scans_parse_no_unchanged_log_and_only_the_bytes_appended_since() {
    use std::io::Write;
    let profile = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let now = chrono::DateTime::parse_from_rfc3339("2026-12-09T09:00:00Z")
        .unwrap()
        .timestamp();
    let mut db = open(profile.path()).unwrap();
    let claude = home.path().join(".claude/projects/p");
    let codex = home.path().join(".codex/sessions");
    fs::create_dir_all(&claude).unwrap();
    fs::create_dir_all(&codex).unwrap();
    let assistant = |id: &str, tokens: u64| {
        json!({"type":"assistant","timestamp":"2026-12-09T08:00:00Z","sessionId":"s","message":{"id":id,"model":"claude-sonnet-4-5","usage":{"input_tokens":tokens,"output_tokens":0}}}).to_string() + "\n"
    };
    let count = |input: u64| {
        json!({"type":"event_msg","timestamp":"2026-12-09T08:00:00Z","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":input,"output_tokens":0}}}}).to_string() + "\n"
    };
    fs::write(claude.join("a.jsonl"), assistant("m1", 5)).unwrap();
    fs::write(
        codex.join("b.jsonl"),
        [
            json!({"type":"session_meta","payload":{"id":"direct"}}).to_string() + "\n",
            json!({"type":"turn_context","payload":{"model":"gpt-5.4"}}).to_string() + "\n",
            count(100),
        ]
        .concat(),
    )
    .unwrap();
    let first = scan(&mut db, home.path(), now).unwrap();
    assert_eq!(first.files, 2);
    let second = scan(&mut db, home.path(), now).unwrap();
    assert_eq!(
        second,
        logs::Scanned {
            checked: 2,
            ..Default::default()
        }
    );
    let codex_size = fs::metadata(codex.join("b.jsonl")).unwrap().len();
    let appended = count(130);
    let rest = count(150);
    let partial = &rest[..20];
    let mut log = fs::OpenOptions::new()
        .append(true)
        .open(codex.join("b.jsonl"))
        .unwrap();
    log.write_all(appended.as_bytes()).unwrap();
    log.write_all(partial.as_bytes()).unwrap();
    drop(log);
    let third = scan(&mut db, home.path(), now).unwrap();
    assert_eq!(third.files, 1);
    assert_eq!(third.bytes, (appended.len() + partial.len()) as u64);
    let mut log = fs::OpenOptions::new()
        .append(true)
        .open(codex.join("b.jsonl"))
        .unwrap();
    log.write_all(&rest.as_bytes()[partial.len()..]).unwrap();
    drop(log);
    let fourth = scan(&mut db, home.path(), now).unwrap();
    assert_eq!(fourth.files, 1);
    assert_eq!(
        fourth.bytes,
        fs::metadata(codex.join("b.jsonl")).unwrap().len() - codex_size - appended.len() as u64
    );
    let report = report(&db, now).unwrap();
    let tokens = |provider: &str| {
        report["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["provider"] == provider)
            .unwrap()["tokens"]
            .clone()
    };
    assert_eq!(tokens("codex"), 150);
    assert_eq!(tokens("claude"), 5);
}

#[test]
fn quota_snapshots_stay_isolated_per_active_profile() {
    use std::{os::unix::fs::PermissionsExt, process::Command};
    let root = tempfile::tempdir().unwrap();
    let fake = root.path().join("fake-claude");
    fs::write(
        &fake,
        r#"#!/usr/bin/python3
import json, os, sys
cfg = os.environ.get('CLAUDE_CONFIG_DIR', '')
util = 18.0 if cfg.endswith('prof_claude_default') else 77.0
for command in ['initialize', 'get_usage']:
    r = json.loads(input())
    data = {'rate_limits_available': True, 'rate_limits': {'five_hour': {'utilization': util, 'resets_at': '2031-01-01T00:00:00Z'}}} if command == 'get_usage' else {}
    print(json.dumps({'type': 'control_response', 'response': {'subtype': 'success', 'request_id': r['request_id'], 'response': data}}), flush=True)
"#,
    )
    .unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();

    let first = crate::onboarding::profiles::active_profile(root.path(), RunnerId::Claude).unwrap();
    let second = crate::onboarding::profiles::create_profile(
        root.path(),
        RunnerId::Claude,
        "회사",
        None,
        false,
    )
    .unwrap();

    let mut cmd1 = Command::new(&fake);
    cmd1.env_clear().env("PATH", "/usr/bin:/bin");
    let res1 = quota::refresh(root.path(), RunnerId::Claude, cmd1, 1_900_000_000).unwrap();
    assert_eq!(res1["subscription"]["profileId"], first.id);
    assert_eq!(res1["subscription"]["profileLabel"], "Default");
    assert_eq!(
        res1["subscription"]["rateLimitsByLimitId"]["claude"]["primary"]["usedPercent"],
        18.0
    );

    crate::onboarding::profiles::activate_profile(root.path(), RunnerId::Claude, &second.id)
        .unwrap();
    let mut cmd2 = Command::new(&fake);
    cmd2.env_clear().env("PATH", "/usr/bin:/bin");
    let res2 = quota::refresh(root.path(), RunnerId::Claude, cmd2, 1_900_000_010).unwrap();
    assert_eq!(res2["subscription"]["profileId"], second.id);
    assert_eq!(res2["subscription"]["profileLabel"], "회사");
    assert_eq!(
        res2["subscription"]["rateLimitsByLimitId"]["claude"]["primary"]["usedPercent"],
        77.0
    );

    let limits = res2["limits"].as_array().unwrap();
    assert!(limits
        .iter()
        .any(|r| r["profileId"] == first.id && r["used"] == 18.0));
    assert!(limits
        .iter()
        .any(|r| r["profileId"] == second.id && r["used"] == 77.0));
}

#[test]
fn report_breaks_down_isolated_profiles_separately_from_direct_terminal_usage() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    crate::profile::ProfileRoot(root.path().to_owned())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    let now = crate::test_support::moment();
    let iso_now = now.to_rfc3339();

    let work = crate::onboarding::profiles::create_profile(
        root.path(),
        RunnerId::Claude,
        "회사",
        Some("company"),
        true,
    )
    .unwrap();
    let personal = crate::onboarding::profiles::create_profile(
        root.path(),
        RunnerId::Codex,
        "개인",
        Some("personal"),
        false,
    )
    .unwrap();

    let work_logs = work.dir.join("projects/sample");
    fs::create_dir_all(&work_logs).unwrap();
    fs::write(
        work_logs.join("w.jsonl"),
        json!({
            "type": "assistant",
            "timestamp": iso_now,
            "sessionId": "isolated-claude-sess",
            "requestId": "req-1",
            "message": {
                "id": "m-work",
                "model": "claude-sonnet-4-5",
                "usage": { "input_tokens": 1000, "output_tokens": 200 }
            }
        })
        .to_string()
            + "\n",
    )
    .unwrap();

    let codex_iso = personal.dir.join("sessions/2026");
    fs::create_dir_all(&codex_iso).unwrap();
    fs::write(
        codex_iso.join("rollout.jsonl"),
        [
            json!({"type":"session_meta","payload":{"id":"isolated-codex-sess"}}),
            json!({"type":"turn_context","payload":{"model":"gpt-6-astra"}}),
            json!({
                "type":"event_msg",
                "timestamp": iso_now,
                "payload":{
                    "type":"token_count",
                    "info":{
                        "total_token_usage":{"input_tokens":500,"cached_input_tokens":0,"output_tokens":50},
                        "last_token_usage":{"input_tokens":500}
                    }
                }
            }),
        ]
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n")
            + "\n",
    )
    .unwrap();

    let term_claude = home.path().join(".claude/projects/direct");
    fs::create_dir_all(&term_claude).unwrap();
    fs::write(
        term_claude.join("d.jsonl"),
        json!({
            "type": "assistant",
            "timestamp": iso_now,
            "sessionId": "terminal-only-sess",
            "requestId": "req-term",
            "message": {
                "id": "m-term",
                "model": "claude-sonnet-4-5",
                "usage": { "input_tokens": 400, "output_tokens": 100 }
            }
        })
        .to_string()
            + "\n",
    )
    .unwrap();

    let report =
        super::renderer_report::report_at(root.path(), home.path(), crate::test_support::moment())
            .unwrap();
    let json_report = serde_json::to_value(&report).unwrap();
    let profiles = json_report["profiles"].as_array().unwrap();
    assert_eq!(
        json_report["insights"]["hotspots"]["runner"][0]["inputTokens"],
        1400
    );
    assert_eq!(
        json_report["insights"]["hotspots"]["runner"][1]["inputTokens"],
        500
    );

    assert!(profiles.iter().any(|p| {
        p["kind"] == "profile"
            && p["profileId"] == work.id
            && p["label"] == "회사"
            && p["orgId"] == "company"
            && p["tokens"]["input"] == 1000
    }));
    assert!(profiles.iter().any(|p| {
        p["kind"] == "profile"
            && p["profileId"] == personal.id
            && p["label"] == "개인"
            && p["orgId"] == "personal"
            && p["tokens"]["input"] == 500
    }));
    assert!(profiles.iter().any(|p| {
        p["kind"] == "terminal" && p["label"] == "터미널 직접 사용" && p["tokens"]["input"] == 400
    }));

    let claude_row = json_report["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["provider"] == "claude")
        .unwrap();
    assert_eq!(claude_row["tokens"]["input"], 1400);
    assert_eq!(claude_row["appTokens"]["input"], 1000);

    let app_only = super::read(root.path(), None, now.timestamp()).unwrap();
    assert!(!app_only["insights"]
        .to_string()
        .contains("terminal-only-sess"));
    assert_eq!(
        app_only["insights"]["hotspots"]["runner"][0]["inputTokens"],
        1000
    );
    assert!(app_only["rows"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row["source"] == "app"));
    let db_report = super::read(root.path(), Some(home.path()), now.timestamp()).unwrap();
    let db_rows = db_report["rows"].as_array().unwrap();
    assert!(db_rows
        .iter()
        .any(|r| r["provider"] == "claude" && r["source"] == "app" && r["tokens"] == 1200));
    assert!(db_rows
        .iter()
        .any(|r| r["provider"] == "claude" && r["source"] == "direct" && r["tokens"] == 500));
}

#[test]
fn insights_use_disjoint_input_buckets_and_ignore_duplicate_receipts() {
    let profile = tempfile::tempdir().unwrap();
    let db = open(profile.path()).unwrap();
    let raw = [
        json!({"type":"thread.started","thread_id":"s1"}),
        json!({"type":"turn.completed","usage":{"input_tokens":50000,"cached_input_tokens":30000,"cache_write_input_tokens":5000,"output_tokens":700}}),
        json!({"type":"turn.completed","usage":{"input_tokens":10000,"cached_input_tokens":9000,"output_tokens":300}}),
    ].map(|v| v.to_string()).join("\n");
    for _ in 0..2 {
        record_app(&db, RunnerId::Codex, "gpt-6-astra", &raw, 1_900_000_000).unwrap();
    }
    let result = report(&db, 1_900_000_000).unwrap();
    let insights = &result["insights"];
    assert_eq!(insights["cacheHitRate"], 0.65);
    let top = &insights["hotspots"]["runner"][0];
    assert_eq!(top["targetId"], "codex");
    assert_eq!(top["inputTokens"], 16000);
    assert_eq!(top["cacheReadTokens"], 39000);
    assert_eq!(top["cacheWriteTokens"], 5000);
    assert_eq!(top["outputTokens"], 1000);
    assert_eq!(top["sharePct"], 100.0);
    assert_eq!(top["turns"], 2);
    assert_eq!(insights["turn1Alerts"][0]["totalInputTokens"], 50000);
    assert_eq!(insights["turn1Alerts"][0]["inputTokens"], 15000);
    assert_eq!(insights["cacheAlerts"], json!([]));
}

fn receipt(db: &Connection, session: &str, at: i64, turns: &[(u64, u64, u64)]) {
    let mut raw = json!({"type":"thread.started","thread_id":session}).to_string();
    for (input, read, write) in turns {
        raw.push('\n');
        raw.push_str(
            &json!({"type":"turn.completed","usage":{
                "input_tokens":input,"cached_input_tokens":read,"cache_write_input_tokens":write
            }})
            .to_string(),
        );
    }
    record_app(db, RunnerId::Codex, "gpt-6-astra", &raw, at).unwrap();
}

#[test]
fn insights_detect_low_hits_and_consecutive_writes_only_within_one_session() {
    let root = tempfile::tempdir().unwrap();
    let db = open(root.path()).unwrap();
    let at = 1_900_000_000;
    let burst = (10000, 7500, 2500);
    let hit = (10000, 10000, 0);
    receipt(&db, "bust", at, &[burst, burst]);
    receipt(&db, "low", at, &[(100, 64, 0); 3]);
    receipt(&db, "boundary", at, &[(100, 65, 0); 3]);
    receipt(&db, "short", at, &[(100, 0, 0); 2]);
    receipt(&db, "gap", at, &[burst, hit, burst]);
    receipt(&db, "other", at, &[burst]);
    let result = report(&db, at).unwrap();
    let insights = &result["insights"];
    let alerts = insights["cacheAlerts"].as_array().unwrap();
    let sessions: Vec<_> = alerts
        .iter()
        .filter(|a| a["entity"] == "sessionId")
        .collect();
    assert_eq!(sessions.len(), 2);
    assert_eq!(sessions[0]["targetId"], "bust");
    assert_eq!(sessions[0]["reason"], "writeBurst");
    assert_eq!(sessions[1]["targetId"], "low");
    assert_eq!(sessions[1]["reason"], "lowHitRate");
    assert_eq!(sessions[1]["cacheHitRate"], 0.64);
    assert!(insights["recommendations"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["targetId"] == "bust"
            && r["category"] == "writeBurst"
            && r["severity"] == "warning"
            && r["message"].is_string()));
    assert_eq!(*insights, report(&db, at).unwrap()["insights"]);
}

#[test]
fn insights_attribute_delegated_sessions_and_count_explicit_log_signals_once() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let mut db = open(root.path()).unwrap();
    db.execute_batch("
        INSERT INTO spaces(id,kind,name,org) VALUES('b','bot','fixture','org'),('p','project','fixture','org');
        INSERT INTO threads(id,space_id,title) VALUES('parent','b','fixture'),('child','p','fixture');
        INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES('req','parent','child','private fixture');
        INSERT INTO thread_sessions(thread_id,runner,remote) VALUES('child','codex','linked');
    ").unwrap();
    let dir = home.path().join(".codex/sessions");
    fs::create_dir_all(&dir).unwrap();
    let now = crate::test_support::moment();
    let mut lines = vec![json!({"type":"session_meta","payload":{"id":"linked"}})];
    for kind in [
        "token_count",
        "retry",
        "error",
        "user_correction",
        "context_compacted",
        "token_count",
    ] {
        let count = lines.len() as u64 * 50000;
        lines.push(json!({"type":"event_msg","timestamp":now.to_rfc3339(),"payload":{
            "type":kind,"message":"private fixture","info":{"total_token_usage":{"input_tokens":count}}
        }}));
    }
    let data = lines
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(dir.join("run.jsonl"), &data).unwrap();
    fs::write(dir.join("copy.jsonl"), &data).unwrap();
    scan(&mut db, home.path(), now.timestamp()).unwrap();
    let result = report(&db, now.timestamp()).unwrap();
    let insights = &result["insights"];
    for (kind, id) in [
        ("botId", "b"),
        ("projectId", "p"),
        ("sessionId", "linked"),
        ("runner", "codex"),
    ] {
        let row = &insights["hotspots"][kind][0];
        assert_eq!(row["targetId"], id);
        assert_eq!(row["turns"], 2);
        assert_eq!(row["inputTokens"], 300000);
        assert_eq!(row["retries"], 1);
        assert_eq!(row["errors"], 1);
        assert_eq!(row["corrections"], 1);
        assert!(insights["compactionStats"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["entity"] == kind
                && s["targetId"] == id
                && s["compactions"] == 1
                && s["perTurn"] == 0.5));
    }
    assert_eq!(insights["turn1Alerts"].as_array().unwrap().len(), 1);
    assert_eq!(insights["turn1Alerts"][0]["botId"], "b");
    assert!(!insights.to_string().contains("private fixture"));
}

#[test]
fn insights_rank_before_limiting_and_keep_both_window_boundaries() {
    let root = tempfile::tempdir().unwrap();
    let db = open(root.path()).unwrap();
    receipt(&db, "old", 9, &[(90000, 0, 0)]);
    receipt(&db, "a", 10, &[(40000, 0, 0)]);
    receipt(&db, "b", 12, &[(40000, 20000, 0)]);
    receipt(&db, "new", 13, &[(90000, 0, 0)]);
    let config = insights::Config {
        top_n: 1,
        min_turns: 1,
        cache_threshold: 0.5,
        turn1_threshold: 39999,
        ..Default::default()
    };
    db.pragma_update(None, "query_only", true).unwrap();
    let result = insights::analyze(&db, 10, 12, &config).unwrap();
    assert_eq!(result["cacheHitRate"], 0.25);
    let sessions = result["hotspots"]["sessionId"].as_array().unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["targetId"], "a");
    assert_eq!(sessions[0]["sharePct"], 50.0);
    assert_eq!(sessions[0]["estimatedUsd"], 0.4);
    assert_eq!(result["turn1Alerts"].as_array().unwrap().len(), 2);
    assert_eq!(result["cacheAlerts"].as_array().unwrap().len(), 2);
    let default = insights::analyze(&db, 10, 12, &Default::default()).unwrap();
    assert_eq!(default["turn1Alerts"], json!([]));
    let empty = insights::analyze(&db, 14, 15, &config).unwrap();
    assert_eq!(empty["cacheHitRate"], Value::Null);
    assert_eq!(empty["hotspots"]["runner"], json!([]));
    assert_eq!(empty["recommendations"], json!([]));
    assert!(insights::analyze(&db, 15, 14, &config).is_err());
}

#[test]
fn insights_keep_claude_sessions_separate_and_prefer_log_turns_to_receipts() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let mut db = open(root.path()).unwrap();
    let now = crate::test_support::moment();
    let dir = home.path().join(".claude/projects");
    fs::create_dir_all(&dir).unwrap();
    let assistant = |sid: &str, id: &str, input: u64| {
        json!({
            "type":"assistant","timestamp":now.to_rfc3339(),"sessionId":sid,
            "message":{"id":id,"model":"fixture","usage":{
                "input_tokens":input,"cache_read_input_tokens":10000,
                "cache_creation_input_tokens":5000,"cache_creation":{"ephemeral_1h_input_tokens":3000}
            }}
        })
    };
    let log = [
        assistant("a","first",1),
        assistant("a","first",1),
        assistant("b","second",30000),
        json!({"type":"system","subtype":"compact_boundary","sessionId":"b","timestamp":now.to_rfc3339()}),
    ].map(|v|v.to_string()).join("\n");
    fs::write(dir.join("messages.jsonl"), log).unwrap();
    let receipt = json!({"session_id":"a","usage":{"input_tokens":50000}});
    record_app(
        &db,
        RunnerId::Claude,
        "fixture",
        &receipt.to_string(),
        now.timestamp(),
    )
    .unwrap();
    scan(&mut db, home.path(), now.timestamp()).unwrap();
    let result = report(&db, now.timestamp()).unwrap();
    let insights = &result["insights"];
    let runner = &insights["hotspots"]["runner"][0];
    assert_eq!(runner["turns"], 2);
    assert_eq!(runner["inputTokens"], 30001);
    assert_eq!(runner["cacheWriteTokens"], 10000);
    assert_eq!(runner["cacheReadTokens"], 20000);
    assert_eq!(runner["compactions"], 1);
    assert!(runner["estimatedUsd"].is_null());
    assert_eq!(insights["turn1Alerts"][0]["sessionId"], "b");
    assert_eq!(insights["turn1Alerts"].as_array().unwrap().len(), 1);
}

#[test]
fn insights_keep_turn_numbers_across_window_and_group_codex_updates() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let mut db = open(root.path()).unwrap();
    let now = crate::test_support::moment();
    let dir = home.path().join(".codex/sessions");
    fs::create_dir_all(&dir).unwrap();
    let count = |at: chrono::DateTime<chrono::Utc>, input: u64| {
        json!({
            "type":"event_msg","timestamp":at.to_rfc3339(),
            "payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":input}}}
        })
    };
    let data = [
        json!({"type":"session_meta","payload":{"id":"active"}}),
        json!({"type":"turn_context","payload":{"turn_id":"first"}}),
        count(now - chrono::Duration::days(9), 10000),
        json!({"type":"turn_context","payload":{"turn_id":"second"}}),
        count(now, 70000),
        count(now, 80000),
    ]
    .map(|v| v.to_string())
    .join("\n");
    fs::write(dir.join("turns.jsonl"), data).unwrap();
    scan(&mut db, home.path(), now.timestamp()).unwrap();
    let result = report(&db, now.timestamp()).unwrap();
    let insights = &result["insights"];
    assert_eq!(insights["turn1Alerts"], json!([]));
    let top = &insights["hotspots"]["runner"][0];
    assert_eq!(top["turns"], 1);
    assert_eq!(top["inputTokens"], 70000);
}

#[test]
fn insights_require_detail_and_rollback_incomplete_receipts() {
    let root = tempfile::tempdir().unwrap();
    let db = open(root.path()).unwrap();
    db.execute_batch(
        "
        INSERT INTO usage_events(provider,source,event,session,model,at,tokens,usd) VALUES('codex','app','legacy:0','legacy','fixture',10,80000,NULL);
        CREATE TEMP TRIGGER reject_detail BEFORE INSERT ON usage_details
        BEGIN SELECT RAISE(ABORT,'fixture'); END;
    ",
    )
    .unwrap();
    let raw = json!({"session_id":"fresh","usage":{"input_tokens":90000}});
    assert!(record_app(&db, RunnerId::Claude, "fixture", &raw.to_string(), 10).is_err());
    let events: i64 = db
        .query_row("SELECT COUNT(*) FROM usage_events", [], |row| row.get(0))
        .unwrap();
    assert_eq!(events, 1);
    let result = insights::analyze(&db, 10, 10, &Default::default()).unwrap();
    assert!(result["cacheHitRate"].is_null());
    assert_eq!(result["turn1Alerts"], json!([]));
    db.execute_batch("DROP TRIGGER reject_detail").unwrap();
    receipt(&db, "legacy", 10, &[(80000, 72000, 0)]);
    let recovered = insights::analyze(&db, 10, 10, &Default::default()).unwrap();
    assert_eq!(recovered["cacheHitRate"], 0.9);
    assert_eq!(recovered["hotspots"]["runner"][0]["inputTokens"], 8000);
}

#[test]
fn insights_keep_failures_without_tokens_out_of_cache_and_app_metrics() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let mut db = open(root.path()).unwrap();
    let now = crate::test_support::moment();
    let dir = home.path().join(".codex/sessions");
    fs::create_dir_all(&dir).unwrap();
    let data = [
        json!({"type":"session_meta","payload":{"id":"failed"}}),
        json!({"type":"event_msg","timestamp":now.to_rfc3339(),"payload":{"type":"error","message":"fixture text"}}),
    ].map(|v|v.to_string()).join("\n");
    fs::write(dir.join("error.jsonl"), data).unwrap();
    scan(&mut db, home.path(), now.timestamp()).unwrap();
    let result = report(&db, now.timestamp()).unwrap();
    let insights = &result["insights"];
    assert!(insights["cacheHitRate"].is_null());
    assert_eq!(insights["cacheAlerts"], json!([]));
    assert_eq!(insights["hotspots"]["runner"], json!([]));
    assert_eq!(insights["recommendations"][0]["category"], "reliability");
    assert_eq!(insights["recommendations"][0]["targetId"], "failed");
    assert!(!result.to_string().contains("fixture text"));
    let app_only = read(root.path(), None, now.timestamp()).unwrap();
    assert_eq!(app_only["insights"]["recommendations"], json!([]));
}

#[test]
fn seven_day_report_backfills_only_unpriced_events_with_known_details() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let db = open(root.path()).unwrap();
    for (event, model, usd) in [
        ("fill", "claude-fable-5-2", None),
        ("keep", "claude-fable-5-2", Some(0.777)),
        ("unknown", "unknown", None),
        ("missing", "claude-fable-5-2", None),
    ] {
        db.execute(
            "INSERT INTO usage_events(provider,source,event,session,model,at,tokens,usd) VALUES('claude','app',?,'s',?,unixepoch(),1000,?)",
            params![event, model, usd],
        )
        .unwrap();
        if event != "missing" {
            db.execute("INSERT INTO usage_details(event_id,turn,from_log,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens) SELECT id,1,0,1000,0,0,0 FROM usage_events WHERE provider='claude' AND source='app' AND event=?",[event]).unwrap();
        }
    }
    let cost = |key| {
        db.query_row("SELECT usd FROM usage_events WHERE event=?", [key], |r| {
            r.get::<_, Option<f64>>(0)
        })
        .unwrap()
    };
    for _ in 0..2 {
        let report =
            renderer_report::report_at(root.path(), home.path(), crate::test_support::moment())
                .unwrap();
        assert_eq!(cost("fill"), Some(0.008));
        assert_eq!(cost("keep"), Some(0.777));
        assert_eq!(cost("unknown"), None);
        assert_eq!(cost("missing"), None);
        let prices: Value = serde_json::from_str(include_str!("pricing.json")).unwrap();
        assert_eq!(report.pricing_date, prices["checkedDate"]);
    }
}

#[test]
fn profile_cost_keeps_known_amounts_regardless_of_model_order() {
    let known = "claude-sonnet-4-6";
    for (models, amount, partial) in [
        ([known, "unknown"], Some(0.003), true),
        (["unknown", known], Some(0.003), true),
        (["unknown", "unknown"], None, true),
        ([known, known], Some(0.006), false),
    ] {
        let root = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let profile = crate::onboarding::profiles::create_profile(
            root.path(),
            RunnerId::Claude,
            "Fixture",
            None,
            true,
        )
        .unwrap();
        let dir = profile.dir.join("projects/sample");
        fs::create_dir_all(&dir).unwrap();
        let lines = models.iter().enumerate().map(|(i,model)|json!({
            "type":"assistant","timestamp":crate::test_support::moment().to_rfc3339(),"sessionId":"test",
            "requestId":format!("r{i}"),"message":{"id":format!("m{i}"),"model":model,"usage":{"input_tokens":1000}}
        }).to_string()).collect::<Vec<_>>().join("\n");
        fs::write(dir.join("usage.jsonl"), format!("{lines}\n")).unwrap();
        let report =
            renderer_report::report_at(root.path(), home.path(), crate::test_support::moment())
                .unwrap();
        let entry = report
            .profiles
            .iter()
            .find(|p| p.profile_id.as_ref() == Some(&profile.id))
            .unwrap();
        assert_eq!(entry.estimated_usd, amount);
        assert_eq!(json!(entry)["hasUnpriced"], partial);
    }
}

#[test]
fn codex_long_prompt_is_charged_even_if_the_recorded_delta_is_small() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join(".codex/sessions");
    fs::create_dir_all(&dir).unwrap();
    let lines = [
        json!({"type":"session_meta","payload":{"id":"long"}}),
        json!({"type":"turn_context","payload":{"model":"gpt-6-astra"}}),
        json!({"type":"event_msg","timestamp":crate::test_support::moment().to_rfc3339(),"payload":{
            "type":"token_count","info":{
                "total_token_usage":{"input_tokens":1000},
                "last_token_usage":{"input_tokens":272001}
            }
        }}),
    ]
    .map(|v| v.to_string())
    .join("\n");
    fs::write(dir.join("session.jsonl"), format!("{lines}\n")).unwrap();
    let report =
        renderer_report::report_at(root.path(), home.path(), crate::test_support::moment())
            .unwrap();
    assert_eq!(report.rows[0].estimated_usd, Some(0.02));
    let db = open(root.path()).unwrap();
    let usd: Option<f64> = db
        .query_row(
            "SELECT usd FROM usage_events WHERE session='long'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(usd, report.rows[0].estimated_usd);
    let profile = crate::onboarding::profiles::create_profile(
        root.path(),
        RunnerId::Codex,
        "Fixture",
        None,
        true,
    )
    .unwrap();
    let archive = profile.dir.join("archived_sessions");
    fs::create_dir_all(&archive).unwrap();
    fs::copy(dir.join("session.jsonl"), archive.join("session.jsonl")).unwrap();
    let repeated =
        renderer_report::report_at(root.path(), home.path(), crate::test_support::moment())
            .unwrap();
    assert_eq!(repeated.rows[0].requests, 1);
    assert_eq!(repeated.profiles[0].profile_id.as_ref(), Some(&profile.id));
}

#[test]
fn parity_report_does_not_reparse_completed_log_bytes() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join(".claude/projects/a");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("usage.jsonl");
    let line = |id: &str| {
        format!(
            "{}\n",
            json!({"type":"assistant","timestamp":crate::test_support::moment().to_rfc3339(),"sessionId":"s","requestId":id,
        "message":{"id":id,"model":"claude-sonnet-4-6","usage":{"input_tokens":1000,"cache_creation_input_tokens":100,"cache_creation":{"ephemeral_1h_input_tokens":60}}}})
        )
    };
    let first = line("one");
    fs::write(&path, &first).unwrap();
    let report = || {
        renderer_report::report_at(root.path(), home.path(), crate::test_support::moment()).unwrap()
    };
    let initial = report();
    assert_eq!(initial.rows[0].tokens.cache_write_hour, 60);
    let mut writer = open(root.path()).unwrap();
    let write = writer
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    let idle = report();
    write.rollback().unwrap();
    assert_eq!(idle.files_scanned, 1);
    assert_eq!(idle.rows[0].requests, 1);
    let mut file = fs::OpenOptions::new().write(true).open(&path).unwrap();
    use std::io::Write;
    file.write_all(&vec![b' '; first.len()]).unwrap();
    file.write_all(line("two").as_bytes()).unwrap();
    let appended = report();
    assert_eq!(appended.rows[0].requests, 2);
    assert_eq!(appended.rows[0].tokens.cache_write_hour, 120);
}

#[test]
fn parity_legacy_report_keeps_profile_and_cost_without_reopening_logs() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let profile = crate::onboarding::profiles::create_profile(
        root.path(),
        RunnerId::Claude,
        "Fixture",
        None,
        true,
    )
    .unwrap();
    let db = open(root.path()).unwrap();
    db.execute("INSERT INTO usage_events(provider,source,event,session,model,at,tokens,usd) VALUES('claude','app','s:m','s','claude-sonnet-4-6',?,1000,0.006)",[crate::test_support::NOW]).unwrap();
    db.execute(
        "INSERT INTO usage_details(event_id,turn,from_log,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens) SELECT id,1,1,0,0,0,1000 FROM usage_events WHERE provider='claude' AND source='app' AND event='s:m'",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO usage_cursors VALUES('fixture','old',?)",
        [json!({"profile_id":profile.id,"turns":{"s":{"number":1}}}).to_string()],
    )
    .unwrap();
    let report =
        renderer_report::report_at(root.path(), home.path(), crate::test_support::moment())
            .unwrap();
    assert_eq!(report.files_scanned, 0);
    assert_eq!(report.profiles[0].profile_id.as_ref(), Some(&profile.id));
    assert_eq!(report.profiles[0].estimated_usd, Some(0.006));
}

#[test]
fn insight_recommendations_follow_the_display_language() {
    let advice = |language: &str| {
        let root = tempfile::tempdir().unwrap();
        crate::profile::ProfileRoot(root.path().to_owned())
            .write("onboarding", &json!({ "language": language }))
            .unwrap();
        let db = open(root.path()).unwrap();
        receipt(&db, "a", 10, &[(90000, 0, 0)]);
        let config = insights::Config {
            turn1_threshold: 1,
            ..Default::default()
        };
        let result = insights::analyze(&db, 10, 10, &config).unwrap();
        result["recommendations"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["category"] == "turn1Bloat")
            .unwrap()["message"]
            .clone()
    };
    assert_eq!(
        advice("en"),
        "Trim the shared instructions in the first turn and load project memory and tool descriptions only when needed."
    );
    assert_eq!(
        advice("ko"),
        "첫 턴의 공통 지침을 줄이고 프로젝트 기억과 도구 설명은 필요할 때 불러오세요."
    );
}

#[test]
fn usage_report_labels_and_warnings_follow_the_display_language() {
    let labels = |language: &str| {
        let root = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        crate::profile::ProfileRoot(root.path().to_owned())
            .write("onboarding", &json!({ "language": language }))
            .unwrap();
        let dir = home.path().join(".claude/projects/fixture");
        std::fs::create_dir_all(&dir).unwrap();
        let line = json!({
            "type": "assistant",
            "timestamp": crate::test_support::moment().to_rfc3339(),
            "sessionId": "term",
            "message": {"id": "m-term", "model": "claude-sonnet-4-5",
                "usage": {"input_tokens": 400, "output_tokens": 100}}
        });
        std::fs::write(dir.join("term.jsonl"), format!("{line}\n{{broken\n")).unwrap();
        let report =
            renderer_report::report_at(root.path(), home.path(), crate::test_support::moment())
                .unwrap();
        let json_report = serde_json::to_value(&report).unwrap();
        (
            json_report["profiles"][0]["label"].clone(),
            json_report["warnings"].clone(),
        )
    };
    assert_eq!(
        labels("en"),
        (
            json!("Terminal use outside T2E"),
            json!([
                "Entries left out because they are still being written or in another format: 1."
            ])
        )
    );
    assert_eq!(
        labels("ko"),
        (
            json!("터미널 직접 사용"),
            json!(["기록 중이거나 형식이 다른 1개 항목은 제외했습니다."])
        )
    );
}
