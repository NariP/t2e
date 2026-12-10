import assert from "node:assert/strict";
import test from "node:test";
import { periodRange } from "../../src/features/journal/period.ts";
test("Monday weeks and leap-month boundaries use local calendar dates", () => {
  assert.deepEqual(periodRange("2028-01-02", "week"), { start: "2027-12-27", end: "2028-01-02" });
  assert.deepEqual(periodRange("2028-02-29", "month"), { start: "2028-02-01", end: "2028-02-29" });
  assert.throws(() => periodRange("2027-02-29", "day"), /date/i);
});
