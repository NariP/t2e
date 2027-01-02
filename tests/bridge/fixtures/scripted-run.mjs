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
import { waitFor } from "../../desktop/dom-fixture.mjs";
import { waitScale } from "../../desktop/wait-scale.mjs";
import { isolatedEnv } from "../../support/isolated-env.mjs";
import { killGroup } from "../../support/processes.mjs";

const bridge = fileURLToPath(
  new URL("../../../integrations/agent-bridge/agent.ts", import.meta.url),
);
const fake = fileURLToPath(new URL("./scripted-claude.mjs", import.meta.url));
const fakeRunner = fileURLToPath(new URL("./fake-runner.mjs", import.meta.url));
const RUNNERS = ["claude", "codex", "gemini"];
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

export const until = (check, what) => waitFor(check, what);
const GIVE_UP_MS = 30000 * waitScale;

const jsonLines = (file) =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];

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
  const finished = Promise.withResolvers();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const event = JSON.parse(line);
    events.push(event);
    if (event.type === "done") finished.resolve(event);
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
  const records = () => jsonLines(join(dirs.log, "claude.jsonl"));
  const done = () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("timed out waiting for done")), GIVE_UP_MS);
      finished.promise.then((event) => {
        clearTimeout(timer);
        resolve(event);
      });
    });
  return { child, events, send, records, done };
}

export function fakeSpace(t) {
  const root = mkdtempSync(join(tmpdir(), "t2e-fake-run-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const space = { root };
  for (const name of ["home", "work", "log", "bin", "tmp"]) {
    space[name] = join(root, name);
    mkdirSync(space[name]);
  }
  mkdirSync(join(space.home, ".codex"));
  for (const kind of RUNNERS) {
    const file = join(space.bin, kind);
    writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${fakeRunner}" ${kind} "$@"\n`);
    chmodSync(file, 0o755);
  }
  space.runners = {
    claudePath: join(space.bin, "claude"),
    codexPath: join(space.bin, "codex"),
    agyPath: join(space.bin, "gemini"),
  };
  return space;
}

export function launchFake(
  t,
  { kind = "codex", config = {}, env = {}, respond, before = [], space = fakeSpace(t) } = {},
) {
  const child = spawn(process.execPath, [bridge], {
    cwd: space.work,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: isolatedEnv({
      home: space.home,
      extra: {
        T2E_PROFILE_ROOT: join(space.root, "profile"),
        TMPDIR: space.tmp,
        FAKE_DIR: space.log,
        ...env,
      },
    }),
  });
  t.after(() => killGroup(child));
  const events = [];
  const waiters = new Set();
  let stderr = "";
  let closed = false;
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  const send = (value) => child.stdin.write(`${JSON.stringify(value)}\n`);
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const event = JSON.parse(line);
    events.push(event);
    const reply = respond?.(event);
    if (reply) send(reply);
    for (const waiter of waiters) waiter();
  });
  lines.on("close", () => {
    closed = true;
    for (const waiter of waiters) waiter();
  });
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
  const wait = (predicate, what) =>
    new Promise((resolve, reject) => {
      const seen = () => `${kind}: no ${what} in ${JSON.stringify(events)} ${stderr}`;
      const check = () => {
        const found = events.find(predicate);
        if (!found && !closed) return;
        waiters.delete(check);
        clearTimeout(timer);
        if (found) resolve(found);
        else reject(Error(`the bridge closed. ${seen()}`));
      };
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(Error(seen()));
      }, GIVE_UP_MS);
      waiters.add(check);
      check();
    });
  for (const message of before) send(message);
  send({
    type: "start",
    provider: kind,
    sessionId: "fake-run",
    cwd: space.work,
    prompt: "hello",
    context: "",
    actions: [
      ...declared.map((tool) => tool.name),
      "help",
      "wait",
      "task_result",
      "ui_catalog",
      "approval_plan",
    ],
    tools: declared,
    appTools: true,
    permissionMode: "bypass",
    devServerRoot: join(space.root, "dev-servers"),
    codexStorageRoot: join(space.root, "codex-storage"),
    ...space.runners,
    ...config,
  });
  return {
    child,
    space,
    events,
    send,
    wait,
    exited,
    done: () => wait((event) => event.type === "done", "done"),
    records: () => jsonLines(join(space.log, `${kind}.jsonl`)),
  };
}
