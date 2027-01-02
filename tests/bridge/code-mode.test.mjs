import assert from "node:assert/strict";
import { test } from "node:test";
import { executionApproval } from "../../integrations/agent-bridge/execution-approval.ts";
import { childNetworkEnv } from "../fixtures/network-guard.mjs";
import { launch } from "./fixtures/scripted-run.mjs";

const sleepsEndAtOnce = [
  childNetworkEnv().NODE_OPTIONS,
  `--import=${new URL("./fixtures/instant-sleep.mjs", import.meta.url)}`,
]
  .filter(Boolean)
  .join(" ");

const codeMode = async (t, config, env) => {
  const run = launch(t, { config, env });
  assert.equal((await run.done()).status, "completed");
  return run.records().find((entry) => entry.argv).codeMode;
};

test("code mode reaches Claude only when the run opts in", async (t) => {
  assert.equal(await codeMode(t, { enableCodeMode: true }), "1");
  assert.equal(await codeMode(t, {}), null);
  assert.equal(await codeMode(t, { enableCodeMode: "yes" }), null);
  const inherited = { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "1" };
  assert.equal(await codeMode(t, { enableCodeMode: false }, inherited), null);
});

test("read-only runs and bot chats never start in code mode", async (t) => {
  assert.equal(await codeMode(t, { enableCodeMode: true, readOnly: true }), null);
  assert.equal(await codeMode(t, { enableCodeMode: true, botChat: true }), null);
});

test("calls made from code still ask before writing, reaching out or changing app data", async (t) => {
  const steps = [
    { tool: { tool_name: "REPL", input: { code: "await tools.Write({})" } } },
    { tool: { tool_name: "Write", input: { file_path: "a.txt", content: "x" } } },
    { tool: { tool_name: "WebFetch", input: { url: "https://example.test" } } },
    { app: { action: "memory_save", input: { title: "x" } } },
    { app: { action: "wait_for", input: { kind: "time", reason: "x" } } },
  ];
  const denied = launch(t, { steps, config: { enableCodeMode: true } });
  assert.equal((await denied.done()).status, "completed");
  const asked = denied.events.filter((event) => event.type === "approval");
  assert.deepEqual(
    asked.map((event) => event.title),
    ["REPL", "Write", "WebFetch"],
    "after three cards without a plan the next risky call is refused and asks for a plan",
  );
  const reached = (run) =>
    run.events.filter((event) => event.type === "app_tool").map((event) => event.action);
  assert.deepEqual(reached(denied), ["wait_for"]);
  for (const entry of denied.records().filter((item) => item.tool))
    assert.equal(entry.answer.behavior, "deny", entry.tool);
  const allowed = launch(t, { steps, config: { enableCodeMode: true }, reply: "allow" });
  await allowed.done();
  for (const entry of allowed.records().filter((item) => item.tool))
    assert.equal(entry.answer.behavior, "allow", entry.tool);
  assert.deepEqual(reached(allowed), ["wait_for"]);
  const plain = launch(t, { steps });
  await plain.done();
  const titles = (run) =>
    run.events.filter((event) => event.type === "approval").map((event) => event.title);
  assert.deepEqual(titles(plain), titles(denied));
  assert.deepEqual(reached(plain), reached(denied));
});

test("guarded code mode checks each risky call inside the code, not only the code", async (t) => {
  const run = launch(t, {
    steps: [
      { tool: { tool_name: "REPL", input: { code: "await tools.Bash({})" } } },
      { tool: { tool_name: "Read", input: { file_path: "a.txt" } } },
      { tool: { tool_name: "Bash", input: { command: "gh pr merge 7" } } },
    ],
    config: { enableCodeMode: true, permissionMode: "guarded" },
  });
  await run.done();
  const answers = Object.fromEntries(
    run
      .records()
      .filter((entry) => entry.tool)
      .map((entry) => [entry.tool, entry.answer.behavior]),
  );
  assert.deepEqual(answers, { REPL: "allow", Read: "allow", Bash: "deny" });
});

test("code mode cannot loop on wait past the run's limit", async (t) => {
  const wait = { app: { action: "wait", input: { seconds: 1, reason: "page" } } };
  const run = launch(t, {
    steps: [wait, wait, wait, wait],
    config: { enableCodeMode: true },
    env: { NODE_OPTIONS: sleepsEndAtOnce },
  });
  await run.done();
  const waits = run.records().filter((entry) => entry.app === "wait");
  assert.deepEqual(
    waits.map((entry) => Boolean(entry.answer.mcp_response.result.isError)),
    [false, false, false, true],
  );
});

test("the Bash hook still refuses opening a web page from code in full-access mode", async (t) => {
  const run = launch(t, {
    steps: [{ hook: { tool_name: "Bash", tool_input: { command: "open https://example.test" } } }],
    config: { enableCodeMode: true, permissionMode: "bypass" },
  });
  await run.done();
  const decisions = run
    .records()
    .filter((entry) => entry.hook)
    .map((entry) => entry.answer.hookSpecificOutput?.permissionDecision);
  assert.ok(decisions.includes("deny"));
});

test("Codex execution approval ignores the code mode setting", async () => {
  const command = { command: "gh pr merge 7" };
  for (const enableCodeMode of [true, false]) {
    let asked = 0;
    const ask = async () => {
      asked += 1;
      return { allow: false };
    };
    const decide = (config) =>
      executionApproval(
        { enableCodeMode, ...config },
        ask,
        "item/commandExecution/requestApproval",
        command,
      );
    assert.equal(await decide({ permissionMode: "ask" }), "decline");
    assert.equal(await decide({ permissionMode: "guarded" }), "decline");
    assert.equal(asked, 2);
    assert.equal(await decide({ permissionMode: "bypass", readOnly: true }), "decline");
    assert.equal(asked, 2);
  }
});
