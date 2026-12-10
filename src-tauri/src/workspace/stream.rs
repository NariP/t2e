use crate::{onboarding::RunnerId, usage::context::Meter};
use serde_json::Value;
use std::io::Read;

#[cfg(test)]
#[path = "stream_tests.rs"]
mod tests;

pub(super) const REPLY_CAP: usize = 4 * 1024 * 1024;
pub(super) struct Stream {
    runner: RunnerId,
    pub meter: Meter,
    model: String,
    result: Option<String>,
    failed: bool,
    limited: bool,
    visible: bool,
    current_item: String,
    preview: String,
    pub receipt: String,
}
fn count(value: &Value) -> Option<i64> {
    value.as_i64().filter(|v| (0..=i64::MAX / 8).contains(v))
}
impl Stream {
    pub fn new(runner: RunnerId) -> Self {
        Self {
            runner,
            meter: Meter::default(),
            model: String::new(),
            result: None,
            failed: false,
            limited: false,
            visible: false,
            current_item: String::new(),
            preview: String::new(),
            receipt: String::new(),
        }
    }
    fn show(&mut self, text: Option<&str>, reset: bool, emit: &mut impl FnMut(bool, &str)) {
        if let Some(text) = text.filter(|s| !s.is_empty() && s.len() <= REPLY_CAP) {
            self.visible = true;
            emit(reset, text)
        }
    }
    pub fn accept(&mut self, v: Value, emit: &mut impl FnMut(bool, &str)) {
        match self.runner {
            RunnerId::Claude => self.claude(&v, emit),
            RunnerId::Codex => self.codex(&v, emit),
            RunnerId::Gemini => self.gemini(&v, emit),
        }
    }
    fn claude(&mut self, v: &Value, emit: &mut impl FnMut(bool, &str)) {
        if !v["parent_tool_use_id"].is_null() {
            return;
        }
        match v["type"].as_str() {
            Some("stream_event") if v["event"]["delta"]["type"] == "text_delta" => {
                self.show(v["event"]["delta"]["text"].as_str(), false, emit)
            }
            Some("assistant") => {
                self.model = v["message"]["model"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned();
                let u = &v["message"]["usage"];
                let cached = count(&u["cache_read_input_tokens"]);
                let input = count(&u["input_tokens"]).map(|n| {
                    n + cached.unwrap_or_default()
                        + count(&u["cache_creation_input_tokens"]).unwrap_or_default()
                });
                self.meter = Meter {
                    used: input,
                    input,
                    cached,
                    window: None,
                };
                if v["error"] == "rate_limit" {
                    self.limited = true;
                }
            }
            Some("rate_limit_event") if v["rate_limit_info"]["status"] == "rejected" => {
                self.limited = true
            }
            Some("result") => {
                self.failed = v["is_error"] == true;
                self.result = v["result"].as_str().map(str::to_owned);
                self.meter.window =
                    count(&v["modelUsage"][&self.model]["contextWindow"]).filter(|n| *n > 0);
                self.receipt=serde_json::json!({"session_id":v["session_id"],"usage":v["usage"],"modelUsage":v["modelUsage"],"total_cost_usd":v["total_cost_usd"]}).to_string();
            }
            _ => (),
        }
    }
    fn codex(&mut self, v: &Value, emit: &mut impl FnMut(bool, &str)) {
        if v["method"] == "thread/tokenUsage/updated" {
            let u = &v["params"]["tokenUsage"];
            self.meter = Meter {
                used: count(&u["last"]["totalTokens"]),
                window: count(&u["modelContextWindow"]).filter(|n| *n > 0),
                cached: count(&u["last"]["cachedInputTokens"]),
                input: count(&u["last"]["inputTokens"]),
            };
        }
        match v["type"].as_str() {
            Some("item.updated" | "item.completed") if v["item"]["type"] == "agent_message" => {
                let i = &v["item"];
                let id = i["id"].as_str().unwrap_or_default();
                if let Some(s) = i["text"].as_str().filter(|s| s.len() <= REPLY_CAP) {
                    if self.current_item == id && s.starts_with(&self.preview) {
                        self.show(s.get(self.preview.len()..), false, emit);
                    } else {
                        self.show(Some(s), true, emit);
                    }
                    self.current_item = id.to_owned();
                    self.preview = s.to_owned();
                }
            }
            Some("thread.started" | "turn.completed") => {
                self.receipt.push_str(&serde_json::json!({"type":v["type"],"thread_id":v["thread_id"],"usage":v["usage"]}).to_string());
                self.receipt.push('\n');
            }
            Some("turn.failed") => {
                self.failed = true;
                self.limited = v["error"]["code"] == "usage_limit_reached"
                    || v["error"]["codexErrorInfo"] == "usageLimitExceeded";
            }
            _ => (),
        }
    }
    fn gemini(&mut self, v: &Value, emit: &mut impl FnMut(bool, &str)) {
        match v["event"].as_str() {
            Some("step_update") if v["step_update"]["step_type"] == "agent_response" => {
                let step = &v["step_update"];
                self.show(step["text_delta"].as_str(), false, emit);
                if let Some(input) = count(&step["usage"]["input_tokens"]) {
                    let cached = count(&step["usage"]["cache_read_tokens"]);
                    let used = input + cached.unwrap_or_default();
                    self.meter = Meter {
                        used: Some(used),
                        input: Some(used),
                        cached,
                        window: None,
                    };
                }
            }
            Some("result") => {
                let r = &v["result"];
                self.failed = r["status"]
                    .as_str()
                    .is_some_and(|s| !s.eq_ignore_ascii_case("success"))
                    || r["error"].as_str().is_some_and(|s| !s.is_empty());
                self.result = r["response"].as_str().map(str::to_owned);
            }
            _ => (),
        }
    }
    pub fn finish(&self, ok: bool) -> Result<&str, String> {
        if !ok || self.failed {
            if self.limited && !self.visible {
                return Err(super::USAGE_LIMIT.into());
            }
            return Err("AI CLI exited with an unsuccessful exit status. Check the selected model and connection.".into());
        }
        if self.runner == RunnerId::Codex {
            return Ok(&self.preview);
        }
        self.result
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "AI CLI returned an empty or unsupported reply.".into())
    }
}

