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
    assert_eq!(second, logs::Scanned::default());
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
    assert_eq!(res1["subscription"]["profileLabel"], "기본");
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
    let now = chrono::Utc::now();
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

    let report = super::renderer_report::report(root.path(), home.path()).unwrap();
    let json_report = serde_json::to_value(&report).unwrap();
    let profiles = json_report["profiles"].as_array().unwrap();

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

    let db_report = super::read(root.path(), Some(home.path()), now.timestamp()).unwrap();
    let db_rows = db_report["rows"].as_array().unwrap();
    assert!(db_rows
        .iter()
        .any(|r| r["provider"] == "claude" && r["source"] == "app" && r["tokens"] == 1200));
    assert!(db_rows
        .iter()
        .any(|r| r["provider"] == "claude" && r["source"] == "direct" && r["tokens"] == 500));
}
