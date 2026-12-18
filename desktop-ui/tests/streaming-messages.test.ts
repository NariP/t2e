import assert from "node:assert/strict";
import test from "node:test";
import { visibleMessages } from "../src/lib/live-reply.ts";
import { advanceMessages, createMessageRevealer } from "../src/lib/streaming-messages.ts";
import type { Session } from "../src/lib/workspace.ts";
const message = (id: string, text: string, role = "assistant") => ({ id, text, role });
test("new response reveals progressively, preserves user message and converges to exact markdown", () => {
  const user = message("q", "질문", "user");
  const answer = message("a", "안녕하세요 👩‍💻 **답변**\n".repeat(100));
  const target = [user, answer];
  let shown = advanceMessages([user], target);
  assert.equal(shown[0], user);
  assert.ok(shown[1].text.length < answer.text.length);
  let steps = 0;
  while (shown !== target && steps++ < 100) {
    const previous = shown[1].text;
    shown = advanceMessages(shown, target);
    assert.ok(shown[1].text.startsWith(previous));
  }
  assert.equal(shown, target);
  assert.ok(steps < 40);
});
test("history stays immediate and authoritative corrections replace partial text", () => {
  const history = [message("old", "기존 대화")];
  assert.equal(advanceMessages(history, history), history);
  const final = [message("old", "수정된 최종 답변")];
  assert.equal(advanceMessages(history, final), final);
});

test("sending a new question never animates restored or extended previous answers", () => {
  const old = message("a1", "이전 답변 ".repeat(100));
  const q2 = message("q2", "다음 질문", "user");
  const restored = [message("q1", "첫 질문", "user"), old, q2];
  assert.equal(advanceMessages([q2], restored), restored);
  const changed = [...restored.slice(0, 1), { ...old, text: `${old.text}추가 복구 내용` }, q2];
  assert.equal(advanceMessages(restored, changed), changed);
  const target = [...restored, message("a2", "새 답변 ".repeat(100))];
  const shown = advanceMessages([q2], target);
  assert.equal(shown[1], old);
  assert.equal(shown[2], q2);
  assert.ok(shown[3].text.length < target[3].text.length);
});
test("assistant-only history is displayed immediately", () => {
  const history = [message("old", "이전 기록 ".repeat(100))];
  assert.equal(advanceMessages([], history), history);
});

test("a completed latest answer omitted by a snapshot does not replay when restored", () => {
  const q = message("q", "질문", "user");
  const answer = message("a", "완료된 결과 ".repeat(200));
  const reveal = createMessageRevealer([q, answer]);
  assert.deepEqual(reveal([q]), [q]);
  const restored = [q, answer];
  assert.equal(reveal(restored), restored);
  const next = [
    ...restored,
    message("q2", "다음 질문", "user"),
    message("a2", "새 답변 ".repeat(100)),
  ];
  assert.ok(reveal(next)[3].text.length < next[3].text.length);
});

test("the saved copy of a streamed reply is not typed out again", () => {
  const asked = { ...message("q9", "질문", "user"), request: "run-9" };
  const text = "긴 답변 ".repeat(200);
  const live = message("live:run-9", text);
  const reveal = createMessageRevealer([asked, live]);
  const session = { id: "s", runId: "run-9", status: "running", updatedAt: "1" };
  const messages = [asked, { ...message("a9", text), run: "run-9" }];
  const shown = visibleMessages({ ...session, messages } as Session, {
    sessionId: "s",
    runId: "run-9",
    updatedAt: "2",
    messages: [live],
  });
  assert.equal(reveal(shown), shown);
});
