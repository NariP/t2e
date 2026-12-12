import assert from "node:assert/strict";
import { test } from "node:test";
import { ClaudeSubagents } from "../../integrations/agent-bridge/claude-background.ts";
import { alive, launch, until } from "./fixtures/scripted-run.mjs";

const system = (subtype, task_id, rest = {}) => ({ type: "system", subtype, task_id, ...rest });
const started = (id, role, rest = {}) =>
  system("task_started", id, {
    task_type: "local_agent",
    subagent_type: role,
    description: id,
    ...rest,
  });
const collect = () => {
  const events = [];
  return { events, agents: new ClaudeSubagents("run-1", (event) => events.push(event)) };
};

test("subagents report start, progress and one final state with their parent run and role", () => {
  const { events, agents } = collect();
  agents.observe(started("a", "reviewer", { is_backgrounded: false }));
  agents.observe(system("task_progress", "a", { last_tool_name: "Read" }));
  agents.observe(system("task_updated", "a", { patch: { status: "completed" } }));
  agents.observe(system("task_notification", "a", { status: "completed" }));
  agents.observe(started("b", "tester"));
  agents.observe(system("task_notification", "b", { status: "failed" }));
  const event = (type, subagentId, role, status) => ({
    type,
    parentRunId: "run-1",
    subagentId,
    role,
    status,
  });
  assert.deepEqual(events, [
    event("subagent_started", "a", "reviewer", "running"),
    event("subagent_progress", "a", "reviewer", "running"),
    event("subagent_finished", "a", "reviewer", "completed"),
    event("subagent_started", "b", "tester", "running"),
    event("subagent_finished", "b", "tester", "failed"),
  ]);
});

test("shell commands and housekeeping tasks are not reported as subagents but are stopped with the run", () => {
  const { events, agents } = collect();
  agents.observe(system("task_started", "shell", { task_type: "local_bash" }));
  agents.observe(started("quiet", "helper", { ambient: true }));
  agents.observe(system("task_progress", "unknown", {}));
  assert.deepEqual(events, []);
  assert.deepEqual(agents.cancel(), ["shell", "quiet"]);
  assert.deepEqual(events, []);
});

test("a stopped or cancelled subagent is reported once, late messages are ignored, and a resumed one starts again", () => {
  const { events, agents } = collect();
  agents.observe(started("a", "reviewer", { run_id: "1" }));
  agents.observe(system("task_updated", "a", { run_id: "1", patch: { status: "killed" } }));
  agents.observe(system("task_notification", "a", { run_id: "1", status: "stopped" }));
  agents.observe(started("a", "reviewer", { run_id: "2" }));
  agents.observe(system("task_notification", "a", { run_id: "1", status: "completed" }));
  assert.deepEqual(agents.cancel(), ["a"]);
  agents.observe(system("task_notification", "a", { run_id: "2", status: "stopped" }));
  assert.deepEqual(agents.cancel(), []);
  assert.deepEqual(
    events.map((event) => event.type),
    ["subagent_started", "subagent_cancelled", "subagent_started", "subagent_cancelled"],
  );
});

const live = [
  {
    system: {
      subtype: "task_started",
      task_type: "local_agent",
      task_id: "parent",
      subagent_type: "planner",
    },
  },
  {
    system: {
      subtype: "task_started",
      task_type: "local_agent",
      task_id: "child",
      subagent_type: "coder",
      parent_task_id: "parent",
      is_backgrounded: true,
    },
  },
  { system: { subtype: "task_started", task_type: "local_bash", task_id: "shell" } },
];

for (const deaf of [false, true])
  test(`stopping a run cancels every live child and leaves no process${deaf ? " even when Claude does not answer" : ""}`, async (t) => {
    const run = launch(t, {
      steps: live,
      config: { runId: "request-9" },
      env: { FAKE_MODE: "hold", ...(deaf ? { FAKE_DEAF: "1" } : {}) },
    });
    await until(
      () => run.events.filter((event) => event.type === "subagent_started").length === 2,
      "subagents",
    );
    await until(() => run.events.some((event) => event.type === "message"), "reply");
    const { pid } = run.records().find((entry) => entry.pid);
    run.send({ type: "stop" });
    assert.equal((await run.done()).status, "stopped");
    const cancelled = run.events.filter((event) => event.type === "subagent_cancelled");
    assert.deepEqual(
      cancelled.map((event) => [event.parentRunId, event.subagentId, event.role, event.status]),
      [
        ["request-9", "parent", "planner", "cancelled"],
        ["request-9", "child", "coder", "cancelled"],
      ],
    );
    assert.deepEqual(
      run
        .records()
        .filter((entry) => entry.control === "stop_task")
        .map((entry) => entry.task),
      ["parent", "child", "shell"],
    );
    await until(() => !alive(pid), "Claude exit");
    await until(() => !alive(-run.child.pid), "process group exit");
  });

test("subagents are closed before the run ends when Claude exits on its own", async (t) => {
  const run = launch(t, { steps: live, env: { FAKE_MODE: "crash" } });
  assert.equal((await run.done()).status, "failed");
  const types = run.events.map((event) => event.type);
  assert.equal(types.filter((type) => type === "subagent_cancelled").length, 2);
  assert.ok(types.lastIndexOf("subagent_cancelled") < types.indexOf("done"));
});

test("ending the bridge while a subagent is live does not leave Claude running", async (t) => {
  const run = launch(t, { steps: live, env: { FAKE_MODE: "hold", FAKE_DEAF: "1" } });
  await until(() => run.events.some((event) => event.type === "message"), "reply");
  const { pid } = run.records().find((entry) => entry.pid);
  process.kill(run.child.pid, "SIGTERM");
  await until(() => !alive(pid) && !alive(-run.child.pid), "exit");
});

test("subagents of a bot task keep project skills and the app tools without the global home", async (t) => {
  const agent_id = "child";
  const run = launch(t, {
    steps: [
      { tool: { tool_name: "mcp__t2e__t2e", input: { action: "skills", input: "{}" }, agent_id } },
      { tool: { tool_name: "Skill", input: { skill: "project-skill" }, agent_id } },
      { app: { action: "skills", input: { action: "list" } } },
    ],
    config: { botTask: true, strictMcp: true, permissionMode: "guarded" },
  });
  assert.equal((await run.done()).status, "completed");
  const records = run.records();
  const { argv } = records.find((entry) => entry.argv);
  const sources = argv.find((arg) => arg.startsWith("--setting-sources=")).split("=")[1];
  assert.equal(sources, "project,local");
  assert.ok(argv.includes("--strict-mcp-config"));
  assert.deepEqual(records.find((entry) => entry.servers).servers, ["t2e"]);
  const blocked = argv.filter((_, index) =>
    /^--(disallowed|allowed)?[tT]ools$/.test(argv[index - 1] ?? ""),
  );
  assert.doesNotMatch(blocked.join(), /Agent|Task|Skill|mcp__t2e/);
  assert.deepEqual(
    records.filter((entry) => entry.tool).map((entry) => entry.answer.behavior),
    ["allow", "allow"],
  );
  assert.ok(run.events.some((event) => event.type === "app_tool" && event.action === "skills"));
  assert.ok(!run.events.some((event) => event.type === "approval"));
});
