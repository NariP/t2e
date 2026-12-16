import assert from "node:assert/strict";
import { test } from "node:test";
import { mapInboxNoticeMeta, noticeLink } from "../src/lib/inbox-notice-map.ts";

test("mapInboxNoticeMeta maps Gmail buckets to mail context and distinct classification labels", () => {
  const base = { score: 80, sender: "sender@example.com", place: "inbox" };
  const importantMail = mapInboxNoticeMeta("gmail", { ...base, bucket: "important" });
  assert.equal(importantMail.important, true);
  assert.equal(importantMail.classification.label, "important");
  assert.equal(importantMail.context.kind, "mail");

  const replyMail = mapInboxNoticeMeta("gmail", { ...base, bucket: "reply" });
  assert.equal(replyMail.important, true);
  assert.equal(replyMail.classification.label, "important");
  assert.equal(replyMail.context.kind, "mail");

  const normalMail = mapInboxNoticeMeta("gmail", { ...base, bucket: "normal" });
  assert.equal(normalMail.important, false);
  assert.equal(normalMail.classification.label, "normal");
  assert.equal(normalMail.context.kind, "mail");
});

test("mapInboxNoticeMeta preserves non-gmail service context kind", () => {
  const slack = mapInboxNoticeMeta("slack", {
    bucket: "normal",
    score: 50,
    sender: "U1",
    place: "#general",
  });
  assert.equal(slack.important, false);
  assert.equal(slack.classification.label, "normal");
  assert.equal(slack.context.kind, "slack");
});

test("native inbox keeps grounded summaries and learned Slack classifications", () => {
  const summary = {
    status: "ready",
    request: "안내",
    action: "일정 확인",
    evidence: "일정 확인 부탁",
    model: "fixture",
    updatedAt: "now",
  };
  const classification = {
    label: "reply_important",
    score: 88,
    needsReply: true,
    confidence: 1,
    learned: "+5",
  };
  const row = {
    bucket: "reply",
    score: 88,
    sender: "sender",
    place: "channel",
    classification,
    summary,
  };
  const notice = mapInboxNoticeMeta("slack", row);
  assert.deepEqual(notice.classification, classification);
  assert.deepEqual(notice.summary, summary);
});

test("notice links fall back only for missing URLs and reject unsafe destinations", () => {
  assert.equal(
    noticeLink("slack", "https://example.invalid/archives/a"),
    "https://example.invalid/archives/a",
  );
  assert.equal(noticeLink("slack", null), "https://app.slack.com/");
  assert.equal(noticeLink("gmail", ""), "https://mail.google.com/");
  for (const bad of [
    "file:///tmp/private",
    "javascript:alert(1)",
    "https://user:pass@example.invalid",
    "not a url",
  ]) {
    assert.equal(noticeLink("gmail", bad), undefined);
  }
  assert.equal(noticeLink("unknown", null), undefined);
});
