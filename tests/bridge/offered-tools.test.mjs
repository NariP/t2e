import assert from "node:assert/strict";
import { test } from "node:test";
import {
  claudeToolNames,
  description,
  dynamicTool,
  isAction,
  offer,
  onlyOffered,
  toolHelp,
} from "../../integrations/agent-bridge/app-tools.ts";

test("the model is shown only the actions the app offers for this run", () => {
  offer(["sessions", "memory_save", "background_run"]);
  const text = description();
  for (const dead of ["playwright_browser", "session_inquiry", "terminal", "desktop"])
    assert.doesNotMatch(text, new RegExp(`\\b${dead}\\b`));
  const offered = dynamicTool().inputSchema.properties.action.enum;
  assert.ok(offered.includes("sessions") && offered.includes("help") && offered.includes("wait"));
  assert.ok(!offered.includes("terminal"));
  assert.equal(isAction("terminal"), false);
  assert.equal(isAction("sessions"), true);
  assert.ok(!toolHelp().actions.includes("terminal"));
  assert.equal(toolHelp("terminal").instructions, undefined);
  const help = toolHelp("background_run").instructions;
  assert.match(help, /background_run/);
  assert.doesNotMatch(help, /background_stop|dev_servers/);
  assert.deepEqual(claudeToolNames(), ["t2e"]);
});

test("dedicated tools and their instructions appear only when offered", () => {
  offer(["sessions", "desktop"]);
  assert.deepEqual(claudeToolNames(), ["t2e", "desktop"]);
  assert.equal(
    onlyOffered("Use playwright_browser to open tabs. Read files freely."),
    "Read files freely.",
  );
  offer(undefined);
  assert.ok(isAction("terminal"));
});

test("background tools describe what the app runs: a package.json script by name, stopped after two hours", () => {
  offer(["background_run", "background_tasks", "background_stop"]);
  const run = toolHelp("background_run").instructions;
  assert.match(run, /package\.json script/);
  assert.match(run, /two hours/);
  assert.doesNotMatch(run, /shell command|timeoutMinutes/);
  const tasks = toolHelp("background_tasks").instructions;
  assert.match(tasks, /scripts/);
  assert.doesNotMatch(tasks, /generate enqueues/);
});

test("the storage tool reports and previews but leaves the cleanup to the user's card", () => {
  offer(["storage"]);
  const help = toolHelp("storage").instructions;
  assert.match(help, /report/);
  assert.match(help, /preview/);
  assert.match(help, /card/);
  assert.ok(dynamicTool().inputSchema.properties.action.enum.includes("storage"));
});
