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
import {
  adaptiveWorkInstructions,
  recoveryAdvice,
} from "../../integrations/agent-bridge/adaptive-work.ts";
import { uiCatalog } from "../../integrations/agent-bridge/agent-ui.ts";
import {
  fixedRules,
  helpReader,
  offer,
  toolHelp,
} from "../../integrations/agent-bridge/app-tools.ts";
import { codexStorage } from "../../integrations/agent-bridge/codex-storage.ts";
import {
  contextPrompt,
  rulesUpdate,
  toolNoticeNeeded,
} from "../../integrations/agent-bridge/context.ts";
import { rulesSent } from "../../integrations/agent-bridge/rules-sent.ts";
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
  const notice = /Current T2E tool notice/;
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
  assert.doesNotMatch(contextPrompt(config), /Current T2E tool notice/);
  assert.match(contextPrompt(config, { toolNotice: true }), /Current T2E tool notice/);
  const added = contextPrompt(config, { toolNotice: true }).slice(0, -config.prompt.length);
  assert.doesNotMatch(added, /[\uac00-\ud7a3]/u);
  for (const kept of [
    /session_inquiry operation=notify/u,
    /open_panel \{panel:"vault-add"\}/u,
    /envSecrets/u,
  ])
    assert.match(added, kept);
  assert.doesNotMatch(
    contextPrompt({ ...config, provider: "claude" }, { toolNotice: true }),
    /Current T2E tool notice/,
  );
});

test("a continued conversation gets changed working rules once", (t) => {
  offer(names, declared);
  const config = { resume: "c1", appTools: true, botChat: true, provider: "gemini" };
  const first = rulesUpdate(config, undefined);
  assert.ok(first.text.includes(fixedRules(config)));
  assert.match(first.text, /replace the earlier working rules/);
  assert.equal(rulesUpdate(config, first.digest), null);
  assert.ok(rulesUpdate(config, "an older digest"));
  assert.equal(rulesUpdate({ ...config, resume: undefined }, undefined), null);
  assert.equal(rulesUpdate({ ...config, readOnly: true }, undefined), null);
  assert.equal(rulesUpdate({ ...config, prompt: "/clear" }, undefined), null);

  const dir = mkdtempSync(join(tmpdir(), "t2e-rules-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = rulesSent(dir);
  assert.equal(store.get("c1"), undefined);
  store.set("c1", first.digest);
  assert.equal(rulesSent(dir).get("c1"), first.digest);
});

test("a blocked route leads to the next route, not to the user", () => {
  assert.doesNotMatch(adaptiveWorkInstructions, /bypass/i);
  assert.match(adaptiveWorkInstructions, /next route/);
  const advised = recoveryAdvice(
    "browser_control",
    { action: "open" },
    { error: "permission denied" },
  );
  assert.equal(advised.recoveryAdvice.kind, "access");
  assert.doesNotMatch(advised.recoveryAdvice.next, /bypass|Do not use another tool/i);
  assert.match(advised.recoveryAdvice.next, /another route/);
  assert.doesNotMatch(toolHelp("web").instructions, /bypass|remote debugging/i);
});

test("choices the user picks are offered through one card", () => {
  const visuals = toolHelp("visuals").instructions;
  assert.doesNotMatch(visuals, /Choices/);
  assert.match(visuals, /t2e-next/);
  assert.throws(() => uiCatalog({ components: ["Choices"] }), /known UI component/);
  assert.ok(uiCatalog({ components: ["RequestButton"] }).components.RequestButton);
});

test("a tool that needs an add-on names the next route instead of forbidding it", () => {
  for (const tool of declared) {
    assert.doesNotMatch(tool.description ?? "", /\bbypass\b|through other tools/i, tool.name);
  }
  for (const name of ["github_actions", "cloud_builds", "cloud_releases"]) {
    const { description } = declared.find((tool) => tool.name === name);
    assert.match(description, /not installed.*CLI in the terminal/, name);
  }
});

test("fixed work and tool instructions use English even with the Korean interface", async () => {
  const { fullDescription, fixedRules } = await import(
    "../../integrations/agent-bridge/app-tools.ts"
  );
  const { showIn } = await import("../../integrations/agent-bridge/language.ts");
  const { quoted } = await import("../../integrations/agent-bridge/recognition.ts");
  const whatAPersonMightType = [
    quoted("suggestion_phrases"),
    quoted("suggestion_phrases_with_checks"),
  ];
  try {
    for (const language of ["ko", "en"]) {
      showIn(language);
      for (const prompt of [
        adaptiveWorkInstructions,
        fullDescription,
        fixedRules({ provider: "codex" }),
      ]) {
        const ownWords = whatAPersonMightType.reduce(
          (rest, examples) => rest.replace(examples, ""),
          prompt,
        );
        assert.doesNotMatch(ownWords, /[가-힣]/u);
      }
    }
    assert.match(
      adaptiveWorkInstructions,
      /"~하자", "~하자 ㅇㅋ\?", "~해줄래\?", "let's", "shall we"/u,
    );
  } finally {
    showIn(undefined);
  }
});

test("recovery recognizes Korean and English failures in English", async (t) => {
  const { showIn } = await import("../../integrations/agent-bridge/language.ts");
  showIn("en");
  t.after(() => showIn(undefined));
  for (const [kind, ...messages] of [
    ["access", "권한", "Permission denied"],
    ["connection", "프로필", "connection"],
    ["observation", "페이지가 변경됨", "Target changed"],
    ["discovery", "스크롤", "not found"],
    ["alternative", "페이지 로딩", "other"],
  ]) {
    for (const error of messages) {
      assert.equal(recoveryAdvice("browser_control", {}, { error }).recoveryAdvice.kind, kind);
    }
  }
});
