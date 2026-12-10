use super::{super::USAGE_LIMIT, Stream};
use crate::onboarding::RunnerId;
use serde_json::json;

#[test]
fn main_assistant_text_streams_in_order_and_usage_uses_only_last_request() {
    let mut reader = Stream::new(RunnerId::Claude);
    let events = [
        json!({"type":"stream_event","event":{"delta":{"type":"text_delta","text":"First "}}}),
        json!({"type":"stream_event","parent_tool_use_id":"child","event":{"delta":{"type":"text_delta","text":"CHILD"}}}),
        json!({"type":"stream_event","event":{"delta":{"type":"thinking_delta","thinking":"SECRET"}}}),
        json!({"type":"stream_event","event":{"delta":{"type":"text_delta","text":"reply"}}}),
        json!({"type":"assistant","message":{"model":"model-a","usage":{"input_tokens":50,"cache_read_input_tokens":100,"cache_creation_input_tokens":50}}}),
        json!({"type":"assistant","parent_tool_use_id":"child","message":{"model":"other","usage":{"input_tokens":50}}}),
        json!({"type":"result","is_error":false,"result":"First reply","modelUsage":{"model-a":{"contextWindow":1000,"inputTokens":5600}}}),
    ];
    let mut pieces = Vec::new();
    for event in events {
        reader.accept(event, &mut |_, piece| pieces.push(piece.to_owned()));
    }
    assert_eq!(pieces, ["First ", "reply"]);
    assert_eq!(reader.finish(true).unwrap(), "First reply");
    assert_eq!(reader.meter.used, Some(200));
    assert_eq!(reader.meter.window, Some(1000));
    assert_eq!(reader.meter.cached, Some(100));
    assert_eq!(reader.meter.input, Some(200));
}

#[test]
fn limit_requires_a_structural_terminal_failure_before_assistant_text() {
    let mut reader = Stream::new(RunnerId::Claude);
    reader.accept(
        json!({"type":"rate_limit_event","rate_limit_info":{"status":"rejected"}}),
        &mut |_, _| {},
    );
    reader.accept(
        json!({"type":"result","is_error":true,"result":"private text"}),
        &mut |_, _| {},
    );
    assert_eq!(reader.finish(false).unwrap_err(), USAGE_LIMIT);
    let mut reader = Stream::new(RunnerId::Codex);
    reader.accept(
        json!({"type":"item.updated","item":{"id":"i","type":"agent_message","text":"Reply"}}),
        &mut |_, _| {},
    );
    reader.accept(
        json!({"type":"turn.failed","error":{"code":"usage_limit_reached"}}),
        &mut |_, _| {},
    );
    assert_ne!(reader.finish(false).unwrap_err(), USAGE_LIMIT);
    let mut reader = Stream::new(RunnerId::Codex);
    reader.accept(
        json!({"type":"turn.failed","error":{"message":"usage_limit_reached PRIVATE"}}),
        &mut |_, _| {},
    );
    let failure = reader.finish(false).unwrap_err();
    assert_ne!(failure, USAGE_LIMIT);
    assert!(!failure.contains("PRIVATE"));
}
#[test]
fn codex_does_not_substitute_round_totals_and_gemini_excludes_tool_steps() {
    let mut codex = Stream::new(RunnerId::Codex);
    codex.accept(json!({"method":"thread/tokenUsage/updated","params":{"tokenUsage":{"total":{"totalTokens":9999},"last":{"totalTokens":100,"inputTokens":80,"cachedInputTokens":40},"modelContextWindow":200}}}),&mut |_,_|{});
    codex.accept(
        json!({"type":"turn.completed","usage":{"input_tokens":5000,"cached_input_tokens":2500}}),
        &mut |_, _| {},
    );
    assert_eq!(
        (codex.meter.used, codex.meter.window, codex.meter.cached),
        (Some(100), Some(200), Some(40))
    );
    let mut agy = Stream::new(RunnerId::Gemini);
    let mut parts = Vec::new();
    for e in [
        json!({"event":"step_update","step_update":{"step_type":"tool","text_delta":"private"}}),
        json!({"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"visible","usage":{"input_tokens":80,"cache_read_tokens":20}}}),
        json!({"event":"result","result":{"status":"SUCCESS","response":"visible","usage":{"input_tokens":2000}}}),
    ] {
        agy.accept(e, &mut |_, s| parts.push(s.to_owned()));
    }
    assert_eq!(parts, ["visible"]);
    assert_eq!(agy.finish(true).unwrap(), "visible");
    assert_eq!((agy.meter.used, agy.meter.window), (Some(100), None));
}
