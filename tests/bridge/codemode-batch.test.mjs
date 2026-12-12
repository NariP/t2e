import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  classifyToolSafety,
  runReadOnlyBatch,
} from "../../integrations/agent-bridge/codemode-batch.ts";

const declared = JSON.parse(
  readFileSync(new URL("../../src-tauri/declarations/core-tools.json", import.meta.url), "utf8"),
);
const rust = readFileSync(
  new URL("../../src-tauri/src/jobs/codemode_batch.rs", import.meta.url),
  "utf8",
);
const classes = {
  ReadOnly: "read_only",
  Wait: "wait",
  ExternalSend: "external_send",
  Write: "write",
};
const step = (id, tool = "memory_list", args = {}) => ({ id, tool, args });
const recorder = (answer = () => ({ ok: true })) => {
  const calls = [];
  const dispatch = async (tool, args) => {
    calls.push([tool, args]);
    return answer(tool, args);
  };
  return { calls, dispatch };
};
const run = (steps, dispatch, limits) =>
  runReadOnlyBatch(steps, limits, classifyToolSafety, dispatch);

test("every tool has the same safety class as in the app and anything else needs approval", () => {
  const body = rust.slice(
    rust.indexOf("fn classify_tool_safety"),
    rust.indexOf("fn resolve_prev_string"),
  );
  const arms = [...body.matchAll(/((?:"\w+"[\s|]*)+)=>\s*\{?\s*ToolSafetyClass::(\w+)/g)];
  const expected = arms.flatMap(([, names, kind]) =>
    [...names.matchAll(/"(\w+)"/g)].map(([, name]) => [name, classes[kind]]),
  );
  assert.equal(expected.length, 25);
  for (const { name, mutating, batch, readOnlyActions } of declared) {
    const baseline = batch?.safety ?? (mutating ? "write" : "approval_required");
    expected.push([name, baseline]);
    if (mutating || name === "codemode_batch") assert.notEqual(baseline, "read_only", name);
    for (const action of batch?.actions ?? []) {
      if (mutating) assert.ok(readOnlyActions.includes(action), name);
      assert.equal(classifyToolSafety(name, { action }), "read_only", name);
    }
    for (const operation of batch?.operations ?? [])
      assert.equal(classifyToolSafety(name, { operation }), "read_only", name);
    for (const operation of batch?.sends ?? [])
      assert.equal(classifyToolSafety(name, { operation }), "external_send", name);
  }
  assert.ok(declared.some((t) => t.name === "codemode_batch" && !t.mutating));
  assert.equal(new Set(expected.map(([name]) => name)).size, expected.length);
  assert.deepEqual(
    expected.map(([name]) => [name, classifyToolSafety(name)]),
    expected,
  );
  for (const name of ["bot_propose", "", "Memory_list", " memory_list", "constructor", "__proto__"])
    assert.equal(classifyToolSafety(name), "approval_required", name);
});

test("read-only steps run in order and pass earlier output into later arguments", async () => {
  const { calls, dispatch } = recorder((tool) =>
    tool === "memory_list" ? { id: "mem_42", owner: { name: "한글" }, rows: [1, 2] } : { ok: true },
  );
  const result = await run(
    [
      step("first", "memory_list", { query: "deploy" }),
      step("second", "file_read", {
        target: "$prev.first.id",
        nested: [{ name: "$prev.first.owner.name" }, "$prev.first.rows"],
        all: "$prev.first",
        plain: "cost is $prev.first.id",
        limit: 3,
      }),
    ],
    dispatch,
  );
  assert.deepEqual(calls, [
    ["memory_list", { query: "deploy" }],
    [
      "file_read",
      {
        target: "mem_42",
        nested: [{ name: "한글" }, [1, 2]],
        all: { id: "mem_42", owner: { name: "한글" }, rows: [1, 2] },
        plain: "cost is $prev.first.id",
        limit: 3,
      },
    ],
  ]);
  const bytes = Buffer.byteLength(JSON.stringify(calls[1][1].all));
  assert.deepEqual(result, {
    status: "executed",
    completed: [
      { stepId: "first", tool: "memory_list", output: calls[1][1].all, bytes, error: null },
      { stepId: "second", tool: "file_read", output: { ok: true }, bytes: 11, error: null },
    ],
    failedStepId: null,
    skippedStepIds: [],
    totalBytes: bytes + 11,
  });
});

test("one unsafe step anywhere stops the whole batch before any tool runs", async () => {
  for (const [tool, safetyClass] of [
    ["file_write", "write"],
    ["inbox_reply", "external_send"],
    ["wait_for", "wait"],
    ["bot_propose", "approval_required"],
  ]) {
    const { calls, dispatch } = recorder();
    const result = await run([step("s1"), step("s2", tool), step("s3", "git_push")], dispatch);
    assert.deepEqual(result, {
      status: "needs_approval",
      blockedStepId: "s2",
      toolName: tool,
      safetyClass,
      reason: `Tool '${tool}' requires explicit approval outside read-only batch execution.`,
    });
    assert.deepEqual(calls, []);
  }
});

test("a step cannot become unsafe after the check", async () => {
  const steps = [step("s1"), step("s2", "file_read", { path: "a" })];
  const { calls, dispatch } = recorder(() => {
    steps[1].tool = "file_delete";
    steps.push(step("s3", "git_push"));
    return { tool: "file_delete" };
  });
  const result = await run(steps, dispatch);
  assert.deepEqual(
    calls.map(([tool]) => tool),
    ["memory_list", "file_read"],
  );
  assert.equal(result.completed.length, 2);
  const unsure = await runReadOnlyBatch([step("s1")], {}, () => undefined, dispatch);
  assert.equal(unsure.status, "needs_approval");
});

test("a failed step ends the batch and names the steps that did not run", async () => {
  for (const fail of [
    () => Promise.reject(Error("disk read error")),
    () => {
      throw Error("disk read error");
    },
  ]) {
    const called = [];
    const result = await run([step("a"), step("b", "git_log"), step("c"), step("d")], (tool) => {
      called.push(tool);
      return tool === "git_log" ? fail() : { ok: true };
    });
    assert.deepEqual(called, ["memory_list", "git_log"]);
    assert.equal(result.status, "executed");
    assert.equal(result.failedStepId, "b");
    assert.deepEqual(result.skippedStepIds, ["c", "d"]);
    assert.deepEqual(result.completed[1], {
      stepId: "b",
      tool: "git_log",
      output: null,
      bytes: 0,
      error: "disk read error",
    });
  }
});

test("step count, ids and limits are checked before any tool runs", async () => {
  const many = Array.from({ length: 13 }, (_, index) => step(`s${index}`));
  const { calls, dispatch } = recorder();
  await assert.rejects(run(many, dispatch), /max_steps limit \(13 > 12\)/);
  await assert.rejects(run([step("a"), step("b")], dispatch, { maxSteps: 1 }), /max_steps/);
  await assert.rejects(run([step("a")], dispatch, { maxSteps: Number.NaN }), /max_steps/);
  await assert.rejects(run([step("  ")], dispatch), /id must not be empty/);
  await assert.rejects(run([step("a"), step(" a ")], dispatch), /Duplicate batch step id: a/);
  assert.deepEqual(calls, []);
  assert.equal((await run(many.slice(1), dispatch)).completed.length, 12);
  assert.equal((await run([], dispatch)).status, "executed");
});

test("output past the byte budget stops the batch, counted in UTF-8 bytes", async () => {
  const { calls, dispatch } = recorder(() => "가나다");
  const steps = [step("a"), step("b"), step("c")];
  await assert.rejects(
    run(steps, dispatch, { maxOutputBytes: 21 }),
    /max_output_bytes budget \(22 > 21\)/,
  );
  assert.equal(calls.length, 2);
  assert.equal((await run(steps, dispatch, { maxOutputBytes: 33 })).totalBytes, 33);
  await assert.rejects(run(steps, recorder(() => "x".repeat(40000)).dispatch), /32768/);
});

test("a reference to a missing step or field fails without running that step", async () => {
  for (const [reference, reason] of [
    ["$prev.", /Invalid \$prev reference/],
    ["$prev.later.id", /'later' not found/],
    ["$prev.a.missing", /Field 'missing' not found in output of step 'a'/],
    ["$prev.a.rows.1", /Field '1' not found/],
    ["$prev.a.rows.length", /Field 'length' not found/],
    ["$prev.a.rows.00", /Field '00' not found/],
    ["$prev.a.constructor", /Field 'constructor' not found/],
  ]) {
    const { calls, dispatch } = recorder(() => ({ rows: [1] }));
    const steps = [step("a"), step("b", "file_read", { x: reference }), step("later")];
    await assert.rejects(run(steps, dispatch), reason, reference);
    assert.equal(calls.length, 1);
  }
});

test("text returned by a tool is never read as a reference, and a tool cannot rewrite the record", async () => {
  const { calls, dispatch } = recorder((_tool, args) => {
    if (args.copy) args.copy.note = "changed";
    return { note: "$prev.a.secret", secret: "s" };
  });
  const result = await run(
    [step("a"), step("b", "file_read", { text: "$prev.a.note", copy: "$prev.a" })],
    dispatch,
  );
  assert.equal(calls[1][1].text, "$prev.a.secret");
  assert.equal(result.completed[0].output.note, "$prev.a.secret");
});

test("live tools chain session results and dispatch only literal read actions", async () => {
  const { calls, dispatch } = recorder((tool) =>
    tool === "sessions" ? { sessions: [{ id: "fixture" }] } : { ok: true },
  );
  const result = await run(
    [
      step("s", "sessions"),
      step("h", "conversation_history", { sessionId: "$prev.s.sessions.0.id" }),
      step("t", "terminal", { action: "list" }),
      step("g", "git", { operation: "diff" }),
      step("r", "notice_rules", {}),
      step("b", "briefing"),
    ],
    dispatch,
  );
  assert.equal(result.status, "executed");
  assert.equal(calls.length, 6);
  assert.deepEqual(calls[1], ["conversation_history", { sessionId: "fixture" }]);
});

test("mixed tools, indirect writes, approval actions and recursion never dispatch a prefix", async () => {
  for (const [tool, args] of [
    ["codemode_batch", { steps: [] }],
    ["bot_run", {}],
    ["flow_cancel", {}],
    ["generate", {}],
    ["session_manage", {}],
    ["session_inquiry", { operation: "notify" }],
    ["terminal", { action: "write" }],
    ["git", { operation: "push" }],
    ["skills", { action: "$prev.s.value" }],
    ["skills", "$prev.s"],
    ["connector", { connectorId: "fixture", action: "send" }],
    ["storage", { action: "preview" }],
    ["github_actions", { request: {} }],
    ["cloud_builds", { request: null }],
    ["cloud_releases", { request: "$prev.s" }],
    ["preview_share", { action: "share" }],
    ["project_outputs", { action: "trash" }],
    ["migration", { action: "apply" }],
    ["browser", { action: "captcha_click" }],
    ["app_update", { action: "install" }],
    ["external_sessions", { action: "import" }],
    ["mutual_review", { action: "start" }],
    ["usage", { action: "limits", refresh: "$prev.s.value" }],
    ["start_project", { action: "connect" }],
    ["journal_save", {}],
    ["send_session", {}],
    ["wait", {}],
  ]) {
    const { calls, dispatch } = recorder();
    const result = await run([step("s"), step("blocked", tool, args)], dispatch);
    assert.equal(result.status, "needs_approval", tool);
    assert.equal(result.blockedStepId, "blocked", tool);
    assert.deepEqual(calls, [], tool);
  }
});

test("only a literal false can opt out of refresh and callbacks cannot authorize a write", async () => {
  for (const name of ["usage", "deployments"]) {
    assert.equal(classifyToolSafety(name, { action: "limits", refresh: false }), "read_only");
    for (const refresh of [true, "$prev.first.value"])
      assert.notEqual(classifyToolSafety(name, { action: "limits", refresh }), "read_only");
  }
  const { calls, dispatch } = recorder();
  const blocked = await runReadOnlyBatch(
    [step("a"), step("b", "memory_save")],
    {},
    () => "read_only",
    dispatch,
  );
  assert.equal(blocked.status, "needs_approval");
  assert.deepEqual(calls, []);
});
