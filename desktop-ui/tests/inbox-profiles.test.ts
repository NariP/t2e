import assert from "node:assert/strict";
import { test } from "node:test";
import profiles from "../../src-tauri/declarations/inbox-profiles.json" with { type: "json" };
import type { Notice, NotificationSource } from "../src/lib/inbox-store.ts";
import { inboxProfile, isTodayUnread, talkBucket } from "../src/lib/notice-policy.ts";

test("the shared inbox declaration has the expected modes and safe fallback", () => {
  const modes = {
    slack: "talk",
    gmail: "mail",
    notion: "comment",
    figma: "comment",
    telegram: "talk",
    calendar: "schedule",
    generic: "alert",
  };
  assert.deepEqual(Object.keys(profiles).sort(), Object.keys(modes).sort());
  for (const [id, mode] of Object.entries(modes)) assert.equal(inboxProfile(id).mode, mode);
  assert.equal(inboxProfile("google-calendar"), profiles.calendar);
  assert.equal(inboxProfile("constructor"), profiles.generic);
  assert.equal(inboxProfile("unknown"), profiles.generic);
});

test("synthetic talk and mail services inherit unread rules by mode", () => {
  const entries = new Map(Object.entries(profiles));
  const n = {
    service: "sample",
    sourceId: "source",
    important: false,
    classification: { label: "fyi", score: 40, confidence: 1 },
  } as Notice;
  const account = {
    id: n.sourceId,
    service: n.service,
    keepClassifiedMail: true,
  } as NotificationSource;
  try {
    Object.assign(profiles, { sample: { ...profiles.slack } });
    assert.equal(talkBucket(n), "fyi");
    assert.equal(isTodayUnread(n, []), true);
    n.classification = { label: "low", score: 5, confidence: 1 };
    assert.equal(isTodayUnread(n, []), false);
    Object.assign(profiles, { sample: { ...profiles.gmail } });
    assert.equal(talkBucket(n), undefined);
    n.classification = { label: "normal", score: 47, confidence: 1 };
    assert.equal(isTodayUnread(n, []), false);
    assert.equal(isTodayUnread(n, [account]), true);
    n.classification.label = "spam";
    assert.equal(isTodayUnread(n, [account]), false);
  } finally {
    Reflect.deleteProperty(profiles, "sample");
    assert.deepEqual(new Map(Object.entries(profiles)), entries);
  }
});
