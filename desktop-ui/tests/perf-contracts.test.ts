import assert from "node:assert/strict";
import { test } from "node:test";
import { createPollStore } from "../src/lib/poll-store.ts";
import { createStablePoll } from "../src/lib/stable-poll.ts";
import {
  type SyncRequest,
  type SyncResponse,
  createWorkspaceSync,
} from "../src/lib/workspace-sync.ts";
import type { Session } from "../src/lib/workspace.ts";
const ids = Array.from({ length: 40 }, (_, i) => `s${i}`);
const message = (id: string, text = id) => ({ id, role: "assistant", text });
const summary = (id: string, title = id) =>
  ({
    id,
    projectId: "p",
    title,
    messages: [message("last")],
    activities: [],
    approvals: [],
    settingsHistory: [],
    summaryOnly: true,
  }) as unknown as Session;
const base = (revision: number): SyncResponse => ({
  epoch: "e",
  revision,
  reset: false,
  memoryRevision: 1,
  order: { projects: ["p"], sessions: ids },
  projects: [],
  sessions: [],
  details: [],
});
function client() {
  const replies: SyncResponse[] = [];
  const requests: SyncRequest[] = [];
  const sync = createWorkspaceSync(async (r) => {
    requests.push(r);
    return replies.shift()!;
  });
  replies.push({
    ...base(1),
    reset: true,
    projects: [{ id: "p", name: "P", path: "", org: "hobby" }],
    sessions: ids.map((id) => summary(id)),
  });
  return { sync, replies, requests };
}

test("perf contract: an unchanged poll notifies no subscriber", async () => {
  const { sync, replies } = client();
  const store = createPollStore(
    { projects: [], sessions: [] },
    () => sync.read([]),
    () => 1e9,
    true,
  );
  let notified = 0;
  const stop = store.subscribe(() => {
    notified++;
  });
  await store.refresh();
  const first = store.getSnapshot().data;
  assert.equal(notified, 1, "the first fill notifies once");
  for (let i = 0; i < 5; i++) {
    replies.push(base(1));
    await store.refresh();
  }
  assert.equal(notified, 1, "five refreshes with the same content notify nobody again");
  assert.equal(store.getSnapshot().data, first);
  stop();
});

test("perf contract: one changed conversation replaces one object out of forty", async () => {
  const { sync, replies } = client();
  const before = await sync.read([]);
  replies.push({ ...base(2), sessions: [summary("s7", "New title")] });
  const after = await sync.read([]);
  const replaced = after.sessions.filter((s, i) => s !== before.sessions[i]).length;
  assert.equal(replaced, 1);
  assert.equal(after.projects, before.projects);
});

test("perf contract: appending one message keeps the other five hundred identical", async () => {
  const { sync, replies } = client();
  await sync.read([]);
  const history = [{ event: "tier", tier: "big" }] as unknown as Session["settingsHistory"];
  replies.push({
    ...base(2),
    details: [
      {
        id: "s3",
        reset: true,
        messageCount: 500,
        metadata: { ...summary("s3"), settingsHistory: history, summaryOnly: false },
        messages: Array.from({ length: 500 }, (_, index) => ({
          index,
          message: message(`m${index}`),
        })),
      },
    ],
  });
  const opened = (await sync.read(["s3"])).sessions.find((s) => s.id === "s3")!;
  const { settingsHistory: _dropped, ...meta } = { ...summary("s3"), summaryOnly: false };
  replies.push({
    ...base(3),
    sessions: [summary("s3")],
    details: [
      {
        id: "s3",
        reset: false,
        messageCount: 501,
        metadata: meta,
        messages: [{ index: 500, message: message("m500") }],
      },
    ],
  });
  const next = (await sync.read(["s3"])).sessions.find((s) => s.id === "s3")!;
  assert.equal(next.messages.length, 501);
  assert.equal(
    next.messages.filter((m, i) => m !== opened.messages[i]).length,
    1,
    "only the appended message is a new object",
  );
  assert.equal(
    next.settingsHistory,
    opened.settingsHistory,
    "a history that was not sent stays the same array",
  );
});

test("perf contract: a repeated query returns the same object and overlapping ones share a request", async () => {
  let calls = 0;
  let rows = [{ id: "a" }];
  const poll = createStablePoll(async () => {
    calls++;
    return JSON.parse(JSON.stringify(rows));
  });
  const [a, b] = await Promise.all([poll("list", { key: "x" }), poll("list", { key: "x" })]);
  assert.equal(calls, 1, "overlapping identical queries share one request");
  assert.equal(a, b);
  assert.equal(await poll("list", { key: "x" }), a, "an unchanged answer is the same object");
  rows = [{ id: "a" }, { id: "b" }];
  assert.notEqual(await poll("list", { key: "x" }), a, "a changed answer is a new object");
  assert.equal(calls, 3);
});
