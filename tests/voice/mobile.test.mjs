import assert from "node:assert/strict";
import test from "node:test";
import { phoneDictation } from "../../integrations/mobile/dictation.mjs";
test("phone dictation updates only an editable draft and late results cannot move to another conversation", () => {
  let token = "a";
  const writes = [];
  const errors = [];
  let recorder;
  class LocalSpeech {
    constructor() {
      recorder = this;
    }
    start() {}
    abort() {}
  }
  const voice = phoneDictation({
    Speech: LocalSpeech,
    current: () => token,
    read: () => "Draft",
    write: (v) => writes.push(v),
    error: (e) => errors.push(e),
  });
  voice.start("ko");
  recorder.onresult({ results: [[{ transcript: "새 메모" }]] });
  assert.deepEqual(writes, ["Draft 새 메모"]);
  assert.equal(recorder.lang, "ko");
  token = "b";
  recorder.onresult({ results: [[{ transcript: "private" }]] });
  assert.equal(writes.length, 1);
  token = null;
  voice.start("en");
  assert.equal(writes.length, 1);
  assert.equal(errors.length, 0);
});
