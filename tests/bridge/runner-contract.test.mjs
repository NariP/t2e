import assert from "node:assert/strict";
import { test } from "node:test";
import { PROVIDERS } from "../../integrations/agent-bridge/runners.ts";
import { alive, declared, fakeSpace, launchFake, until } from "./fixtures/scripted-run.mjs";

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
function launch(
  t,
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
  const space = fakeSpace(t);
  return launchFake(t, {
    kind,
    space,
    env: {
      FAKE_MODE: hold ? "hold" : "complete",
      ...env,
      ...Object.fromEntries(secrets.map((key) => [key, "app-secret"])),
    },
    before: before.map((type) => ({
      type,
      provider: kind,
      action: "list",
      cwd: space.work,
      ...space.runners,
    })),
    config: {
      sessionId: "contract",
      workDirs,
      language,
      attachments,
      context: "contract context",
      actions,
      tools,
      readOnly,
      permissionMode,
      effort: null,
      model: null,
      resume: null,
    },
  });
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
    const run = launch(t, kind);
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
    const run = launch(t, kind, { hold: true });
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
    const run = launch(t, kind, { hold: true });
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
    const run = launch(t, kind);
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
    const normal = launch(t, kind);
    const readOnly = launch(t, kind, { readOnly: true });
    await normal.wait((event) => event.type === "done", "done");
    await readOnly.wait((event) => event.type === "done", "done");
    assert.equal(offeredTools(kind, normal), true);
    assert.equal(offeredTools(kind, readOnly), false);
  });

test("codex: the run offers exactly the tools the app sends at start, and none when read-only", async (t) => {
  const tools = declared;
  const actions = [
    ...tools.map((tool) => tool.name),
    "help",
    "wait",
    "task_result",
    "ui_catalog",
    "approval_plan",
  ];
  const normal = launch(t, "codex", { actions, tools });
  const readOnly = launch(t, "codex", { readOnly: true, actions, tools });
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

test("messages of other types sent before the start are ignored and the start message runs normally", async (t) => {
  const run = launch(t, "gemini", { before: NOT_START });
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
  const run = launch(t, "gemini", { hold: true });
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
  const run = launch(t, "gemini", { hold: true, attachments: [first] });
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
  assert.deepEqual(opened(next.argv).slice(0, -1), ["/fixture files/a1", "/fixture files/b2"]);
});

test("gemini: messages wait for the running tool, then go together in order", async (t) => {
  const run = launch(t, "gemini", { hold: true, env: { FAKE_PAUSE: "tool" } });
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
  const run = launch(t, "gemini", { hold: true, env: { FAKE_RESUME: "fail" } });
  await run.wait((event) => event.type === "message", "reply");
  const id = steer(run, "Make it blue");
  const done = await run.wait((event) => event.type === "done", "done");
  assert.equal(done.status, "failed");
  assert.match(done.error, /fake quota/);
  assert.deepEqual(acks(run), [{ type: "steer_ack", id, status: "defer" }]);
  assert.ok(run.events.indexOf(acks(run)[0]) < run.events.indexOf(done));
});

test("gemini: a message sent before the reply starts never cuts off the first request", async (t) => {
  const run = launch(t, "gemini", { hold: true, env: { FAKE_PAUSE: "think" } });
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
  const run = launch(t, "codex", {
    env: { FAKE_ITEMS: JSON.stringify(items), FAKE_TOOL_CALL: JSON.stringify(call) },
  });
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
    const run = launch(t, "codex", { env: { FAKE_STARTED: JSON.stringify(started) }, language });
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
    const run = launch(t, "codex", { env: { FAKE_IMAGE: saved }, language });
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
    const run = launch(t, "codex", {
      env: { FAKE_PATCH: JSON.stringify(["/outside/report.md"]) },
      language,
    });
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
    const run = launch(t, kind, { actions: ["skills", "sessions"] });
    await run.wait((event) => event.type === "done", "done");
    assert.ok(JSON.stringify(run.records()).includes("before saying it is missing"));
  });

test("gemini: a command it skipped is asked about, then only that command is allowed and the run continues", async (t) => {
  const run = launch(t, "gemini", { env: { FAKE_DENY: "1" } });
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
    const run = launch(t, "gemini", {
      env: { FAKE_DENY_WRITE: "1" },
      workDirs: ["/tmp/bot-folder"],
      language,
    });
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
    const run = launch(t, "gemini", { env: { FAKE_DENY: "1" }, language });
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
    const run = launch(t, kind, { hold: true });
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
      const run = launch(t, kind, { hold: true, language });
      await run.wait((event) => event.type === "message", "partial reply");
      const runner = run.records().find((entry) => entry.pid && entry.argv[0] !== "auth").pid;
      process.kill(runner, "SIGKILL");
      const done = await run.wait((event) => event.type === "done", "interruption");
      assert.equal(done.error, interrupted[kind][language === "ko" ? 1 : 0]);
    });

for (const kind of runners) {
  test(`${kind}: a runner that gives up on its own is a failure, not an interruption`, async (t) => {
    const run = launch(t, kind, { env: { FAKE_MODE: "refuse" } });
    const done = await run.wait((event) => event.type === "done", "failure");
    assert.equal(done.status, "failed");
    assert.equal(done.code, undefined, JSON.stringify(done));
    assert.ok(done.error);
  });
}

test("codex: a patch needs no approval when only risky actions are asked about", async (t) => {
  const run = launch(t, "codex", {
    permissionMode: "guarded",
    env: { FAKE_PATCH: JSON.stringify(["notes/a.md"]) },
  });
  await run.wait((event) => event.type === "done", "finished patch");
  assert.ok(!run.events.some((event) => event.type === "approval"));
  assert.equal(run.records().find((entry) => entry.toolResult)?.toolResult.decision, "accept");
});
test("codex: a patch names its files when every change is asked about", async (t) => {
  const run = launch(t, "codex", {
    env: { FAKE_PATCH: JSON.stringify(["/outside/report.md", "notes/a.md"]) },
  });
  const asked = await run.wait((event) => event.type === "approval", "approval");
  const shown = JSON.stringify(asked);
  assert.match(shown, /\/outside\/report\.md/);
  assert.doesNotMatch(shown, /threadId|확인할 수 없어요/);
});
