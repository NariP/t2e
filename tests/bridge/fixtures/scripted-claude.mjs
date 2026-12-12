import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const argv = process.argv.slice(2);
const record = (entry) =>
  appendFileSync(join(process.env.FAKE_DIR, "claude.jsonl"), `${JSON.stringify(entry)}\n`);
const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const session = "scripted-session";
const system = (message) =>
  write({ type: "system", session_id: session, uuid: randomUUID(), ...message });

if (argv[0] === "auth") {
  write({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" });
} else {
  record({
    pid: process.pid,
    argv,
    codeMode: process.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE ?? null,
  });
  const steps = JSON.parse(process.env.FAKE_SCRIPT ?? "[]");
  const waiting = new Map();
  let hooks = {};
  let started = false;
  const request = (body) =>
    new Promise((resolve) => {
      const id = randomUUID();
      waiting.set(id, resolve);
      write({ type: "control_request", request_id: id, request: body });
    });
  const play = async (step) => {
    if (step.system) return system(step.system);
    if (step.tool)
      return record({
        tool: step.tool.tool_name,
        answer: await request({
          subtype: "can_use_tool",
          tool_use_id: randomUUID(),
          permission_suggestions: [],
          ...step.tool,
        }),
      });
    if (step.app)
      return record({
        app: step.app.action,
        answer: await request({
          subtype: "mcp_message",
          server_name: "t2e",
          message: {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "t2e",
              arguments: { action: step.app.action, input: JSON.stringify(step.app.input ?? {}) },
            },
          },
        }),
      });
    if (step.hook)
      for (const entry of hooks.PreToolUse ?? [])
        if (entry.matcher === step.hook.tool_name)
          for (const id of entry.hookCallbackIds)
            record({
              hook: step.hook.tool_name,
              answer: await request({
                subtype: "hook_callback",
                callback_id: id,
                input: {
                  hook_event_name: "PreToolUse",
                  session_id: session,
                  transcript_path: "",
                  cwd: process.cwd(),
                  ...step.hook,
                },
              }),
            });
  };
  const lines = createInterface({ input: process.stdin });
  lines.on("line", async (line) => {
    const message = JSON.parse(line);
    if (message.type === "control_response") {
      const { request_id, response, error } = message.response;
      waiting.get(request_id)?.(response ?? { error });
      waiting.delete(request_id);
      return;
    }
    if (message.type === "control_request") {
      const { subtype, task_id } = message.request;
      record({ control: subtype, ...(task_id ? { task: task_id } : {}) });
      if (subtype === "initialize") {
        hooks = message.request.hooks ?? {};
        record({ servers: message.request.sdkMcpServers ?? [] });
      }
      if (subtype === "stop_task" && process.env.FAKE_DEAF) return;
      write({
        type: "control_response",
        response: { subtype: "success", request_id: message.request_id, response: {} },
      });
      if (subtype === "stop_task")
        system({
          subtype: "task_notification",
          task_id,
          status: "stopped",
          output_file: "",
          summary: "stopped",
        });
      return;
    }
    if (message.type !== "user" || started) return;
    started = true;
    system({ subtype: "init", model: "fake-model" });
    write({
      type: "user",
      isReplay: true,
      session_id: session,
      user_message_uuid: message.uuid,
      message: message.message,
      parent_tool_use_id: null,
    });
    for (const step of steps) await play(step);
    if (process.env.FAKE_MODE === "crash") process.exit(3);
    write({
      type: "assistant",
      session_id: session,
      parent_tool_use_id: null,
      uuid: randomUUID(),
      message: {
        id: "claude-message",
        role: "assistant",
        content: [{ type: "text", text: "scripted reply" }],
        usage: { input_tokens: 3, output_tokens: 2 },
      },
    });
    if (process.env.FAKE_MODE === "hold") return;
    write({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "scripted reply",
      session_id: session,
      usage: { input_tokens: 3, output_tokens: 2 },
      modelUsage: {},
      uuid: randomUUID(),
    });
  });
  lines.on("close", () => process.exit(0));
}
