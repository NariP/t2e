import assert from "node:assert/strict";
import { test } from "node:test";
import { type JournalEntry, setTodoStatus } from "../src/lib/journal-view.ts";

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
  assert.equal(completed.status, "done");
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
