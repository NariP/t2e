import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = "src-tauri/src";
const read = (path) => readFileSync(join(root, path), "utf8");

test("only window dragging and native speech controls run on the main thread", () => {
  const sync = [];
  for (const file of readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".rs"))) {
    for (const [, args, mode, name] of read(file).matchAll(
      /#\[tauri::command([^\]]*)\]\s*(?:pub(?:\(\w+\))?\s+)?(async\s+)?fn\s+(\w+)/g,
    )) {
      if (!mode && !/\basync\b/.test(args)) sync.push(name);
    }
  }
  assert.deepEqual(sync.sort(), ["pet_drag", "speech_input_start", "speech_input_stop"]);
});

test("the entry point raises the descriptor budget and release builds optimize across crates", () => {
  assert.match(
    read("main.rs"),
    /fn main\(\)\s*\{\s*if let Some\(code\) = t2e::heavy_gate::headless\(\) \{\s*std::process::exit\(code\);\s*\}\s*raise_file_limit\(\)/,
  );
  const release = read("../Cargo.toml").split("[profile.release]")[1]?.split("[")[0] ?? "";
  assert.match(release, /strip\s*=\s*true/);
  assert.match(release, /lto\s*=\s*"thin"/);
});

test("git and gh entry points share slots and GitHub queries use the bounded runner", () => {
  for (const name of [
    "organizations/git",
    "organizations/git_actions",
    "organizations/git_routing",
    "organizations/project_git",
    "artifacts/git",
  ]) {
    assert.match(read(`${name}.rs`), /git_pool::acquire\(/, name);
  }
  assert.match(read("organizations/gh_login.rs"), /git_pool::acquire_until\(deadline\)/);
  assert.match(read("git_pool.rs"), /wait_timeout_while/);
  for (const name of [
    "organizations/renderer_git",
    "renderer/discovery",
    "renderer/deployment/connectors",
    "artifacts/resources",
  ]) {
    assert.match(read(`${name}.rs`), /git_pool::query\(/, name);
  }
});
