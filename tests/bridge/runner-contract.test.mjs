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
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PROVIDERS } from "../../integrations/agent-bridge/runners.ts";
import { waitFor } from "../desktop/dom-fixture.mjs";
import { isolatedEnv } from "../support/isolated-env.mjs";

const bridge = fileURLToPath(new URL("../../integrations/agent-bridge/agent.ts", import.meta.url));
const fake = fileURLToPath(new URL("./fixtures/fake-runner.mjs", import.meta.url));
const runners = [...PROVIDERS];
const secrets = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "CODEX_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDECODE",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
];
const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function profile() {
  const root = mkdtempSync(join(tmpdir(), "t2e-bridge-contract-"));
  roots.push(root);
  const paths = {};
  for (const name of ["home", "work", "log", "bin"]) {
    paths[name] = join(root, name);
    mkdirSync(paths[name]);
  }
  mkdirSync(join(paths.home, ".codex"));
  for (const kind of runners) {
    const file = join(paths.bin, kind);
    writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${fake}" ${kind} "$@"\n`);
    chmodSync(file, 0o755);
  }
  return { root, ...paths };
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const until = (check, what) => waitFor(check, what, { timeout: 15000, interval: 50 });

function launch(
  kind,
  {
    readOnly = false,
    hold = false,
    actions = ["sessions"],
    tools = [],
    env = {},
    permissionMode = "ask",
    workDirs,
    language,
    before = [],
    attachments,
  } = {},
) {
  const dirs = profile();
  const child = spawn(process.execPath, [bridge], {
    cwd: dirs.work,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: isolatedEnv({
      home: dirs.home,
      extra: {
        T2E_PROFILE_ROOT: join(dirs.root, "profile"),
        FAKE_DIR: dirs.log,
        FAKE_MODE: hold ? "hold" : "complete",
        ...env,
        ...Object.fromEntries(secrets.map((key) => [key, "app-secret"])),
      },
    }),
  });
  const events = [];
  const waiters = new Set();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const event = JSON.parse(line);
    events.push(event);
    for (const waiter of waiters) waiter();
  });
  let stderr = "";
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
  const send = (value) => child.stdin.write(`${JSON.stringify(value)}\n`);
  for (const type of before)
    send({
      type,
      provider: kind,
      action: "list",
      cwd: dirs.work,
      claudePath: join(dirs.bin, "claude"),
      codexPath: join(dirs.bin, "codex"),
      agyPath: join(dirs.bin, "gemini"),
    });
  send({
    type: "start",
    provider: kind,
    sessionId: "contract",
    cwd: dirs.work,
    workDirs,
    language,
    prompt: "hello",
    attachments,
    context: "contract context",
    actions,
    tools,
    appTools: true,
    readOnly,
    permissionMode,
    effort: null,
    model: null,
    resume: null,
    devServerRoot: join(dirs.root, "dev-servers"),
    codexStorageRoot: join(dirs.root, "codex"),
    claudePath: join(dirs.bin, "claude"),
    codexPath: join(dirs.bin, "codex"),
    agyPath: join(dirs.bin, "gemini"),
  });
  const wait = (predicate, what) =>
    new Promise((resolve, reject) => {
      const check = () => {
        const found = events.find(predicate);
        if (found) {
          waiters.delete(check);
          clearTimeout(timer);
          resolve(found);
        }
      };
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(Error(`${kind}: no ${what} in ${JSON.stringify(events)} ${stderr}`));
      }, 20000);
      waiters.add(check);
      check();
    });
  const records = () =>
    existsSync(join(dirs.log, `${kind}.jsonl`))
      ? readFileSync(join(dirs.log, `${kind}.jsonl`), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
  const kill = () => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
  };
  return { child, events, send, wait, exited, records, kill, dirs };
}

function shape(events) {
  const types = events.map((event) => event.type).filter((type) => type !== "diagnostic");
  const first = (type) => types.indexOf(type);
  return {
    opensWithPolicy: types[0] === "context_policy",
    identifiedBeforeReply:
      first("configuration") > 0 &&
      first("session") > 0 &&
      first("configuration") < first("message") &&
      first("session") < first("message"),
    reportsUsage: first("usage") > 0,
    replyBeforeDone: first("message") > 0 && first("message") < first("done"),
    endsWithDone: types.at(-1) === "done" && types.filter((type) => type === "done").length === 1,
  };
}

