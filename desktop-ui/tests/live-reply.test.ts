import assert from "node:assert/strict";
import test from "node:test";
import { type ReplyUpdate, collectReply, rowKey, visibleMessages } from "../src/lib/live-reply.ts";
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

test("a finished reply stays on screen and hands its place to the saved message of the same run", () => {
  const asked = { ...msg("1", "질문", "user"), request: "first" };
  const running = { ...session, status: "running", updatedAt: "200", messages: [asked] } as Session;
  const live = update("150", [msg("live:first", "답을 쓰는 중")]);
  const ended = collectReply(live, { ...live, updatedAt: "151", ended: true });
  for (const reply of [live, ended])
    assert.deepEqual(
      visibleMessages(running, reply).map((m) => m.text),
      ["질문", "답을 쓰는 중"],
    );
  const answer = { ...msg("2", "답을 다 썼어요"), run: "first" };
  const later = { ...msg("3", "다음 질문", "user"), request: "second" };
  const saved = { ...running, status: "completed", messages: [asked, answer] } as Session;
  assert.deepEqual(visibleMessages(saved, ended), [asked, answer]);
  assert.equal(rowKey(answer), "live:first");
  assert.equal(rowKey(asked), "1");
  const next = { ...saved, runId: "second", messages: [asked, answer, later] } as Session;
  visibleMessages(next, update("210", [msg("live:second", "새 답")], "second"));
  assert.equal(rowKey(answer), "live:first");
});

test("a stopped run without a saved reply does not leave its draft behind", () => {
  const asked = { ...msg("11", "질문", "user"), request: "first" };
  const stopped = { ...session, status: "stopped", messages: [asked] } as Session;
  const ended = { ...update("150", [msg("live:first", "쓰다 만 답")]), ended: true };
  assert.equal(visibleMessages(stopped, ended), stopped.messages);
});

test("a card that follows a finished reply never shares the reply's row", () => {
  const asked = { ...msg("10", "질문", "user"), request: "third" };
  const live = update("300", [msg("live:third", "답")], "third");
  const answer = { ...msg("11", "답을 다 썼어요"), run: "third" };
  const card = { ...msg("12", "점검 결과"), request: "review" };
  const note = msg("13", "뒤이어 온 보고");
  const saved = { ...session, runId: "third", status: "completed", messages: [asked, answer] };
  visibleMessages(saved as Session, live);
  for (const extra of [[card], [card, note]])
    visibleMessages({ ...saved, messages: [asked, answer, ...extra] } as Session, live);
  assert.deepEqual([asked, answer, card, note].map(rowKey), ["10", "live:third", "12", "13"]);
});

test("a card that arrives before the saved reply does not take the reply's row", () => {
  const asked = { ...msg("20", "질문", "user"), request: "fourth" };
  const card = { ...msg("21", "점검 결과"), request: "review" };
  const live = update("400", [msg("live:fourth", "답")], "fourth");
  const early = { ...session, runId: "fourth", status: "running", messages: [asked, card] };
  assert.equal(visibleMessages(early as Session, live).at(-1)?.text, "답");
  const answer = { ...msg("22", "답을 다 썼어요"), run: "fourth" };
  visibleMessages({ ...early, messages: [asked, card, answer] } as Session, live);
  assert.deepEqual([card, answer].map(rowKey), ["21", "live:fourth"]);
});

test("a reply the bot started by itself is not shown twice once it is saved", () => {
  const live = update("500", [msg("live:wake", "결과를 확인했어요")], "wake");
  const answer = { ...msg("30", "결과를 확인했어요"), run: "wake" };
  const chat = { ...session, runId: "wake", status: "completed", messages: [answer] } as Session;
  assert.deepEqual(visibleMessages(chat, live), [answer]);
  assert.equal(rowKey(answer), "live:wake");
});
