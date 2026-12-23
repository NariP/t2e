import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { workspaceVersion } from "./dev-profile.mjs";

export const DEV_ID = "app.t2e.desktop.dev";
const NAME = "t2e.Dev.app";

export function signingIdentity(identities) {
  return /"(Developer ID Application: [^"]+)"/u.exec(identities)?.[1];
}

export function runningWork(file) {
  if (!existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const threadColumn = workspaceVersion(db) >= 2 ? "thread_id" : "thread";
    return db
      .prepare(
        `SELECT t.title FROM run_jobs j JOIN threads t ON t.id=j.${threadColumn}
         WHERE json_extract(j.record,'$.state') IN ('running','queued')
         UNION ALL
         SELECT t.title FROM deliveries d JOIN threads t ON t.id=d.${threadColumn} WHERE d.state='submitted'`,
      )
      .all()
      .map((row) => row.title);
  } finally {
    db.close();
  }
}

function run(bin, args, env = process.env) {
  const result = spawnSync(bin, args, { stdio: "inherit", env });
  if (result.status !== 0)
    throw result.error ?? Error(`${bin} failed with status ${result.status}`);
}

function build() {
  const env = { ...process.env };
  if (!env.APPLE_SIGNING_IDENTITY) {
    const found = signingIdentity(
      execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" }),
    );
    if (found) env.APPLE_SIGNING_IDENTITY = found;
    else console.warn("No Developer ID identity found: the app is built with an ad-hoc signature.");
  }
  run(
    process.execPath,
    [
      "scripts/toolchain.mjs",
      "tauri",
      "build",
      "--bundles",
      "app",
      "--config",
      "src-tauri/tauri.dev.conf.json",
    ],
    env,
  );
  return join(env.CARGO_TARGET_DIR || resolve("src-tauri/target"), "release/bundle/macos", NAME);
}

const BINARY = `${NAME}/Contents/MacOS/t2e`;
const HELPER_ARGUMENTS = ["--collect-notifications", "chrome-extension://"];

export function appRunning(processes) {
  return processes.some((line) => {
    const at = line.indexOf(BINARY);
    const isTheProgram = at >= 0 && !/\s/u.test(line.slice(0, at).replace(/^\d+ /u, ""));
    if (!isTheProgram) return false;
    const args = line.slice(at + BINARY.length).trim();
    return !HELPER_ARGUMENTS.some((helper) => args.startsWith(helper));
  });
}

const matching = () => spawnSync("pgrep", ["-fl", BINARY], { encoding: "utf8" }).stdout.split("\n");
const isRunning = () => appRunning(matching());

export async function untilIdle(
  working,
  { force = false, wait = false, pause = () => delay(5000), tries = 1080 } = {},
) {
  if (force) return;
  for (let n = 0; ; n++) {
    const busy = [...new Set(working())];
    if (!busy.length) return;
    if (!wait || n >= tries)
      throw Error(
        `${busy.length} conversation(s) are still working: ${busy.join(", ")}. Pass --wait to install when they finish, or --force to interrupt them.`,
      );
    if (n === 0) console.log(`Waiting for ${busy.length} conversation(s): ${busy.join(", ")}`);
    await pause();
  }
}

async function start(target) {
  for (const last of [false, true]) {
    run("open", [target]);
    for (let n = 0; n < 15; n++) {
      await delay(1000);
      if (isRunning()) return;
    }
    if (last) throw Error(`Installed ${target}, but it did not start.`);
  }
}

async function install(built, options) {
  const file = join(homedir(), "Library/Application Support", DEV_ID, "workspace.sqlite3");
  run("codesign", ["--verify", "--deep", "--strict", built]);
  await untilIdle(() => runningWork(file), options);
  spawnSync("osascript", ["-e", `tell application id "${DEV_ID}" to quit`], { stdio: "ignore" });
  for (let n = 0; n < 30 && isRunning(); n++) await delay(1000);
  const left = matching().filter((line) => appRunning([line]));
  if (left.length)
    throw Error(`t2e.Dev did not quit. Close it and run this again.\n${left.join("\n")}`);
  const target = join("/Applications", NAME);
  const staged = `${target}.new`;
  await rm(staged, { recursive: true, force: true });
  run("ditto", [built, staged]);
  await rm(target, { recursive: true, force: true });
  await rename(staged, target);
  await start(target);
  console.log(`Installed ${target}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const flags = new Set(process.argv.slice(2));
  const built = build();
  console.log(`Dev app: ${built}`);
  if (flags.has("--install")) {
    await install(built, { force: flags.has("--force"), wait: flags.has("--wait") });
  }
}
