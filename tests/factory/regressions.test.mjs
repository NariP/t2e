import assert from "node:assert/strict";
import test from "node:test";
import { regressionReport } from "../../scripts/regressions.mjs";
test("a failed test serving two features has one replay, with a new failure distinguished from a missing run", () => {
  const one = {
    suite: "node",
    file: "tests/inbox/snapshot.test.mjs",
    name: "shows event",
    status: "failed",
    replay: "node --test tests/inbox/snapshot.test.mjs",
  };
  const summary = {
    kind: "source-verification",
    runId: "new",
    records: [
      { id: "F05-05", status: "failed", tests: [one] },
      { id: "AC-01", status: "failed", tests: [one] },
      { id: "AC-24", status: "not-run", tests: [] },
      { id: "AC-57", status: "skipped", tests: [] },
    ],
  };
  const suite = { id: "node", exit: 1, rows: [one, { ...one, name: "unassigned regression" }] };
  const prior = { id: "node", exit: 0, rows: [{ ...one, status: "passed" }] };
  const r = regressionReport(summary, [suite], [prior]);
  assert.equal(r.failures.length, 2);
  assert.deepEqual(r.failures[0].ids, ["AC-01", "F05-05"]);
  assert.equal(r.failures[0].classification, "new failure");
  assert.equal(r.failures[0].replay, one.replay);
  assert.equal(r.failures[1].classification, "failed without baseline");
  assert.deepEqual(r.incomplete, { "not-run": ["AC-24"], skipped: ["AC-57"] });
  assert.deepEqual(
    regressionReport(summary, [suite], [suite]).failures.map((x) => x.classification),
    ["still failing", "still failing"],
  );
});
