import assert from "node:assert/strict";
import { test } from "node:test";
import { createPollStore } from "../src/lib/poll-store.ts";
import {
  type SyncRequest,
  type SyncResponse,
  createWorkspaceSync,
} from "../src/lib/workspace-sync.ts";
import type { Session } from "../src/lib/workspace.ts";
const message = (id: string, text = id) => ({ id, role: "assistant", text });
const summary = (id: string) =>
  ({ id, projectId: "p", title: id, messages: [message("last")], summaryOnly: true }) as Session;
function response(revision = 0): SyncResponse {
  return {
    epoch: "e",
    revision,
    reset: false,
    order: { projects: ["p"], sessions: ["a", "b"] },
    projects: [],
    sessions: [],
    details: [],
  };
}
test("load selected history once, merge deltas with stable message references, retain recently closed histories", async () => {
  const requests: SyncRequest[] = [];
  const replies: SyncResponse[] = [];
  const client = createWorkspaceSync(async (r) => {
    requests.push(r);
    return replies.shift()!;
  });
  replies.push({
    ...response(),
    reset: true,
    projects: [{ id: "p", name: "P", path: "", org: "hobby" }],
    sessions: [summary("a"), summary("b")],
  });
  const index = await client.read();
  assert.equal(index.sessions[0].summaryOnly, true);
  replies.push({
    ...response(),
    details: [
      {
        id: "a",
        reset: true,
        metadata: summary("a"),
        messageCount: 2,
        messages: [
          { index: 0, message: message("first") },
          { index: 1, message: message("second") },
        ],
      },
    ],
  });
  const loaded = await client.read(["a"]);
  assert.equal(requests.at(-1)!.details.a, null);
  assert.equal(loaded.sessions[0].summaryOnly, false);
  replies.push({
    ...response(1),
    sessions: [summary("a")],
    details: [
      {
        id: "a",
        reset: false,
        metadata: summary("a"),
        messageCount: 3,
        messages: [
          { index: 1, message: message("second", "edited") },
          { index: 2, message: message("third") },
        ],
      },
    ],
  });
  const changed = await client.read(["a"]);
  assert.equal(requests.at(-1)!.details.a, 0);
  assert.equal(changed.sessions[0].messages[0], loaded.sessions[0].messages[0]);
  assert.equal(changed.sessions[1], loaded.sessions[1]);
  assert.deepEqual(
    changed.sessions[0].messages.map((m) => m.text),
    ["first", "edited", "third"],
  );
  replies.push(response(1));
  assert.equal(await client.read(["a"]), changed);
  replies.push({
    ...response(2),
    details: [{ id: "a", reset: false, metadata: summary("a"), messageCount: 1, messages: [] }],
  });
  assert.equal((await client.read(["a"])).sessions[0].messages.length, 1);
  replies.push(response(2));
  const closed = await client.read();
  assert.equal(closed.sessions[0].summaryOnly, false);
  assert.equal(closed.sessions[0].messages[0], loaded.sessions[0].messages[0]);
  replies.push(response(2));
  await client.read(["a"]);
  assert.equal(requests.at(-1)!.details.a, 2);
  replies.push({ ...response(3), order: { projects: ["p"], sessions: ["b"] } });
  assert.deepEqual(
    (await client.read(["a"])).sessions.map((s) => s.id),
    ["b"],
  );
});
test("coalesces in-flight selection changes and resets all cursors after restart or scope change", async () => {
  const requests: SyncRequest[] = [];
  let release: (r: SyncResponse) => void = () => {};
  const client = createWorkspaceSync(async (r) => {
    requests.push(r);
    if (requests.length === 1)
      return new Promise((resolve) => {
        release = resolve;
      });
    return {
      ...response(),
      sessions: [summary("b")],
      details: [
        {
          id: "b",
          reset: true,
          metadata: summary("b"),
          messageCount: 1,
          messages: [{ index: 0, message: message("b") }],
        },
      ],
    };
  });
  const first = client.read(["a"]);
  const second = client.read(["b"]);
  assert.equal(first, second);
  release({ ...response(), reset: true, sessions: [summary("a"), summary("b")] });
  const result = await second;
  assert.equal(requests.length, 2);
  assert.deepEqual(Object.keys(requests[1].details), ["b"]);
  assert.equal(result.sessions[0].summaryOnly, true);
  assert.equal(result.sessions[1].summaryOnly, false);
  const replies = [
    { ...response(), reset: true, sessions: [summary("a"), summary("b")] },
    { ...response(), epoch: "new-scope", reset: true, order: { projects: [], sessions: [] } },
  ];
  const reset = createWorkspaceSync(async () => replies.shift()!);
  await reset.read();
  assert.deepEqual((await reset.read()).sessions, []);
});
test("identity poll stores do not stringify transcripts or notify on unchanged data", async () => {
  let calls = 0;
  let reads = 0;
  const initial = {
    toJSON() {
      throw new Error("should not serialize");
    },
  };
  let value = initial;
  const store = createPollStore(
    initial,
    async () => {
      reads++;
      return value;
    },
    () => 100000,
    true,
  );
  const stop = store.subscribe(() => calls++);
  await store.refresh();
  assert.equal(calls, 0);
  value = { ...initial };
  await store.refresh();
  assert.equal(calls, 1);
  await store.refresh();
  assert.equal(calls, 1);
  stop();
  assert.equal(reads, 3);
});
test("a failed request retains the last valid view and retries from the same cursor", async () => {
  let fail = false;
  const requests: SyncRequest[] = [];
  const client = createWorkspaceSync(async (r) => {
    requests.push(r);
    if (fail) throw Error("offline");
    return {
      ...response(2),
      reset: !r.epoch,
      sessions: r.epoch ? [] : [summary("a"), summary("b")],
    };
  });
  const first = await client.read();
  fail = true;
  await assert.rejects(client.read(), /offline/);
  assert.equal(client.getSnapshot(), first);
  fail = false;
  assert.equal(await client.read(), first);
  assert.equal(requests[2].since, 2);
});
test("hidden history retains its cursor and catches up edits without replaying a full transcript", async () => {
  const requests: SyncRequest[] = [];
  const replies: SyncResponse[] = [];
  const client = createWorkspaceSync(async (r) => {
    requests.push(r);
    return replies.shift()!;
  });
  replies.push({
    ...response(1),
    reset: true,
    sessions: [summary("a")],
    details: [
      {
        id: "a",
        reset: true,
        metadata: summary("a"),
        messageCount: 2,
        messages: [
          { index: 0, message: message("one") },
          { index: 1, message: message("two") },
        ],
      },
    ],
  });
  await client.read(["a"]);
  replies.push({
    ...response(2),
    sessions: [{ ...summary("a"), title: "Renamed", status: "running" }],
  });
  const hidden = await client.read();
  assert.equal(hidden.sessions[0].title, "Renamed");
  assert.equal(hidden.sessions[0].messages.length, 2);
  replies.push({
    ...response(3),
    details: [
      {
        id: "a",
        reset: false,
        metadata: { ...summary("a"), title: "Renamed" },
        messageCount: 1,
        messages: [{ index: 0, message: message("one", "edited while hidden") }],
      },
    ],
  });
  const reopened = await client.read(["a"]);
  assert.equal(requests.at(-1)!.details.a, 1);
  assert.deepEqual(
    reopened.sessions[0].messages.map((m) => m.text),
    ["edited while hidden"],
  );
  replies.push({ ...response(4), epoch: "new", reset: true, sessions: [summary("a")] });
  assert.equal((await client.read()).sessions[0].summaryOnly, true);
});
test("hidden history cache evicts oldest panes and oversized transcripts", async () => {
  const ids = Array.from({ length: 8 }, (_, i) => String(i));
  const requests: SyncRequest[] = [];
  const client = createWorkspaceSync(async (r) => {
    requests.push(r);
    return {
      ...response(1),
      reset: !r.epoch,
      order: { projects: [], sessions: ids },
      sessions: !r.epoch ? ids.map(summary) : [],
      details: Object.entries(r.details)
        .filter(([, cursor]) => cursor === null)
        .map(([id]) => ({
          id,
          reset: true,
          metadata: summary(id),
          messageCount: 1,
          messages: [{ index: 0, message: message(id, id === "7" ? "x".repeat(2_000_001) : id) }],
        })),
    };
  });
  for (const id of ids) await client.read([id]);
  await client.read();
  assert.equal(client.getSnapshot().sessions.find((s) => s.id === "0")!.summaryOnly, true);
  assert.equal(client.getSnapshot().sessions.find((s) => s.id === "7")!.summaryOnly, true);
  assert.equal(client.getSnapshot().sessions.find((s) => s.id === "6")!.summaryOnly, false);
  await client.read(["0"]);
  assert.equal(requests.at(-1)!.details["0"], null);
});
test("a status-only poll keeps the activity array, so views keyed on it skip work", async () => {
  const replies: SyncResponse[] = [];
  const client = createWorkspaceSync(async () => replies.shift()!);
  const meta = (status: string, activities: Session["activities"]) =>
    ({
      ...summary("a"),
      status,
      activities,
      approvals: [],
      settingsHistory: [],
    }) as unknown as Session;
  const log = [{ text: "read", detail: "x".repeat(10000) }];
  replies.push({
    ...response(),
    reset: true,
    sessions: [summary("a"), summary("b")],
    details: [
      { id: "a", reset: true, metadata: meta("running", log), messageCount: 0, messages: [] },
    ],
  });
  const first = (await client.read(["a"])).sessions[0];
  replies.push({
    ...response(1),
    details: [
      {
        id: "a",
        reset: false,
        metadata: meta("completed", [{ text: "read", detail: "x".repeat(10000) }]),
        messageCount: 0,
        messages: [],
      },
    ],
  });
  const second = (await client.read(["a"])).sessions[0];
  assert.equal(second.status, "completed");
  assert.equal(second.activities, first.activities);
  assert.equal(second.approvals, first.approvals);
  replies.push({
    ...response(2),
    details: [
      {
        id: "a",
        reset: false,
        metadata: meta("running", [...log, { text: "next", detail: "y" }]),
        messageCount: 0,
        messages: [],
      },
    ],
  });
  const third = (await client.read(["a"])).sessions[0];
  assert.notEqual(third.activities, first.activities);
  assert.equal(third.activities.length, 2);
});

