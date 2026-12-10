import assert from "node:assert/strict";
import test from "node:test";
import { type ReplyUpdate, collectReply, visibleMessages } from "../src/lib/live-reply.ts";
import type { Session } from "../src/lib/workspace.ts";

const msg = (id: string, text: string, role = "assistant") => ({ id, text, role });
const session = {
  id: "current",
  runId: "first",
  updatedAt: "100",
  messages: [msg("q", "질문", "user")],
} as Session;
const update = (
  updatedAt: string,
  messages: Session["messages"],
  runId = "first",
): ReplyUpdate => ({ sessionId: session.id, runId, updatedAt, messages });

test("partial text grows in place and a shorter authoritative final can replace it", () => {
  const partial = update("101", [...session.messages, msg("a", "작성 중인 문장")]);
  const final = update("103", [msg("a", "최종")]);
  const live = collectReply(partial, final);
  assert.deepEqual(visibleMessages(session, collectReply(live, partial)), [
    ...session.messages,
    msg("a", "최종"),
  ]);
  const snapshot = {
    ...session,
    updatedAt: "104",
    messages: [...session.messages, msg("a", "저장된 결과")],
  };
  assert.equal(visibleMessages(snapshot, live), snapshot.messages);
});

test("session switches isolate replies and a new run carries its own user turn", () => {
  const other = { ...session, id: "other" };
  const previous = update("101", [msg("a", "이전")]);
  assert.equal(visibleMessages(other, previous), other.messages);
  const next = update("102", [msg("q2", "새 질문", "user"), msg("b", "새 답")], "second");
  const live = collectReply(previous, next);
  const history = {
    ...session,
    runId: "second",
    updatedAt: "101",
    messages: [...session.messages, ...previous.messages],
  };
  assert.deepEqual(visibleMessages(history, live), [...history.messages, ...next.messages]);
});

test("a late reply from the previous run cannot reappear after a new send", () => {
  const current = {
    ...session,
    runId: "second",
    updatedAt: "102",
    messages: [...session.messages, msg("old", "완료된 답변"), msg("q2", "새 질문", "user")],
  };
  const stale = update("999", [msg("old", "이전 실행에서 늦게 온 답변")]);
  assert.equal(visibleMessages(current, stale), current.messages);
});
