import assert from "node:assert/strict";
import { test } from "node:test";
import { projectSessions } from "../src/lib/project-navigation.ts";
import type { Session } from "../src/lib/workspace.ts";
test("project sessions use recent activity, filter archived/other projects and leave storage order intact", () => {
  const rows = [
    { id: "old", projectId: "p", updatedAt: "2026-11-06T01:00:00Z" },
    { id: "new", projectId: "p", updatedAt: "2026-11-06T11:00:00+09:00" },
    { id: "archived", projectId: "p", archived: true, updatedAt: "2026-11-07T00:00:00Z" },
    { id: "other", projectId: "other", updatedAt: "2026-11-08T00:00:00Z" },
  ] as Session[];
  assert.deepEqual(
    projectSessions(rows, "p").map((s) => s.id),
    ["new", "old"],
  );
  assert.deepEqual(
    projectSessions(rows, "p", true).map((s) => s.id),
    ["archived"],
  );
  assert.equal(rows[0].id, "old");
});
