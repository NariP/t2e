import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const [kind, ...argv] = process.argv.slice(2);
const hold = process.env.FAKE_MODE === "hold";
const record = (entry) =>
  appendFileSync(join(process.env.FAKE_DIR, `${kind}.jsonl`), `${JSON.stringify(entry)}\n`);
const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const lifeline = new MessageChannel().port1;
const keepAlive = () => lifeline.ref();
record({ pid: process.pid, argv, env: Object.keys(process.env) });
if (process.env.FAKE_MODE === "refuse" && argv[0] !== "auth") {
  console.error("The selected model is not available");
  process.exit(1);
}

function claude() {
  if (argv[0] === "auth") {
    write({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" });
    return;
  }
  const session = "claude-session";
  let started = false;
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    record({
      input: message.type,
      subtype: message.request?.subtype,
      uuid: message.uuid,
      servers: message.request?.sdkMcpServers,
      append: message.request?.appendSystemPrompt,
      content: message.message?.content,
    });
    if (message.type === "control_response") return;
    if (message.type === "control_request") {
      write({
        type: "control_response",
        response: { subtype: "success", request_id: message.request_id, response: {} },
      });
      return;
    }
    if (message.type !== "user") return;
    if (started) {
      write({
        type: "user",
        isReplay: true,
        session_id: session,
        user_message_uuid: message.uuid,
        message: message.message,
        parent_tool_use_id: null,
      });
      return;
    }
    started = true;
    write({
      type: "system",
      subtype: "init",
      session_id: session,
      model: "fake-model",
      uuid: randomUUID(),
    });
    write({
      type: "user",
      isReplay: true,
      session_id: session,
      user_message_uuid: message.uuid,
      message: message.message,
      parent_tool_use_id: null,
    });
    write({
      type: "assistant",
      session_id: session,
      parent_tool_use_id: null,
      uuid: randomUUID(),
      message: {
        id: "claude-message",
        role: "assistant",
        content: [{ type: "text", text: "fake reply" }],
        usage: { input_tokens: 3, output_tokens: 2 },
      },
    });
    if (hold) return;
    write({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "fake reply",
      session_id: session,
      usage: { input_tokens: 3, output_tokens: 2 },
      modelUsage: {},
      uuid: randomUUID(),
    });
  });
  lines.on("close", () => process.exit(0));
}

function codex() {
  const thread = randomUUID();
  const turn = "fake-turn";
  const notify = (method, params) => write({ method, params });
  const handlers = {
    initialize: () => ({}),
    "account/read": () => ({ account: { type: "chatgpt" } }),
    "thread/start": (params) => {
      record({
        instructions: [params.baseInstructions, params.developerInstructions].join("\n"),
        threadTools: (params.dynamicTools ?? []).map((tool) => tool.name),
        threadActions: params.dynamicTools?.[0]?.inputSchema?.properties?.action?.enum ?? [],
      });
      return { thread: { id: thread }, model: "fake-model", reasoningEffort: "medium" };
    },
    "thread/resume": (params) => {
      record({ resumed: params.threadId });
      return { thread: { id: params.threadId }, model: "fake-model", reasoningEffort: "medium" };
    },
    "turn/start": (params) => {
      record({ turnText: (params.input ?? []).map((part) => part.text ?? "").join("\n") });
      setImmediate(() => {
        if (process.env.FAKE_COMPACTION)
          notify("item/completed", { item: { type: "contextCompaction", id: "compaction" } });
        notify("turn/started", { turn: { id: turn } });
        notify("item/agentMessage/delta", { itemId: "codex-message", delta: "fake reply" });
        notify("item/completed", {
          item: { type: "agentMessage", id: "codex-message", text: "fake reply" },
        });
        if (process.env.FAKE_IMAGE)
          notify("item/completed", {
            item: { type: "imageGeneration", id: "img", savedPath: process.env.FAKE_IMAGE },
          });
        for (const item of JSON.parse(process.env.FAKE_STARTED ?? "[]"))
          notify("item/started", { item });
        for (const item of JSON.parse(process.env.FAKE_ITEMS ?? "[]"))
          notify("item/completed", { item });
        notify("thread/tokenUsage/updated", {
          tokenUsage: { total: { inputTokens: 3, outputTokens: 2 } },
        });
        if (process.env.FAKE_PATCH) {
          const changes = JSON.parse(process.env.FAKE_PATCH).map((path) => ({
            path,
            kind: { type: "update" },
            diff: "",
          }));
          notify("item/started", {
            item: { type: "fileChange", id: "exec-1", changes, status: "inProgress" },
          });
          write({
            id: "tool-call",
            method: "item/fileChange/requestApproval",
            params: { threadId: thread, turnId: turn, itemId: "exec-1", reason: null },
          });
          return;
        }
        if (process.env.FAKE_SEQUENCE) {
          sequence = JSON.parse(process.env.FAKE_SEQUENCE);
          nextInSequence();
          return;
        }
        if (process.env.FAKE_TOOL_CALL) {
          write({
            id: "tool-call",
            method: "item/tool/call",
            params: { tool: "t2e", arguments: JSON.parse(process.env.FAKE_TOOL_CALL) },
          });
          return;
        }
        if (!hold) notify("turn/completed", { turn: { id: turn, status: "completed" } });
      });
      return { turn: { id: turn } };
    },
    "turn/steer": () => ({}),
    "turn/interrupt": () => {
      setImmediate(() => notify("turn/completed", { turn: { id: turn, status: "interrupted" } }));
      return {};
    },
  };
  let sequence = [];
  let step = 0;
  const nextInSequence = () => {
    const request = sequence[step];
    if (!request) {
      notify("turn/completed", { turn: { id: turn, status: "completed" } });
      return;
    }
    write({
      id: `sequence-${step}`,
      method: request.method,
      params: { threadId: thread, turnId: turn, ...request.params },
    });
  };
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id === `sequence-${step}`) {
      record({ sequenceResult: step, result: message.result });
      step += 1;
      nextInSequence();
      return;
    }
    if (message.id === "tool-call") {
      record({ toolResult: message.result });
      if (process.env.FAKE_PATCH)
        notify("item/completed", {
          item: {
            type: "fileChange",
            id: "exec-1",
            changes: JSON.parse(process.env.FAKE_PATCH).map((path) => ({
              path,
              kind: { type: "update" },
            })),
            status: "completed",
          },
        });
      notify("turn/completed", { turn: { id: turn, status: "completed" } });
      return;
    }
    if (message.id === undefined || !message.method) return;
    record({ input: message.method });
    const handler = handlers[message.method];
    write(
      handler
        ? { id: message.id, result: handler(message.params ?? {}) }
        : { id: message.id, error: { code: -32601, message: `unsupported ${message.method}` } },
    );
  });
  lines.on("close", () => process.exit(0));
}