for (const kind of runners) {
  test(`${kind}: a run emits context policy, configuration and session before the reply, then exactly one done`, async (t) => {
    const run = launch(kind);
    t.after(run.kill);
    const done = await run.wait((event) => event.type === "done", "done");
    assert.equal(await run.exited, 0);
    assert.equal(done.status, "completed");
    assert.deepEqual(shape(run.events), {
      opensWithPolicy: true,
      identifiedBeforeReply: true,
      reportsUsage: true,
      replyBeforeDone: true,
      endsWithDone: true,
    });
    assert.equal(run.events.find((event) => event.type === "configuration").model, "fake-model");
    assert.equal(run.events.findLast((event) => event.type === "message").text, "fake reply");
  });

  test(`${kind}: stop ends the run as stopped and the whole bridge process group exits`, async (t) => {
    const run = launch(kind, { hold: true });
    t.after(run.kill);
    await run.wait((event) => event.type === "message", "reply");
    const runner = run.records().find((entry) => entry.pid && entry.argv[0] !== "auth").pid;
    assert.ok(alive(runner));
    run.send({ type: "stop" });
    const done = await run.wait((event) => event.type === "done", "done");
    assert.equal(done.status, "stopped");
    await run.exited;
    await until(() => !alive(runner), `${kind} runner exit`);
    await until(() => !alive(-run.child.pid), `${kind} process group exit`);
  });

  test(`${kind}: a message sent during the run is taken into that run`, async (t) => {
    const run = launch(kind, { hold: true });
    t.after(run.kill);
    await run.wait((event) => event.type === "message", "reply");
    const id = `remote-${crypto.randomUUID()}`;
    run.send({ type: "steer", id, prompt: "one more thing" });
    const ack = await run.wait(
      (event) => event.type === "steer_ack" && event.id === id,
      "steer_ack",
    );
    assert.equal(ack.status, "received");
    run.send({ type: "stop" });
    await run.exited;
  });

  test(`${kind}: the runner process gets none of the app's API keys or runner overrides`, async (t) => {
    const run = launch(kind);
    t.after(run.kill);
    await run.wait((event) => event.type === "done", "done");
    const seen = run.records().filter((entry) => entry.env);
    assert.ok(seen.length > 0);
    for (const entry of seen)
      assert.deepEqual(
        secrets.filter((key) => entry.env.includes(key)),
        [],
      );
  });
}

function offeredTools(kind, run) {
  const records = run.records();
  if (kind === "claude")
    return records.some(
      (entry) => entry.subtype === "initialize" && (entry.servers ?? []).includes("t2e"),
    );
  if (kind === "codex") return records.some((entry) => entry.threadTools?.includes("t2e"));
  const entry = records.find((item) => item.argv);
  return entry.env.includes("T2E_GEMINI_MCP_URL") && entry.argv.includes("--settings");
}

for (const kind of runners)
  test(`${kind}: app tools are offered to a normal run and withheld from a read-only run`, async (t) => {
    const normal = launch(kind);
    const readOnly = launch(kind, { readOnly: true });
    t.after(normal.kill);
    t.after(readOnly.kill);
    await normal.wait((event) => event.type === "done", "done");
    await readOnly.wait((event) => event.type === "done", "done");
    assert.equal(offeredTools(kind, normal), true);
    assert.equal(offeredTools(kind, readOnly), false);
  });

test("codex: the run offers exactly the tools the app sends at start, and none when read-only", async (t) => {
  const tools = JSON.parse(
    readFileSync(new URL("../../src-tauri/declarations/core-tools.json", import.meta.url), "utf8"),
  );
  const actions = [
    ...tools.map((tool) => tool.name),
    "help",
    "wait",
    "task_result",
    "ui_catalog",
    "approval_plan",
  ];
  const normal = launch("codex", { actions, tools });
  const readOnly = launch("codex", { readOnly: true, actions, tools });
  t.after(normal.kill);
  t.after(readOnly.kill);
  await normal.wait((event) => event.type === "done", "done");
  await readOnly.wait((event) => event.type === "done", "done");
  const offered = (run) => run.records().find((entry) => entry.threadActions)?.threadActions;
  assert.deepEqual(offered(normal), actions);
  assert.deepEqual(offered(readOnly), []);
});

