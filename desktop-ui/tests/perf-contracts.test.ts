import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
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
  assert.equal(notified, 1, "처음 채울 때 한 번");
  for (let i = 0; i < 5; i++) {
    replies.push(base(1));
    await store.refresh();
  }
  assert.equal(notified, 1, "내용이 같은 갱신 5번에 다시 깨운 횟수");
  assert.equal(store.getSnapshot().data, first);
  stop();
});

test("perf contract: one changed conversation replaces one object out of forty", async () => {
  const { sync, replies } = client();
  const before = await sync.read([]);
  replies.push({ ...base(2), sessions: [summary("s7", "새 제목")] });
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
    "새 객체는 붙은 메시지 하나",
  );
  assert.equal(next.settingsHistory, opened.settingsHistory, "안 온 이력은 직전 배열 그대로");
});

test("perf contract: a repeated query returns the same object and overlapping ones share a request", async () => {
  let calls = 0;
  let rows = [{ id: "a" }];
  const poll = createStablePoll(async () => {
    calls++;
    return JSON.parse(JSON.stringify(rows));
  });
  const [a, b] = await Promise.all([poll("list", { key: "x" }), poll("list", { key: "x" })]);
  assert.equal(calls, 1, "겹친 같은 조회는 요청 하나");
  assert.equal(a, b);
  assert.equal(await poll("list", { key: "x" }), a, "답이 같으면 같은 객체");
  rows = [{ id: "a" }, { id: "b" }];
  assert.notEqual(await poll("list", { key: "x" }), a, "답이 바뀌면 새 객체");
  assert.equal(calls, 3);
});

test("perf contract: whole-store subscriptions only go down", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? files(join(dir, e.name))
        : /\.tsx?$/.test(e.name)
          ? [join(dir, e.name)]
          : [],
    );
  const sites = files("src").flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .filter(
        (line) =>
          /\b(useWorkspaceSnapshot|useWorkspace|useBotWorkspace)\(/.test(line) &&
          !/export function/.test(line),
      )
      .map(() => file),
  );
  const ceiling = WHOLE_STORE_SITES;
  assert.ok(
    sites.length <= ceiling,
    `전체 구독 ${sites.length}곳 (상한 ${ceiling}). 늘어난 곳: 조각만 고르는 훅으로 바꿀 것`,
  );
  assert.equal(
    sites.length,
    ceiling,
    `전체 구독이 ${sites.length}곳으로 줄었다. 상한도 ${sites.length}로 내릴 것`,
  );
});
const WHOLE_STORE_SITES = 0;

test("perf contract: screens kept mounted while hidden only go down", () => {
  const kept = ["src/components/workbench.tsx", "src/components/project-desk.tsx"].flatMap(
    (file) =>
      readFileSync(file, "utf8").match(/<Activity\b|hidden=\{[^}]*(active|scope)[^}]*\}/g) ?? [],
  );
  assert.ok(
    kept.length <= HIDDEN_KEPT_SITES,
    `숨긴 채 남기는 곳이 ${kept.length}곳이에요(상한 ${HIDDEN_KEPT_SITES}): ${kept.join(" ")}`,
  );
});
const HIDDEN_KEPT_SITES = 2;

test("perf contract: components the compiler cannot memoize only go down", () => {
  const { skipped } = JSON.parse(
    execFileSync(process.execPath, ["scripts/react-compiler-report.mjs", "--json"], {
      encoding: "utf8",
    }),
  ) as { skipped: { file: string; line: number; reason: string }[] };
  assert.ok(
    skipped.length <= COMPILER_SKIPS,
    `memo하지 못하는 곳이 ${skipped.length}곳이에요(상한 ${COMPILER_SKIPS}). 새로 생긴 곳: pnpm run compiler:report`,
  );
});
const COMPILER_SKIPS = 1;
