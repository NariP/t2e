import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "../support/isolated-env.mjs";
import { spawnGroup } from "../support/processes.mjs";

const bridge = fileURLToPath(new URL("../../integrations/agent-bridge/agent.ts", import.meta.url));
const fake = fileURLToPath(new URL("./fixtures/fake-runner.mjs", import.meta.url));
const tools = JSON.parse(
  readFileSync(new URL("../../src-tauri/declarations/core-tools.json", import.meta.url), "utf8"),
);

async function invoke(t, action, args, config = {}, card = null, allow = true, tabs = null) {
  const root = mkdtempSync(join(tmpdir(), "t2e-guarded-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const codexPath = join(root, "codex");
  writeFileSync(codexPath, `#!/bin/sh\nexec "${process.execPath}" "${fake}" codex "$@"\n`, {
    mode: 0o755,
  });
  const child = spawnGroup(t, process.execPath, [bridge], {
    cwd: root,
    stdio: ["pipe", "pipe", "inherit"],
    timeout: 20000,
    env: isolatedEnv({
      home: root,
      extra: {
        T2E_PROFILE_ROOT: root,
        FAKE_DIR: root,
        FAKE_TOOL_CALL: JSON.stringify({ action, input: JSON.stringify(args) }),
      },
    }),
  });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  send({
    type: "start",
    provider: "codex",
    sessionId: "guarded-test",
    cwd: root,
    prompt: "fixture",
    context: "",
    actions: tools.map((tool) => tool.name),
    tools,
    appTools: true,
    permissionMode: "guarded",
    codexPath,
    codexStorageRoot: join(root, "storage"),
    devServerRoot: join(root, "servers"),
    ...config,
  });
  const events = [];
  for await (const line of createInterface({ input: child.stdout })) {
    const event = JSON.parse(line);
    if (event.type === "approval") {
      events.push(event);
      send({ type: "answer", id: event.id, allow });
    }
    if (event.type === "app_tool") {
      events.push(event);
      let result = card && !event.args.confirmToken ? { approvalRequired: card } : { ok: true };
      if (event.args.action === "tabs" && tabs) result = tabs;
      send({ type: "tool_result", id: event.id, result });
    }
    if (event.type === "done") {
      assert.equal(event.status, "completed", event.error);
      const records = readFileSync(join(root, "codex.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const { toolResult } = records.find((record) => record.toolResult);
      return { events, toolResult };
    }
  }
  assert.fail("bridge closed without completing the tool call");
}

const openBrowser = { action: "open", url: "https://example.test" };
const openTerminal = { action: "open" };
const todo = { id: 1, status: "done" };
for (const [action, args] of [
  ["terminal", openTerminal],
  ["terminal", { action: "write", id: "t1", text: "python3 /tmp/r.py\n" }],
  ["terminal", { action: "close", id: "t1" }],
  ["browser", openBrowser],
  ["browser", { action: "close" }],
  ["todo_update", todo],
]) {
  test(`guarded runs low-risk ${action} ${args.action ?? args.status} without approval`, async (t) => {
    const { events, toolResult } = await invoke(t, action, args);
    assert.deepEqual(
      events.map((e) => e.type),
      ["app_tool"],
    );
    assert.equal(events[0].action, action);
    assert.equal(toolResult.success, true);
  });
}

for (const [action, args] of [
  ["terminal", { action: "write", id: "t1", text: "git push origin main\n" }],
  ["browser", { action: "evaluate" }],
  ["chrome_profile", { action: "publish" }],
  ["memory_delete", { id: 1 }],
  ["settings", { changes: [{ key: "ui.theme", value: "dark" }] }],
]) {
  test(`guarded requests permission before high-risk ${action}`, async (t) => {
    const { events } = await invoke(t, action, args);
    assert.deepEqual(
      events.map((e) => e.type),
      ["approval", "app_tool"],
    );
    assert.equal(events[1].action, action);
  });
}

test("guarded only replays a backend confirmation after consent", async (t) => {
  const card = { title: "Review change", token: "fixture-token" };
  for (const allow of [true, false]) {
    const { events, toolResult } = await invoke(t, "todo_update", todo, {}, card, allow);
    const expected = ["app_tool", "approval"];
    if (allow) expected.push("app_tool");
    assert.deepEqual(
      events.map((e) => e.type),
      expected,
    );
    assert.equal(events[1].title, card.title);
    assert.deepEqual(events[0].args, todo);
    if (allow) assert.deepEqual(events[2].args, { ...todo, confirmToken: card.token });
    assert.equal(toolResult.success, allow);
  }
});

test("ask gates a terminal open and a non-web address, and opens a web page right away", async (t) => {
  for (const [action, args, expected] of [
    ["terminal", openTerminal, ["approval", "app_tool"]],
    ["browser", { action: "navigate", url: "file:///tmp/report.html" }, ["approval", "app_tool"]],
    ["browser", openBrowser, ["app_tool"]],
  ]) {
    const { events } = await invoke(t, action, args, { permissionMode: "ask" });
    assert.deepEqual(
      events.map((e) => e.type),
      expected,
      `${action} ${args.url ?? ""}`,
    );
  }
});

test("read-only blocks terminal writes without dispatching", async (t) => {
  const { events, toolResult } = await invoke(
    t,
    "terminal",
    { action: "write", id: "t1", text: "echo hi\n" },
    { readOnly: true },
  );
  assert.deepEqual(events, []);
  assert.equal(toolResult.success, false);
  assert.match(JSON.stringify(toolResult.contentItems), /read-only chat cannot run changes/);
});

test("a script uses only the matching engine tab, even when agent text names another site", async (t) => {
  const input = {
    action: "evaluate",
    org: "work",
    profileId: "primary",
    tabId: "t2",
    reason: "Check other.test",
    url: "https://wrong.test",
    script: "const n = 1;\nn + 2",
    password: "private-fixture",
  };
  const tabs = {
    org: "work",
    profileId: "primary",
    value: {
      selectedTabId: "t1",
      tabs: [
        { targetId: "t1", url: "https://elsewhere.test" },
        { targetId: "t2", url: "https://active.test/page?token=private-query", title: "Preview" },
      ],
    },
  };
  const { events } = await invoke(
    t,
    "browser_control",
    input,
    { language: "ko" },
    null,
    false,
    tabs,
  );
  assert.deepEqual(
    events.map((e) => e.type),
    ["app_tool", "approval"],
  );
  assert.deepEqual(events[0].args, { action: "tabs", profileId: "primary", org: "work" });
  const { presentation } = events[1];
  assert.equal(presentation.title, "웹페이지에서 스크립트 실행");
  assert.equal(presentation.expanded, false);
  assert.deepEqual(
    presentation.targets.map((t) => t.value),
    ["active.test", "Preview"],
  );
  assert.equal(presentation.description, input.reason);
  assert.equal(presentation.blocks.find((b) => b.kind === "code").body, input.script);
  assert.doesNotMatch(JSON.stringify(events[1]), /private-fixture|private-query/);
});

test("a missing engine tab never falls back to a supplied address and approval still sends the original input", async (t) => {
  const input = {
    action: "upload",
    tabId: "gone",
    url: "https://wrong.test",
    files: ["report.txt"],
  };
  const { events } = await invoke(t, "browser_control", input, {}, null, true, {
    value: { tabs: [] },
  });
  assert.deepEqual(
    events.map((e) => e.type),
    ["app_tool", "approval", "app_tool", "app_tool"],
  );
  assert.equal(events[3].args.action, "learning_flush");
  assert.ok(events[1].presentation.expanded);
  assert.doesNotMatch(JSON.stringify(events[1].presentation.targets), /wrong.test/);
  const { learningBatchId, ...sent } = events[2].args;
  assert.ok(learningBatchId);
  assert.deepEqual(sent, input);
});
