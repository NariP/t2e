import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import {
  checkObservation,
  openRun,
  rustObservations,
  saveSuite,
  summarize,
} from "./verification.mjs";

import { cargoEnv } from "./cargo-target.mjs";
import { locateRustSources } from "./source-snapshot.mjs";
import { manifests as crates } from "./verify-changed-plan.mjs";

const [command, ...args] = process.argv.slice(2);
const release =
  (command === "tauri" &&
    args[0] === "build" &&
    !args.includes("--debug") &&
    !args.includes("-d")) ||
  (command === "cargo" && args[0] === "build" && args.includes("--release"));
const env = {
  ...cargoEnv(process.env, { release }),
  CARGO_TERM_COLOR: "never",
  TZ: "Asia/Seoul",
  ...(["verify", "verify-crates", "test-records"].includes(command)
    ? { CARGO_INCREMENTAL: process.env.CARGO_INCREMENTAL ?? "0" }
    : {}),
  PATH: [process.env.PATH, join(homedir(), ".cargo", "bin")].join(delimiter),
};
if (release) {
  const project = process.cwd();
  const roots = new Map();
  for (const [path, label] of [
    [homedir(), "/build/home"],
    [tmpdir(), "/build/tmp"],
    [project, "/build/t2e"],
    [env.CARGO_HOME || join(homedir(), ".cargo"), "/build/cargo"],
    [env.RUSTUP_HOME || join(homedir(), ".rustup"), "/build/rust"],
    [env.CARGO_TARGET_DIR || join(project, "src-tauri/target"), "/build/target"],
  ]) {
    roots.set(resolve(path), label);
    if (existsSync(path)) roots.set(realpathSync(path), label);
  }
  const flags =
    env.CARGO_ENCODED_RUSTFLAGS !== undefined
      ? env.CARGO_ENCODED_RUSTFLAGS.split("\x1f").filter(Boolean)
      : (env.RUSTFLAGS || "").split(/\s+/u).filter(Boolean);
  for (const [from, to] of [...roots].sort(([a], [b]) => a.length - b.length)) {
    flags.push("--remap-path-prefix", `${from}=${to}`);
  }
  if (process.platform === "darwin") flags.push("-C", "link-arg=-Wl,-S");
  env.CARGO_ENCODED_RUSTFLAGS = flags.join("\x1f");
}
const selectedCrates = command === "verify-crates" ? args : crates;
if (selectedCrates.some((manifest) => !crates.includes(manifest)))
  throw Error("Unknown Rust crate");
const cargo = (manifest, ...flags) => ["cargo", ...flags, "--manifest-path", manifest];
let checks = [];
if (command === "format") checks = crates.map((m) => cargo(m, "fmt", "--check"));
if (["verify", "verify-crates"].includes(command)) {
  checks = selectedCrates.map((m) => [
    ...cargo(m, "clippy", "--locked", "--all-targets"),
    "--",
    "-D",
    "warnings",
  ]);
}
const record = ["format", "verify", "verify-crates", "test-records"].includes(command);
function cargoFailure(exit, signal, out) {
  if (signal) return String(signal);
  if (!exit) return null;
  return (
    out
      .split("\n")
      .find((line) => line.startsWith("error:"))
      ?.slice(0, 1024) ?? "Cargo tests failed"
  );
}

async function rustTests(manifest, verification) {
  const args = [
    "test",
    "--locked",
    "--no-fail-fast",
    "--manifest-path",
    manifest,
    "--",
    "--color",
    "never",
    "--format",
    "pretty",
  ];
  const child = spawn("/bin/sh", ["-c", 'exec "$@" 2>&1', "cargo-tests", "cargo", ...args], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const done = once(child, "close");
  let out = "";
  child.stdout.setEncoding("utf8");
  for await (const chunk of child.stdout) {
    process.stdout.write(chunk);
    out += chunk;
  }
  const [exit, signal] = await done;
  const rows = await locateRustSources(manifest, rustObservations(manifest, out));
  await saveSuite(
    verification,
    `rust-${manifest.split("/").slice(0, -1).join("-")}`,
    exit ?? 1,
    rows,
    cargoFailure(exit, signal, out),
  );
  return exit ?? 1;
}
const run = record ? await openRun() : null;
const checkRows = [];
for (const [program, ...parameters] of record ? checks : [[command, ...args]]) {
  const startedAt = Date.now();
  const result = spawnSync(program, parameters, { stdio: "inherit", env });
  if (checks.length) {
    const manifest = parameters[parameters.indexOf("--manifest-path") + 1];
    checkRows.push(
      checkObservation(
        manifest,
        [program, ...parameters],
        result.status ?? 1,
        Date.now() - startedAt,
      ),
    );
    await saveSuite(
      run,
      command === "format" ? "check-rust-format" : "check-rust",
      checkRows.find((row) => row.exit)?.exit ?? 0,
      checkRows,
    );
  }
  if (result.error) {
    if (!record) throw result.error;
    console.error(result.error.message);
  }
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    if (!record || command === "format") break;
  }
}
if (["verify", "verify-crates", "test-records"].includes(command)) {
  for (const manifest of selectedCrates) {
    const code = await rustTests(manifest, run);
    if (code) process.exitCode = code;
  }
  await summarize(run);
}

if (
  !process.exitCode &&
  command === "tauri" &&
  args[0] === "build" &&
  !args.includes("--debug") &&
  !args.includes("-d")
) {
  const app = join(
    env.CARGO_TARGET_DIR || resolve("src-tauri/target"),
    "release/bundle/macos/t2e.app",
  );
  if (existsSync(app)) {
    const { publishDesktop } = await import("./local-builds.mjs");
    await publishDesktop(process.cwd(), app);
    console.log("Local app: .out/local-builds/desktop/latest.app");
  }
}
