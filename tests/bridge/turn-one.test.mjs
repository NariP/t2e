import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  claudeToolNames,
  dedicatedDescriptions,
  description,
  fixedRules,
  isAction,
  needsAppToolApproval,
  offer,
  toolHelp,
} from "../../integrations/agent-bridge/app-tools.ts";
import { contextPrompt } from "../../integrations/agent-bridge/context.ts";
import { OutputGuard } from "../../integrations/agent-bridge/output-guard.ts";
import { isolatedEnv } from "../support/isolated-env.mjs";
import { killGroup } from "../support/processes.mjs";

const bridge = fileURLToPath(new URL("../../integrations/agent-bridge/agent.ts", import.meta.url));
const fake = fileURLToPath(new URL("./fixtures/fake-runner.mjs", import.meta.url));
const declared = JSON.parse(
  readFileSync(new URL("../../src-tauri/declarations/core-tools.json", import.meta.url), "utf8"),
);
const names = declared.map((tool) => tool.name);

async function run(t, config = {}, setup = () => {}, { kind = "claude", env = {}, respond } = {}) {
  const root = mkdtempSync(join(tmpdir(), "t2e-turn-one-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dirs = Object.fromEntries(["home", "work", "log"].map((name) => [name, join(root, name)]));
  for (const dir of Object.values(dirs)) mkdirSync(dir);
  const runner = join(root, kind);
  writeFileSync(runner, `#!/bin/sh\nexec "${process.execPath}" "${fake}" ${kind} "$@"\n`);
  chmodSync(runner, 0o755);
  mkdirSync(join(dirs.home, ".codex"));
  setup(dirs);
  const child = spawn(process.execPath, [bridge], {
    cwd: dirs.work,
    detached: true,
    stdio: ["pipe", "pipe", "inherit"],
    env: isolatedEnv({
      home: dirs.home,
      extra: { FAKE_DIR: dirs.log, FAKE_MODE: "complete", ...env },
    }),
  });
  t.after(() => killGroup(child));
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("the bridge did not finish")), 20000);
    createInterface({ input: child.stdout }).on("line", (line) => {
      const event = JSON.parse(line);
      const reply = respond?.(event);
      if (reply) child.stdin.write(`${JSON.stringify(reply)}\n`);
      if (event.type !== "done") return;
      clearTimeout(timer);
      resolve(event);
    });
  });
  child.stdin.write(
    `${JSON.stringify({
      type: "start",
      provider: kind,
      sessionId: "turn-one",
      cwd: dirs.work,
      prompt: "hello",
      context: "",
      actions: [...names, "help", "wait", "task_result", "ui_catalog", "approval_plan"],
      tools: declared,
      appTools: true,
      permissionMode: "bypass",
      devServerRoot: join(root, "dev-servers"),
      claudePath: runner,
      codexPath: runner,
      codexStorageRoot: join(root, "codex-storage"),
      ...config,
    })}\n`,
  );
  const finished = await done;
  assert.equal(finished.status, "completed", finished.error);
  const file = join(dirs.log, `${kind}.jsonl`);
  const records = existsSync(file)
    ? readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
  if (kind === "codex") return records.find((entry) => entry.toolResult).toolResult;
  const argv = records.find((entry) => entry.argv && entry.argv[0] !== "auth").argv;
  return {
    argv,
    env: records.find((entry) => entry.argv && entry.argv[0] !== "auth").env,
    sources: argv.find((arg) => arg.startsWith("--setting-sources="))?.split("=")[1] ?? null,
    mcp: argv.includes("--mcp-config") ? argv[argv.indexOf("--mcp-config") + 1] : "",
    append: records.find((entry) => entry.subtype === "initialize").append,
    prompt: JSON.stringify(records.find((entry) => entry.input === "user").content),
  };
}

test("a delegated bot task loads project settings and the t2e server only, never the global home", async (t) => {
  const task = await run(t, { botTask: true, strictMcp: true });
  assert.equal(task.sources, "project,local");
  assert.ok(task.argv.includes("--strict-mcp-config"));
  assert.match(task.append, /\.claude\/skills:NAME/);
  const plain = await run(t);
  assert.equal(plain.sources, "user,project,local");
  assert.ok(!plain.argv.includes("--strict-mcp-config"));
  assert.doesNotMatch(plain.append, /\.claude\/skills:NAME/);
});

