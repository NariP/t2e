import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

function git(cwd, ...args) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

export function sharedTargetDir(cwd = process.cwd()) {
  const common = git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
  return common ? join(dirname(common), ".out", "cargo-target") : null;
}

export function cargoEnv(env = process.env, { cwd = process.cwd(), release = false } = {}) {
  if (env.CARGO_TARGET_DIR) return env;
  const target = release ? resolve(cwd, "src-tauri/target") : sharedTargetDir(cwd);
  return target ? { ...env, CARGO_TARGET_DIR: target } : env;
}

export const cargoConfig = (target) => `[build]\ntarget-dir = ${JSON.stringify(target)}\n`;

export function ensureCargoConfig(cwd = process.cwd()) {
  const top = git(cwd, "rev-parse", "--show-toplevel");
  const target = sharedTargetDir(cwd);
  if (!top || !target) return null;
  const file = join(top, ".cargo", "config.toml");
  const body = cargoConfig(target);
  if (existsSync(file)) return readFileSync(file, "utf8") === body ? file : null;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  return file;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const file = ensureCargoConfig();
  if (!file) {
    console.error("Not written: run inside a checkout without its own .cargo/config.toml.");
    process.exitCode = 1;
  } else {
    console.log(`${file} -> ${sharedTargetDir()}`);
  }
}
