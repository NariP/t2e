import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { afterCommand, commandSignals, commandTopics } from "../src/lib/command-signals.ts";

const src = new URL("../src/", import.meta.url).pathname;

const samples: Record<string, Record<string, unknown>> = {
  today_control: { action: { kind: "selectSuggestion", thread: "day", selector: "#1" } },
  chrome_link_settings: { change: { scope: "global", org: "mint", profileId: "Default" } },
  delete_archived_sessions: { sessionIds: ["a", "b"] },
  connector_draft_decide: { id: "d", decision: "register" },
  inbox_todo: { org: "o", id: 1, draft: { title: "t", date: "2026-12-12", content: "" } },
  save_app_data: { key: "journal", value: [] },
  mutate_app_record: { key: "providers", id: "p", value: null, expected: null },
  artifact_library: { request: { op: "install" } },
  bot_control: { operation: "save" },
  inbox_action: { request: { kind: "addRule", organization: "personal" } },
  inbox_reply: { organization: "personal", ticket: "t" },
  inbox_sync: { organization: "personal", id: "s" },
  inbox_mark: { org: "personal", id: 1, read: true },
  inbox_save: { source: { org: "personal", id: "s", enabled: true } },
  inbox_remove: { org: "personal", id: "s" },
  jobs_control: {
    action: { kind: "worker", request: { kind: "connect", organization: "personal" } },
  },
};

function recorder() {
  const sent: { topic: string; detail: unknown }[] = [];
  const run = afterCommand((topic, detail) => sent.push({ topic, detail }));
  return { sent, run };
}

test("every table command publishes exactly its listed topics once after the host succeeds", async () => {
  for (const [command, rows] of Object.entries(commandSignals)) {
    const args = samples[command] ?? {};
    const { sent, run } = recorder();
    const host = (_command: string, _args: unknown) => Promise.resolve({ ok: command });
    const value = await run(command, args, host(command, args));
    assert.deepEqual(value, { ok: command }, command);
    assert.deepEqual(
      sent.map((row) => row.topic),
      rows.map((row) => row.topic),
      command,
    );
    assert.equal(new Set(sent.map((row) => row.topic)).size, sent.length, command);
  }
});

test("a failed host call publishes nothing and keeps the original error", async () => {
  for (const command of Object.keys(commandSignals)) {
    const { sent, run } = recorder();
    const failure = new Error(`host refused ${command}`);
    await assert.rejects(run(command, samples[command] ?? {}, Promise.reject(failure)), failure);
    assert.deepEqual(sent, [], command);
  }
});

test("payload topics take their detail from the call arguments", () => {
  assert.deepEqual(commandTopics("chrome_link_settings"), []);
  assert.deepEqual(commandTopics("delete_archived_sessions", samples.delete_archived_sessions), [
    { topic: "sessionsDeleted", detail: ["a", "b"] },
    { topic: "workspaceChange", detail: undefined },
  ]);
  assert.deepEqual(commandTopics("save_app_data", { key: "journal" }), [
    { topic: "recordsChange", detail: "journal" },
  ]);
  assert.deepEqual(commandTopics("mutate_app_record", { key: "providers" }), [
    { topic: "recordsChange", detail: "providers" },
  ]);
  assert.deepEqual(commandTopics("provider_save", {}), [
    { topic: "recordsChange", detail: "providers" },
  ]);
  assert.deepEqual(commandTopics("creative_action", { request: { op: "status" } }), []);
  assert.deepEqual(commandTopics("creative_action", { request: { op: "cancel" } }), [
    { topic: "workspaceChange", detail: undefined },
  ]);
});

test("request kinds and options decide whether a command changes anything", () => {
  assert.deepEqual(commandTopics("artifact_library", { request: { op: "list" } }), []);
  assert.deepEqual(
    commandTopics("artifact_library", { request: { op: "install" } }).map((r) => r.topic),
    ["addonsChange"],
  );
  assert.deepEqual(commandTopics("inbox_todo", { org: "o", id: 1, draft: null }), []);
  assert.deepEqual(commandTopics("connector_draft_decide", { decision: "discard" }), []);
  assert.deepEqual(commandTopics("bot_control", { operation: "get" }), []);
  assert.deepEqual(commandTopics("bot_control", { operation: "save" }), [
    { topic: "workspaceChange", detail: undefined },
  ]);
  assert.deepEqual(
    commandTopics("inbox_action", { request: { kind: "list", organization: "o" } }),
    [],
  );
  assert.deepEqual(
    commandTopics("inbox_action", { request: { kind: "addRule", organization: "o" } }),
    [{ topic: "noticeChange", detail: "o" }],
  );
  assert.deepEqual(
    commandTopics("jobs_control", { action: { kind: "worker", request: { kind: "locations" } } }),
    [],
  );
  assert.deepEqual(
    commandTopics("jobs_control", {
      action: { kind: "worker", request: { kind: "run", input: { kind: "state" } } },
    }),
    [],
  );
  assert.deepEqual(
    commandTopics("jobs_control", {
      action: { kind: "worker", request: { kind: "connect", organization: "o" } },
    }),
    [{ topic: "workersChange", detail: undefined }],
  );
  assert.deepEqual(commandTopics("vault_accounts", { org: "o" }), []);
  assert.deepEqual(commandTopics("update_preferences", { items: [] }), []);
});

