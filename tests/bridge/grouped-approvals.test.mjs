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

const toolCall = (action, input) => ({
  method: "item/tool/call",
  params: { tool: "t2e", arguments: { action, input: JSON.stringify(input) } },
});
const command = (text, itemId) => ({
  method: "item/commandExecution/requestApproval",
  params: { itemId, command: text, reason: null },
});
const tabs = {
  org: "work",
  value: {
    selectedTabId: "t1",
    tabs: [
      { targetId: "t1", url: "https://shop.test/cart", title: "Cart" },
      { targetId: "t2", url: "https://other.test/", title: "Other" },
    ],
  },
};

async function run(t, sequence, answer, config = {}) {
  const root = mkdtempSync(join(tmpdir(), "t2e-grouped-"));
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
      extra: { T2E_PROFILE_ROOT: root, FAKE_DIR: root, FAKE_SEQUENCE: JSON.stringify(sequence) },
    }),
  });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  send({
    type: "start",
    provider: "codex",
    sessionId: "grouped-test",
    cwd: root,
    prompt: "fixture",
    context: "",
    actions: tools.map((tool) => tool.name),
    tools,
    appTools: true,
    permissionMode: "ask",
    task: "Check the cart totals",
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
      send({ type: "answer", id: event.id, ...answer(event) });
    }
    if (
      event.type === "activity" &&
      /^(?:Allowed automatically|Ran as planned) · /.test(event.text ?? "")
    )
      events.push(event);
    if (event.type === "app_tool") {
      if (["navigate", "evaluate", "execute"].includes(event.args.action)) events.push(event);
      send({
        type: "tool_result",
        id: event.id,
        result: event.args.action === "tabs" ? tabs : { ok: true },
      });
    }
    if (event.type === "done") {
      assert.equal(event.status, "completed", event.error);
      const results = readFileSync(join(root, "codex.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((record) => "sequenceResult" in record)
        .map((record) => record.result);
      return { events, results };
    }
  }
  assert.fail("bridge closed before the run finished");
}

test("a run-wide allow on a browser step stops asking for the same kind on the same site only", async (t) => {
  const step = (action, extra = {}) =>
    toolCall("browser_control", { action, org: "work", tabId: "t1", ...extra });
  const { events } = await run(
    t,
    [
      step("evaluate", { script: "1" }),
      step("evaluate", { script: "2" }),
      step("execute", { steps: [{ op: "click", ref: "@e1" }] }),
      step("evaluate", { script: "3", tabId: "t2" }),
      step("navigate", { url: "https://shop.test/b" }),
    ],
    () => ({ allow: true, scope: "run" }),
  );
  assert.deepEqual(
    events.map((e) => (e.type === "app_tool" ? `${e.type}:${e.args.action}` : e.type)),
    [
      "approval",
      "app_tool:evaluate",
      "activity",
      "app_tool:evaluate",
      "approval",
      "app_tool:execute",
      "approval",
      "app_tool:evaluate",
      "app_tool:navigate",
    ],
  );
  const first = events[0].presentation;
  assert.equal(first.task, "Check the cart totals");
  assert.match(first.runGrant, /shop\.test/);
  assert.match(events[2].detail, /shop\.test/);
  assert.equal(events[4].presentation.runGrant, undefined);
  assert.match(events[6].presentation.runGrant, /other\.test/);
});

test("this-time-only answers keep asking for every step", async (t) => {
  const { events } = await run(
    t,
    [command("git status", "c1"), command("git status", "c2")],
    () => ({ allow: true }),
  );
  assert.deepEqual(
    events.map((e) => e.type),
    ["approval", "approval"],
  );
});

test("Codex commands share the read-only group after a run-wide allow, but risky ones still ask", async (t) => {
  const { events, results } = await run(
    t,
    [
      command("git status", "c1"),
      command("ls -la", "c2"),
      command("git push origin main", "c3"),
      command("rm -f notes.txt", "c4"),
    ],
    (event) => ({ allow: true, ...(event.presentation?.runGrant ? { scope: "run" } : {}) }),
  );
  assert.deepEqual(
    events.map((e) => e.type),
    ["approval", "activity", "approval", "approval"],
  );
  assert.ok(events[0].presentation.runGrant);
  assert.equal(events[2].presentation.runGrant, undefined);
  assert.equal(events[3].presentation.runGrant, undefined);
  assert.deepEqual(
    results.map((r) => r.decision),
    ["accept", "accept", "accept", "accept"],
  );
});

test("a planned batch is approved on one card and only its own steps skip asking", async (t) => {
  const plan = toolCall("approval_plan", {
    summary: "Check the cart and report",
    steps: [
      { tool: "commandExecution", command: "pnpm test", summary: "Run the tests" },
      {
        tool: "browser_control",
        action: "navigate",
        target: "https://shop.test/cart",
        summary: "Open the cart",
      },
      {
        tool: "browser_control",
        action: "evaluate",
        target: "https://shop.test/cart",
        summary: "Read the totals",
      },
      { tool: "send_session", target: "thread-2", summary: "Report to the review thread" },
    ],
  });
  const { events, results } = await run(
    t,
    [
      plan,
      command("pnpm test", "c1"),
      toolCall("browser_control", {
        action: "navigate",
        org: "work",
        tabId: "t1",
        url: "https://shop.test/b",
      }),
      toolCall("browser_control", { action: "evaluate", org: "work", tabId: "t1", script: "1" }),
      command("pnpm build", "c2"),
    ],
    () => ({ allow: true }),
  );
  assert.deepEqual(
    events.map((e) => (e.type === "app_tool" ? `${e.type}:${e.args.action}` : e.type)),
    ["approval", "activity", "app_tool:navigate", "activity", "app_tool:evaluate", "approval"],
  );
  const card = events[0].presentation;
  assert.equal(card.title, "Approve the task plan");
  assert.equal(card.description, "Check the cart and report");
  assert.deepEqual(
    card.steps.map((s) => Boolean(s.caution)),
    [false, false, true, true],
  );
  assert.match(events[1].text, /^Ran as planned · /);
  assert.match(events[3].text, /^Ran as planned · /);
  assert.equal(results[0].success, true);
  assert.deepEqual(
    results.slice(1).map((r) => r.decision ?? r.success),
    ["accept", true, true, "accept"],
  );
});

test("plans are refused in read-only runs and never ask in full-allow runs", async (t) => {
  const plan = toolCall("approval_plan", {
    summary: "Check",
    steps: [{ tool: "commandExecution", command: "ls", summary: "List" }],
  });
  const readOnly = await run(t, [plan], () => ({ allow: true }), { readOnly: true });
  assert.deepEqual(readOnly.events, []);
  assert.equal(readOnly.results[0].success, false);
  const bypass = await run(t, [plan], () => ({ allow: true }), { permissionMode: "bypass" });
  assert.deepEqual(bypass.events, []);
  assert.equal(bypass.results[0].success, true);
});
