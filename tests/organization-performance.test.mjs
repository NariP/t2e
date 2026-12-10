import assert from "node:assert/strict";
import test from "node:test";
import { timings } from "../src/features/organizations/timings.ts";
test("diagnostic sample records measured frames and committed views, bounds memory, and resets when disabled", () => {
  timings.enable(true);
  timings.commit("workspace", 100, 108);
  timings.frame(44);
  timings.frame(62);
  assert.equal(timings.snapshot().renders[0].ms, 8);
  assert.equal(timings.snapshot().stalls, 1);
  assert.equal(timings.snapshot().peak, 62);
  for (let i = 0; i < 100; i++) timings.commit("settings", 0, i);
  assert.equal(timings.snapshot().renders.length, 32);
  timings.enable(false);
  timings.commit("workspace", 1, 2);
  assert.deepEqual(timings.snapshot(), { renders: [], stalls: 0, peak: 0 });
});