const uiOnlyTopics = new Set([
  "warning",
  "openBot",
  "openBrowser",
  "openRoutine",
  "settingsTab",
  "assistantResume",
  "captureSource",
  "captureOpen",
  "botHandoff",
  "uiRequest",
  "addonRequest",
  "terminalFocus",
  "navigate",
  "botSeen",
  "openChatLink",
  "remoteSettings",
  "compactionStart",
  "compactionEnd",
  "closeActiveTab",
  "openGuide",
  "browserOpen",
  "language",
]);

const notAfterCommand: Record<string, string> = {
  "features/onboarding/bridge.ts guideChange":
    "guide.write tells the guide screens after its own profile write in both browser and app modes",
  "lib/language-packs.ts guideChange":
    "choosing a language changes the guide's profile section in the core; this tells the guide screens, as guide.write does",
  "lib/settings.ts profileSync": "profile sync finished after reads; no command changed data",
  "components/followup-composer.tsx workspaceChange":
    "refreshes after a failed hold so the queue drops its optimistic state",
  "lib/use-live-reply.ts workspaceChange": "a streamed reply finished; no command was called",
};

const hostCall = /\b(?:call|invoke|poll|hostCommand)\s*(?:<[^>]*>)?\s*\(/;
const sendPattern = /signals\.([A-Za-z]+)\.send\(/g;
const span = 12;

function sendsAfterHostCalls(file: string, code: string) {
  const lines = code.split("\n");
  const found: { key: string; line: number; afterHost: boolean }[] = [];
  lines.forEach((text, index) => {
    for (const match of text.matchAll(sendPattern)) {
      const topic = match[1] ?? "";
      if (uiOnlyTopics.has(topic)) continue;
      const before = lines.slice(Math.max(0, index - span), index + 1).join("\n");
      found.push({ key: `${file} ${topic}`, line: index + 1, afterHost: hostCall.test(before) });
    }
  });
  return found;
}

test("the source scan notices a hand-written send right after a host call", () => {
  const code = [
    "async function save() {",
    '  await call("save_vault_account", { input });',
    "  setSaved(true);",
    '  signals.warning.send({ message: "Check the queue" });',
    "  signals.vaultChange.send();",
    "}",
    'const open = () => signals.navigate.send("today");',
  ].join("\n");
  assert.deepEqual(sendsAfterHostCalls("x.tsx", code), [
    { key: "x.tsx vaultChange", line: 5, afterHost: true },
  ]);
});

test("every send left in the desktop UI is UI-only or not a follow-up to a host command", async () => {
  const files = (await readdir(src, { recursive: true })).filter(
    (file) => /\.tsx?$/.test(file) && !/\.(test|d)\.tsx?$/.test(file),
  );
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const file of files.sort()) {
    const code = await readFile(join(src, file), "utf8");
    for (const row of sendsAfterHostCalls(file, code)) {
      if (row.key in notAfterCommand) used.add(row.key);
      else if (row.afterHost) offenders.push(`${file}:${row.line} ${row.key.split(" ")[1]}`);
    }
  }
  assert.deepEqual(offenders, [], "add the command to lib/command-signals.ts instead");
  assert.deepEqual(
    Object.keys(notAfterCommand).filter((key) => !used.has(key)),
    [],
    "remove allow-list entries whose send is gone",
  );
});

test("every mutating command wrapper publishes through the table", async () => {
  const workspace = await readFile(join(src, "lib/workspace.ts"), "utf8");
  assert.equal(workspace.match(/publishOnSuccess\(command, args,/g)?.length, 2);
  for (const [file, command] of [
    ["features/artifacts/client.ts", '"artifact_library"'],
    ["features/organizations/EnvImport.tsx", "command"],
    ["features/jobs/worker.ts", '"jobs_control"'],
    ["features/inbox/InboxPanel.tsx", '"inbox_action"'],
    ["features/inbox/InboxPanel.tsx", '"inbox_sync"'],
    ["features/inbox/InboxPanel.tsx", '"inbox_reply"'],
  ] as const) {
    const code = await readFile(join(src, file), "utf8");
    assert.match(code, new RegExp(`publishOnSuccess\\(\\s*${command}`), file);
  }
});
