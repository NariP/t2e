import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { SkillStore } from "../../integrations/browser-engine/src/learned-skills.mjs";
import { BatchStore } from "../../integrations/browser-engine/src/learning-batch.mjs";

const STEPS = [
  { op: "find_click", query: "Create test", container: "#panel" },
  { op: "assert", selector: "#result", text: "Saved" },
];
const RESULTS = [{ status: "executed", scrolls: 1 }, { status: "verified" }];

let self;
beforeEach(() => {
  const tmp = mkdtempSync(join(tmpdir(), "learning-batch-test-"));
  const store = new SkillStore(tmp);
  self = {
    tmp,
    store,
    batch: new BatchStore(store),
    req: {
      org: "hobby",
      sid: "claude",
      args: { learningBatchId: "run-1", runStatus: "completed" },
    },
  };
});
afterEach(() => rmSync(self.tmp, { recursive: true, force: true }));

test("durable deferred adoption and idempotent end of run", () => {
  self.batch.record(self.req, "scope", STEPS, RESULTS, 100, 0, false);
  assert.equal(self.store.lookup("scope", STEPS), null);
  const restarted = new BatchStore(new SkillStore(self.tmp));
  const report = restarted.finish(self.req);
  assert.equal(report.adopted, 1);
  assert.deepEqual(restarted.finish(self.req), report);
  assert.equal(self.store.list("scope")[0].successes, 1);
  assert.equal(restarted.record(self.req, "scope", STEPS, RESULTS, 100, 0, false), null);
});

test("sessions, tags and runs cannot flush one another's records", () => {
  self.batch.record(self.req, "scope", STEPS, RESULTS, 100, 0, false);
  for (const req of [
    { ...self.req, sid: "codex" },
    { ...self.req, org: "second-org" },
    { ...self.req, args: { ...self.req.args, learningBatchId: "run-2" } },
  ]) {
    assert.equal(self.batch.finish(req).observations, 0);
    assert.equal(self.store.lookup("scope", STEPS), null);
  }
  assert.equal(self.batch.finish(self.req).adopted, 1);
});

test("stopped or failed runs and failed recipes do not promote", () => {
  for (const status of ["stopped", "failed", "completed"]) {
    const req = { ...self.req, args: { learningBatchId: status, runStatus: status } };
    self.batch.record(req, "scope", STEPS, RESULTS, 100, 0, false);
    if (status === "completed") self.batch.record(req, "scope", STEPS, null, 100, 0, false);
    assert.equal(self.batch.finish(req).adopted, 0);
    assert.equal(self.store.lookup("scope", STEPS), null);
  }
});

test("parallel failure blocks stale success and slow reuse rolls back", () => {
  const ident = self.store.success("scope", STEPS, RESULTS, 100);
  self.batch.record(self.req, "scope", STEPS, RESULTS, 60, 0, true);
  self.store.failure("scope", ident);
  assert.equal(self.batch.finish(self.req).adopted, 0);
  assert.equal(self.store.lookup("scope", STEPS), null);
  self.store.success("scope", STEPS, RESULTS, 100, 1);
  const req = { ...self.req, args: { learningBatchId: "slow-run", runStatus: "completed" } };
  self.batch.record(req, "scope", STEPS, RESULTS, 500, 1, true);
  const report = self.batch.finish(req);
  assert.equal(report.rolledBack, 1);
  assert.equal(report.comparisons[0].baselineMs, 100);
  assert.equal(self.store.lookup("scope", STEPS), null);
});

test("no unverified or sensitive steps and bounded pending storage", () => {
  assert.equal(
    self.batch.record(self.req, "scope", STEPS, [{ status: "executed" }], 1, 0, false),
    null,
  );
  const secret = [{ op: "fill", selector: "input", text: "private" }, STEPS[STEPS.length - 1]];
  assert.equal(self.batch.record(self.req, "scope", secret, RESULTS, 1, 0, false), null);
  for (let i = 0; i < 520; i++) self.batch.record(self.req, "scope", STEPS, RESULTS, 100, 0, false);
  self.store.connect((db) => {
    assert.equal(db.execute("SELECT count(*) AS n FROM learning_pending").fetchone().n, 512);
  });
});

test("forget also removes pending adoption", () => {
  const ident = self.batch.record(self.req, "scope", STEPS, RESULTS, 100, 0, false);
  assert.equal(self.store.forget("scope", ident), true);
  assert.equal(self.batch.finish(self.req).adopted, 0);
  assert.equal(self.store.lookup("scope", STEPS), null);
});
