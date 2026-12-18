import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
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
import { helpReader, offer, toolHelp } from "../../integrations/agent-bridge/app-tools.ts";
import { codexStorage } from "../../integrations/agent-bridge/codex-storage.ts";
import { contextPrompt, toolNoticeNeeded } from "../../integrations/agent-bridge/context.ts";
import { isolatedEnv } from "../support/isolated-env.mjs";
import { killGroup } from "../support/processes.mjs";

const bridge = fileURLToPath(new URL("../../integrations/agent-bridge/agent.ts", import.meta.url));
const fake = fileURLToPath(new URL("./fixtures/fake-runner.mjs", import.meta.url));
const declared = JSON.parse(
  readFileSync(new URL("../../src-tauri/declarations/core-tools.json", import.meta.url), "utf8"),
);
const names = declared.map((tool) => tool.name);
const digest = (text) => createHash("sha256").update(text).digest("hex");

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "t2e-repeats-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ["home", "work", "log"]) mkdirSync(join(root, name));
  mkdirSync(join(root, "home", ".codex"));
  const runner = join(root, "codex");
  writeFileSync(runner, `#!/bin/sh\nexec "${process.execPath}" "${fake}" codex "$@"\n`);
  chmodSync(runner, 0o755);
  return { root, runner, storage: join(root, "codex-storage") };
}

async function turn(t, space, config = {}, env = {}, respond = () => null) {
  const log = join(space.root, "log", "codex.jsonl");
  rmSync(log, { force: true });
  const child = spawn(process.execPath, [bridge], {
    cwd: join(space.root, "work"),
    detached: true,
    stdio: ["pipe", "pipe", "inherit"],
    env: isolatedEnv({
      home: join(space.root, "home"),
      extra: { FAKE_DIR: join(space.root, "log"), FAKE_MODE: "complete", ...env },
    }),
  });
  t.after(() => killGroup(child));
  const events = [];
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("the bridge did not finish")), 20000);
    createInterface({ input: child.stdout }).on("line", (line) => {
      const event = JSON.parse(line);
      events.push(event);
      const reply = respond(event);
      if (reply) child.stdin.write(`${JSON.stringify(reply)}\n`);
      if (event.type !== "done") return;
      clearTimeout(timer);
      resolve(event);
    });
  });
  child.stdin.write(
    `${JSON.stringify({
      type: "start",
      provider: "codex",
      sessionId: "repeats",
      cwd: join(space.root, "work"),
      prompt: "hello",
      context: "",
      actions: [...names, "help", "wait", "task_result", "ui_catalog"],
      tools: declared,
      appTools: true,
      permissionMode: "bypass",
      devServerRoot: join(space.root, "dev-servers"),
      codexPath: space.runner,
      codexStorageRoot: space.storage,
      ...config,
    })}\n`,
  );
  const finished = await done;
  assert.equal(finished.status, "completed", finished.error);
  const records = existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
  return {
    events,
    thread: events.find((event) => event.type === "session")?.id,
    text: records.find((entry) => entry.turnText !== undefined)?.turnText ?? "",
    toolResult: records.find((entry) => entry.toolResult)?.toolResult,
  };
}

const helpCall = (action) => ({
  FAKE_TOOL_CALL: JSON.stringify({ action: "help", input: JSON.stringify({ action }) }),
});

test("help given in a runner session is not repeated on later turns until it changes", () => {
  offer(names, declared);
  const instructions = toolHelp("sessions").instructions;
  const given = [];
  const fresh = helpReader({}, (action, value) => given.push([action, value]));
  assert.equal(fresh("sessions").instructions, instructions);
  assert.deepEqual(given, [["sessions", digest(instructions)]]);
  const later = helpReader({ sessions: digest(instructions) });
  assert.match(later("sessions").instructions, /Already given earlier in this session/);
  assert.equal(later("sessions", true).instructions, instructions);
  const stale = helpReader({ sessions: digest("an older text") });
  assert.equal(stale("sessions").instructions, instructions);
  const reset = helpReader({ sessions: digest(instructions) });
  reset.reset();
  assert.equal(reset("sessions").instructions, instructions);
});

