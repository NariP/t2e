import assert from "node:assert/strict";
import test from "node:test";
import { testBatches } from "../../scripts/test-batches.mjs";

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
