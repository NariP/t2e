import assert from "node:assert/strict";
import test from "node:test";
import { type HideSettings, visibleWorkspace, withoutHiddenOrgs } from "../src/lib/hide-mode.ts";
const hide: HideSettings = { on: true, orgs: ["secret"], bots: ["b2"], shared: true };
const data = {
  projects: [
    { id: "p1", org: "open" },
    { id: "p2", org: "secret" },
    { id: "p3", org: "shared" },
  ],
  sessions: [
    { id: "s1", projectId: "p1" },
    { id: "s2", projectId: "p2" },
    { id: "chat2", projectId: "p3" },
    { id: "task2", projectId: "p1" },
    { id: "s3", projectId: "p3" },
  ],
  bots: [
    { id: "b1", projectId: "p1", sessionIds: [], chatHistory: [] },
    { id: "b2", projectId: "p1", chatSessionId: "chat2", sessionIds: ["task2"], chatHistory: [] },
    { id: "b3", projectId: "p2", sessionIds: [], chatHistory: [] },
  ],
  suggestions: [
    { id: "g1", botId: "b2" },
    { id: "g2", botId: "b1" },
  ],
} as never;
test("hidden organizations and bots disappear from the workspace, with their conversations", () => {
  const view = visibleWorkspace(data, hide) as {
    projects: { id: string }[];
    sessions: { id: string }[];
    bots: { id: string }[];
    suggestions: { id: string }[];
  };
  assert.deepEqual(
    view.projects.map((p) => p.id),
    ["p1", "p3"],
  );
  assert.deepEqual(
    view.sessions.map((s) => s.id),
    ["s1", "s3"],
  );
  assert.deepEqual(
    view.bots.map((b) => b.id),
    ["b1"],
  );
  assert.deepEqual(
    view.suggestions.map((s) => s.id),
    ["g2"],
  );
});
test("off means untouched, and work in other projects stays when that option is off", () => {
  assert.equal(visibleWorkspace(data, { ...hide, on: false }), data);
  const view = visibleWorkspace(data, { ...hide, shared: false }) as { sessions: { id: string }[] };
  assert.deepEqual(
    view.sessions.map((s) => s.id),
    ["s1", "task2", "s3"],
  );
});
test("backend answers lose rows of hidden organizations and are returned as-is when nothing is hidden", () => {
  const rows = [
    { id: 1, org: "open" },
    { id: 2, org: "secret" },
  ];
  const answer = { accounts: rows, note: "x" };
  assert.deepEqual(withoutHiddenOrgs(answer, hide), {
    accounts: [{ id: 1, org: "open" }],
    note: "x",
  });
  const clean = { accounts: [{ id: 1, org: "open" }] };
  assert.equal(withoutHiddenOrgs(clean, hide), clean);
  assert.equal(withoutHiddenOrgs(answer, { ...hide, on: false }), answer);
});
test("withoutHiddenOrgs also filters records carrying organization or organizations fields", () => {
  const remoteStatus = {
    devices: [
      { id: "d1", organization: "open" },
      { id: "d2", organization: "secret" },
      { id: "d3", organizations: ["open"] },
      { id: "d4", organizations: ["open", "secret"] },
    ],
  };
  assert.deepEqual(withoutHiddenOrgs(remoteStatus, hide), {
    devices: [
      { id: "d1", organization: "open" },
      { id: "d3", organizations: ["open"] },
    ],
  });
});