test("answered decisions are sent only when they change and survive summary and detail updates", async () => {
  const replies: SyncResponse[] = [];
  const client = createWorkspaceSync(async () => replies.shift()!);
  const record = (state: string) => ({
    id: "d",
    thread: "a",
    kind: "approval",
    state,
    answer: state === "answered" ? "approve" : "",
    prompt: "Run build",
    plan: false,
    after: 1,
  });
  const meta = (decisions?: Session["decisions"]) =>
    ({
      ...summary("a"),
      activities: [],
      approvals: [],
      ...(decisions ? { decisions } : {}),
    }) as unknown as Session;
  const detail = (decisions?: Session["decisions"]) => ({
    id: "a",
    reset: false,
    metadata: meta(decisions),
    messageCount: 0,
    messages: [],
  });
  replies.push({
    ...response(),
    reset: true,
    sessions: [summary("a"), summary("b")],
    details: [{ ...detail([record("pending")]), reset: true }],
  });
  const first = (await client.read(["a"])).sessions[0];
  assert.equal(first.decisions?.[0]?.state, "pending");
  replies.push({ ...response(1), details: [detail([record("answered")])] });
  const answered = (await client.read(["a"])).sessions[0];
  assert.equal(answered.decisions?.[0]?.state, "answered");
  replies.push({ ...response(2), sessions: [summary("a")], details: [detail()] });
  const quiet = (await client.read(["a"])).sessions[0];
  assert.equal(quiet.decisions, answered.decisions);
  replies.push({ ...response(3), sessions: [summary("a")] });
  const hidden = (await client.read([])).sessions[0];
  assert.equal(hidden.decisions, answered.decisions);
});

test("stream sync preserves unchanged usage, bots and suggestions", async () => {
  let n = 0;
  const client = createWorkspaceSync(
    async () =>
      ({
        ...response(n++),
        reset: n === 1,
        sessions: [
          {
            ...summary("a"),
            activities: [],
            settingsHistory: [],
            approvals: [],
            updatedAt: String(n),
            usage: { used: 45 },
          },
        ],
        bots: [
          { id: "a", name: "A" },
          { id: "b", name: String(n) },
        ],
        suggestions: [{ id: "x" }],
        botsRevision: n,
      }) as unknown as SyncResponse,
  );
  const a = await client.read();
  const b = await client.read();
  assert.deepEqual(
    [
      a.sessions[0].usage === b.sessions[0].usage,
      a.bots?.[0] === b.bots?.[0],
      a.bots?.[1] === b.bots?.[1],
      a.suggestions === b.suggestions,
    ],
    [true, true, false, true],
  );
});
