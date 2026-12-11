import assert from "node:assert/strict";
import { test } from "node:test";
import { mapInboxNoticeMeta } from "../src/lib/inbox-notice-map.ts";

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
