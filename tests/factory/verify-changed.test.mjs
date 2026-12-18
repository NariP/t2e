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

test("changed verification follows bundle aliases, spawned scripts and folder scans", () => {
  const plan = changedTestPlan(sources, tests, ["desktop-ui/src/view.tsx"]);
  assert.deepEqual(
    plan.tests.filter(({ run }) => run).map(({ file }) => file),
    ["tests/render.test.mjs", "tests/scan.test.mjs"],
  );
});

test("a style change runs tests that read styles, not screens built without them", () => {
  const plan = changedTestPlan(sources, tests, ["desktop-ui/src/theme.css"]);
  assert.deepEqual(
    plan.tests.filter(({ run }) => run).map(({ file }) => file),
    ["tests/style.test.mjs", "tests/scan.test.mjs"],
  );
  assert.equal(plan.tests[1].paths[0], "desktop-ui/src/theme.css");
  assert.deepEqual(plan.crates, []);
});

test("global and unresolved dependencies fall back to every test", () => {
  for (const change of ["pnpm-lock.yaml", "tests/support/ui.mjs", "desktop-ui/src/unmapped.ts"]) {
    assert.ok(changedTestPlan(sources, tests, [change]).tests.every(({ run }) => run));
  }
  const plan = changedTestPlan(sources, tests, ["src-tauri/src/lib.rs"]);
  assert.deepEqual(plan.crates, ["src-tauri/Cargo.toml"]);
  assert.ok(plan.tests.find(({ file }) => file === "tests/rust-fixture.test.mjs").run);
});

test("edits to test files select the tests themselves", () => {
  const plan = changedTestPlan(sources, tests, ["tests/unrelated.test.mjs"]);
  assert.deepEqual(
    plan.tests.filter(({ run }) => run).map(({ file }) => file),
    ["tests/unrelated.test.mjs"],
  );
});

test("a declaration change runs its readers, bridge bundle users and the bridge suites", () => {
  const plan = changedTestPlan(sources, tests, ["src-tauri/declarations/core-tools.json"]);
  assert.deepEqual(
    plan.tests.filter(({ run }) => run).map(({ file }) => file),
    ["tests/bridge/approvals.test.mjs", "tests/tools-file.test.mjs", "tests/servers.test.mjs"],
  );
  assert.deepEqual(plan.crates, ["src-tauri/Cargo.toml"]);
});

test("a declaration only the app reads runs the bridge suites and the app crate", () => {
  const plan = changedTestPlan(sources, tests, ["src-tauri/declarations/engines.json"]);
  assert.deepEqual(
    plan.tests.filter(({ run }) => run).map(({ file }) => file),
    ["tests/bridge/approvals.test.mjs"],
  );
  assert.deepEqual(plan.crates, ["src-tauri/Cargo.toml"]);
});

test("files outside the declaration folder keep the every-test fallback", () => {
  for (const change of ["src-tauri/schema.sql", "src-tauri/other/unknown.json"]) {
    assert.ok(
      changedTestPlan(sources, tests, [change]).tests.every(({ run }) => run),
      change,
    );
  }
});
