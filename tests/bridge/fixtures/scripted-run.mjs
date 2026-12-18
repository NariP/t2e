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
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "../../support/isolated-env.mjs";
import { killGroup } from "../../support/processes.mjs";

const bridge = fileURLToPath(
  new URL("../../../integrations/agent-bridge/agent.ts", import.meta.url),
);
const fake = fileURLToPath(new URL("./scripted-claude.mjs", import.meta.url));
export const declared = JSON.parse(
  readFileSync(new URL("../../../src-tauri/declarations/core-tools.json", import.meta.url), "utf8"),
);

export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function until(check, what, ms = 10000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export function launch(t, { steps = [], config = {}, env = {}, reply, onAppTool } = {}) {
  const root = mkdtempSync(join(tmpdir(), "t2e-scripted-"));
  const dirs = Object.fromEntries(["home", "work", "log"].map((name) => [name, join(root, name)]));
  for (const dir of Object.values(dirs)) mkdirSync(dir);
  const claude = join(root, "claude");
  writeFileSync(claude, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(claude, 0o755);
  const child = spawn(process.execPath, [bridge], {
    cwd: dirs.work,
    detached: true,
    stdio: ["pipe", "pipe", "ignore"],
    env: isolatedEnv({
      home: dirs.home,
      extra: { FAKE_DIR: dirs.log, FAKE_SCRIPT: JSON.stringify(steps), ...env },
    }),
  });
  t.after(() => {
    killGroup(child);
    rmSync(root, { recursive: true, force: true });
  });
  const send = (value) => child.stdin.write(`${JSON.stringify(value)}\n`);
  const events = [];
  createInterface({ input: child.stdout }).on("line", (line) => {
    const event = JSON.parse(line);
    events.push(event);
    if (event.type === "approval") send({ type: "answer", id: event.id, allow: reply === "allow" });
    if (event.type === "app_tool")
      send({
        type: "tool_result",
        id: event.id,
        result: onAppTool ? onAppTool(event) : { ok: true },
      });
  });
  send({
    type: "start",
    provider: "claude",
    sessionId: "thread-1",
    cwd: dirs.work,
    prompt: "hello",
    context: "",
    actions: [...declared.map((tool) => tool.name), "help", "wait", "task_result", "ui_catalog"],
    tools: declared,
    appTools: true,
    permissionMode: "ask",
    devServerRoot: join(root, "dev-servers"),
    claudePath: claude,
    ...config,
  });
  const log = join(dirs.log, "claude.jsonl");
  const records = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
  const done = async () => {
    await until(() => events.some((event) => event.type === "done"), "done", 20000);
    return events.find((event) => event.type === "done");
  };
  return { child, events, send, records, done };
}
