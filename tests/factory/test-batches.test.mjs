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

test("shard parsing, UI filtering and LPT sharding form an exact partition", () => {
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

  const weights = new Map([
    ["tests/desktop/one.test.mjs", 100],
    ["tests/desktop/two.test.mjs", 90],
    ["tests/browser-engine/three.test.mjs", 40],
    ["tests/factory/four.test.mjs", 10],
    ["tests/bridge/five.test.mjs", 10],
  ]);
  const s1 = shardFiles(uiExcluded, "1/2", weights);
  const s2 = shardFiles(uiExcluded, "2/2", weights);
  assert.equal(new Set([...s1, ...s2]).size, uiExcluded.length);
  assert.deepEqual([...s1, ...s2].sort(), [...uiExcluded].sort());
  const w1 = s1.reduce((sum, f) => sum + weights.get(f), 0);
  const w2 = s2.reduce((sum, f) => sum + weights.get(f), 0);
  assert.ok(Math.abs(w1 - w2) <= 30, `unbalanced shard weights ${w1} vs ${w2}`);
  assert.deepEqual(shardFiles(uiExcluded, "1/2", weights), s1);
});
