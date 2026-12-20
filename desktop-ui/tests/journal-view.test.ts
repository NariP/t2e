import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type JournalEntry,
  inPeriod,
  periodRange,
  setTodoStatus,
  todoStatus,
} from "../src/lib/journal-view.ts";

const base: JournalEntry = {
  id: "j-1",
  org: "personal",
  projectId: "p-1",
  date: "2026-12-11",
  kind: "todo",
  title: "Ship release",
  content: "Check tests",
  done: false,
  status: "todo",
};

test("setTodoStatus stores trimmed completion evidence on done and clears it when reopened", () => {
  const doneAt = "2026-12-11T09:00:00.000Z";
  const completed = setTodoStatus(base, "done", doneAt, "  PR #42 merged  ");
  assert.equal(completed.done, true);
  assert.equal(completed.state, "done");
  assert.equal(completed.status, undefined);
  assert.equal(completed.completedAt, doneAt);
  assert.deepEqual(completed.completion, { evidence: "PR #42 merged", at: doneAt });

  const withoutNewEvidence = setTodoStatus(completed, "done", "2026-12-11T10:00:00.000Z");
  assert.deepEqual(withoutNewEvidence.completion, { evidence: "PR #42 merged", at: doneAt });

  const reopened = setTodoStatus(completed, "in-progress", "2026-12-11T11:00:00.000Z");
  assert.equal(reopened.done, false);
  assert.equal(reopened.completedAt, undefined);
  assert.equal(reopened.completion, undefined);
});

test("setTodoStatus omits completion when completing with blank evidence", () => {
  const completed = setTodoStatus(base, "done", "2026-12-11T09:00:00.000Z", "   ");
  assert.equal(completed.done, true);
  assert.equal(completed.completion, undefined);
});

test("completed work uses the local calendar day at midnight boundaries", () => {
  const now = new Date(2026, 10, 16, 0, 5).toISOString();
  const entry: JournalEntry = {
    ...base,
    kind: "todo",
    date: "2026-11-15",
    done: true,
    completedAt: now,
  };
  assert.equal(inPeriod(entry, periodRange("2026-11-16", "day")), true);
  assert.equal(inPeriod(entry, periodRange("2026-11-15", "day")), false);
});

test("week boundaries cross year and month; leap months remain valid", () => {
  assert.deepEqual(periodRange("2026-01-01", "week"), { start: "2025-12-29", end: "2026-01-04" });
  assert.deepEqual(periodRange("2024-02-10", "month"), { start: "2024-02-01", end: "2024-02-29" });
  assert.throws(() => periodRange("2026-02-30", "day"));
});

test("unfinished work carries forward; future tasks and old completed work do not", () => {
  const e: JournalEntry = {
    ...base,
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
