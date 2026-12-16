import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const bridge = fileURLToPath(new URL("../../integrations/agent-bridge/agent.ts", import.meta.url));
const fake = fileURLToPath(new URL("./fixtures/fake-runner.mjs", import.meta.url));
const tools = JSON.parse(
  readFileSync(new URL("../../src-tauri/declarations/core-tools.json", import.meta.url), "utf8"),
);

async function invoke(t, action, args, config = {}, card = null, allow = true) {
  const root = mkdtempSync(join(tmpdir(), "t2e-guarded-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const codexPath = join(root, "codex");
  writeFileSync(codexPath, `#!/bin/sh\nexec "${process.execPath}" "${fake}" codex "$@"\n`, {
    mode: 0o755,
  });
  const child = spawn(process.execPath, [bridge], {
    cwd: root,
    stdio: ["pipe", "pipe", "inherit"],
    timeout: 20000,
    env: {
      HOME: root,
      PATH: process.env.PATH,
      T2E_PROFILE_ROOT: root,
      FAKE_DIR: root,
      FAKE_TOOL_CALL: JSON.stringify({ action, input: JSON.stringify(args) }),
    },
  });
  t.after(() => child.kill());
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
      const result = card && !event.args.confirmToken ? { approvalRequired: card } : { ok: true };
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

test("ask still gates terminal and browser opens", async (t) => {
  for (const [action, args] of [
    ["terminal", openTerminal],
    ["browser", openBrowser],
  ]) {
    const { events } = await invoke(t, action, args, { permissionMode: "ask" });
    assert.deepEqual(
      events.map((e) => e.type),
      ["approval", "app_tool"],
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
  assert.match(JSON.stringify(toolResult.contentItems), /읽기 전용/);
});
