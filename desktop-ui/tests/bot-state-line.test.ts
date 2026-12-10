import assert from "node:assert/strict";
import test from "node:test";
import { lastReplyLine } from "../src/lib/reply-line.ts";
const session = (messages: { role: string; text: string; author?: string; internal?: boolean }[]) =>
  ({ messages: messages.map((m, i) => ({ id: String(i), ...m })) }) as never;
test("the status line is the first readable line of the last reply", () => {
  assert.equal(
    lastReplyLine(
      session([
        { role: "user", text: "해 줘" },
        { role: "assistant", text: "## 결과\n\n- 두 건을 고쳤어요." },
      ]),
    ),
    "결과",
  );
  assert.equal(
    lastReplyLine(
      session([
        { role: "assistant", text: '```json\n{"a":1}\n```\n**배포했어요.** 확인해 주세요.' },
      ]),
    ),
    "배포했어요. 확인해 주세요.",
  );
  assert.equal(
    lastReplyLine(session([{ role: "assistant", text: "|---|---|\n> 인용한 줄" }])),
    "인용한 줄",
  );
});
test("notices and hidden messages are not replies", () => {
  assert.equal(
    lastReplyLine(
      session([
        { role: "assistant", text: "진짜 답" },
        { role: "assistant", author: "system", text: "안내문" },
        { role: "assistant", internal: true, text: "숨은 글" },
      ]),
    ),
    "진짜 답",
  );
  assert.equal(lastReplyLine(session([{ role: "user", text: "질문만" }])), "");
});