const steer = (run, prompt, attachments) => {
  const id = `remote-${crypto.randomUUID()}`;
  run.send({ type: "steer", id, prompt, attachments });
  return id;
};
const acks = (run) => run.events.filter((event) => event.type === "steer_ack");
const nudge = (run) =>
  process.kill(run.records().find((entry) => entry.pid && entry.argv[0] !== "auth").pid, "SIGUSR2");
const stillWorking = (run) => {
  nudge(run);
  return run.wait(
    (event) =>
      event.type === "done" ||
      (event.type === "diagnostic" && event.text.includes("still working")),
    "progress from the runner",
  );
};
const interruptions = (run) => run.records().filter((entry) => entry.interrupted);

const NOT_START = [
  "catalog",
  "capabilities",
  "limits",
  "external_sessions",
  "session_inquiry",
  "light",
];

for (const type of NOT_START)
  test(`a first message of type ${type} is ignored and the next start message runs normally`, async (t) => {
    const run = launch("gemini", { before: [type] });
    t.after(run.kill);
    const done = await run.wait((event) => event.type === "done", "done");
    assert.equal(done.status, "completed", JSON.stringify(run.events));
    assert.ok(run.events.some((event) => event.type === "message" && event.text === "fake reply"));
    assert.deepEqual(
      run.events.filter((event) => NOT_START.includes(event.type)),
      [],
    );
    assert.equal(run.events.filter((event) => event.type === "done").length, 1);
  });

test("gemini: a message sent during the run continues the same conversation as one run", async (t) => {
  const run = launch("gemini", { hold: true });
  t.after(run.kill);
  await run.wait((event) => event.type === "message", "reply");
  const id = steer(run, "Make it blue");
  const done = await run.wait((event) => event.type === "done", "done");
  assert.equal(done.status, "completed");
  assert.deepEqual(acks(run), [{ type: "steer_ack", id, status: "received" }]);
  const replies = run.events.filter((event) => event.type === "message");
  assert.deepEqual(
    replies.map((event) => event.text),
    ["fake reply", "resumed reply"],
  );
  assert.notEqual(replies[0].id, replies[1].id);
  const order = run.events.map((event) => event.type);
  assert.ok(order.indexOf("steer_ack") > run.events.indexOf(replies[0]));
  assert.ok(order.indexOf("steer_ack") < run.events.indexOf(replies[1]));
  const [first, second] = run.records().filter((entry) => entry.argv);
  assert.equal(second.argv[second.argv.indexOf("--conversation") + 1], "gemini-conversation");
  const prompt = second.argv[second.argv.indexOf("-p") + 1];
  assert.ok(prompt.endsWith("Make it blue"));
  for (const part of ["hello", "contract context"]) assert.ok(!prompt.includes(part));
  assert.ok(first.env.includes("T2E_GEMINI_MCP_URL") && second.env.includes("T2E_GEMINI_MCP_URL"));
});

test("gemini: an attached image is listed by its path and its folder is opened, at the start and in a later message", async (t) => {
  const first = { name: "shot.png", path: "/fixture files/a1/shot.png", mime: "image/png" };
  const later = { name: "next.png", path: "/fixture files/b2/next.png", mime: "image/png" };
  const run = launch("gemini", { hold: true, attachments: [first] });
  t.after(run.kill);
  await run.wait((event) => event.type === "message", "reply");
  steer(run, "And this one", [later]);
  await run.wait((event) => event.type === "done", "done");
  const [start, next] = run.records().filter((entry) => entry.argv);
  const prompt = (argv) => argv[argv.indexOf("-p") + 1];
  const opened = (argv) =>
    argv.flatMap((arg, index) => (arg === "--add-dir" ? [argv[index + 1]] : []));
  assert.ok(prompt(start.argv).includes(JSON.stringify({ name: first.name, path: first.path })));
  assert.ok(opened(start.argv).includes("/fixture files/a1"));
  assert.ok(prompt(next.argv).includes(JSON.stringify({ name: later.name, path: later.path })));
  assert.deepEqual(opened(next.argv), ["/fixture files/a1", "/fixture files/b2"]);
});

