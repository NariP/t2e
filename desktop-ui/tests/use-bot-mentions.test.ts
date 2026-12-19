import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMention, matchMentionBots } from "../src/lib/bot-mentions.ts";
import type { BotRow } from "../src/lib/bots.ts";

function bot(overrides: Partial<BotRow> & { id: string; name: string }): BotRow {
  return {
    key: overrides.id,
    org: "org-a",
    responsibility: "Assist project",
    reason: "",
    provider: "codex",
    skills: [],
    memory: "",
    revision: 1,
    status: "active",
    projectId: "",
    scope: { kind: "all" },
    sessionIds: [],
    taskInfo: {},
    chatHistory: [],
    dailyReport: { enabled: false, time: "09:00" },
    autonomy: "suggest",
    chain: 0,
    ...overrides,
  };
}

test("matchMentionBots filters by active status, org, project scope, prefix, and disabled", () => {
  const bots: BotRow[] = [
    bot({ id: "b1", name: "QA Bot", scope: { kind: "projects", ids: ["p1"] } }),
    bot({
      id: "b2",
      name: "Security Bot",
      org: "org-b",
      scope: { kind: "orgs", orgs: ["org-a", "org-b"] },
    }),
    bot({ id: "b3", name: "Paused Bot", status: "paused", scope: { kind: "all" } }),
    bot({ id: "b4", name: "Other Project", scope: { kind: "projects", ids: ["p2"] } }),
    bot({ id: "b5", name: "Other Org", org: "org-b", scope: { kind: "all" } }),
  ];

  assert.deepEqual(
    matchMentionBots(bots, "check @", { org: "org-a", projectId: "p1" }).map((b) => b.id),
    ["b1", "b2"],
  );
  assert.deepEqual(
    matchMentionBots(bots, "check @qa", { org: "org-a", projectId: "p1" }).map((b) => b.id),
    ["b1"],
  );
  assert.deepEqual(matchMentionBots(bots, "check @other", { org: "org-a", projectId: "p1" }), []);
  assert.deepEqual(
    matchMentionBots(bots, "check @qa", { org: "org-a", projectId: "p1", disabled: true }),
    [],
  );
  assert.deepEqual(matchMentionBots(bots, "email foo@bar", { org: "org-a" }), []);
});

test("applyMention replaces trailing mention token with formatted handle", () => {
  assert.equal(applyMention("hello @qa", "QA Bot"), "hello @{QA Bot} ");
  assert.equal(applyMention("@re", "Reviewer"), "@Reviewer ");
});