async function gemini() {
  const usage = { input_tokens: 3, output_tokens: 2 };
  const resumed = argv.includes("--conversation");
  const folder = argv[argv.lastIndexOf("--add-dir") + 1];
  record({ rules: readFileSync(join(folder, "AGENTS.md"), "utf8") });
  const step = (value) => write({ event: "step_update", step_update: value });
  const tool = (state) =>
    step({
      step_type: "tool",
      step_index: 1,
      state,
      tool_name: "run_command",
      tool_info: { parameters: { CommandLine: "make film" } },
    });
  if (resumed && process.env.FAKE_RESUME === "fail") {
    write({ event: "result", result: { status: "ERROR", error: "fake quota" } });
    process.exitCode = 3;
    return;
  }
  let replied = false;
  if (hold && !resumed)
    process.on("SIGINT", () => {
      record({ interrupted: true, replied });
      write({ event: "result", result: { status: "INTERRUPTED" } });
      process.exit(1);
    });
  const pause = resumed ? undefined : process.env.FAKE_PAUSE;
  let proceed = () => {};
  if (pause) process.on("SIGUSR2", () => proceed());
  const nudged = () =>
    new Promise((resolve) => {
      proceed = resolve;
    });
  const paused = async () => {
    keepAlive();
    await nudged();
    process.stderr.write("still working\n");
    await nudged();
    lifeline.unref();
  };
  write({ event: "init", conversation_id: "gemini-conversation", init: { model: "fake-model" } });
  if (pause === "think") await paused();
  replied = true;
  write({
    event: "step_update",
    step_update: {
      step_type: "agent_response",
      step_index: 0,
      text_delta: resumed ? "resumed reply" : "fake reply",
      usage,
    },
  });
  if (process.env.FAKE_DENY_WRITE) {
    process.stderr.write(
      'no output produced — a tool required the "write_file" permission that headless mode cannot prompt for, so it was auto-denied.',
    );
    write({ event: "result", result: { status: "SUCCESS", response: "" } });
    return;
  }
  if (process.env.FAKE_DENY && !argv.join(" ").includes("command(make film)")) {
    step({
      step_type: "tool",
      step_index: 9,
      state: "ACTIVE",
      tool_info: { parameters: { CommandLine: "serve in background" } },
    });
    tool("ACTIVE");
    step({
      step_type: "tool",
      step_index: 1,
      state: "ERROR",
      tool_info: {
        parameters: { CommandLine: "make film" },
        error: { message: "permission check failed: user denied permission to run command" },
      },
    });
    process.stderr.write(
      'no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.',
    );
    write({ event: "result", result: { status: "SUCCESS", response: "" } });
    return;
  }
  const compact = () => step({ step_type: "checkpoint", step_index: 2, state: "DONE", usage });
  if (resumed) {
    if (process.env.FAKE_COMPACTION === "resumed") compact();
    write({ event: "result", result: { status: "SUCCESS", response: "resumed reply", usage } });
    return;
  }
  if (process.env.FAKE_COMPACTION === "1") {
    tool("ACTIVE");
    tool("DONE");
    compact();
  }
  if (pause === "tool") {
    tool("ACTIVE");
    await paused();
    record({ toolDone: true });
    tool("DONE");
  }
  if (hold) {
    keepAlive();
    return;
  }
  write({ event: "result", result: { status: "SUCCESS", response: "fake reply", usage } });
}

await { claude, codex, gemini }[kind]();
