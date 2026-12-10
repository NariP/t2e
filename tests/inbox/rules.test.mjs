import assert from "node:assert/strict";
import test from "node:test";
import { parseInboxRule } from "../../desktop-ui/src/features/inbox/rules.ts";
test("chat saves explicit subject and channel rules but asks for an ambiguous channel", () => {
  assert.deepEqual(parseInboxRule("채용 메일은 항상 중요"), {
    field: "subject",
    term: "채용",
    label: "important",
  });
  assert.deepEqual(parseInboxRule("#support 채널 논의는 안 봐도 돼"), {
    field: "place",
    term: "support",
    label: "hide",
  });
  assert.deepEqual(parseInboxRule("hide notifications from channel build-log"), {
    field: "place",
    term: "build-log",
    label: "hide",
  });
  assert.deepEqual(parseInboxRule("이 채널 논의는 안 봐도 돼"), { missing: "place" });
  assert.equal(parseInboxRule("Tell me about hiring priorities"), null);
});