test("a bot task gets only the external MCP servers its bot explicitly allows", async (t) => {
  const setup = (dirs) => {
    writeFileSync(
      join(dirs.work, ".mcp.json"),
      JSON.stringify({ mcpServers: { tracker: { command: "tracker-mcp" } } }),
    );
    writeFileSync(
      join(dirs.home, ".claude.json"),
      JSON.stringify({
        mcpServers: { mail: { command: "mail-mcp" }, private: { command: "private-mcp" } },
      }),
    );
  };
  const none = await run(t, { botTask: true, strictMcp: true }, setup);
  assert.doesNotMatch(none.mcp, /tracker|mail|private/);
  const some = await run(
    t,
    { botTask: true, strictMcp: true, allowedMcps: ["tracker", "mail", "missing", "t2e"] },
    setup,
  );
  assert.match(some.mcp, /tracker-mcp/);
  assert.match(some.mcp, /mail-mcp/);
  assert.doesNotMatch(some.mcp, /private-mcp|missing/);
});

test("the fixed prefix stays under 6,000 characters with every built-in and browser tool offered", () => {
  for (const extra of [[], ["playwright_browser"]]) {
    offer([...names, ...extra], declared);
    for (const config of [{}, { botTask: true, provider: "claude" }, { botChat: true }]) {
      const fixed = [description(), ...Object.values(dedicatedDescriptions()), fixedRules(config)];
      const size = fixed.join("\n").length;
      assert.ok(size <= 6000, `${JSON.stringify(config)} ${extra} is ${size}`);
    }
  }
});

test("the rules a run cannot defer stay in the fixed prefix", () => {
  offer(names, declared);
  const rules = fixedRules({});
  assert.match(rules, /~하자/);
  assert.match(rules, /take the next route that reaches the same goal/);
  assert.doesNotMatch(rules, /bypass/i);
  assert.match(rules, /Never replay an uncertain publish, upload or payment/);
  assert.match(rules, /wait_for/);
  assert.match(rules, /task_result/);
  assert.match(description(), /never request credentials in chat/i);
  assert.match(description(), /never automatically retry/i);
});

test("every long guide removed from the prefix is still returned by help", () => {
  offer([...names, "playwright_browser"], declared);
  const guides = {
    visuals: /TodoBoard.*[\s\S]*mermaid/,
    web: /paired extension/,
    computer: /agent-desktop/,
    accounts: /google-calendar/,
    waiting: /starts it again with a message that carries the wait receipt/,
    outcome: /evidence/,
    recovery: /virtualized table/,
  };
  assert.deepEqual(toolHelp().guides, Object.keys(guides));
  for (const [name, expected] of Object.entries(guides)) {
    assert.match(toolHelp(name).instructions, expected, name);
    assert.ok(!isAction(name), name);
    assert.match(description(), new RegExp(`\\b${name}\\b`));
  }
  assert.equal(toolHelp("desktop").guide, "computer");
  assert.equal(toolHelp("wait_for").guide, "waiting");
  assert.equal(toolHelp("browser").guide, "web");
});

test("the tool list and system prompt depend on the conversation kind, not on what a turn says", async (t) => {
  const first = await run(t, { botTask: true, strictMcp: true, prompt: "fix the parser" });
  const later = await run(t, {
    botTask: true,
    strictMcp: true,
    prompt: "open the browser and the desktop app",
    contextUpdate: "## Scripts\n- new one",
    resume: "11111111-1111-4111-8111-111111111111",
  });
  assert.equal(later.append, first.append);
  assert.doesNotMatch(later.append, /new one/);
  assert.match(later.prompt, /new one/);
});

test("a bot chat is offered only bot chat actions from its first turn", () => {
  offer([...names, "help"], declared, true);
  assert.deepEqual(claudeToolNames(), ["t2e"]);
  assert.ok(isAction("bot_run") && isAction("help"));
  assert.ok(isAction("start_project"));
  assert.equal(needsAppToolApproval("start_project", { action: "create" }), false);
  assert.equal(needsAppToolApproval("start_project", { action: "start" }), true);
  assert.ok(!isAction("terminal") && !isAction("desktop"));
  offer(names, declared);
  assert.ok(isAction("terminal") && isAction("desktop"));
});

test("a bot gets one managed project card and only approval forwards its token", async (t) => {
  const args = { action: "create", name: "Research" };
  const card = {
    title: "Create work project · Research",
    details: "Organization: work",
    operation: "create",
    purpose: "createProject",
    token: "one-time",
    projectDecision: "project-approval-1",
  };
  for (const allow of [true, false]) {
    const calls = [];
    const approvals = [];
    await run(t, { botChat: true, permissionMode: "guarded" }, undefined, {
      kind: "codex",
      env: {
        FAKE_TOOL_CALL: JSON.stringify({ action: "start_project", input: JSON.stringify(args) }),
      },
      respond(event) {
        if (event.type === "approval") {
          approvals.push([event.id, event.title, event.details, event.operation, event.purpose]);
          return { type: "answer", id: event.id, allow };
        }
        if (event.type === "app_tool") {
          calls.push([event.action, event.args]);
          const result = event.args.confirmToken
            ? { created: { id: "new" } }
            : { approvalRequired: card };
          return { type: "tool_result", id: event.id, result };
        }
      },
    });
    assert.deepEqual(approvals, [
      [card.projectDecision, card.title, card.details, card.operation, card.purpose],
    ]);
    const expected = [["start_project", args]];
    if (allow) expected.push(["start_project", { ...args, confirmToken: card.token }]);
    assert.deepEqual(calls, expected);
  }
});

