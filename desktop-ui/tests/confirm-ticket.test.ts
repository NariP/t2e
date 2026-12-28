import assert from "node:assert/strict";
import test from "node:test";
import {
  type ConfirmTicket,
  applyTicketOutcome,
  confirmStates,
  confirmTicketId,
} from "../src/lib/confirm-ticket.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

test("a confirm block opens a card only when it carries strictly a non-empty ticket id", () => {
  assert.equal(confirmTicketId('{"ticket":"t-1"}'), "t-1");
  for (const source of [
    '{"ticket":"t-1","extra":1}',
    '{"ticket":""}',
    "{}",
    "t-1",
    '{"ticket":',
    `{"ticket":"${"a".repeat(1001)}"}`,
  ])
    assert.equal(confirmTicketId(source), null);
});

test("all six ticket states map to Korean labels and status tones", () => {
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(confirmStates(textFor("ko"))).map(([k, v]) => [k, [v.label, v.tone]]),
    ),
    {
      pending: ["확인 대기", "warning"],
      running: ["실행 중", "info"],
      done: ["완료", "success"],
      failed: ["실패", "error"],
      cancelled: ["취소됨", "neutral"],
      expired: ["만료됨", "neutral"],
    },
  );
});

test("applying a ticket outcome updates state, message and error without keeping stale fields", () => {
  const base: ConfirmTicket = {
    ticket: "t-1",
    kind: "session.archive",
    title: "대화 1개 보관",
    rows: [{ label: "대화", value: "Topic" }],
    confirmLabel: "보관",
    danger: false,
    expires: 1_800_000_000,
    state: "pending",
    error: "이전 오류",
  };
  const done = applyTicketOutcome(base, { state: "done", message: "대화 1개를 보관했어요." });
  assert.equal(done.state, "done");
  assert.equal(done.message, "대화 1개를 보관했어요.");
  assert.equal(done.error, undefined);

  const failed = applyTicketOutcome(done, { state: "failed", error: "실행에 실패했어요." });
  assert.equal(failed.state, "failed");
  assert.equal(failed.message, undefined);
  assert.equal(failed.error, "실행에 실패했어요.");
});

test("confirm ticket states", () => {
  const run = (t: Text) => Object.values(confirmStates(t)).map((s) => s.label);
  assert.deepEqual(run(textFor("ko")), [
    "확인 대기",
    "실행 중",
    "완료",
    "실패",
    "취소됨",
    "만료됨",
  ]);
  assert.deepEqual(run(textFor("en")), [
    "Waiting for review",
    "Running",
    "Done",
    "Failed",
    "Canceled",
    "Expired",
  ]);
});
