import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { cargoEnv } from "../../scripts/cargo-target.mjs";
import { isolatedEnv } from "../support/isolated-env.mjs";
import { stopChild } from "../support/processes.mjs";
import { waitScale } from "./wait-scale.mjs";
const cleanups = new WeakMap();
export function cleanup(t, task) {
  let tasks = cleanups.get(t);
  if (!tasks) {
    tasks = [];
    cleanups.set(t, tasks);
    t.after(async () => {
      const failures = [];
      for (const task of tasks.reverse()) await task().catch((e) => failures.push(e));
      if (failures.length) throw failures[0];
    });
  }
  tasks.push(async () => task());
}
export function host(binary, root, env = {}) {
  const proc = spawn(binary, [root], {
    env: isolatedEnv({ home: join(root, "test-home"), extra: { ...env, T2E_PROFILE_ROOT: root } }),
    stdio: ["pipe", "pipe", "inherit"],
    detached: true,
  });
  const closed = new Promise((resolve) => proc.once("close", resolve));
  let closing = false;
  let stopping;
  let failed;
  const waiters = [];
  const calls = [];
  createInterface({ input: proc.stdout }).on("line", (line) => {
    const pair = waiters.shift();
    if (!pair) return;
    const reply = JSON.parse(line);
    if (reply.error) pair.reject(new Error(reply.error));
    else pair.resolve(reply.result);
  });
  const fail = (e) => {
    failed = e;
    for (const pair of waiters.splice(0)) pair.reject(e);
  };
  proc.on("error", fail);
  proc.stdin.on("error", fail);
  proc.on("exit", (code) => fail(new Error(`Host exited with ${code}`)));
  return {
    calls,
    close() {
      if (!closing) {
        closing = true;
        proc.stdin.end();
        stopping = stopChild(proc, closed, 15000 * waitScale);
      }
      return stopping;
    },
    invoke(command, args = {}) {
      if (failed) return Promise.reject(failed);
      if (closing) return Promise.reject(new Error("Fixture host is closing"));
      calls.push({ command, args });
      return new Promise((resolve, reject) => {
        waiters.push({ resolve, reject });
        proc.stdin.write(`${JSON.stringify({ command, args })}\n`);
      });
    },
  };
}
export function cleanupProfile(t, directory) {
  let active;
  cleanup(t, async () => {
    await active?.close();
    await rm(directory, { recursive: true, force: true });
  });
  return (bridge) => {
    active = bridge;
    return bridge;
  };
}
let copies;
const copied = new Map();
export function privateCopy(binary, folder) {
  const key = `${folder ?? ""}\0${binary}`;
  if (copied.has(key)) return copied.get(key);
  if (!folder && !copies) {
    copies = mkdtempSync(join(tmpdir(), "t2e-test-binaries-"));
    process.on("exit", () => rmSync(copies, { recursive: true, force: true }));
  }
  const copy = join(folder ?? copies, basename(binary));
  copyFileSync(binary, copy);
  copied.set(key, copy);
  return copy;
}
function prepared(name) {
  return process.env.T2E_TEST_BINARIES && JSON.parse(process.env.T2E_TEST_BINARIES)[name];
}
export function buildFixtureBinary(name, folder) {
  const ready = prepared(name);
  if (ready) return ready;
  const run = spawnSync(
    "cargo",
    [
      "build",
      "--locked",
      "--offline",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--example",
      name,
      "--message-format",
      "json",
    ],
    {
      env: {
        ...cargoEnv(),
        PATH: [process.env.PATH, join(homedir(), ".cargo/bin")].join(delimiter),
      },
      encoding: "utf8",
      maxBuffer: 12 * 1024 * 1024,
    },
  );
  if (run.error) throw run.error;
  const messages = run.stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  if (run.status !== 0)
    throw new Error(
      messages
        .filter((row) => row.message?.level === "error")
        .map((row) => row.message.rendered)
        .join("\n") || run.stderr,
    );
  const binary = messages.find((v) => v.target?.name === name && v.executable)?.executable;
  assert.ok(binary);
  return privateCopy(binary, folder);
}
export async function makeWorkspaceHost(t, env = {}) {
  const root = await mkdtemp(join(tmpdir(), "t2e-dom-fixture-"));
  await writeFile(join(root, "fixture-marker"), "synthetic");
  const bridge = host(buildFixtureBinary("workspace-fixture"), root, env);
  cleanup(t, async () => {
    await bridge.close();
    return rm(root, { recursive: true, force: true });
  });
  return { ...bridge, root };
}

export async function workerEnv(data, docker) {
  let executable = docker;
  if (!executable) {
    executable = join(data, "failing-docker");
    await writeFile(
      executable,
      "#!/bin/sh\necho 'synthetic docker is not available' >&2\nexit 1\n",
      {
        mode: 0o755,
      },
    );
  }
  return { T2E_WORKER_ROOT: data, T2E_WORKER_DOCKER: executable };
}

export function buildWorkerBinary(folder) {
  const ready = prepared("t2e-worker");
  if (ready) return ready;
  const lines = execFileSync(
    "cargo",
    [
      "build",
      "--locked",
      "--offline",
      "--manifest-path",
      "integrations/worker/Cargo.toml",
      "--bin",
      "t2e-worker",
      "--message-format",
      "json",
    ],
    {
      encoding: "utf8",
      maxBuffer: 12 * 1024 * 1024,
      env: {
        ...cargoEnv(),
        PATH: [process.env.PATH, join(homedir(), ".cargo/bin")].join(delimiter),
      },
    },
  )
    .trim()
    .split("\n")
    .map(JSON.parse);
  const binary = lines.find((x) => x.executable)?.executable;
  assert.ok(binary);
  return privateCopy(binary, folder);
}