test("a bot chat cannot reach a refused tool directly or through help", async (t) => {
  for (const call of [
    { action: "terminal", input: "{}" },
    { action: "help", input: '{"action":"dev_servers","operation":"start"}' },
  ]) {
    const result = await run(t, { botChat: true }, undefined, {
      kind: "codex",
      env: { FAKE_TOOL_CALL: JSON.stringify(call) },
    });
    assert.equal(result.success, false);
    assert.match(JSON.stringify(result.contentItems), /bot_run/);
  }
});

test("a runner that keeps its global skills is not told they are missing", () => {
  offer(names, declared);
  assert.doesNotMatch(fixedRules({ botTask: true, provider: "codex" }), /skills:NAME/);
});

test("no help answer is long enough to be cut", () => {
  offer([...names, "playwright_browser"], declared);
  const guard = new OutputGuard();
  for (const name of [...names, "playwright_browser", ...toolHelp().guides]) {
    const help = toolHelp(name);
    assert.equal(guard.limit(help), help, name);
  }
});

test("a context update follows the user's request at the very end of the message", () => {
  const text = contextPrompt({ prompt: "Fix the check", contextUpdate: "## Scripts\n- build" });
  assert.ok(text.startsWith("Fix the check"));
  assert.ok(text.endsWith("## Scripts\n- build"));
  assert.match(text, /not a new request/);
  assert.equal(contextPrompt({ prompt: "Fix the check" }), "Fix the check");
  assert.equal(contextPrompt({ prompt: "/compact", contextUpdate: "x" }), "/compact");
});

test("a large app tool result is cut to its ends with a file holding the whole text", (t) => {
  const guard = new OutputGuard();
  t.after(() => guard.close());
  const small = { items: ["a"], error: undefined };
  assert.equal(guard.limit(small), small);
  const body = `START${"x".repeat(60000)}END`;
  const image = { mimeType: "image/png", data: "A".repeat(90000) };
  const cut = guard.limit({ id: 7, body, image });
  assert.equal(cut.id, 7);
  assert.equal(cut.image, image);
  assert.ok(cut.body.startsWith("START") && cut.body.endsWith("END"));
  assert.ok(JSON.stringify({ ...cut, image: null }).length < 24000);
  assert.ok(cut.outputLimit.totalChars > 60000);
  assert.match(cut.outputLimit.next, /query|range/);
  assert.equal(JSON.parse(readFileSync(cut.outputLimit.file, "utf8")).body, body);
  const rows = guard.limit({
    rows: Array.from({ length: 4000 }, (_, id) => ({ id, name: "row" })),
  });
  assert.equal(typeof rows.rows, "string");
  assert.ok(JSON.stringify(rows).length < 24000);
  guard.close();
  assert.equal(existsSync(cut.outputLimit.file), false);
});

test("Claude's own command output is capped unless the user set a limit", async (t) => {
  const capped = await run(t);
  assert.ok(capped.env.includes("BASH_MAX_OUTPUT_LENGTH"));
  assert.ok(capped.env.includes("CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS"));
});

test("the first in-app browser result gives bots the same web guidance as help", async (t) => {
  const result = await run(t, { botChat: true }, undefined, {
    kind: "codex",
    env: { FAKE_TOOL_CALL: JSON.stringify({ action: "browser", input: '{"action":"list"}' }) },
    respond(event) {
      if (event.type === "app_tool") {
        return { type: "tool_result", id: event.id, result: { tabs: [] } };
      }
    },
  });
  assert.equal(result.success, true);
  const text = JSON.stringify(result.contentItems);
  assert.match(text, /browserRules/u);
  assert.doesNotMatch(text, /playwright_browser|agent_browser/u);
  assert.match(text, /chrome_profile/u);
});

test("a bot editing its own memory is never asked and leaves a visible activity line", async (t) => {
  assert.equal(needsAppToolApproval("bot_remember", { id: "bot", add: ["note"] }), false);
  const { memoryActivity } = await import("../../integrations/agent-bridge/app-tools.ts");
  const { showIn } = await import("../../integrations/agent-bridge/language.ts");
  t.after(() => showIn(undefined));
  showIn("ko");
  const line = memoryActivity({
    id: "bot",
    add: ["new note"],
    replace: [{ from: "old", to: "newer" }],
  });
  assert.equal(line.text, "기억 고침");
  assert.match(line.detail, /\+ new note/);
  assert.match(line.detail, /old → newer/);
  assert.ok(line.detail.length <= 600);
});
