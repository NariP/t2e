import assert from "node:assert/strict";
import test from "node:test";
import { handedNoticeIds, noticeTimeline, readNoticeAnchors } from "./notice-timeline.ts";
const message = (id) => ({ id, role: "assistant", text: id });
const notice = (id, service = "gmail", timestamp = "2026-11-18T08:00:00Z") => ({
  id,
  service,
  timestamp,
});
const order = (rows) =>
  rows.flatMap((r) => ("message" in r ? [r.message.id] : r.group.notices.map((n) => n.id)));

test("new mail follows intervening chat instead of joining an earlier Gmail group", () => {
  const old = notice("old");
  const fresh = notice("new");
  const first = noticeTimeline([message("a")], [old], {});
  const next = noticeTimeline([message("a"), message("b")], [old, fresh], first.anchors);
  assert.deepEqual(order(next.rows), ["a", "old", "b", "new"]);
  assert.equal(next.rows.filter((r) => "group" in r).length, 2);
});
test("new arrivals append even without another message, grouped by platform per arrival batch", () => {
  const a = notice("old-gmail");
  const b = notice("old-slack", "slack");
  const first = noticeTimeline([message("a")], [a, b], {});
  const next = noticeTimeline(
    [message("a")],
    [notice("new-gmail"), a, b, notice("new-gmail-2")],
    first.anchors,
  );
  assert.deepEqual(order(next.rows), ["a", "old-gmail", "old-slack", "new-gmail", "new-gmail-2"]);
  assert.deepEqual(
    next.rows.at(-1).group.notices.map((n) => n.id),
    ["new-gmail", "new-gmail-2"],
  );
});
test("summary updates, reload and read toggles retain positions without duplicate notices", () => {
  const old = notice("old");
  const fresh = notice("new");
  const first = noticeTimeline([message("a")], [old], {});
  const next = noticeTimeline([message("a"), message("b")], [old, fresh], first.anchors);
  const saved = readNoticeAnchors(JSON.parse(JSON.stringify(next.anchors)));
  const refresh = noticeTimeline(
    [message("a"), message("b"), message("c")],
    [{ ...old, summary: { status: "ready" } }, fresh, fresh],
    saved,
  );
  assert.deepEqual(order(refresh.rows), ["a", "old", "b", "new", "c"]);
  const read = noticeTimeline([message("a"), message("b")], [fresh], refresh.anchors);
  const unread = noticeTimeline([message("a"), message("b")], [old, fresh], read.anchors);
  assert.deepEqual(order(unread.rows), ["a", "old", "b", "new"]);
});
test("hidden briefing requests stay hidden and original message indices are retained", () => {
  const rows = noticeTimeline(
    [{ ...message("request"), role: "user", internal: true }, message("brief")],
    [notice("mail")],
    {},
  ).rows;
  assert.deepEqual(order(rows), ["brief", "mail"]);
  assert.equal(rows[0].index, 1);
});
test("chat batches are oldest first internally; late collection still appears at the latest position", () => {
  const first = noticeTimeline(
    [message("a")],
    [notice("newer", "gmail", "2026-11-18T09:00:00Z"), notice("older")],
    {},
  );
  assert.deepEqual(order(first.rows), ["a", "older", "newer"]);
  const next = noticeTimeline(
    [message("a"), message("b")],
    [notice("late", "gmail", "2026-11-17T09:00:00Z")],
    first.anchors,
  );
  assert.deepEqual(order(next.rows), ["a", "b", "late"]);
  assert.deepEqual(
    readNoticeAnchors({ "platform:gmail": "a", bad: { after: "a", batch: Number.NaN } }),
    {},
  );
});
test("an alert message shows the cards of the notices it covers just above it", () => {
  const lookup = new Map([
    ["7", notice("7", "slack")],
    ["9", notice("9", "gmail")],
  ]);
  const alert = { ...message("alert"), notices: ["7", "9", "gone"] };
  const rows = noticeTimeline([message("a"), alert, message("b")], [], {}, lookup).rows;
  assert.deepEqual(order(rows), ["a", "7", "9", "alert", "b"]);
  assert.deepEqual(
    rows.filter((r) => "group" in r).map((r) => r.key),
    ["alert:alert:slack", "alert:alert:gmail"],
  );
  assert.deepEqual(order(noticeTimeline([alert], [], {}).rows), ["alert"]);
});
test("a hand-off stored in the old Korean form shows the cards of the notices it names", () => {
  const lookup = new Map([["5", notice("5", "slack")]]);
  const handed = {
    id: "handed",
    role: "user",
    internal: true,
    text: "[맡긴 알림] slack 새 알림이 왔어요.\n알림 ID: 5\n제목: Hi",
  };
  const rows = noticeTimeline([message("a"), handed], [], {}, lookup).rows;
  assert.deepEqual(order(rows), ["a", "5"]);
  assert.equal(handedNoticeIds({ ...handed, text: "알림 ID: 5" }).length, 0);
});
