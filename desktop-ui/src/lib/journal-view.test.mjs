import assert from "node:assert/strict";
import test from "node:test";
import { inPeriod, periodRange, setTodoStatus, todoStatus } from "./journal-view.ts";
test("completed work uses the local calendar day at midnight boundaries", () => {
  const now = new Date(2026, 10, 16, 0, 5).toISOString();
  assert.equal(
    inPeriod(
      { kind: "todo", date: "2026-11-15", done: true, completedAt: now },
      periodRange("2026-11-16", "day"),
    ),
    true,
  );
  assert.equal(
    inPeriod(
      { kind: "todo", date: "2026-11-15", done: true, completedAt: now },
      periodRange("2026-11-15", "day"),
    ),
    false,
  );
});
test("week boundaries cross year and month; leap months remain valid", () => {
  assert.deepEqual(periodRange("2026-01-01", "week"), { start: "2025-12-29", end: "2026-01-04" });
  assert.deepEqual(periodRange("2024-02-10", "month"), { start: "2024-02-01", end: "2024-02-29" });
  assert.throws(() => periodRange("2026-02-30", "day"));
});
test("unfinished work carries forward; future tasks and old completed work do not", () => {
  const e = {
    id: "a",
    kind: "todo",
    date: "2026-11-10",
    done: false,
    sourceUrl: "https://example.com/source",
  };
  const range = periodRange("2026-11-16", "day");
  assert.equal(inPeriod(e, range), true);
  assert.equal(inPeriod({ ...e, date: "2026-11-17" }, range), false);
  assert.equal(inPeriod({ ...e, done: true }, range), false);
  const done = setTodoStatus(e, "done", "2026-11-16T12:00:00Z");
  assert.equal(inPeriod(done, range), true);
  assert.equal(done.sourceUrl, e.sourceUrl);
  const reopened = setTodoStatus(done, "waiting");
  assert.equal(todoStatus(reopened), "waiting");
  assert.equal(reopened.done, false);
  assert.equal(reopened.completedAt, undefined);
  assert.equal(todoStatus({ ...done, status: "waiting" }), "done");
});
