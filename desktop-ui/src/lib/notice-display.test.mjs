import assert from "node:assert/strict";
import test from "node:test";
import { groupNotices, noticeCardDisplay } from "./notice-display.ts";
import { textFor } from "./translation.ts";
const n = {
  id: "1",
  service: "slack",
  org: "hobby",
  title: "#채널 새 메시지",
  body: "긴 전문과 발췌용 첫 문장",
  timestamp: "2026-11-16T10:00:00Z",
};
test("cards never masquerade source excerpts as generated summaries", () => {
  const source = noticeCardDisplay(n, textFor("ko"));
  assert.equal(source.title, n.title);
  assert.equal(source.body, n.body);
  assert.equal(source.summaryState, "source");
  const pending = noticeCardDisplay({ ...n, summary: { status: "pending" } }, textFor("ko"));
  assert.equal(pending.title, "");
  assert.equal(pending.summaryState, "pending");
  assert.ok(!pending.body.includes(n.body));
  assert.equal(
    noticeCardDisplay({ ...n, classification: { label: "spam" } }, textFor("ko")).summaryState,
    "skipped",
  );
  assert.equal(noticeCardDisplay({ ...n, archived: true }, textFor("ko")).summaryState, "skipped");
  const failed = noticeCardDisplay({ ...n, summary: { status: "failed" } }, textFor("ko"));
  assert.equal(failed.summaryState, "failed");
  const ready = noticeCardDisplay(
    {
      ...n,
      summary: {
        status: "ready",
        request: "김민영 님이 설계 검토를 요청했어요.",
        action: "금요일까지 설계 검토",
      },
    },
    textFor("ko"),
  );
  assert.equal(ready.title, "김민영 님이 설계 검토를 요청했어요.");
  assert.equal(ready.action, "금요일까지 설계 검토");
  assert.equal(ready.body, "");
  assert.equal(
    noticeCardDisplay(
      {
        ...n,
        summary: { status: "ready", request: "배포 완료 안내", action: null },
      },
      textFor("ko"),
    ).action,
    null,
  );
});
test("one platform group across tags, newest first, deduped without mutating source", () => {
  const rows = [
    n,
    { ...n, id: "2", service: "gmail", timestamp: "2026-11-16T11:00:00Z" },
    { ...n, id: "3", org: "acme", timestamp: "2026-11-16T12:00:00Z" },
    n,
  ];
  const groups = groupNotices(rows);
  assert.deepEqual(
    groups.map((g) => g.service),
    ["slack", "gmail"],
  );
  assert.deepEqual(
    groups[0].notices.map((n) => n.id),
    ["3", "1"],
  );
  assert.equal(rows[0].id, "1");
  assert.equal(groupNotices(rows.filter((r) => r.id !== "3"))[0].service, "gmail");
  assert.deepEqual(groupNotices([]), []);
});
test("calendar stays structured and unknown Slack identifiers are not exposed", () => {
  assert.equal(
    noticeCardDisplay(
      { ...n, service: "google-calendar", title: "회의", body: "13:00–14:00" },
      textFor("ko"),
    ).body,
    "13:00–14:00",
  );
  const view = noticeCardDisplay(
    {
      ...n,
      context: { sender: "U0123456789", location: "C0123456789", kind: "mention" },
    },
    textFor("ko"),
  );
  assert.equal(view.context.sender, "");
  assert.equal(view.context.location, "");
});