test("the bridge reports given help and skips the web guide already in the session", async (t) => {
  const space = workspace(t);
  const first = await turn(t, space, {}, helpCall("web"));
  const web = toolHelp("web").instructions;
  assert.ok(web.length > 1000);
  assert.ok(JSON.stringify(first.toolResult).length > web.length);
  assert.doesNotMatch(JSON.stringify(first.toolResult), /Already given/);
  const event = first.events.find((e) => e.type === "help_given");
  assert.deepEqual([event?.action, event?.digest], ["web", digest(web)]);
  const second = await turn(t, space, { givenHelp: { web: digest(web) } }, helpCall("web"));
  assert.match(JSON.stringify(second.toolResult), /Already given earlier in this session/);
  assert.ok(!second.events.some((e) => e.type === "help_given"));
  const browser = {
    FAKE_TOOL_CALL: JSON.stringify({
      action: "browser",
      input: JSON.stringify({ action: "tabs" }),
    }),
  };
  const answer = (event) =>
    event.type === "app_tool" ? { type: "tool_result", id: event.id, result: { tabs: [] } } : null;
  const shown = await turn(t, space, {}, browser, answer);
  assert.match(JSON.stringify(shown.toolResult), /browserRules/);
  const skipped = await turn(t, space, { givenHelp: { web: digest(web) } }, browser, answer);
  assert.doesNotMatch(JSON.stringify(skipped.toolResult), /browserRules/);
});

test("a resumed Codex turn gets the tool notice only when its frozen tool list differs, once", async (t) => {
  const space = workspace(t);
  const notice = /현재 티투이 도구 안내/;
  const start = await turn(t, space);
  assert.ok(start.thread);
  assert.doesNotMatch(start.text, notice);
  const same = await turn(t, space, { resume: start.thread });
  assert.match(same.text, /hello/);
  assert.doesNotMatch(same.text, notice);
  const storage = codexStorage({ codexStorageRoot: space.storage });
  const record = storage.lookup(start.thread);
  writeFileSync(
    join(space.storage, "t2e-threads", `${start.thread}.json`),
    JSON.stringify({ id: record.id, sourceId: null }),
  );
  const legacy = await turn(t, space, { resume: start.thread });
  assert.match(legacy.text, notice);
  const again = await turn(t, space, { resume: start.thread }, { FAKE_COMPACTION: "1" });
  assert.doesNotMatch(again.text, notice);
  const compacted = await turn(t, space, { resume: start.thread });
  assert.match(compacted.text, notice);
  const after = await turn(t, space, { resume: start.thread });
  assert.doesNotMatch(after.text, notice);
});

test("the tool notice decision follows the stored digests and compaction", () => {
  assert.equal(toolNoticeNeeded({ id: "a", sourceId: null, tools: "x" }, "x"), false);
  assert.equal(toolNoticeNeeded({ id: "a", sourceId: null }, "x"), true);
  assert.equal(
    toolNoticeNeeded({ id: "a", sourceId: null, tools: "y", toolNotice: "x" }, "x"),
    false,
  );
  assert.equal(
    toolNoticeNeeded({ id: "a", sourceId: null, tools: "y", toolNotice: "z" }, "x"),
    true,
  );
  assert.equal(toolNoticeNeeded(null, "x"), false);
  const config = { appTools: true, provider: "codex", resume: "t", prompt: "go" };
  assert.doesNotMatch(contextPrompt(config), /현재 티투이 도구 안내/);
  assert.match(contextPrompt(config, { toolNotice: true }), /현재 티투이 도구 안내/);
  assert.doesNotMatch(
    contextPrompt({ ...config, provider: "claude" }, { toolNotice: true }),
    /현재 티투이 도구 안내/,
  );
});