pub(super) fn pump(
    reader: &mut impl std::io::Read,
    pending: &mut Vec<u8>,
    done: bool,
    stream: &mut Stream,
    emit: &mut impl FnMut(bool, &str),
) -> Result<(), String> {
    let start = pending.len();
    let added = reader
        .take(16 * 1024 * 1024 + 1)
        .read_to_end(pending)
        .map_err(|e| e.to_string())?;
    if pending.len() > 16 * 1024 * 1024 {
        return Err("AI CLI exceeded the run limit.".into());
    }
    if added == 0 && !done {
        return Ok(());
    }
    let end = if done {
        pending.len()
    } else {
        pending[start..]
            .iter()
            .rposition(|b| *b == b'\n')
            .map(|n| start + n + 1)
            .unwrap_or(0)
    };
    if end == 0 {
        return Ok(());
    }
    for line in pending[..end].split(|b| *b == b'\n') {
        if let Ok(v) = serde_json::from_slice(line) {
            stream.accept(v, emit);
        }
    }
    pending.drain(..end);
    Ok(())
}

pub(super) struct OutputReader<'a> {
    file: &'a std::fs::File,
    offset: u64,
}
impl<'a> OutputReader<'a> {
    pub fn new(file: &'a std::fs::File) -> Self {
        Self { file, offset: 0 }
    }
}
impl Read for OutputReader<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        use std::os::unix::fs::FileExt;
        let bytes = self.file.read_at(buffer, self.offset)?;
        self.offset += bytes as u64;
        Ok(bytes)
    }
}
