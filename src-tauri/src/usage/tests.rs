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
    record_app(&db, "claude", "", &claude.to_string(), now).unwrap();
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
