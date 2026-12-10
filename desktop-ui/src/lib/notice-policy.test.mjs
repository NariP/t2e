import assert from "node:assert/strict";
import test from "node:test";
import { isTodayUnread, talkRank } from "./notice-policy.ts";
const mail = {
  service: "gmail",
  sourceId: "personal",
  important: true,
  read: false,
  archived: false,
  classification: { label: "important" },
  summary: { status: "ready", action: null },
};
const sources = [{ id: "official", service: "gmail", keepClassifiedMail: true }];
test("routine mail waits outside Today even when classified important", () => {
  assert.equal(isTodayUnread(mail, sources), false);
  for (const summary of [
    undefined,
    { status: "failed", action: "이전 값" },
    { status: "ready", action: "  " },
  ])
    assert.equal(isTodayUnread({ ...mail, summary }, sources), false);
  assert.equal(
    isTodayUnread({ ...mail, summary: { status: "ready", action: "금요일까지 회신" } }, sources),
    true,
  );
});
test("official non-ad mail keeps the existing exception", () => {
  for (const label of ["normal", "important"])
    assert.equal(
      isTodayUnread({ ...mail, sourceId: "official", classification: { label } }, sources),
      true,
    );
  for (const label of ["promotion", "spam"])
    assert.equal(
      isTodayUnread(
        {
          ...mail,
          sourceId: "official",
          classification: { label },
          summary: { status: "ready", action: "구매" },
        },
        sources,
      ),
      false,
    );
  assert.equal(
    isTodayUnread({ ...mail, sourceId: "official", classification: undefined }, sources),
    false,
  );
  for (const state of [{ read: true }, { archived: true }])
    assert.equal(isTodayUnread({ ...mail, sourceId: "official", ...state }, sources), false);
  assert.equal(isTodayUnread({ ...mail, service: "slack" }, sources), true);
});
test("service-impact announcements are visible without inventing an action", () => {
  const operational = {
    ...mail,
    important: false,
    classification: { label: "service_impact" },
    summary: {
      status: "ready",
      request: "정기 점검 중 계정 관리 기능 일시 제한. 사전 조치 불필요.",
      action: null,
    },
  };
  assert.equal(isTodayUnread(operational, sources), true);
  for (const patch of [
    { read: true },
    { archived: true },
    { summary: undefined },
    { summary: { status: "failed", action: null } },
  ])
    assert.equal(isTodayUnread({ ...operational, ...patch }, sources), false);
  assert.equal(
    isTodayUnread({ ...operational, classification: { label: "normal" } }, sources),
    false,
  );
  assert.equal(
    isTodayUnread({ ...operational, classification: { label: "promotion" } }, sources),
    false,
  );
  assert.equal(isTodayUnread({ ...operational, sourceId: "official" }, sources), true);
});

test("chat notices follow their bucket: low ones fold, the rest show, replies come first", () => {
  const slack = { service: "slack", sourceId: "s", important: true, read: false, archived: false };
  const c = (label, score, needsReply) => ({
    ...slack,
    classification: { label, confidence: 0.9, score, needsReply },
  });
  assert.equal(isTodayUnread(slack, sources), true, "분류 전에는 보인다");
  assert.equal(isTodayUnread(c("reply_important", 92, true), sources), true);
  assert.equal(isTodayUnread(c("fyi", 71, false), sources), true);
  assert.equal(isTodayUnread(c("low", 13, false), sources), false);
  assert.equal(
    isTodayUnread({ ...slack, classification: { label: "engineering", confidence: 0.9 } }, sources),
    true,
    "예전 주제 라벨은 칸이 아니다",
  );
  assert.deepEqual(
    [c("fyi", 71, false), slack, c("reply_important", 92, true)].map(talkRank),
    [2, 1, 0],
  );
});
