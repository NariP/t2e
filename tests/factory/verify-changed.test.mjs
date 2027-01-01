import assert from "node:assert/strict";
import test from "node:test";
import { changedTestPlan } from "../../scripts/verify-changed-plan.mjs";

const sources = new Map([
  ["desktop-ui/src/view.tsx", 'import "./theme.css";'],
  ["desktop-ui/src/theme.css", ""],
  ["scripts/render.mjs", 'import "@/view";'],
  ["tests/render.test.mjs", 'spawn("node", ["scripts/render.mjs"]);'],
  ["tests/style.test.mjs", 'readFile(new URL("../desktop-ui/src/theme.css", import.meta.url));'],
  ["tests/unrelated.test.mjs", ""],
  ["tests/scan.test.mjs", 'readdirSync(resolve("desktop-ui/src"), { recursive: true });'],
  ["tests/rust-fixture.test.mjs", 'import "./desktop/fixture-host.mjs";'],
  ["tests/desktop/fixture-host.mjs", ""],
  ["src-tauri/src/lib.rs", ""],
  ["src-tauri/declarations/core-tools.json", ""],
  ["src-tauri/declarations/engines.json", ""],
  ["integrations/agent-bridge/agent.ts", 'import "./batch.ts";'],
  ["integrations/agent-bridge/dev-servers.ts", 'import "./batch.ts";'],
  [
    "integrations/agent-bridge/batch.ts",
    'import tools from "../../src-tauri/declarations/core-tools.json" with { type: "json" };',
  ],
  ["tests/bridge/approvals.test.mjs", ""],
  [
    "tests/tools-file.test.mjs",
    'readFileSync(new URL("../src-tauri/declarations/core-tools.json", import.meta.url));',
  ],
  ["tests/servers.test.mjs", 'spawn("node", [resolve(".out/agent-bridge/dev-servers.mjs")]);'],
]);
const tests = [...sources.keys()].filter((file) => file.endsWith(".test.mjs"));

const selected = (plan) => plan.tests.filter(({ run }) => run).map(({ file }) => file);

test("a change runs exactly the tests that reach it by import, spawned script, folder scan or declaration", () => {
  for (const [change, run, crates] of [
    ["desktop-ui/src/view.tsx", ["tests/render.test.mjs", "tests/scan.test.mjs"], []],
    ["desktop-ui/src/theme.css", ["tests/style.test.mjs", "tests/scan.test.mjs"], []],
    ["tests/unrelated.test.mjs", ["tests/unrelated.test.mjs"], []],
    [
      "src-tauri/declarations/core-tools.json",
      ["tests/bridge/approvals.test.mjs", "tests/tools-file.test.mjs", "tests/servers.test.mjs"],
      ["src-tauri/Cargo.toml"],
    ],
    [
      "src-tauri/declarations/engines.json",
      ["tests/bridge/approvals.test.mjs"],
      ["src-tauri/Cargo.toml"],
    ],
  ]) {
    const plan = changedTestPlan(sources, tests, [change]);
    assert.deepEqual(selected(plan), run, change);
    assert.deepEqual(plan.crates, crates, change);
  }
  const style = changedTestPlan(sources, tests, ["desktop-ui/src/theme.css"]);
  assert.equal(style.tests[1].paths[0], "desktop-ui/src/theme.css");
});

test("global and unresolved dependencies fall back to every test", () => {
  for (const change of [
    "pnpm-lock.yaml",
    "tests/support/ui.mjs",
    "desktop-ui/src/unmapped.ts",
    "src-tauri/schema.sql",
    "src-tauri/other/unknown.json",
  ]) {
    assert.ok(
      changedTestPlan(sources, tests, [change]).tests.every(({ run }) => run),
      change,
    );
  }
  const plan = changedTestPlan(sources, tests, ["src-tauri/src/lib.rs"]);
  assert.deepEqual(plan.crates, ["src-tauri/Cargo.toml"]);
  assert.ok(plan.tests.find(({ file }) => file === "tests/rust-fixture.test.mjs").run);
});
