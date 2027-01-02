import assert from "node:assert/strict";
import test from "node:test";
import {
  inspectRustTime,
  inspectScriptTime,
  inspectTestTime,
  judge,
  lowered,
  readBaseline,
} from "../../scripts/test-time-guard.mjs";

const script = (code) => inspectScriptTime("sample.test.ts", code).map((f) => f.kind);
const rust = (file, code) => inspectRustTime(file, code).map((f) => `${f.kind}:${f.line}`);

test("a fixed wait and a read of the real clock are found in a script test", () => {
  const cases = [
    ["await new Promise((resolve) => setTimeout(resolve, 200));", ["waits"]],
    ["window.setTimeout(done, delay);", ["waits"]],
    ["const timer = setInterval(poll);", ["waits"]],
    ['import { setTimeout as sleep } from "node:timers/promises";', ["waits"]],
    ["const expiresAt = Date.now() + 300000;", ["clock"]],
    ["const started = performance.now();", ["clock"]],
    ["const today = new Date();", ["clock"]],
  ];
  for (const [code, kinds] of cases) assert.deepEqual(script(code), kinds, code);
});

test("a turn of the event loop, a given time and a fake clock are not reported", () => {
  for (const code of [
    "await new Promise((resolve) => setTimeout(resolve, 0));",
    "await new Promise((resolve) => setTimeout(resolve));",
    'const opened = new Date("2026-12-23T09:00:00Z");',
    "const at = clock.now();",
    "t.mock.timers.tick(10000);",
    'const watchdog = setTimeout(() => reject(Error("the bridge did not finish")), 20000);',
    'setTimeout(() => {\n  throw Error("stuck");\n}, 5000);',
    'const guard = setTimeout(() => assert.fail("no reply"), 3000);',
    "await view.waitFor(() => doc.title, 'title');",
  ])
    assert.deepEqual(script(code), [], code);
});

test("Rust test code is a test file or the test module of a source file", () => {
  const body = "    std::thread::sleep(Duration::from_millis(10));\n    let at = Utc::now();\n";
  assert.deepEqual(rust("src/a_tests.rs", `fn check() {\n${body}}\n`), ["waits:2", "clock:3"]);
  assert.deepEqual(rust("src-tauri/tests/group/a.rs", `fn check() {\n${body}}\n`), [
    "waits:2",
    "clock:3",
  ]);
  assert.deepEqual(rust("src/a.rs", `fn work() {\n${body}}\n`), []);
  assert.deepEqual(
    rust("src/a.rs", `fn work() {\n${body}}\n#[cfg(test)]\nmod tests {\n${body}}\n`),
    ["waits:7", "clock:8"],
  );
  assert.deepEqual(rust("src/a_tests.rs", "// thread::sleep(one) would be a wait\n"), []);
  assert.deepEqual(
    rust("src/a_tests.rs", "let base = Instant::now();\nassert!(base.elapsed() < limit);\n"),
    ["clock:2"],
  );
  assert.deepEqual(rust("src/a_tests.rs", "let soon = crate::clock::now() + 5;\n"), ["clock:1"]);
});

test("a file may hold what it held before, never more, and a cleanup lowers its count", () => {
  const seen = {
    "a.test.ts": { waits: [3, 9], clock: [] },
    "b.test.ts": { waits: [], clock: [4] },
    "new.test.ts": { waits: [7], clock: [] },
  };
  const allowed = {
    "a.test.ts": { waits: 1, clock: 0 },
    "b.test.ts": { waits: 2, clock: 1 },
    "gone.test.ts": { waits: 1, clock: 0 },
  };
  const problems = judge(seen, allowed);
  assert.equal(problems.length, 4, problems.join("\n"));
  assert.match(problems[0], /^a\.test\.ts:3,9 .*may hold 1, found 2/u);
  assert.match(problems[1], /^b\.test\.ts now holds 0 of 2 \(waits\)/u);
  assert.match(problems[2], /^gone\.test\.ts now holds 0 of 1/u);
  assert.match(problems[3], /^new\.test\.ts:7 .*may hold 0, found 1/u);
  assert.deepEqual(lowered(seen, allowed), {
    "a.test.ts": { waits: 1, clock: 0 },
    "b.test.ts": { waits: 0, clock: 1 },
  });
});

test("no test adds a wait on the real clock or a read of it", async () => {
  assert.deepEqual(judge(await inspectTestTime(), await readBaseline()), []);
});