test("gemini: messages wait for the running tool, then go together in order", async (t) => {
  const run = launch("gemini", { hold: true, env: { FAKE_PAUSE: "tool" } });
  t.after(run.kill);
  await run.wait((event) => event.type === "activity", "tool");
  steer(run, "First");
  steer(run, "Second");
  await stillWorking(run);
  assert.deepEqual(interruptions(run), []);
  assert.deepEqual(acks(run), []);
  nudge(run);
  const done = await run.wait((event) => event.type === "done", "done");
  assert.equal(done.status, "completed");
  const steps = run.records();
  const finished = steps.findIndex((entry) => entry.toolDone);
  assert.ok(finished >= 0);
  assert.ok(finished < steps.findIndex((entry) => entry.interrupted));
  assert.deepEqual(
    acks(run).map((event) => event.status),
    ["received", "received"],
  );
  const started = steps.filter((entry) => entry.argv);
  assert.equal(started.length, 2);
  const prompt = started[1].argv[started[1].argv.indexOf("-p") + 1];
  assert.ok(prompt.indexOf("First") < prompt.indexOf("Second"));
});

test("gemini: a message goes back to waiting when the conversation cannot be continued", async (t) => {
  const run = launch("gemini", { hold: true, env: { FAKE_RESUME: "fail" } });
  t.after(run.kill);
  await run.wait((event) => event.type === "message", "reply");
  const id = steer(run, "Make it blue");
  const done = await run.wait((event) => event.type === "done", "done");
  assert.equal(done.status, "failed");
  assert.match(done.error, /fake quota/);
  assert.deepEqual(acks(run), [{ type: "steer_ack", id, status: "defer" }]);
  assert.ok(run.events.indexOf(acks(run)[0]) < run.events.indexOf(done));
});

test("gemini: a message sent before the reply starts never cuts off the first request", async (t) => {
  const run = launch("gemini", { hold: true, env: { FAKE_PAUSE: "think" } });
  t.after(run.kill);
  await run.wait((event) => event.type === "session", "session");
  steer(run, "Make it blue");
  await stillWorking(run);
  assert.deepEqual(interruptions(run), []);
  nudge(run);
  const done = await run.wait((event) => event.type === "done", "done");
  assert.equal(done.status, "completed");
  assert.deepEqual(interruptions(run), [{ interrupted: true, replied: true }]);
  assert.deepEqual(
    acks(run).map((event) => event.status),
    ["received"],
  );
});

test("codex: app tools, other MCP tools, sub-agents and web searches are logged like Claude's", async (t) => {
  const items = [
    {
      type: "mcpToolCall",
      id: "m1",
      server: "files",
      tool: "search",
      arguments: { q: "x" },
      status: "completed",
    },
    {
      type: "collabAgentToolCall",
      id: "c1",
      tool: "spawnAgent",
      prompt: "check the logs",
      receiverThreadIds: ["a1", "a2"],
      status: "completed",
    },
    { type: "webSearch", id: "w1", query: "release notes" },
    { type: "dynamicToolCall", id: "d1", tool: "t2e", arguments: {} },
  ];
  const call = { action: "help", input: JSON.stringify({ action: "web" }) };
  const run = launch("codex", {
    env: { FAKE_ITEMS: JSON.stringify(items), FAKE_TOOL_CALL: JSON.stringify(call) },
  });
  t.after(run.kill);
  await run.wait((event) => event.type === "done", "done");
  const logged = run.events
    .filter((event) => event.type === "activity")
    .map((event) => [event.text, JSON.parse(event.detail)]);
  assert.deepEqual(logged, [
    ["mcp__files__search", { q: "x" }],
    ["Agent", { tool: "spawnAgent", prompt: "check the logs", agents: ["a1", "a2"] }],
    ["WebSearch", { query: "release notes" }],
    ["mcp__t2e__help", { action: "web" }],
  ]);
});

