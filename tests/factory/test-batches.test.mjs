import assert from "node:assert/strict";
import test from "node:test";
import { filterUiTests, parseShard, shardFiles, testBatches } from "../../scripts/test-batches.mjs";

test("the test runner isolates shared resources and runs timing tests after parallel files", () => {
  const paths = [
    "tests/performance/client.test.mjs",
    "tests/onboarding/bot-eval.test.mjs",
    "desktop-ui/tests/component.test.ts",
    "addons/example/tests/component.test.ts",
    "tests/desktop/conversation.test.mjs",
    "tests/desktop/dev-performance.test.mjs",
  ];
  const batches = testBatches(paths, 4);
  assert.deepEqual(
    batches.map(({ cwd, concurrency, files }) => [cwd, concurrency, files]),
    [
      ["desktop-ui", 4, [paths[2], paths[3]]],
      [".", 4, [paths[4]]],
      [".", 1, [paths[1]]],
      [".", 1, [paths[0], paths[5]]],
    ],
  );
  assert.deepEqual(batches.flatMap(({ files }) => files).sort(), [...paths].sort());
});

test("shards cover every file once even when each machine remembers different timings", () => {
  assert.deepEqual(parseShard("1/2"), { index: 1, total: 2 });
  assert.deepEqual(parseShard("2/2"), { index: 2, total: 2 });
  for (const bad of ["0/2", "3/2", "1/0", "abc", "1"]) {
    assert.throws(() => parseShard(bad), /shard/i);
  }
  const files = [
    "desktop-ui/tests/a.test.ts",
    "addons/demo/tests/b.test.ts",
    "tests/desktop/one.test.mjs",
    "tests/desktop/two.test.mjs",
    "tests/browser-engine/three.test.mjs",
    "tests/factory/four.test.mjs",
    "tests/bridge/five.test.mjs",
  ];
  const uiOnly = filterUiTests(files, "only");
  const uiExcluded = filterUiTests(files, "exclude");
  assert.deepEqual(uiOnly, ["desktop-ui/tests/a.test.ts", "addons/demo/tests/b.test.ts"]);
  assert.equal(new Set([...uiOnly, ...uiExcluded]).size, files.length);
  assert.equal(uiOnly.length + uiExcluded.length, files.length);

  const slowestFirst = new Map(uiExcluded.map((file, i) => [file, 100 - i * 20]));
  const slowestLast = new Map(uiExcluded.map((file, i) => [file, 1 + i * 20]));
  const s1 = shardFiles(uiExcluded, "1/2", slowestFirst);
  const s2 = shardFiles(uiExcluded, "2/2", slowestLast);
  assert.deepEqual([...s1, ...s2].sort(), [...uiExcluded].sort());
});
