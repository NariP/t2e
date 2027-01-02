import assert from "node:assert/strict";
import { test } from "node:test";
import { mapInboxNoticeMeta, noticeLink } from "../src/lib/inbox-notice-map.ts";

test("a notice is important in the reply and important buckets and takes its context kind from its service", () => {
  const cases = [
    { service: "gmail", bucket: "important", important: true, label: "important", kind: "mail" },
    { service: "gmail", bucket: "reply", important: true, label: "important", kind: "mail" },
    { service: "gmail", bucket: "normal", important: false, label: "normal", kind: "mail" },
    { service: "slack", bucket: "normal", important: false, label: "normal", kind: "slack" },
  ];
  for (const { service, bucket, important, label, kind } of cases) {
    const notice = mapInboxNoticeMeta(service, {
      bucket,
      score: 80,
      sender: "sender@example.com",
      place: "inbox",
    });
    assert.deepEqual(
      [notice.important, notice.classification.label, notice.context.kind],
      [important, label, kind],
      `${service} ${bucket}`,
    );
  }
});

test("native inbox keeps grounded summaries and learned Slack classifications", () => {
  const summary = {
    status: "ready",
    request: "Notice",
    action: "Check the schedule",
    evidence: "Please check the schedule",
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