for (const language of [undefined, "ko"])
  test(`codex: a started command is marked running by a code value, whatever the display language (${language ?? "en"})`, async (t) => {
    const started = [{ type: "commandExecution", id: "exec-7", command: "pnpm test" }];
    const run = launch("codex", { env: { FAKE_STARTED: JSON.stringify(started) }, language });
    t.after(run.kill);
    await run.wait((event) => event.type === "done", "done");
    const running = run.events.filter(
      (event) => event.type === "activity" && event.commandId === "exec-7",
    );
    assert.deepEqual(
      running.map((event) => [event.text, event.detail]),
      [["pnpm test", "t2e:command:start"]],
    );
  });

for (const [language, alt] of [
  [undefined, "Image"],
  ["ko", "이미지"],
])
  test(`codex: a generated image is shown in the reply by its file (${language ?? "en"})`, async (t) => {
    const saved = "/tmp/fixture images/apple (1).png";
    const run = launch("codex", { env: { FAKE_IMAGE: saved }, language });
    t.after(run.kill);
    await run.wait((event) => event.type === "done", "done");
    const shown = run.events.filter((event) => event.type === "message").map((event) => event.text);
    assert.deepEqual(shown.at(-1), `![${alt}](file:///tmp/fixture%20images/apple%20%281%29.png)`);
    assert.ok(shown.includes("fake reply"));
  });

for (const [language, title, line] of [
  [undefined, "Approve a file change", "File change"],
  ["ko", "파일 변경 승인", "파일 변경"],
])
  test(`codex: a patch card and its activity line follow the display language (${language ?? "en"})`, async (t) => {
    const run = launch("codex", {
      env: { FAKE_PATCH: JSON.stringify(["/outside/report.md"]) },
      language,
    });
    t.after(run.kill);
    const asked = await run.wait((event) => event.type === "approval", "approval");
    assert.equal(asked.title, title);
    run.send({ type: "answer", id: asked.id, allow: true });
    const logged = await run.wait(
      (event) => event.type === "activity" && event.kind === "file_change",
      "patch line",
    );
    assert.equal(logged.text, line);
  });

for (const kind of runners)
  test(`${kind}: a run is told to look up a named skill or AI before calling it missing`, async (t) => {
    const run = launch(kind, { actions: ["skills", "sessions"] });
    t.after(run.kill);
    await run.wait((event) => event.type === "done", "done");
    assert.ok(JSON.stringify(run.records()).includes("before saying it is missing"));
  });

test("gemini: a command it skipped is asked about, then only that command is allowed and the run continues", async (t) => {
  const run = launch("gemini", { env: { FAKE_DENY: "1" } });
  t.after(run.kill);
  const asked = await run.wait((event) => event.type === "approval", "approval");
  assert.equal(asked.kind, "permission");
  assert.match(asked.details, /make film/);
  run.send({ type: "answer", id: asked.id, allow: true });
  const done = await run.wait((event) => event.type === "done", "done");
  assert.equal(done.status, "completed");
  assert.equal(run.events.findLast((event) => event.type === "message").text, "resumed reply");
  const [first, second] = run.records().filter((entry) => entry.argv);
  const allowed = (entry) =>
    JSON.parse(entry.argv[entry.argv.indexOf("--settings") + 1]).permissions.allow;
  assert.deepEqual(allowed(first), ["mcp(t2e/*)"]);
  assert.deepEqual(allowed(second), ["mcp(t2e/*)", "command(make film)"]);
});

for (const [language, said] of [
  [undefined, /may not write files outside the work folder/],
  ["ko", /파일을 쓸 권한이 없어/],
])
  test(`gemini: a blocked file write says why instead of ending with an empty reply (${language ?? "en"})`, async (t) => {
    const run = launch("gemini", {
      env: { FAKE_DENY_WRITE: "1" },
      workDirs: ["/tmp/bot-folder"],
      language,
    });
    t.after(run.kill);
    const done = await run.wait((event) => event.type === "done", "done");
    assert.equal(done.status, "failed");
    assert.match(done.error, said);
    const { argv } = run.records().find((entry) => entry.argv?.includes("--add-dir"));
    assert.equal(argv[argv.indexOf("--add-dir") + 1], "/tmp/bot-folder");
  });

