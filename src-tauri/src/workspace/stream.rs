use crate::{onboarding::RunnerId, usage::context::Meter};
use serde_json::Value;
use std::io::Read;

#[cfg(test)]
#[path = "stream_tests.rs"]
mod tests;

pub(crate) const REPLY_CAP: usize = 4 * 1024 * 1024;
pub(crate) struct Stream {
    runner: RunnerId,
    pub meter: Meter,
    pub(crate) model: String,
    pub(crate) result: Option<String>,
    pub(crate) failed: bool,
    pub(crate) limited: bool,
    visible: bool,
    pub(crate) current_item: String,
    pub(crate) preview: String,
    pub receipt: String,
}
pub(crate) fn count(value: &Value) -> Option<i64> {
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
    pub(crate) fn show(
        &mut self,
        text: Option<&str>,
        reset: bool,
        emit: &mut dyn FnMut(bool, &str),
    ) {
        if let Some(text) = text.filter(|s| !s.is_empty() && s.len() <= REPLY_CAP) {
            self.visible = true;
            emit(reset, text)
        }
    }
    pub fn accept(&mut self, v: Value, emit: &mut impl FnMut(bool, &str)) {
        self.runner.adapter().read_event(self, &v, emit);
    }
    pub fn finish(&self, ok: bool) -> Result<&str, String> {
        if !ok || self.failed {
            if self.limited && !self.visible {
                return Err(super::USAGE_LIMIT.into());
            }
            return Err("AI CLI exited with an unsuccessful exit status. Check the selected model and connection.".into());
        }
        if self.runner.adapter().reply_is_streamed_text() {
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