for (const [language, title, said] of [
  [undefined, "Approve a command", /didn't run this command/],
  ["ko", "명령 실행 승인", /실행하지 않았어요/],
])
  test(`gemini: a refused command ends with a plain answer instead of an empty one (${language ?? "en"})`, async (t) => {
    const run = launch("gemini", { env: { FAKE_DENY: "1" }, language });
    t.after(run.kill);
    const asked = await run.wait((event) => event.type === "approval", "approval");
    assert.equal(asked.title, title);
    run.send({ type: "answer", id: asked.id, allow: false });
    const done = await run.wait((event) => event.type === "done", "done");
    assert.equal(done.status, "completed");
    assert.match(run.events.findLast((event) => event.type === "message").text, said);
    assert.equal(run.records().filter((entry) => entry.argv).length, 1);
  });

for (const kind of runners) {
  test(`${kind}: losing only the runner reports interruption once without repeating work`, async (t) => {
    const run = launch(kind, { hold: true });
    t.after(run.kill);
    await run.wait((event) => event.type === "message", "partial reply");
    const workers = () => run.records().filter((entry) => entry.pid && entry.argv[0] !== "auth");
    const runner = workers()[0].pid;
    assert.ok(alive(runner));
    process.kill(runner, "SIGKILL");
    const done = await run.wait((event) => event.type === "done", "interruption");
    await run.exited;
    assert.equal(done.status, "failed");
    assert.equal(done.code, "execution_interrupted", JSON.stringify(done));
    assert.equal(run.events.filter((event) => event.type === "done").length, 1);
    assert.equal(workers().length, 1);
  });
}

const interrupted = {
  codex: [
    "The Codex runner exited without a result.",
    "Codex 실행기가 완료 결과 없이 종료되었습니다.",
  ],
  gemini: ["The runner exited without a result.", "실행기가 완료 결과 없이 종료되었습니다."],
};
for (const kind of Object.keys(interrupted))
  for (const language of [undefined, "ko"])
    test(`${kind}: the interruption notice follows the display language (${language ?? "en"})`, async (t) => {
      const run = launch(kind, { hold: true, language });
      t.after(run.kill);
      await run.wait((event) => event.type === "message", "partial reply");
      const runner = run.records().find((entry) => entry.pid && entry.argv[0] !== "auth").pid;
      process.kill(runner, "SIGKILL");
      const done = await run.wait((event) => event.type === "done", "interruption");
      assert.equal(done.error, interrupted[kind][language === "ko" ? 1 : 0]);
    });

for (const kind of runners) {
  test(`${kind}: a runner that gives up on its own is a failure, not an interruption`, async (t) => {
    const run = launch(kind, { env: { FAKE_MODE: "refuse" } });
    t.after(run.kill);
    const done = await run.wait((event) => event.type === "done", "failure");
    assert.equal(done.status, "failed");
    assert.equal(done.code, undefined, JSON.stringify(done));
    assert.ok(done.error);
  });
}

test("codex: a patch needs no approval when only risky actions are asked about", async (t) => {
  const run = launch("codex", {
    permissionMode: "guarded",
    env: { FAKE_PATCH: JSON.stringify(["notes/a.md"]) },
  });
  t.after(run.kill);
  await run.wait((event) => event.type === "done", "finished patch");
  assert.ok(!run.events.some((event) => event.type === "approval"));
  assert.equal(run.records().find((entry) => entry.toolResult)?.toolResult.decision, "accept");
});
test("codex: a patch names its files when every change is asked about", async (t) => {
  const run = launch("codex", {
    env: { FAKE_PATCH: JSON.stringify(["/outside/report.md", "notes/a.md"]) },
  });
  t.after(run.kill);
  const asked = await run.wait((event) => event.type === "approval", "approval");
  const shown = JSON.stringify(asked);
  assert.match(shown, /\/outside\/report\.md/);
  assert.doesNotMatch(shown, /threadId|확인할 수 없어요/);
});
